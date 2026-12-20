const test = require('brittle')
const fs = require('fs')
const path = require('path')
const readline = require('readline')
const { spawn, spawnSync } = require('child_process')
const b4a = require('b4a')
const Corestore = require('corestore')
const Hyperswarm = require('hyperswarm')
const DHT = require('hyperdht')
const IdEnc = require('hypercore-id-encoding')
const crypto = require('hypercore-crypto')
const BlindPeering = require('blind-peering')
const createTestnet = require('hyperdht/testnet')
const { options } = require('../lib/run')
const { start, freePort, free, nodeOf, modeOf, POSIX, BIN } = require('./helpers')

test('the push gateway will not start without a Firebase credential or --dry-run', async (t) => {
  const run = spawnSync(process.execPath, [BIN, 'run', 'push-gateway', '--data', await t.tmp()], {
    encoding: 'utf8',
    env: { ...process.env, CAPY_KIT_PUSH_CREDENTIAL: '' }
  })
  t.is(run.status, 2, 'exits 2, which systemd does not restart')
  t.ok(run.stderr.includes('Firebase Cloud Messaging'), 'says what it needs')
})

test('its own blind peers mean nothing without the licence check: the gateway will not start', async (t) => {
  const run = spawnSync(
    process.execPath,
    [BIN, 'run', 'push-gateway', '--dry-run', '--data', await t.tmp()],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        CAPY_KIT_PUSH_OWN_BLIND_PEERS: IdEnc.normalize(crypto.randomBytes(32))
      }
    }
  )
  t.is(run.status, 2)
  t.ok(run.stdout.includes('capy-enterprise, which is not installed'), 'says why')
  t.exception(
    () => options('push-gateway', {}, { CAPY_KIT_PUSH_OWN_BLIND_PEERS: 'not a key' }),
    /A blind peer key is/
  )
})

test('the push gateway names the credential by its path only, in a private config', async (t) => {
  const { bootstrap } = await createTestnet(3, t.teardown)
  const data = await t.tmp()
  const credential = path.join(await t.tmp(), 'service-account.json')
  fs.writeFileSync(credential, '{"private_key":"not copied"}')

  const gateway = await start(t, 'push-gateway', {
    data,
    bootstrap,
    args: ['--credential', credential, '--dry-run', '--port', String(await freePort())]
  })
  t.is(IdEnc.normalize(gateway.key), gateway.key, 'a z32 key')
  const config = path.join(data, 'push-gateway', 'config.json')
  t.alike(JSON.parse(fs.readFileSync(config, 'utf8')), {
    notification: { title: 'Capy', body: 'Something new' },
    apnsTopic: 'dev.ciranda.capy',
    certPath: credential
  })
  if (POSIX) t.is(modeOf(config), 0o600, 'config.json is 0600')
})

test("a blind peer forwards a device's push to the gateway, which sees only a sealed payload and a topic", async (t) => {
  const { bootstrap } = await createTestnet(3, t.teardown)
  const gateway = await start(t, 'push-gateway', {
    data: await t.tmp(),
    bootstrap,
    args: ['--dry-run', '--port', String(await freePort())]
  })
  const { core, roomKey, sent } = await push(t, bootstrap, gateway)
  await sent

  const line = await gateway.until((l) => l.includes('"msg":"dry-run push"'), 'a push', 30000)
  const { message } = JSON.parse(line)
  t.is(
    message.topic,
    b4a.toString(crypto.discoveryKey(roomKey), 'hex'),
    "the topic, from the room's key"
  )
  t.is(message.apns.headers['apns-topic'], 'dev.ciranda.capy')
  t.absent(line.includes('a secret message'), 'not the message')
  t.absent(line.includes(b4a.toString(core.key, 'hex')), "not the core's key")
  t.absent(
    gateway.lines.some((l) => l.includes('licensed')),
    'no licence check without it'
  )
})

test('with capy-enterprise beside it, the gateway lets its licence check decide each forward', async (t) => {
  const { bootstrap } = await createTestnet(3, t.teardown)
  const modules = await t.tmp()
  const plugin = path.join(modules, 'capy-enterprise')
  fs.mkdirSync(plugin)
  fs.writeFileSync(
    path.join(plugin, 'package.json'),
    JSON.stringify({ name: 'capy-enterprise', exports: { './push-gateway': './push-gateway.js' } })
  )
  fs.writeFileSync(
    path.join(plugin, 'push-gateway.js'),
    `module.exports = ({ router, dir, own }) => {
  console.log('check in ' + dir + ', ' + own.length + ' of its own')
  router.use({
    onrequest(ctx, next) {
      if (ctx.method !== 'forward-push') return next()
      console.log('refused a forward')
      throw new Error('No licence covers this blind peer')
    }
  })
}
`
  )
  const data = await t.tmp()
  const gateway = await start(t, 'push-gateway', {
    data,
    bootstrap,
    env: {
      NODE_PATH: modules,
      CAPY_KIT_PUSH_OWN_BLIND_PEERS: IdEnc.normalize(crypto.randomBytes(32))
    },
    args: ['--dry-run', '--port', String(await freePort())]
  })
  t.ok(
    gateway.lines.includes('check in ' + path.join(data, 'push-gateway') + ', 1 of its own'),
    'loaded, in its folder, with its own blind peers'
  )
  t.ok(gateway.lines.some((l) => l.includes('Forwarding only for licensed organizations')))

  const { sent } = await push(t, bootstrap, gateway)
  await t.exception(sent, 'the device hears the blind peer could not forward it')
  await gateway.until((l) => l === 'refused a forward', 'the check', 30000)
  t.absent(
    gateway.lines.some((l) => l.includes('dry-run push')),
    'nothing sent'
  )
})

async function push(t, bootstrap, gateway) {
  const peer = await start(t, 'blind-peer', {
    data: await t.tmp(),
    bootstrap,
    env: { CAPY_KIT_PUSH_GATEWAY_KEYS: gateway.key }
  })

  const store = new Corestore(await t.tmp())
  const swarm = new Hyperswarm({ dht: new DHT({ bootstrap }) })
  swarm.on('connection', (socket) => {
    socket.on('error', () => {})
    store.replicate(socket)
  })
  const peering = new BlindPeering(swarm.dht, store, { keys: [peer.key] })
  t.teardown(async () => {
    await peering.close()
    await swarm.destroy()
    await store.close()
  })
  const core = store.get({ name: 'room' })
  await core.append(b4a.from('a secret message'))
  const target = IdEnc.decode(peer.key)
  await peering.addCore(core, { target })
  const roomKey = b4a.alloc(32, 1)
  return { core, roomKey, sent: peering.sendNotification(core, { roomKey, target }) }
}

test('the push gateway keeps the key blind-push-gateway-cli gave it, on its own UDP port', async (t) => {
  const { bootstrap } = await createTestnet(3, t.teardown)
  const data = await t.tmp()
  const dir = path.join(data, 'push-gateway')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'config.json'), '{}')

  // A gateway installed by capy-kit 0.1.0, which ran blind-push-gateway-cli in the same folder
  const cli = require.resolve('blind-push-gateway-cli/bin.js')
  const args = [
    'run',
    '--config',
    path.join(dir, 'config.json'),
    '--storage',
    path.join(dir, 'store')
  ]
  const old = spawn(
    process.execPath,
    [cli, ...args, '--dry-run', '--bootstrap', JSON.stringify(bootstrap.map(nodeOf))],
    {
      stdio: ['ignore', 'pipe', 'inherit']
    }
  )
  const exited = new Promise((resolve) => old.once('exit', resolve))
  t.teardown(() => old.kill())
  const before = await new Promise((resolve) =>
    readline.createInterface({ input: old.stdout }).on('line', (line) => {
      const m = line.match(/"msg":"Public key: (\w+)"/)
      if (m) resolve(m[1])
    })
  )
  old.kill('SIGTERM')
  await exited

  const port = await freePort()
  const gateway = await start(t, 'push-gateway', {
    data,
    bootstrap,
    args: ['--dry-run', '--port', String(port)]
  })
  t.is(gateway.key, before, 'the same key')
  t.absent(await free(port), 'its DHT is on the port it was given')
})
