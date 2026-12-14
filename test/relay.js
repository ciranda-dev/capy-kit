const test = require('brittle')
const fs = require('fs')
const path = require('path')
const readline = require('readline')
const { spawn } = require('child_process')
const IdEnc = require('hypercore-id-encoding')
const createTestnet = require('hyperdht/testnet')
const { start, freePort, nodeOf, modeOf, POSIX, BIN } = require('./helpers')
const { options } = require('../lib/run')
const check = require('../lib/check')

test('the relay starts, prints its key, keeps it private and keeps it across a restart', async (t) => {
  const { bootstrap } = await createTestnet(3, t.teardown)
  const data = await t.tmp()
  const port = await freePort()

  const relay = await start(t, 'relay', { data, bootstrap, args: ['--port', String(port)] })
  t.is(IdEnc.normalize(relay.key), relay.key, 'a z32 key, as Admin > Network takes it')
  t.ok(
    relay.lines.some(
      (l) => l === 'Add it in Capy, Admin > Network > Blind relays, with a name of your choice.'
    ),
    'says where it goes in Capy'
  )
  const dir = path.join(data, 'relay')
  t.is(
    fs.readFileSync(path.join(dir, 'public-key'), 'utf8'),
    relay.key + '\n',
    'kept in public-key'
  )
  if (POSIX) {
    t.is(modeOf(dir), 0o700, 'its folder is 0700')
    t.is(modeOf(path.join(dir, 'public-key')), 0o600, 'its files are 0600')
    for (const file of fs.readdirSync(path.join(dir, 'store'), { recursive: true })) {
      const at = path.join(dir, 'store', file)
      const want = fs.statSync(at).isDirectory() ? 0o700 : 0o600
      t.is(modeOf(at), want, 'store/' + file)
    }
  }

  t.is(await relay.stop(), 0, 'stops cleanly on SIGTERM')
  const again = await start(t, 'relay', { data, bootstrap, args: ['--port', String(port)] })
  t.is(again.key, relay.key, 'the same key after a restart')
})

test('two devices pair a stream through the relay, as when they cannot hole-punch', async (t) => {
  const { bootstrap } = await createTestnet(3, t.teardown)
  const port = await freePort()
  const relay = await start(t, 'relay', {
    data: await t.tmp(),
    bootstrap,
    args: ['--port', String(port)]
  })

  const result = await check.relay(relay.key, { bootstrap })
  t.ok(result.ok, `capy-kit check relay: ${result.code || result.ms + ' ms'}`)
  t.ok(result.through?.endsWith(':' + port), 'its stream ran through the relay’s port')
})

test('Ctrl-C in a terminal stops the relay cleanly', { skip: !POSIX }, async (t) => {
  const relay = await inTerminal(t)
  // A terminal sends SIGINT to its whole foreground process group
  process.kill(-relay.pid, 'SIGINT')
  t.is(await relay.closed, 0, 'exits 0')
  t.ok(
    relay.lines.some((l) => l.includes('"msg":"Shut down blind relay"')),
    'the relay shut down before it exited'
  )
})

test('closing the terminal stops the relay too', { skip: !POSIX }, async (t) => {
  const relay = await inTerminal(t)
  const { pid } = JSON.parse(relay.lines.find((l) => l.startsWith('{')))
  process.kill(-relay.pid, 'SIGHUP')
  await relay.closed
  t.exception(() => process.kill(pid, 0), /ESRCH/, "Holepunch's service is gone")
})

test('a port is digits only', (t) => {
  t.exception(() => options('relay', { port: '' }, {}), /port/)
  t.exception(() => options('relay', { port: ' ' }, {}), /port/)
  t.is(options('relay', { port: '0' }, {}).port, 0)
})

// `capy-kit run relay` as typed in a terminal: the leader of its own process group
async function inTerminal(t) {
  const { bootstrap } = await createTestnet(3, t.teardown)
  const args = ['run', 'relay', '--data', await t.tmp(), '--port', String(await freePort())]
  const child = spawn(process.execPath, [BIN, ...args], {
    env: { ...process.env, CAPY_KIT_BOOTSTRAP: 'private ' + bootstrap.map(nodeOf).join(' ') },
    stdio: ['ignore', 'pipe', 'inherit'],
    detached: true
  })
  const closed = new Promise((resolve) => child.once('close', resolve))
  t.teardown(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
  })
  const lines = []
  await new Promise((resolve) =>
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      lines.push(line)
      if (line.startsWith('Blind relay key: ')) resolve()
    })
  )
  return { pid: child.pid, lines, closed }
}
