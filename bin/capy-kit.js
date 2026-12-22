#!/usr/bin/env node
const { command, flag, arg, rest, summary, footer, bail } = require('paparam')
const { options, run, readKey } = require('../lib/run')
const { SERVICES } = require('../lib/services')
const bootstrap = require('../lib/bootstrap')
const check = require('../lib/check')

const NAMES = Object.keys(SERVICES).join(', ')

// key and check read files and dial: the settings only run uses are the units', not this shell's
const KEPT = ['CAPY_KIT_DATA', 'CAPY_KIT_BOOTSTRAP', 'CAPY_KIT_WATCH_GATEWAY_URL']
const shellEnv = () =>
  Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !name.startsWith('CAPY_KIT_') || KEPT.includes(name)
    )
  )

const runCmd = command(
  'run',
  summary(
    'Run one service and print its public key; a blind peer forwards pushes to the gateways in CAPY_KIT_PUSH_GATEWAY_KEYS'
  ),
  arg('<service>', NAMES),
  flag('--data|-d [dir]', 'Folder for every service (CAPY_KIT_DATA, default ./capy-kit-data)'),
  flag(
    '--port|-p [port]',
    'UDP port of the relay (49737), the blind peer (49738), the push gateway (49804) or the bootstrap node (49742, and the next one); TCP port of the watch gateway (8443)'
  ),
  flag(
    '--listen [ip]',
    'Watch gateway: the address it listens on, behind your HTTPS reverse proxy (127.0.0.1)'
  ),
  flag('--max-storage [mb]', 'Blind peer: most it keeps, in MB (CAPY_KIT_MAX_STORAGE, 20000)'),
  flag('--credential [file]', 'Push gateway: Firebase service account (CAPY_KIT_PUSH_CREDENTIAL)'),
  flag('--dry-run', 'Push gateway: log pushes instead of sending them'),
  flag(
    '--apns-key [file]',
    "Watch gateway: the watch app's APNs key (.p8), for push (CAPY_KIT_WATCH_APNS_KEY)"
  ),
  rest('[...extra]', "More flags for Holepunch's service, after --").interspersed(),
  async function ({ args, flags, rest }) {
    const opts = options(args.service, { ...flags, extra: rest })
    if (args.service !== 'bootstrap') {
      process.exitCode = await run(opts)
      return
    }
    const close = await bootstrap.start(opts)
    console.log(`Bootstrap node: ${opts.network.mode} DHT, UDP port ${opts.port}`)
    console.log('Paste the line of capy-kit key in Capy, Admin > Network > Bootstrap nodes.\n')
    await new Promise((resolve) => {
      process.once('SIGTERM', resolve)
      process.once('SIGINT', resolve)
    })
    await close()
  }
)

const keyCmd = command(
  'key',
  summary(
    'Print the public key of each service that has started once, the watch gateway and the bootstrap nodes'
  ),
  arg('[service]', NAMES),
  flag('--data|-d [dir]', 'Folder for every service (CAPY_KIT_DATA, default ./capy-kit-data)'),
  function ({ args, flags }) {
    const names = args.service ? [args.service] : Object.keys(SERVICES)
    let found = 0
    for (const name of names) {
      const opts = options(name, flags, shellEnv())
      const key = readKey(opts)
      if (key === null) continue
      found++
      console.log(`${(opts.service.keyTitle ?? opts.service.title).padEnd(15)} ${key}`)
    }
    const { network, watchGateway } = options('bootstrap', flags, shellEnv())
    if (watchGateway && (!args.service || args.service === 'watch-gateway')) {
      found++
      console.log(`${'Watch gateway'.padEnd(15)} ${watchGateway}`)
    }
    if (network && (!args.service || args.service === 'bootstrap')) {
      found++
      console.log(`${'Bootstrap nodes'.padEnd(15)} ${network.mode} ${network.nodes.join(' ')}`)
    }
    if (found === 0) {
      console.error('No key yet: start the service once (capy-kit run <service>)')
      process.exitCode = 1
    }
  }
)

const checkCmd = command(
  'check',
  summary('Reach a service from here, as a Capy device does'),
  arg('<service>', NAMES),
  arg(
    '[key]',
    'Its public key, z32 or hex; for bootstrap, a node as IPv4:port (each of CAPY_KIT_BOOTSTRAP); for watch-gateway, its address (CAPY_KIT_WATCH_GATEWAY_URL)'
  ),
  async function ({ args }) {
    const { service, bootstrap: dht, network, watchGateway } = options(args.service, {}, shellEnv())
    const nodes = dht.length ? dht : undefined
    if (args.service === 'bootstrap') {
      if (!args.key && !network) {
        throw new Error('Give a bootstrap node as IPv4:port or set CAPY_KIT_BOOTSTRAP')
      }
      for (const node of args.key ? [args.key] : (network?.nodes ?? [])) {
        report(`${service.title} ${node}`, await check.bootstrap(node))
      }
      return
    }
    if (args.service === 'watch-gateway') {
      const url = args.key ? new URL('v1/relay', args.key.replace(/\/?$/, '/')).href : watchGateway
      if (!url) throw new Error('Give the address of the watch gateway')
      report(`${service.title} ${url}`, await check.watchGateway(url, { bootstrap: nodes }))
      return
    }
    if (!args.key) throw new Error(`Give the key of the ${service.title.toLowerCase()}`)
    const result =
      args.service === 'relay'
        ? await check.relay(args.key, { bootstrap: nodes })
        : await check.dial(args.key, { bootstrap: nodes })
    report(service.title, result)
  }
)

function report(what, result) {
  if (result.ok) {
    const through = result.through ? `, its stream ran through ${result.through}` : ''
    console.log(`${what}: reached in ${result.ms} ms${through}`)
  } else {
    console.log(`${what}: not reached (${result.code})`)
    process.exitCode = 1
  }
}

const cmd = command(
  'capy-kit',
  summary("Your company's own Capy network pieces, with Holepunch's services"),
  footer('https://github.com/ciranda-dev/capy-kit'),
  runCmd,
  keyCmd,
  checkCmd,
  bail(onbail),
  () => console.log(cmd.help())
)

// A wrong setting or usage exits 2, which systemd does not restart; a system error (with a code) may pass
function onbail({ reason, err }) {
  console.error('capy-kit: ' + (err ? err.message : reason))
  process.exit(err?.code ? 1 : 2)
}

cmd.parse()
