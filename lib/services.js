// Holepunch's services: how each starts, and the log line that says its key
const path = require('path')

const Z32 = /^[ybndrfg8ejkmcpqxot1uwisza345h769]{52}$/

const SERVICES = {
  relay: {
    title: 'Blind relay',
    section: 'Blind relays',
    package: 'blind-relay-service',
    bin: 'blind-relay',
    port: 49737,
    args: ({ store, port, bootstrap }) => [
      '--storage',
      store,
      '--port',
      String(port),
      ...dht(bootstrap)
    ],
    keyOf: (log) => matched(/^Server listening on (\S+)$/, log.msg)
  },
  'blind-peer': {
    title: 'Blind peer',
    section: 'Blind peers',
    script: path.join(__dirname, 'blind-peer.js'),
    port: 49738,
    args: ({ store, port, maxStorage, pushGatewayKeys, bootstrap }) => [
      '--storage',
      store,
      '--port',
      String(port),
      '--max-storage',
      String(maxStorage),
      ...pushGatewayKeys.flatMap((key) => ['--push-gateway-key', key]),
      ...dht(bootstrap)
    ],
    // Its "Listening" line also has an encryptionPublicKey: never that one
    keyOf: (log) => (log.msg === 'Listening' && Z32.test(log.publicKey) ? log.publicKey : null)
  },
  'push-gateway': {
    title: 'Push gateway',
    section: 'Push gateway',
    script: path.join(__dirname, 'push-gateway.js'),
    port: 49804,
    args: ({ store, config, port, dryRun, bootstrap }) => [
      '--config',
      config,
      '--storage',
      store,
      '--port',
      String(port),
      ...(dryRun ? ['--dry-run'] : []),
      ...dht(bootstrap)
    ],
    keyOf: (log) => matched(/^Public key: (\S+)$/, log.msg)
  },
  // capy-watch-gateway: the HyperDHT relayed over HTTP for Apple Watches, which get no UDP
  'watch-gateway': {
    title: 'Watch gateway',
    package: '@ciranda/capy-watch-gateway',
    bin: 'capy-watch-gateway',
    port: 8443, // TCP, on --listen only: the company's HTTPS reverse proxy is in front of it
    dhtPort: 49803, // UDP, past 49737-49801, which the relay and the blind peer may move to when taken
    args: ({ config }) => [config]
  },
  // hyperdht's own bootstrap node, run in capy-kit's process (lib/bootstrap.js)
  bootstrap: {
    title: 'Bootstrap node',
    port: 49742 // past 49737-49741, which hyperdht's other nodes on the server may take by default
  }
}

function dht(bootstrap) {
  return bootstrap.length ? ['--bootstrap', JSON.stringify(bootstrap)] : []
}

function matched(pattern, text) {
  const m = typeof text === 'string' ? text.match(pattern) : null
  return m && Z32.test(m[1]) ? m[1] : null
}

function binOf(service) {
  if (service.script) return service.script
  const dir = path.dirname(require.resolve(service.package + '/package.json'))
  const { bin } = require(service.package + '/package.json')
  return path.join(dir, typeof bin === 'string' ? bin : bin[service.bin])
}

module.exports = { SERVICES, binOf }
