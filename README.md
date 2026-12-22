# Capy kit

Your company's own network pieces for [Capy](https://capy.ciranda.dev), on a server of yours: a blind relay, a blind peer, bootstrap nodes for a DHT of the company's own, a gateway for Apple Watches and, for a company that ships its own app build, a push gateway. Each one is [Holepunch](https://github.com/holepunchto)'s own: [blind-relay-service](https://github.com/holepunchto/blind-relay-service), [blind-peer](https://github.com/holepunchto/blind-peer), [blind-push-gateway](https://github.com/holepunchto/blind-push-gateway) and [hyperdht](https://github.com/holepunchto/hyperdht)'s bootstrap node; the watch gateway is Ciranda's [capy-watch-gateway](https://github.com/ciranda-dev/capy-watch-gateway), on Holepunch's HyperDHT. The company picks its pieces: one command installs them, or one Docker Compose file runs them.

## What each piece is, and when a company needs it

Capy connects your devices **directly**, peer to peer. Nothing needs a server of yours, and Capy works without any of these. A company adds them when it wants its people's devices to rely on its own machines instead of the public ones.

**Blind relay.** Some networks block direct connections: strict office firewalls, some mobile carriers, two devices that are both behind strict routers. A blind relay is a server with a public address that passes the encrypted traffic between two devices when the direct path fails.

- It **cannot read** what passes through it: the devices keep their end-to-end encrypted connection through it.
- It **can see** the addresses of the devices it relays, their keys, when they talk and how much.
- It relays for any device that knows its key, so keep the key inside the company.

**Blind peer.** A room's messages live on its members' devices. When nobody of a room is online, a new message waits until the sender and a reader are online together. A blind peer is an always-on copy of the company's rooms, so a message reaches the others even when its sender has gone offline.

- It **cannot read** the rooms: they are encrypted with a key only their members hold, and the blind peer keeps them without it.
- It **can see** which rooms it keeps (by an id that says nothing about them), how big they are, when they change, and the addresses and keys of the devices that connect to it. When it forwards a push (below), it also sees the topic of that push.
- It keeps what any device that knows its key asks it to keep, up to the storage you give it (20 GB by default).

**Push gateway.** A phone that is closed learns about a new message through a push. The device that writes the message asks the room's blind peer to push it; the blind peer seals the push with a key the device derives for that one person in that room, which opens nothing else, and hands it to a push gateway, which sends it through Firebase Cloud Messaging (and, for an iPhone, Apple's push service).

- It **cannot read** the push: it is sealed. The phone writes the notification's words itself.
- It **can see** the sealed push, its topic (one person in one room, which says nothing about either) and the time. Firebase and Apple see the same.
- It can only send to an app whose Firebase project it has the credential of. See [Push notifications](#push-notifications) before you install it.

**Bootstrap node.** A Capy device finds the others, and the relay and the blind peer, through the HyperDHT, a network that starts from a few public bootstrap nodes. A company runs its own bootstrap nodes when its devices must not depend on the public ones: a network that blocks them, or a company that keeps its devices on a DHT of its own. See [A DHT of your own](#a-dht-of-your-own).

- It **cannot read** anything: it only tells devices where other DHT nodes are.
- It **can see** the addresses of the devices that use it, and the keys and topics they look up or announce, like any DHT node.

**Watch gateway.** An Apple Watch gets no UDP, so it cannot join the HyperDHT by itself: Capy on the watch reaches the DHT through a gateway, over HTTPS. A company that keeps its devices on its own DHT, or on a network of its own, runs its own watch gateway; otherwise the watches use Ciranda's. See [Apple Watch](#apple-watch).

- It **cannot read** anything: the watch keeps its keys and its connections are end-to-end encrypted through the gateway, which forwards ciphertext.
- It **can see** the watch's address and the keys and topics the watch looks up through it.
- It relays for any watch that knows its address.

## What you need

- A Linux server with a public IPv4 address. A small one is enough for the relay; give the blind peer the disk your rooms need (20 GB by default).
- For the one-command install: Debian, Ubuntu or Fedora with systemd, on x86_64 or ARM64. For Docker: any server with Docker and Docker Compose.
- UDP ports 49737 (relay) and 49738 (blind peer) open to the internet, 49804 for a push gateway, and 49742 and 49743 for a bootstrap node. The watch gateway's DHT node uses UDP 49803 for its outgoing traffic only: nothing to open for it.
- For the watch gateway: a host name for it and an HTTPS reverse proxy on the server, such as Caddy or nginx ([Apple Watch](#apple-watch)).

## Install with one command

Connect to your server (for example `ssh root@your-server`) and run:

```sh
curl -fsSL https://raw.githubusercontent.com/ciranda-dev/capy-kit/main/install.sh | sudo bash
```

It installs the blind relay and the blind peer, takes a minute or two, then prints their keys:

```text
capy-kit is running. In Capy, open Admin > Network and add each key under its piece, with a name of your choice:

Blind relay   wnr9...k3ty
Blind peer    q8sd...p1ao
```

To install only some pieces, name them at the end: `curl ... | sudo bash -s -- relay`, `-- blind-peer`, `-- push-gateway`, `-- bootstrap` or `-- watch-gateway`. Run it again later with another name to add that piece: the pieces already installed keep their keys and run on, and restart only when the settings changed. `sudo capy-kit uninstall bootstrap` (or any piece) removes one piece and leaves the others. Settings go after `sudo`, which drops the environment: `curl ... | sudo CAPY_KIT_MAX_STORAGE=50000 bash`.

| Setting                         |                                                                                                                             |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `CAPY_KIT_MAX_STORAGE`          | Most the blind peer keeps, in MB (20000)                                                                                    |
| `CAPY_KIT_PUSH_GATEWAY_KEYS`    | The push gateway the blind peer forwards pushes to ([Push notifications](#push-notifications))                              |
| `CAPY_KIT_PUSH_CREDENTIAL`      | `push-gateway` only: the Firebase service account file of your own app build                                                |
| `CAPY_KIT_PUSH_OWN_BLIND_PEERS` | `push-gateway` with capy-enterprise's licence check only: the blind peers that forward with no licence                      |
| `CAPY_KIT_BOOTSTRAP`            | Your company's bootstrap nodes, the line you paste in Capy ([A DHT of your own](#a-dht-of-your-own)); empty: the public DHT |
| `CAPY_KIT_PUBLIC_IP`            | `bootstrap` only, in private mode: this server's public IPv4 address                                                        |
| `CAPY_KIT_WATCH_GATEWAY_URL`    | `watch-gateway` only: the https address your reverse proxy serves it at ([Apple Watch](#apple-watch))                       |

You can read the script before you run it: [install.sh](install.sh), or `curl -fsSLO https://raw.githubusercontent.com/ciranda-dev/capy-kit/main/install.sh`, then `sudo bash install.sh`. It:

1. installs Node.js 26 from nodejs.org, checked against its published checksum, and capy-kit from its release, checked against the SHA-256 in `install.sh`, with the exact versions of Holepunch's services in its `package-lock.json`, each one checked by npm against its recorded hash;
2. creates a system user `capy-kit` and a locked-down systemd service for each piece (`capy-kit-relay`, `capy-kit-blind-peer`, `capy-kit-push-gateway`, `capy-kit-bootstrap`, `capy-kit-watch-gateway`), each with a folder only it can read;
3. opens the UDP ports of its pieces (49737, 49738, 49804, and 49742 and 49743) in ufw or firewalld when one is running. If your provider has its own firewall (a "firewall" or "security group" page), allow those ports there too;
4. prints each piece's key. A piece makes its key once and keeps it, so the keys never change.

Run the same command again at any time: it keeps the keys and your settings.

## Or with Docker

```sh
git clone https://github.com/ciranda-dev/capy-kit.git
cd capy-kit
docker compose up -d
docker compose logs | grep key:
```

The logs show each piece's key. Each piece keeps its key in its own Docker volume (`relay`, `blind-peer`), so the keys stay the same as long as you keep the volumes. The image runs as a non-root user with a read-only file system, and is built for x86_64 and ARM64. Settings go in a file named `.env` next to `docker-compose.yml`, with the same names as above (`CAPY_KIT_MAX_STORAGE=50000`). The bootstrap node is in the `private` profile: `docker compose --profile private up -d`, and the watch gateway in the `watch` profile: `docker compose --profile watch up -d`.

## Add them in Capy

In Capy, open **Admin > Network** and add each key under its piece (**Blind relays**, **Blind peers**, **Push gateway**), with a name of your choice, and the watch gateway's address under **Watch gateway**. Capy hands them to every device of the company. To check that a piece answers, as a Capy device reaches it, from the server or any machine with capy-kit:

```sh
sudo capy-kit key                    # the keys again
sudo capy-kit status                 # is each piece running, and its key (sudo: only root reads the keys)
capy-kit check relay KEY             # two test devices pair a stream through the relay
capy-kit check blind-peer KEY        # connects to the blind peer
capy-kit check bootstrap             # pings each node of CAPY_KIT_BOOTSTRAP
capy-kit check watch-gateway [URL]   # a test watch reaches a test server on the DHT through the gateway
```

## Push notifications

A push gateway sends through Firebase, and Firebase only accepts a credential of the project the app is registered in. The official Capy apps for iPhone and Android are registered in Ciranda's Firebase project, so only Ciranda's gateway can wake them. A company has two choices:

- **Forward to Ciranda's gateway.** Start your blind peer with the key of Ciranda's push gateway: `curl ... | sudo CAPY_KIT_PUSH_GATEWAY_KEYS=<its key> bash` (Docker: `CAPY_KIT_PUSH_GATEWAY_KEYS` in `.env`). Your blind peer seals each push before it leaves your server; Ciranda's gateway, Firebase and Apple see only the sealed push, its topic and the time.
- **No pushes.** Leave `CAPY_KIT_PUSH_GATEWAY_KEYS` empty. Phones get new messages when Capy is open.

Ciranda's gateway forwards an organization's pushes only under its Capy Enterprise licence: each device of the organization registers its blind peers there with the licence, which the gateway checks offline. That check is in Ciranda's capy-enterprise, which `lib/push-gateway.js` loads only when Node finds it from capy-kit (for example in `/usr/local/libexec/node_modules`, which an update of capy-kit leaves alone); without it the push gateway forwards for every blind peer, as before, and `CAPY_KIT_PUSH_OWN_BLIND_PEERS` (the blind peers that forward with no licence) stops it from starting.

Run a push gateway of your own only if you ship your own build of the Capy app with its own Firebase project: `curl ... | sudo CAPY_KIT_PUSH_CREDENTIAL=/root/service-account.json bash -s -- push-gateway`, then start your blind peers with its key. The script copies the file to `/etc/capy-kit/push/`, a folder the relay and the blind peer cannot see. With Docker, put the file next to `docker-compose.yml` as `firebase.json`, readable by the container's user (`sudo chown 1000 firebase.json`), and run `docker compose --profile push up -d`.

## A DHT of your own

By default every piece and every Capy device uses the public HyperDHT, started from Holepunch's public bootstrap nodes. A company runs bootstrap nodes of its own when:

- its network blocks the public bootstrap nodes, so its devices need a door of the company's to the same public DHT (**public** mode);
- or it wants its devices, relay and blind peer on a DHT of the company's alone, which no outside device joins (**private** mode). Devices outside the company's network then reach it only if the nodes are reachable from the internet or over a VPN.

Run **at least 2 bootstrap nodes, on different servers** (different IPv4 addresses): when one is down, devices and pieces carry on through the other. A private DHT needs them: with every node on one server, the relay and the blind peer there were out of reach in our tests. Each node needs UDP 49742 and 49743 open (past 49737 to 49741, which hyperdht's other nodes on the server may take), and a fixed public IPv4 address.

In **private** mode each node is Holepunch's own isolated DHT setup ([hyperdht's example](https://github.com/holepunchto/hyperdht/blob/main/examples/isolated-dht.mjs)): hyperdht's bootstrap node on UDP 49742, and beside it one persistent node on UDP 49743 that joins the other bootstrap nodes, so the network works at once. In **public** mode the node is a node of the public HyperDHT on UDP 49742, which becomes persistent by itself after about half an hour, as Holepunch asks of every new node (49743 stays unused).

On each server, with the same `CAPY_KIT_BOOTSTRAP` everywhere (here two servers, 203.0.113.10 and 198.51.100.20):

```sh
curl -fsSL https://raw.githubusercontent.com/ciranda-dev/capy-kit/main/install.sh | \
  sudo CAPY_KIT_BOOTSTRAP="private 203.0.113.10:49742 198.51.100.20:49742" CAPY_KIT_PUBLIC_IP=203.0.113.10 bash -s -- bootstrap relay blind-peer
```

In private mode the relay, the blind peer and the push gateway of that server join the private DHT with it, so the whole kit moves with that one setting; in public mode they stay on the public DHT. To change it later, edit `/etc/capy-kit/capy-kit.env` and run `sudo capy-kit install`. With Docker: the same two settings in `.env`, and `docker compose --profile private up -d`. Then `sudo capy-kit key` prints the line for Capy, and `capy-kit check bootstrap` pings each node.

## Paste into Capy

`capy-kit key` ends with the company's bootstrap nodes:

```text
Bootstrap nodes private 203.0.113.10:49742 198.51.100.20:49742
```

In Capy, open **Admin > Network > Bootstrap nodes** and paste what follows `Bootstrap nodes`. Its exact form, the same as `CAPY_KIT_BOOTSTRAP`:

```text
<mode> <node> [<node> ...]
```

- `<mode>` is `private` or `public`:
  - `private`: "Private DHT only". Devices start their DHT from these nodes alone and never from the public ones; the kit's pieces are on the same private DHT.
  - `public`: "Public DHT plus our nodes". Devices add these nodes to the public bootstrap nodes and stay on the public DHT, like the kit's pieces.
- Each `<node>` is a bootstrap node as `IPv4:port`, hyperdht's own `host:port` form, the port UDP 49742 (the persistent node beside it, on 49743, is not listed).
- The words are separated by spaces; a comma between nodes is read as a space.

## Apple Watch

The watch gateway is the gateway Capy for Apple Watch is built with, [capy-watch-gateway](https://github.com/ciranda-dev/capy-watch-gateway), installed with the exact version in `package-lock.json`. It serves the HyperDHT relayed over HTTP at `/v1/relay`, on `127.0.0.1:8443` only, and joins the same DHT as the rest of the kit (`CAPY_KIT_BOOTSTRAP`). Watches need HTTPS, so a reverse proxy with a certificate goes in front of it; Caddy gets the certificate by itself:

```caddy
watch.example.com {
    handle /v1/relay {
        reverse_proxy 127.0.0.1:8443 {
            header_up X-Forwarded-For {remote_host}
            transport http {
                read_timeout 35s
            }
        }
    }
    handle {
        respond 404
    }
}
```

A watch's requests wait up to 25 seconds for an answer and carry up to 4 MB, so give your proxy a read timeout over 25 seconds and a body limit of 5 MB. Then, on the server:

```sh
curl -fsSL https://raw.githubusercontent.com/ciranda-dev/capy-kit/main/install.sh | \
  sudo CAPY_KIT_WATCH_GATEWAY_URL=https://watch.example.com bash -s -- watch-gateway
```

`capy-kit key` prints the line for Capy, **Admin > Network > Watch gateway**:

```text
Watch gateway   https://watch.example.com/v1/relay
```

With Docker: `CAPY_KIT_WATCH_GATEWAY_URL` in `.env` and `docker compose --profile watch up -d`; the container's port is published on `127.0.0.1:8443` for the proxy on the same server.

Your gateway runs with push off: a watch push goes through Apple's push service with the key of the watch app's Apple developer team, which only the app's maker has. Watches that use it get new messages when Capy is open on the wrist.

The maker of a watch app build (Ciranda for Capy's, or a company that ships its own) turns push on with that team's APNs key (Apple Developer, Keys, the key with Apple Push Notifications service), for TestFlight and App Store builds:

```sh
sudo CAPY_KIT_WATCH_APNS_KEY=AuthKey_<KEYID>.p8 CAPY_KIT_WATCH_APNS_KEY_ID=<KEYID> \
  CAPY_KIT_WATCH_APNS_TEAM_ID=<TEAMID> CAPY_KIT_WATCH_APNS_TOPIC=<the watch app's bundle id> \
  bash install.sh watch-gateway
```

The key goes to `/etc/capy-kit/watch-push/apns.p8`, which only the watch gateway can read. The proxy then also passes `/v1/push/register` (`POST` and `DELETE`, bodies up to 16 KB), where a watch registers its APNs token: in the Caddyfile above, a `handle /v1/push/register` block like the relay's, before the last `handle`. UDP 49803 is opened, so blind peers reach the gateway's push receiver, and `capy-kit key` prints its key:

```text
Watch push      <key>
```

Start a blind peer of its own with that key as its only push gateway (`CAPY_KIT_PUSH_GATEWAY_KEYS` on another kit server, or blind-peer-cli's `--push-gateway-key`): a blind peer sends each push to one of its gateways, so the phones' gateway and this one never share a blind peer. Capy names that blind peer for watch pushes. Push for the watches is set up with `install.sh` only, not with Docker.

With push on, the same gateway can also ring iPhones with the app closed, through PushKit and CallKit, signed with the same key (a token key covers every topic of its team, so it must be the phone app's team's): add `CAPY_KIT_WATCH_APNS_VOIP_TOPIC=<the phone app's bundle id>.voip` to the install command. A phone then registers its PushKit token at `/v1/push/voip` (`POST` and `DELETE`, up to 16 KB: pass it in the proxy as `/v1/push/register` is), and gets a VoIP push for each call that starts in its rooms, through the same blind peer. Capy names that blind peer for rings too. Turning push off turns rings off with it.

## Update

```sh
sudo capy-kit update
```

With Docker: `git pull` and `docker compose up -d --build`.

## Remove

```sh
sudo capy-kit uninstall bootstrap   # removes one piece (any of them) and leaves the others; its key stays for a later install
sudo capy-kit uninstall           # keeps the keys, the settings and what the blind peer keeps, for a later install
sudo capy-kit uninstall --purge   # deletes everything
```

With Docker: `docker compose down`, and `docker compose down -v` to delete the keys and what the blind peer keeps.

## How it fits

| Repository                                                              | What it is                                                                                          |
| ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| [capy](https://github.com/ciranda-dev/capy)                             | The desktop app for macOS, Windows and Linux (Electron)                                             |
| [capy-mobile](https://github.com/ciranda-dev/capy-mobile)               | The phone app for iPhone and Android (Expo, React Native)                                           |
| [capy-watch](https://github.com/ciranda-dev/capy-watch)                 | The Apple Watch app, on Bare                                                                        |
| [capy-worker](https://github.com/ciranda-dev/capy-worker)               | The Pear-end every app runs: rooms, calls, files, devices and the on-device AI                      |
| [capy-watch-gateway](https://github.com/ciranda-dev/capy-watch-gateway) | The relay that carries a watch to the peer-to-peer network over HTTP, without custody               |
| **capy-kit** (this one)                                                 | A company's own servers for Capy: blind relay, blind peer, bootstrap nodes, watch and push gateways |

Capy Enterprise (organizations, roles, seats and licenses for a company) is a commercial extension of capy-worker, made by Ciranda: [capy.ciranda.dev/enterprise](https://capy.ciranda.dev/enterprise).

## Details

|                 |                                                                                                                                                                                                            |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Program         | `/usr/local/libexec/capy-kit/`: Node.js and capy-kit, run as `capy-kit run <piece>`                                                                                                                        |
| Settings        | `/etc/capy-kit/capy-kit.env`; the push gateway's credential in `/etc/capy-kit/push/firebase.json`, the watch gateway's APNs key in `/etc/capy-kit/watch-push/apns.p8`                                      |
| Keys and data   | `/var/lib/capy-kit/<piece>/`, readable only by the `capy-kit` user; `public-key` holds the key                                                                                                             |
| Logs            | `journalctl -u capy-kit-relay` (and `-blind-peer`, `-push-gateway`, `-bootstrap`, `-watch-gateway`): each service's own log, as Holepunch writes it                                                        |
| Versions        | blind-relay-service 2.4.0 with blind-relay 1.6.3, blind-peer 3.22.0, blind-push-gateway 1.0.0, hyperdht 6.37.0, capy-watch-gateway 0.2.0, Node.js 26.15.0                                                  |
| Blind peer      | Holepunch's blind-peer library, started by `lib/blind-peer.js` with the settings of blind-peer-cli, which takes no bootstrap nodes; its key and storage are the same as with blind-peer-cli                |
| Push gateway    | Holepunch's blind-push-gateway library, started by `lib/push-gateway.js` with the settings of blind-push-gateway-cli, which takes no port; its key and storage are the same as with blind-push-gateway-cli |
| Ports           | UDP 49737 relay, 49738 blind peer, 49804 push gateway, 49742 and 49743 bootstrap node, 49803 the watch gateway's DHT node (outgoing only, open with push on); TCP 127.0.0.1:8443 watch gateway             |
| A wrong setting | The piece exits with code 2 and systemd does not restart it: `journalctl -u capy-kit-<piece>` says which setting, then fix it in `/etc/capy-kit/capy-kit.env` and run `sudo capy-kit install`              |

The pieces run on a Linux server because they need a public address; your company's devices can be on macOS, Windows, Linux, iOS or Android.

## Development

```sh
npm install
npm run lint
npm test               # each piece on a test DHT: keys, files, restart, the relay, a kept room, a forwarded push,
                       # a watch through the watch gateway, a private DHT of two kit bootstrap nodes (and one of
                       # them down, and a watch through the gateway on it), public mode
shellcheck install.sh test/run.sh
test/run.sh            # end to end in Docker: Debian, Ubuntu, Fedora, Docker Compose and a private DHT
```

`test/run.sh` runs `install.sh` in systemd containers and the image with Docker Compose; each piece joins the public HyperDHT, and a harness container reaches the relay and the blind peer with `capy-kit check`, as a Capy device would. Then it adds a bootstrap node, checks that the kit moved to its private DHT with the same keys, and removes it. `test/run.sh private` runs two bootstrap nodes, the relay and the blind peer on a Docker network with no route out, and stops one node.

## Help

For help or a question, write to support@ciranda.dev. For a bug or an idea, open an [issue](https://github.com/ciranda-dev/capy-kit/issues). For a security problem, see [SECURITY.md](SECURITY.md); for a privacy question, write to privacy@ciranda.dev; for Capy Enterprise, a license or a quote, write to hello@ciranda.dev.

## License

[AGPL-3.0-only](LICENSE). Holepunch's services, which it runs, are Apache-2.0. The Capy and Myna names and logos are Ciranda's ([TRADEMARKS.md](TRADEMARKS.md)): a fork must use its own. Contributions are accepted under the [CLA](CLA.md).

---

Built by [Ciranda](https://ciranda.dev) · [LinkedIn](https://www.linkedin.com/company/cirandalabs) · [X](https://x.com/cirandalabs) · [Bluesky](https://bsky.app/profile/cirandalabs.bsky.social) · [YouTube](https://www.youtube.com/@cirandalabs) · [GitHub](https://github.com/ciranda-dev)
