const test = require('brittle')
const { spawnSync } = require('child_process')
const { once } = require('events')
const b4a = require('b4a')
const { BOOTSTRAP_NODES } = require('hyperdht/lib/constants')
const IdEnc = require('hypercore-id-encoding')
const BlindPeering = require('blind-peering')
const createTestnet = require('hyperdht/testnet')
const { start, device, freePort, twoPorts, BIN } = require('./helpers')
const bootstrap = require('../lib/bootstrap')
const check = require('../lib/check')

test('a private DHT of two kit bootstrap nodes carries the relay and the blind peer, also with one node down', async (t) => {
  const ports = [await twoPorts(), await twoPorts()]
  const nodes = ports.map((port) => `127.0.0.1:${port}`)
  const env = { CAPY_KIT_PUBLIC_IP: '127.0.0.1' }
  const [first] = await Promise.all(
    ports.map(async (port) =>
      start(t, 'bootstrap', {
        data: await t.tmp(),
        bootstrap: nodes,
        env,
        args: ['--port', String(port)]
      })
    )
  )
  for (const node of nodes) {
    t.ok((await check.bootstrap(node)).ok, `capy-kit check bootstrap ${node}`)
  }

  const relay = await start(t, 'relay', {
    data: await t.tmp(),
    bootstrap: nodes,
    args: ['--port', String(await freePort())]
  })
  const peer = await start(t, 'blind-peer', { data: await t.tmp(), bootstrap: nodes })

  const relayed = await check.relay(relay.key, { bootstrap: nodes })
  t.ok(relayed.ok, `a stream through the relay: ${relayed.code || relayed.ms + ' ms'}`)

  const writer = await device(t, nodes)
  const core = writer.store.get({ name: 'room' })
  await core.append(b4a.from('hello'))
  const peering = new BlindPeering(writer.swarm.dht, writer.store, { keys: [peer.key] })
  // the blind peer replicates a core only once it opened it: a device that connects before never gets it
  const uploaded = once(core, 'upload')
  await peering.addCore(core, { target: IdEnc.decode(peer.key) })
  await uploaded
  const reader = await device(t, nodes)
  reader.swarm.joinPeer(IdEnc.decode(peer.key))
  t.alike(
    await reader.store.get({ key: core.key }).get(0, { timeout: 30000 }),
    b4a.from('hello'),
    'the blind peer has the room'
  )
  await peering.close()
  await writer.close()
  await reader.close()

  t.is(await first.stop(), 0, 'one bootstrap node stops cleanly')
  t.absent((await check.bootstrap(nodes[0])).ok, 'it no longer answers')
  const later = await device(t, nodes)
  later.swarm.joinPeer(IdEnc.decode(peer.key))
  t.alike(
    await later.store.get({ key: core.key }).get(0, { timeout: 30000 }),
    b4a.from('hello'),
    'a device that starts now reaches the blind peer through the other node'
  )
  const again = await check.relay(relay.key, { bootstrap: nodes })
  t.ok(again.ok, `and the relay: ${again.code || again.ms + ' ms'}`)
})

test('in public mode the node is a door to the public DHT, for devices that list it', async (t) => {
  // The testnet stands in for the public DHT, hyperdht's defaults in this process
  const testnet = await createTestnet(3, t.teardown)
  const defaults = BOOTSTRAP_NODES.splice(0, BOOTSTRAP_NODES.length, ...testnet.bootstrap)
  t.teardown(() => BOOTSTRAP_NODES.splice(0, BOOTSTRAP_NODES.length, ...defaults))

  const port = await freePort()
  const close = await bootstrap.start({
    port,
    network: { mode: 'public', nodes: [`127.0.0.1:${port}`] }
  })
  t.teardown(close)

  const server = testnet.createNode().createServer((socket) => socket.end())
  await server.listen()
  const reached = await check.dial(IdEnc.encode(server.publicKey), {
    bootstrap: [`127.0.0.1:${port}`]
  })
  t.ok(
    reached.ok,
    `a device that knows only this node reaches a server of the public DHT: ${reached.code || reached.ms + ' ms'}`
  )
})

test('a bootstrap node will not start without its network', async (t) => {
  await t.exception(bootstrap.start({ port: 0, network: null }), /CAPY_KIT_BOOTSTRAP/)
  await t.exception(
    bootstrap.start({ port: 0, network: { mode: 'private', nodes: ['127.0.0.1:1'] } }),
    /CAPY_KIT_PUBLIC_IP/
  )
})

test('capy-kit check bootstrap with no node to ping fails, as a bad setting', (t) => {
  const run = spawnSync(process.execPath, [BIN, 'check', 'bootstrap'], {
    encoding: 'utf8',
    env: { ...process.env, CAPY_KIT_BOOTSTRAP: '' }
  })
  t.is(run.status, 2)
  t.ok(run.stderr.includes('CAPY_KIT_BOOTSTRAP'), 'says what it needs')
})
