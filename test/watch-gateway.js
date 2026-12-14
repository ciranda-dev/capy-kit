const test = require('brittle')
const fs = require('fs')
const http = require('http')
const path = require('path')
const { spawnSync, spawn } = require('child_process')
const createTestnet = require('hyperdht/testnet')
const { start, twoPorts, nodeOf, modeOf, POSIX, BIN } = require('./helpers')
const { options, run } = require('../lib/run')

const env = { CAPY_KIT_WATCH_GATEWAY_URL: 'https://watch.example.com' }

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
  // A reverse proxy that serves the gateway under /watch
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

// The address it listens on, from the gateway's own line
async function relayOf(gateway) {
  const line = await gateway.until((l) => l.startsWith('listening on '), 'its address')
  return `http://${line.slice('listening on '.length)}`
}

// A watch, as its own process: capy-kit check watch-gateway connects through the gateway, without
// custody, to a server it starts on the DHT, with the watch's own client (@ciranda/dht-relay over HTTP)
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
