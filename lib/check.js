const DHT = require('hyperdht')
const IdEnc = require('hypercore-id-encoding')
const BlindRelay = require('blind-relay')
const RelayedDHT = require('@ciranda/dht-relay')
const Stream = require('@ciranda/dht-relay-http')

const TIMEOUT = 30000

// A Capy device's swarm tries again after a failed hole punch, and so does this
async function relay(key, { bootstrap, timeout = TIMEOUT } = {}) {
  let result = null
  for (let tries = 0; tries < 3 && !result?.ok; tries++) {
    result = await relayOnce(key, bootstrap, timeout)
  }
  return result
}

async function relayOnce(key, bootstrap, timeout) {
  const relayKey = IdEnc.decode(key)
  const nodes = [new DHT({ bootstrap }), new DHT({ bootstrap })]
  const token = BlindRelay.token()
  const pairs = []
  try {
    // until holepunchto/hyperdht#308 (#304): a node dialing before it knows its address half-opens
    await within(Promise.all(nodes.map((dht) => dht.fullyBootstrapped())), timeout)
    const started = performance.now()
    const [a, b] = await within(
      Promise.all(nodes.map((dht, i) => pair(dht, relayKey, token, i === 0, pairs))),
      timeout
    )
    // The relay learns each side's address from its first packet, so both sides send
    const heard = [a, b].map(({ stream }) => new Promise((resolve) => stream.once('data', resolve)))
    a.stream.write(Buffer.from('capy'))
    b.stream.write(Buffer.from('capy'))
    await within(Promise.all(heard), timeout)
    return { ok: true, ms: elapsed(started), through: a.through }
  } catch (err) {
    return { ok: false, code: err.code || err.message }
  } finally {
    for (const { socket, stream } of pairs) {
      stream.destroy()
      socket.destroy()
    }
    await Promise.allSettled(nodes.map((dht) => dht.destroy()))
  }
}

function pair(dht, relayKey, token, isInitiator, pairs) {
  const socket = dht.connect(relayKey)
  const stream = dht.createRawStream()
  socket.on('error', noop)
  stream.on('error', noop)
  pairs.push({ socket, stream })
  const client = BlindRelay.Client.from(socket, { id: socket.publicKey })
  return new Promise((resolve, reject) => {
    client
      .pair(isInitiator, token, stream)
      .on('error', reject)
      .on('data', (remoteId) => {
        const { remotePort, remoteHost, socket: udp } = socket.rawStream
        stream.connect(udp, remoteId, remotePort, remoteHost)
        resolve({ stream, through: `${remoteHost}:${remotePort}` })
      })
  })
}

async function dial(key, { bootstrap, timeout = TIMEOUT } = {}) {
  const remote = IdEnc.decode(key)
  const dht = new DHT({ bootstrap })
  let failure = null
  try {
    await within(dht.fullyBootstrapped(), timeout)
    // A Capy device's swarm tries again after a failed hole punch, and so does this
    for (let tries = 0; tries < 3; tries++) {
      const started = performance.now()
      const socket = dht.connect(remote)
      try {
        await within(opened(socket), timeout)
        socket.end()
        return { ok: true, ms: elapsed(started) }
      } catch (err) {
        failure = err
      } finally {
        socket.destroy()
      }
    }
    return { ok: false, code: failure.code || failure.message }
  } catch (err) {
    return { ok: false, code: err.code || err.message }
  } finally {
    await dht.destroy()
  }
}

async function watchGateway(url, { bootstrap, timeout = TIMEOUT } = {}) {
  const dht = new DHT({ bootstrap })
  const server = dht.createServer((socket) => socket.on('error', noop).end('capy'))
  const stream = new Stream(url, { fetch })
  stream.on('error', noop)
  const watch = new RelayedDHT(stream, { custodial: false })
  try {
    await server.listen()
    const started = performance.now()
    const socket = watch.connect(server.publicKey)
    await within(
      new Promise((resolve, reject) => {
        socket.on('error', reject)
        socket.once('data', resolve)
        socket.once('close', () => reject(new Error('closed before it answered')))
      }),
      timeout
    )
    socket.destroy()
    return { ok: true, ms: elapsed(started) }
  } catch (err) {
    return { ok: false, code: err.code || err.message }
  } finally {
    await Promise.allSettled([watch.destroy(), server.close()])
    await dht.destroy()
  }
}

async function bootstrap(node) {
  const [host, port] = node.split(':')
  const dht = new DHT({ bootstrap: [] })
  const started = performance.now()
  try {
    await dht.ping({ host, port: Number(port) })
    return { ok: true, ms: elapsed(started) }
  } catch (err) {
    return { ok: false, code: err.code || err.message }
  } finally {
    await dht.destroy()
  }
}

function opened(socket) {
  let failure = null
  socket.on('error', (err) => (failure = err))
  return new Promise((resolve, reject) => {
    socket.once('open', resolve)
    socket.once('close', () => reject(failure || new Error('closed before it opened')))
  })
}

function within(promise, ms) {
  let timer
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`nothing in ${ms / 1000} s`)), ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

function noop() {}

function elapsed(started) {
  return Math.round(performance.now() - started)
}

module.exports = { relay, dial, watchGateway, bootstrap }
