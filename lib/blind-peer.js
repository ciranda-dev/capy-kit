// Holepunch's blind-peer library with blind-peer-cli's settings; it takes the DHT's bootstrap nodes,
// which blind-peer-cli 1.18.0 does not
const { command, flag } = require('paparam')
const goodbye = require('graceful-goodbye')
const pino = require('pino')
const IdEnc = require('hypercore-id-encoding')
const BlindPeer = require('blind-peer')

const cmd = command(
  'blind-peer',
  flag('--storage [path]'),
  flag('--port [int]'),
  flag('--max-storage [mb]'),
  flag('--push-gateway-key [key]').multiple(),
  flag('--bootstrap [nodes]', 'JSON array of HyperDHT bootstrap nodes'),
  async function ({ flags }) {
    const logger = pino({ name: 'blind-peer' })
    process.on('uncaughtException', (err) => fatal(logger, err))
    process.on('unhandledRejection', (err) => fatal(logger, err))
    Buffer.poolSize = 0

    const blindPeer = new BlindPeer(flags.storage, {
      port: Number(flags.port),
      bootstrap: flags.bootstrap ? JSON.parse(flags.bootstrap) : null,
      maxBytes: 1_000_000 * Number(flags.maxStorage),
      pushGatewayKeys: (flags.pushGatewayKey || []).map((key) => IdEnc.decode(key)),
      pushGatewayPoolOpts: { rateLimit: { capacity: 50, intervalMs: 10 } },
      treeCache: { maxSize: 100_000 },
      storageOpts: {
        blobGarbageCollectionForceThreshold: 0.35,
        blobGarbageCollectionAgeCutOff: 0.5,
        periodicCompactionSeconds: 30 * 24 * 60 * 60,
        blobFileSize: 64 * 1024 * 1024
      },
      topK: { bucketCount: 6, bucketTime: 10_000, k: 5, peerThreshold: 100, referrerThreshold: 100 }
    })
    blindPeer.on('warn', (err) => logger.warn(err, 'warn'))
    blindPeer.on('flush-error', (err) => logger.warn(err, 'Error while flushing the db'))
    blindPeer.on('notification-error', (err) => logger.warn({ err }, 'Notification error'))
    blindPeer.on('gc-done', ({ bytesCleared }) => logger.info({ bytesCleared }, 'Completed GC'))

    goodbye(async () => {
      logger.info('Shutting down blind peer')
      await blindPeer.close()
      logger.info('Shut down blind peer')
    })

    await blindPeer.listen()
    logger.info(
      {
        publicKey: IdEnc.normalize(blindPeer.publicKey),
        encryptionPublicKey: IdEnc.normalize(blindPeer.encryptionPublicKey)
      },
      'Listening'
    )
  }
)

function fatal(logger, err) {
  logger.fatal(err)
  process.exit(1)
}

cmd.parse()
