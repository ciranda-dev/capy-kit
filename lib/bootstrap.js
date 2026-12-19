const DHT = require('hyperdht')

async function start({ host, port, network }) {
  if (!network) {
    throw new Error(
      'List your bootstrap nodes in CAPY_KIT_BOOTSTRAP, this one too: "private" or "public", then IPv4:port each'
    )
  }
  if (network.mode === 'public') {
    // a fixed port, since devices list it; it turns persistent by itself after about half an hour, as Holepunch asks of every node but the first
    const node = new DHT({ port, anyPort: false })
    await node.fullyBootstrapped()
    return () => node.destroy()
  }
  if (!host) {
    throw new Error(
      "The bootstrap node needs this server's public IPv4 address: CAPY_KIT_PUBLIC_IP"
    )
  }
  // hyperdht's examples/isolated-dht.mjs: the bootstrap node and one persistent node beside it
  const bootstrapper = DHT.bootstrapper(port, host)
  await bootstrapper.fullyBootstrapped()
  const persistent = new DHT({
    port: port + 1,
    anyPort: false,
    ephemeral: false,
    bootstrap: network.nodes
  })
  await persistent.fullyBootstrapped()
  return async () => {
    await persistent.destroy()
    await bootstrapper.destroy()
  }
}

module.exports = { start }
