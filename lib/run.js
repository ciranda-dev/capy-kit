const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const readline = require('readline')
const { spawn } = require('child_process')
const IdEnc = require('hypercore-id-encoding')
const { SERVICES, binOf } = require('./services')

// What a phone shows when Capy can't write the words itself (the gateway never reads the push)
const PUSH = {
  notification: { title: 'Capy', body: 'Something new' },
  apnsTopic: 'dev.ciranda.capy'
}

function options(name, flags = {}, env = process.env) {
  const service = SERVICES[name]
  if (!service) throw new Error(`No service named ${name}: ${Object.keys(SERVICES).join(', ')}`)
  const dir = path.join(path.resolve(flags.data || env.CAPY_KIT_DATA || 'capy-kit-data'), name)
  const credential = flags.credential || env.CAPY_KIT_PUSH_CREDENTIAL || null
  const network = networkOf(env)
  return {
    name,
    service,
    dir,
    store: path.join(dir, 'store'),
    config: path.join(dir, 'config.json'),
    port: count(flags.port ?? service.port, 'port', 65535),
    maxStorage: count(flags.maxStorage ?? (env.CAPY_KIT_MAX_STORAGE || 20000), 'max storage'),
    pushGatewayKeys: keysOf(split(env.CAPY_KIT_PUSH_GATEWAY_KEYS)),
    ownBlindPeers: keysOf(split(env.CAPY_KIT_PUSH_OWN_BLIND_PEERS), 'blind peer'),
    network,
    bootstrap: network?.mode === 'private' ? network.nodes : [],
    host: env.CAPY_KIT_PUBLIC_IP || null,
    listen: flags.listen || '127.0.0.1',
    watchGateway: relayOf(env.CAPY_KIT_WATCH_GATEWAY_URL),
    apns: name === 'watch-gateway' ? apnsOf(env) : null,
    voipTopic: name === 'watch-gateway' ? voipOf(env) : null,
    apnsKey: flags.apnsKey || env.CAPY_KIT_WATCH_APNS_KEY || null,
    credential: credential && path.resolve(credential),
    dryRun: !!flags.dryRun,
    extra: flags.extra || []
  }
}

function run(opts, { out = process.stdout } = {}) {
  const { service, dir } = opts
  if (opts.name === 'push-gateway' && !opts.credential && !opts.dryRun) {
    throw new Error(
      'The push gateway sends through Firebase Cloud Messaging: give it the service account file of the Firebase project your Capy app uses (--credential or CAPY_KIT_PUSH_CREDENTIAL), or --dry-run to try it'
    )
  }
  if (opts.name === 'watch-gateway' && !opts.watchGateway) {
    throw new Error(
      'The watch gateway needs CAPY_KIT_WATCH_GATEWAY_URL: the https address your reverse proxy serves it at, for the watches'
    )
  }
  if (opts.apns) checkApnsKey(opts.apnsKey)
  process.umask(0o077)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  fs.chmodSync(dir, 0o700)
  if (opts.name === 'push-gateway') writePushConfig(opts)
  if (opts.name === 'watch-gateway') writeWatchConfig(opts)

  // Its own process group: a terminal's Ctrl-C reaches capy-kit alone, which passes it on once
  const child = spawn(process.execPath, [binOf(service), ...service.args(opts), ...opts.extra], {
    cwd: dir,
    stdio: ['ignore', 'pipe', 'inherit'],
    detached: true
  })

  let key = null
  readline.createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', (line) => {
    out.write(line + '\n')
    if (opts.name === 'watch-gateway' && line.startsWith('listening on ')) {
      out.write(
        `\nWatch gateway: ${opts.watchGateway}\nAdd it in Capy, Admin > Network > Watch gateway.\n\n`
      )
      return
    }
    const said = opts.name === 'watch-gateway' ? pushKeyOf(line) : keyOf(service, line)
    if (said === null || said === key) return
    key = said
    keep(path.join(dir, 'public-key'), key + '\n')
    out.write(announce(opts, key))
  })

  let stopping = false
  const stop = (signal) => {
    stopping = true
    child.kill(signal)
  }
  process.on('SIGTERM', stop)
  process.on('SIGINT', stop)
  process.on('SIGHUP', stop)

  return new Promise((resolve, reject) => {
    child.on('error', reject)
    child.on('exit', (code) => {
      process.off('SIGTERM', stop)
      process.off('SIGINT', stop)
      process.off('SIGHUP', stop)
      // Holepunch's services exit 130 once they shut down cleanly on a signal
      resolve(stopping && (code === 130 || code === null) ? 0 : (code ?? 1))
    })
  })
}

function readKey(opts) {
  try {
    const key = fs.readFileSync(path.join(opts.dir, 'public-key'), 'utf8').trim()
    return IdEnc.normalize(key)
  } catch (err) {
    if (err.code === 'ENOENT') return null
    throw err
  }
}

function announce({ service, name }, key) {
  const where =
    name === 'push-gateway'
      ? 'Start your blind peers with it (CAPY_KIT_PUSH_GATEWAY_KEYS) and add it in Capy, Admin > Network > Push gateway'
      : name === 'watch-gateway'
        ? "Start the blind peer that forwards your watches' pushes with it, and with no other push gateway"
        : `Add it in Capy, Admin > Network > ${service.section}, with a name of your choice`
  return `\n${service.keyTitle ?? service.title} key: ${key}\n${where}.\n\n`
}

// capy-watch-gateway prints its push key as hex, with push on
function pushKeyOf(line) {
  const m = line.match(/^push gateway key: ([0-9a-f]{64})$/)
  return m && IdEnc.normalize(m[1])
}

function keyOf(service, line) {
  if (line[0] !== '{') return null
  try {
    return service.keyOf(JSON.parse(line))
  } catch {
    return null
  }
}

// The push gateway reads blind-push-gateway-cli's config file: it names the credential by its path, never a copy
function writePushConfig(opts) {
  const config = { ...PUSH, ...(opts.credential ? { certPath: opts.credential } : {}) }
  keep(opts.config, JSON.stringify(config, null, 2) + '\n')
}

// capy-watch-gateway reads a config file too; push is on only with the watch app's own APNs key
function writeWatchConfig(opts) {
  if (!opts.apns) fs.rmSync(path.join(opts.dir, 'public-key'), { force: true })
  // tokens of a push that is off are never swept by the gateway: not kept either
  if (!opts.apns) fs.rmSync(path.join(opts.store, 'registry.json'), { force: true })
  if (!opts.voipTopic) fs.rmSync(path.join(opts.store, 'voip.json'), { force: true })
  const config = {
    storage: opts.store,
    listen: { host: opts.listen, port: opts.port },
    trustProxy: true,
    dht: {
      port: opts.service.dhtPort,
      ...(opts.bootstrap.length ? { bootstrap: opts.bootstrap } : {})
    },
    ...(opts.apns
      ? {
          push: {
            enabled: true,
            apns: { keyPath: path.resolve(opts.apnsKey), ...opts.apns, environment: 'production' },
            alert: PUSH.notification,
            ...(opts.voipTopic ? { voip: { topic: opts.voipTopic } } : {})
          }
        }
      : {})
  }
  keep(opts.config, JSON.stringify(config, null, 2) + '\n')
}

function keep(file, text) {
  const tmp = file + '.tmp'
  fs.writeFileSync(tmp, text, { mode: 0o600 })
  fs.renameSync(tmp, file)
}

function count(value, what, max = Number.MAX_SAFE_INTEGER) {
  const n = Number(value)
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < 0 || n > max) {
    throw new Error(`The ${what} must be a whole number up to ${max}`)
  }
  return n
}

function split(text) {
  return typeof text === 'string' ? text.split(/[\s,]+/).filter(Boolean) : []
}

function networkOf(env) {
  const [mode, ...nodes] = split(env.CAPY_KIT_BOOTSTRAP)
  if (mode === undefined) return null
  if ((mode !== 'private' && mode !== 'public') || nodes.length === 0) {
    throw new Error(
      'CAPY_KIT_BOOTSTRAP is "private" or "public", then each bootstrap node as IPv4:port'
    )
  }
  for (const node of nodes) {
    if (!/^\d{1,3}(\.\d{1,3}){3}:\d{1,5}$/.test(node)) {
      throw new Error(`CAPY_KIT_BOOTSTRAP lists bootstrap nodes as IPv4:port, not ${node}`)
    }
  }
  return { mode, nodes }
}

function relayOf(text) {
  if (!text) return null
  const url = URL.parse('v1/relay', text.replace(/\/?$/, '/'))
  if (url?.protocol !== 'https:') {
    throw new Error(
      `CAPY_KIT_WATCH_GATEWAY_URL is the watch gateway's https address, like https://watch.example.com, not ${text}`
    )
  }
  return url.href
}

// a file that is no P-256 key is a wrong setting, not a crash to restart
function checkApnsKey(file) {
  let key = null
  try {
    key = crypto.createPrivateKey(fs.readFileSync(file))
  } catch {}
  if (key?.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
    throw new Error(
      "Push for the watches needs the watch app's APNs key, its AuthKey_<KEYID>.p8 (--apns-key or CAPY_KIT_WATCH_APNS_KEY)"
    )
  }
}

function apnsOf(env) {
  const { CAPY_KIT_WATCH_APNS_KEY_ID: keyId, CAPY_KIT_WATCH_APNS_TEAM_ID: teamId } = env
  const topic = env.CAPY_KIT_WATCH_APNS_TOPIC
  if (!keyId) return null
  if (!/^[A-Z0-9]{10}$/.test(keyId) || !/^[A-Z0-9]{10}$/.test(teamId || '')) {
    throw new Error(
      'CAPY_KIT_WATCH_APNS_KEY_ID and CAPY_KIT_WATCH_APNS_TEAM_ID are the 10-character ids Apple shows for the APNs key and the team'
    )
  }
  if (!/^[A-Za-z0-9.-]{1,155}$/.test(topic || '')) {
    throw new Error("CAPY_KIT_WATCH_APNS_TOPIC is the watch app's bundle id")
  }
  return { keyId, teamId, topic }
}

// rings for the phone app, with the same key: Apple's VoIP topic is its bundle id and .voip
function voipOf(env) {
  const topic = env.CAPY_KIT_WATCH_APNS_VOIP_TOPIC
  if (!topic) return null
  if (!env.CAPY_KIT_WATCH_APNS_KEY_ID) {
    throw new Error(
      'CAPY_KIT_WATCH_APNS_VOIP_TOPIC needs push on: the APNs key and its CAPY_KIT_WATCH_APNS_ settings'
    )
  }
  if (!/^[A-Za-z0-9.-]{1,150}\.voip$/.test(topic)) {
    throw new Error(
      "CAPY_KIT_WATCH_APNS_VOIP_TOPIC is the phone app's bundle id and .voip, like dev.example.app.voip"
    )
  }
  return topic
}

function keysOf(list, what = 'push gateway') {
  const keys = []
  for (const text of list) {
    let key
    try {
      key = IdEnc.normalize(text)
    } catch {
      throw new Error(`A ${what} key is 64 hex or 52 z32 characters`)
    }
    if (!keys.includes(key)) keys.push(key)
  }
  return keys
}

module.exports = { options, run, readKey }
