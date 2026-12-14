const { spawn } = require('child_process')
const dgram = require('dgram')
const fs = require('fs')
const path = require('path')
const readline = require('readline')
const Corestore = require('corestore')
const Hyperswarm = require('hyperswarm')
const DHT = require('hyperdht')

const BIN = path.join(__dirname, '..', 'bin', 'capy-kit.js')
const POSIX = process.platform !== 'win32'

// `capy-kit run <name>` as a process of its own on a private DHT made of `bootstrap`, as systemd or
// Docker starts it; resolves once it printed its key
async function start(t, name, { data, bootstrap, env = {}, args = [] }) {
  const CAPY_KIT_BOOTSTRAP = 'private ' + bootstrap.map(nodeOf).join(' ')
  const child = spawn(process.execPath, [BIN, 'run', name, '--data', data, ...args], {
    env: { ...process.env, CAPY_KIT_BOOTSTRAP, ...env },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  started.add(child)
  child.once('exit', () => started.delete(child))
  const lines = []
  const waiting = new Set()
  const exited = new Promise((resolve) => child.once('exit', (code) => resolve(code)))
  const onLine = (line) => {
    lines.push(line)
    for (const w of waiting) w()
  }
  readline.createInterface({ input: child.stdout }).on('line', onLine)
  readline.createInterface({ input: child.stderr }).on('line', onLine)

  // The first line that `test` matches, from the start
  const until = (test, what, ms = 60000) =>
    new Promise((resolve, reject) => {
      const check = () => {
        const line = lines.find(test)
        if (line === undefined) return
        done()
        resolve(line)
      }
      const timer = setTimeout(() => {
        done()
        reject(new Error(`no line with ${what} in ${ms / 1000} s:\n${lines.join('\n')}`))
      }, ms)
      const done = () => {
        clearTimeout(timer)
        waiting.delete(check)
      }
      waiting.add(check)
      check()
    })

  let stopping = null
  const stop = () => {
    if (stopping) return stopping
    if (child.exitCode === null) child.kill('SIGTERM')
    stopping = exited
    return stopping
  }
  t.teardown(stop)

  const line = await Promise.race([
    until(
      (l) =>
        / key: [a-z0-9]{52}$/.test(l) ||
        l.startsWith('Bootstrap node: ') ||
        l.startsWith('Watch gateway: '),
      'its key'
    ),
    exited.then((code) => {
      throw new Error(`${name} exited (${code}) before its key:\n${lines.join('\n')}`)
    })
  ])
  return { key: line.split(' key: ')[1], lines, until, stop }
}

// A test that throws never runs its teardown: what it started stops with the test process
const started = new Set()
process.on('exit', () => {
  for (const child of started) child.kill('SIGTERM')
})

function nodeOf(node) {
  return typeof node === 'string' ? node : `${node.host}:${node.port}`
}

// A device as Capy makes one: a corestore replicated over a swarm on the given DHT
async function device(t, bootstrap) {
  const store = new Corestore(await t.tmp())
  const swarm = new Hyperswarm({ dht: new DHT({ bootstrap }) })
  swarm.on('connection', (socket) => {
    socket.on('error', () => {})
    store.replicate(socket)
  })
  let closing = null
  const close = () => (closing ??= swarm.destroy().then(() => store.close()))
  t.teardown(close)
  return { store, swarm, close }
}

// A UDP port free now, for a service that should bind it
function freePort() {
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket('udp4')
    socket.once('error', reject)
    socket.bind(0, '127.0.0.1', () => {
      const { port } = socket.address()
      socket.close(() => resolve(port))
    })
  })
}

// A bootstrap node's port and the next one, for its persistent node
async function twoPorts() {
  for (;;) {
    const port = await freePort()
    if (await free(port + 1)) return port
  }
}

function free(port) {
  return new Promise((resolve) => {
    const socket = dgram.createSocket('udp4')
    socket.once('error', () => resolve(false))
    socket.bind(port, '127.0.0.1', () => socket.close(() => resolve(true)))
  })
}

function modeOf(file) {
  return fs.statSync(file).mode & 0o777
}

module.exports = { start, device, freePort, twoPorts, free, nodeOf, modeOf, POSIX, BIN }
