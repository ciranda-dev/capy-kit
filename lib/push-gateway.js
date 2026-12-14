// Holepunch's blind-push-gateway library with blind-push-gateway-cli's settings; its DHT takes a fixed
// port, which blind-push-gateway-cli 1.0.0 does not
const fs = require('fs')
const path = require('path')
const { command, flag } = require('paparam')
const goodbye = require('graceful-goodbye')
const pino = require('pino')
const IdEnc = require('hypercore-id-encoding')
const Corestore = require('corestore')
const DHT = require('hyperdht')
const ProtomuxRPCRouter = require('protomux-rpc-router')
const defaultMiddleware = require('protomux-rpc-middleware')
const { cert, deleteApp, initializeApp } = require('firebase-admin/app')
const { getMessaging } = require('firebase-admin/messaging')
const BlindPushGateway = require('blind-push-gateway')

const cmd = command(
  'blind-push-gateway',
  flag('--config [path]'),
  flag('--storage [path]'),
  flag('--port [int]'),
  flag('--dry-run', 'Log pushes instead of sending them'),
  flag('--bootstrap [nodes]', 'JSON array of HyperDHT bootstrap nodes'),
  async function ({ flags }) {
    const logger = pino({ name: 'blind-push-gateway' })

    const configPath = path.resolve(flags.config)
    logger.info(`Reading config from: ${configPath}`)
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'))
    if (!config.certPath && !flags.dryRun) {
      logger.error('Config requires a certPath')
      process.exit(1)
    }

    const storage = path.resolve(flags.storage)
    logger.info(`Using storage: ${storage}`)
    const store = new Corestore(storage)
    const dht = new DHT({
      port: Number(flags.port),
      anyPort: false,
      // blind-push-gateway-cli's key pair, so a gateway it ran keeps its key
      keyPair: await store.createKeyPair('swarm-key'),
      ...(flags.bootstrap ? { bootstrap: JSON.parse(flags.bootstrap) } : {})
    })
    const router = new ProtomuxRPCRouter()
    router.use(new defaultMiddleware.Logger(logger))
    router.use(defaultMiddleware.RateLimit.byPublicKey(100, 10))

    const push = flags.dryRun
      ? dryRun(logger)
      : firebase(logger, path.resolve(path.dirname(configPath), config.certPath))
    const service = new BlindPushGateway(dht, router, push, {
      notification: config.notification,
      apnsTopic: config.apnsTopic
    })

    goodbye(async () => {
      logger.info('Shutting down blind-push-gateway service')
      await service.close()
      await push.close()
      await dht.destroy()
      await store.close()
    })

    logger.info('Starting blind-push-gateway service')
    await service.ready()
    logger.info(`Public key: ${IdEnc.normalize(service.publicKey)}`)
  }
)

function firebase(logger, certPath) {
  logger.info(`Using Firebase credential: ${certPath}`)
  const app = initializeApp({ credential: cert(certPath) })
  const messaging = getMessaging(app)
  return {
    send: (message) => messaging.send(message),
    close: () => deleteApp(app)
  }
}

function dryRun(logger) {
  return {
    send: (message) => logger.info({ message }, 'dry-run push'),
    close: () => {}
  }
}

cmd.parse()
