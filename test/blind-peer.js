const test = require('brittle')
const path = require('path')
const { once } = require('events')
const b4a = require('b4a')
const IdEnc = require('hypercore-id-encoding')
const BlindPeering = require('blind-peering')
const createTestnet = require('hyperdht/testnet')
const { start, device, freePort, modeOf, POSIX } = require('./helpers')
const { options } = require('../lib/run')
const check = require('../lib/check')

test('the blind peer starts, prints its key, keeps it private and keeps it across a restart', async (t) => {
  const { bootstrap } = await createTestnet(3, t.teardown)
  const data = await t.tmp()
  const args = ['--port', String(await freePort()), '--max-storage', '100']

  const peer = await start(t, 'blind-peer', { data, bootstrap, args })
  t.is(IdEnc.normalize(peer.key), peer.key, 'a z32 key, as Admin > Network takes it')
  const listening = JSON.parse(peer.lines.find((l) => l.includes('"msg":"Listening"')))
  t.is(listening.publicKey, peer.key, 'its public key, not its encryption key')
  t.ok(
    peer.lines.includes(
      'Add it in Capy, Admin > Network > Blind peers, with a name of your choice.'
    ),
    'says where it goes in Capy'
  )
  const dir = path.join(data, 'blind-peer')
  if (POSIX) {
    t.is(modeOf(dir), 0o700, 'its folder is 0700')
    t.is(modeOf(path.join(dir, 'public-key')), 0o600, 'public-key is 0600')
  }

  const reached = await check.dial(peer.key, { bootstrap })
  t.ok(reached.ok, `capy-kit check blind-peer: ${reached.code || reached.ms + ' ms'}`)

  t.is(await peer.stop(), 0, 'stops cleanly on SIGTERM')
  const again = await start(t, 'blind-peer', { data, bootstrap, args })
  t.is(again.key, peer.key, 'the same key after a restart')
})

test("it keeps a room's core while every device of the room is offline", async (t) => {
  const { bootstrap } = await createTestnet(3, t.teardown)
  const peer = await start(t, 'blind-peer', { data: await t.tmp(), bootstrap })
  const blindKey = IdEnc.decode(peer.key)

  const writer = await device(t, bootstrap)
  const core = writer.store.get({ name: 'room' })
  await core.append(b4a.from('hello'))
  const peering = new BlindPeering(writer.swarm.dht, writer.store, { keys: [peer.key] })
  // the blind peer replicates a core only once it opened it: a device that connects before never gets it
  const uploaded = once(core, 'upload')
  await peering.addCore(core, { target: blindKey })
  await uploaded

  const first = await device(t, bootstrap)
  first.swarm.joinPeer(blindKey)
  const copy = first.store.get({ key: core.key })
  t.alike(await copy.get(0, { timeout: 30000 }), b4a.from('hello'), 'the blind peer has it')

  await peering.close()
  await writer.close()
  await first.close()

  const later = await device(t, bootstrap)
  later.swarm.joinPeer(blindKey)
  const kept = later.store.get({ key: core.key })
  t.alike(
    await kept.get(0, { timeout: 30000 }),
    b4a.from('hello'),
    'and gives it with the writer gone'
  )
})

test('an empty CAPY_KIT_MAX_STORAGE is the default, never 0', (t) => {
  t.is(options('blind-peer', {}, { CAPY_KIT_MAX_STORAGE: '' }).maxStorage, 20000)
  t.exception(() => options('blind-peer', {}, { CAPY_KIT_MAX_STORAGE: ' ' }), /max storage/)
  t.exception(() => options('blind-peer', { maxStorage: '' }, {}), /max storage/)
})
