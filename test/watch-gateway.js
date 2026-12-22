const test = require('brittle')
const fs = require('fs')
const crypto = require('crypto')
const http = require('http')
const path = require('path')
const { spawnSync, spawn } = require('child_process')
const createTestnet = require('hyperdht/testnet')
const IdEnc = require('hypercore-id-encoding')
const { start, twoPorts, nodeOf, modeOf, POSIX, BIN } = require('./helpers')
const { options, run } = require('../lib/run')

const env = { CAPY_KIT_WATCH_GATEWAY_URL: 'https://watch.example.com' }
const APNS = {
  CAPY_KIT_WATCH_APNS_KEY_ID: 'ABCDE12345',
  CAPY_KIT_WATCH_APNS_TEAM_ID: 'FGHIJ67890',
  CAPY_KIT_WATCH_APNS_TOPIC: 'dev.example.watch'
}

test('a watch reaches a server of the DHT through the watch gateway, which keeps its files to itself', async (t) => {
  const testnet = await createTestnet(3, t.teardown)
  const data = await t.tmp()
  const gateway = await start(t, 'watch-gateway', {
    data,
    bootstrap: testnet.bootstrap,
    env,
    args: ['--port', '0']
  })
  t.ok(
    gateway.lines.includes('Watch gateway: https://watch.example.com/v1/relay'),
    'prints the address a watch takes'
  )
  t.ok(
    gateway.lines.includes('Add it in Capy, Admin > Network > Watch gateway.'),
    'says where it goes in Capy'
  )

  const reached = await watch(t, await relayOf(gateway), testnet.bootstrap)
  t.ok(reached.ok, `a watch reaches a server of the DHT through it: ${reached.output}`)

  const dir = path.join(data, 'watch-gateway')
  const config = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'))
  t.alike(config.listen.host, '127.0.0.1', 'listens on this machine only, behind the reverse proxy')
  t.ok(config.trustProxy, 'takes the address the reverse proxy saw')
  t.alike(config.dht.bootstrap, testnet.bootstrap.map(nodeOf), 'on the kit’s DHT')
  t.is(
    config.dht.port,
    49803,
    'on a UDP port past those the relay, the blind peer and the bootstrap node try'
  )
  t.absent(config.push, 'push off')
  if (POSIX) {
    t.is(modeOf(dir), 0o700, 'its folder is 0700')
    t.is(modeOf(path.join(dir, 'config.json')), 0o600, 'its config is 0600')
    t.is(modeOf(path.join(dir, 'store', 'push-gateway.seed')), 0o600, 'its DHT seed is 0600')
  }
  t.is(await gateway.stop(), 0, 'stops cleanly on SIGTERM')
})

test('on a private DHT of two kit bootstrap nodes, a watch reaches it through the watch gateway', async (t) => {
  const ports = [await twoPorts(), await twoPorts()]
  const nodes = ports.map((port) => `127.0.0.1:${port}`)
  await Promise.all(
    ports.map(async (port) =>
      start(t, 'bootstrap', {
        data: await t.tmp(),
        bootstrap: nodes,
        env: { CAPY_KIT_PUBLIC_IP: '127.0.0.1' },
        args: ['--port', String(port)]
      })
    )
  )
  const gateway = await start(t, 'watch-gateway', {
    data: await t.tmp(),
    bootstrap: nodes,
    env,
    args: ['--port', '0']
  })
  const reached = await watch(t, await relayOf(gateway), nodes)
  t.ok(reached.ok, `a watch reaches a server of the private DHT through it: ${reached.output}`)
})

test('capy-kit key prints the watch gateway for Capy, which needs its https address', async (t) => {
  const key = spawnSync(process.execPath, [BIN, 'key', 'watch-gateway', '--data', await t.tmp()], {
    env: { ...process.env, ...env },
    encoding: 'utf8'
  })
  t.is(key.stdout, 'Watch gateway   https://watch.example.com/v1/relay\n')
  t.exception(() => run(options('watch-gateway', {}, {})), /CAPY_KIT_WATCH_GATEWAY_URL/)
  t.exception(
    () => options('watch-gateway', {}, { CAPY_KIT_WATCH_GATEWAY_URL: 'http://watch.example.com' }),
    /https address/
  )
})

test('a watch gateway served under a path keeps its path', async (t) => {
  for (const url of ['https://example.com/watch', 'https://example.com/watch/']) {
    const { watchGateway } = options('watch-gateway', {}, { CAPY_KIT_WATCH_GATEWAY_URL: url })
    t.is(watchGateway, 'https://example.com/watch/v1/relay', url)
  }

  const testnet = await createTestnet(3, t.teardown)
  const gateway = await start(t, 'watch-gateway', {
    data: await t.tmp(),
    bootstrap: testnet.bootstrap,
    env,
    args: ['--port', '0']
  })
  const [host, port] = new URL(await relayOf(gateway)).host.split(':')
  const proxy = http.createServer((req, res) => {
    if (!req.url.startsWith('/watch/')) return res.writeHead(404).end()
    const options = { host, port, method: req.method, headers: req.headers, path: req.url.slice(6) }
    req.pipe(
      http.request(options, (up) => {
        res.writeHead(up.statusCode, up.headers)
        up.pipe(res)
      })
    )
  })
  await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve))
  t.teardown(() => proxy.close())
  const reached = await watch(
    t,
    `http://127.0.0.1:${proxy.address().port}/watch`,
    testnet.bootstrap
  )
  t.ok(reached.ok, `capy-kit check watch-gateway reaches it there: ${reached.output}`)
})

test("with the watch app's APNs key, the watch gateway turns push on and prints the key its blind peer takes", async (t) => {
  const testnet = await createTestnet(3, t.teardown)
  const data = await t.tmp()
  const apnsKey = path.join(await t.tmp(), 'AuthKey_ABCDE12345.p8')
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  fs.writeFileSync(apnsKey, privateKey.export({ type: 'pkcs8', format: 'pem' }))
  const gateway = await start(t, 'watch-gateway', {
    data,
    bootstrap: testnet.bootstrap,
    env: { ...env, ...APNS, CAPY_KIT_WATCH_APNS_VOIP_TOPIC: 'dev.example.app.voip' },
    args: ['--port', '0', '--apns-key', apnsKey]
  })
  const line = await gateway.until((l) => l.startsWith('Watch push key: '), 'its push key')
  const key = line.slice('Watch push key: '.length)

  const dir = path.join(data, 'watch-gateway')
  const config = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'))
  t.alike(
    config.push,
    {
      enabled: true,
      apns: {
        keyPath: apnsKey,
        keyId: 'ABCDE12345',
        teamId: 'FGHIJ67890',
        topic: 'dev.example.watch',
        environment: 'production'
      },
      alert: { title: 'Capy', body: 'Something new' },
      voip: { topic: 'dev.example.app.voip' }
    },
    'push on, through APNs production with the key it was given, rings for the phone app too'
  )

  const printed = spawnSync(process.execPath, [BIN, 'key', 'watch-gateway', '--data', data], {
    env: { ...process.env, ...env, ...APNS },
    encoding: 'utf8'
  })
  t.is(
    printed.stdout,
    `Watch push      ${key}\nWatch gateway   https://watch.example.com/v1/relay\n`,
    'capy-kit key prints the push key and the address'
  )

  const res = await fetch(new URL('/v1/push/register', await relayOf(gateway)), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: 'ab'.repeat(32), topics: ['cd'.repeat(32)] })
  })
  t.is(res.status, 200, 'a watch registers its APNs token')
  const ring = await fetch(new URL('/v1/push/voip', await relayOf(gateway)), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: 'ef'.repeat(32), topics: ['cd'.repeat(32)] })
  })
  t.is(ring.status, 200, 'a phone registers its PushKit token')
  t.is(await gateway.stop(), 0, 'stops cleanly on SIGTERM')

  const off = await start(t, 'watch-gateway', {
    data,
    bootstrap: testnet.bootstrap,
    env,
    args: ['--port', '0']
  })
  await relayOf(off)
  const again = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'))
  t.absent(again.push, 'push off again without the APNs settings')
  t.absent(fs.existsSync(path.join(dir, 'public-key')), 'and no push key left for capy-kit key')
})

test('capy-kit key prints the keys whatever run-only settings its env has, as install.sh runs it', async (t) => {
  const data = await t.tmp()
  fs.mkdirSync(path.join(data, 'watch-gateway'))
  const key = IdEnc.encode(Buffer.alloc(32, 1))
  fs.writeFileSync(path.join(data, 'watch-gateway', 'public-key'), key + '\n')
  const printed = spawnSync(process.execPath, [BIN, 'key', '--data', data], {
    env: {
      ...process.env,
      ...env,
      CAPY_KIT_BOOTSTRAP: '',
      CAPY_KIT_WATCH_APNS_VOIP_TOPIC: 'dev.example.app.voip',
      CAPY_KIT_PUSH_GATEWAY_KEYS: 'not-a-key'
    },
    encoding: 'utf8'
  })
  t.is(printed.status, 0, printed.stderr)
  t.is(
    printed.stdout,
    `Watch push      ${key}\nWatch gateway   https://watch.example.com/v1/relay\n`
  )
})

test('push for the watches needs the APNs key file and well-formed ids', async (t) => {
  const missing = path.join(await t.tmp(), 'none.p8')
  t.exception(
    () => run(options('watch-gateway', {}, { ...env, ...APNS })),
    /APNs key/,
    'no key file'
  )
  t.exception(
    () => run(options('watch-gateway', { apnsKey: missing }, { ...env, ...APNS })),
    /APNs key/,
    'a key file that is not there'
  )
  const notKey = path.join(await t.tmp(), 'AuthKey.cer')
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
  fs.writeFileSync(notKey, privateKey.export({ type: 'pkcs8', format: 'pem' }))
  t.exception(
    () => run(options('watch-gateway', { apnsKey: notKey }, { ...env, ...APNS })),
    /APNs key/,
    'a file that is no P-256 key'
  )
  t.exception(
    () => options('watch-gateway', {}, { ...env, ...APNS, CAPY_KIT_WATCH_APNS_TEAM_ID: 'team' }),
    /10-character ids/
  )
  t.exception(
    () => options('watch-gateway', {}, { ...env, ...APNS, CAPY_KIT_WATCH_APNS_TOPIC: '' }),
    /bundle id/
  )
  t.exception(
    () =>
      options(
        'watch-gateway',
        {},
        { ...env, CAPY_KIT_WATCH_APNS_VOIP_TOPIC: 'dev.example.app.voip' }
      ),
    /needs push on/,
    'rings need the APNs key'
  )
  t.exception(
    () =>
      options(
        'watch-gateway',
        {},
        { ...env, ...APNS, CAPY_KIT_WATCH_APNS_VOIP_TOPIC: 'dev.example.app' }
      ),
    /\.voip/,
    'a VoIP topic ends in .voip'
  )
  t.is(options('watch-gateway', {}, { ...env, ...APNS }).voipTopic, null, 'no rings unless asked')
  t.is(options('relay', {}, APNS).apns, null, 'only the watch gateway reads them')
})

async function relayOf(gateway) {
  const line = await gateway.until((l) => l.startsWith('listening on '), 'its address')
  return `http://${line.slice('listening on '.length)}`
}

function watch(t, url, bootstrap) {
  const child = spawn(process.execPath, [BIN, 'check', 'watch-gateway', url], {
    env: { ...process.env, CAPY_KIT_BOOTSTRAP: 'private ' + bootstrap.map(nodeOf).join(' ') }
  })
  t.teardown(() => child.kill())
  let output = ''
  child.stdout.on('data', (data) => (output += data))
  child.stderr.on('data', (data) => (output += data))
  return new Promise((resolve) =>
    child.once('exit', (code) => resolve({ ok: code === 0, output: output.trim() }))
  )
}
