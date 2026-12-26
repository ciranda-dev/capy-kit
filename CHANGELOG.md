# Changelog

## Unreleased

- `install.sh` reads its own path once, when it starts, and installs that file, or else the one it downloads, as the `capy-kit` tool.
- `install.sh` finds ufw on when the shell is in another language, and `capy-kit uninstall` removes its ufw rules also while ufw is off.
- `install.sh` and `capy-kit uninstall` no longer reload firewalld, which dropped the ports others had opened without `--permanent`.
- `install.sh` says that a processor is not supported before it installs any package, and works in a root shell without `/usr/sbin` in its `PATH` or with a strict umask.

## 0.1.5

- `capy-kit key` and `capy-kit check` no longer stop on a setting only `capy-kit run` uses, such as a VoIP topic passed to `install.sh` without the APNs ids in the shell: `install.sh` finished the install, then stopped before it printed the keys.

## 0.1.4

- Rings for the phone app: with push on, `CAPY_KIT_WATCH_APNS_VOIP_TOPIC` (the phone app's bundle id and `.voip`) has the watch gateway serve `/v1/push/voip`, where an iPhone registers its PushKit token, and send each call start in its rooms as an APNs VoIP push with the same key, so a call rings with the app closed. Changing it restarts the watch gateway alone; turning push off turns rings off. Pass `/v1/push/voip` in the reverse proxy as `/v1/push/register` is.
- capy-watch-gateway 0.2.0: those rings, a topic rung at most once per 10 s, and a failed push printed by its reason, never a token.

## 0.1.3

- blind-relay 1.6.3, with blind-relay-service 2.4.0: a pair request answered twice is ignored once paired, and a link's firewall no longer connects its stream again once connected, two relay fixes Capy's call reliability work found.
- capy-watch-gateway 0.1.2, on @ciranda/dht-relay 0.5.2 and @ciranda/dht-relay-http 0.2.1: a stray noise reply from a client no longer ends the watch gateway, and its relay counts its 8 sessions per client as its rate limits do, an IPv6 one by its /64, and behind the reverse proxy a client's address is the last `X-Forwarded-For` entry however long the header is, with or without a port. `capy-kit check watch-gateway` uses the same relay client.
- The Holepunch packages under them at the newest their ranges allow (hypercore 11.43.2, sodium-native 5.3.0, rocksdb-native 3.21.2).

## 0.1.2

- Push for the watches: the watch gateway turns push on with the watch app's own APNs key (`CAPY_KIT_WATCH_APNS_KEY_ID`, `CAPY_KIT_WATCH_APNS_TEAM_ID`, `CAPY_KIT_WATCH_APNS_TOPIC` and the key file, `CAPY_KIT_WATCH_APNS_KEY` or `--apns-key`), through APNs production. `install.sh` keeps the key in `/etc/capy-kit/watch-push/apns.p8`, which no other piece can read, opens UDP 49803 for blind peers to reach its push receiver, and `capy-kit key` prints its push key (`Watch push`). A half setup or a file that is no P-256 key exits 2. Changing these settings restarts the watch gateway alone.
- capy-watch-gateway 0.1.1: its rate limits and push cap measure time with a monotonic clock.
- The push gateway loads capy-enterprise's licence check when it is installed beside the kit.

## 0.1.1

- `install.sh` checks the capy-kit download against the SHA-256 it pins, as it does Node.js.
- Every dependency comes from the npm registry, checked against its recorded hash: `install.sh` and the image no longer install git.
- blind-peer 3.22.0.
- `capy-kit uninstall push-gateway --purge` also deletes the push gateway's Firebase credential.
- `capy-kit check` dials once its DHT node knows its own address, so a fresh check no longer stalls on a half-open stream, and times each try on its own with a monotonic clock.

## 0.1.0

- `capy-kit run relay | blind-peer | push-gateway`: runs Holepunch's blind-relay-service 2.3.0, blind-peer 3.21.0 (with blind-peer-cli's settings) or blind-push-gateway 1.0.0 (with blind-push-gateway-cli's settings and keys, on a fixed UDP port 49804), in a folder only its user reads, and prints the key to add in Capy, Admin > Network. `capy-kit key` prints the keys again; `capy-kit check` reaches a piece as a Capy device does.
- `install.sh`: installs Node.js 26.15.0 and capy-kit on Debian, Ubuntu or Fedora with systemd, x86_64 or ARM64, as one hardened service per piece with its own user, opens UDP 49737, 49738 and, for the push gateway, 49804 in ufw or firewalld, and prints the keys. The Firebase credential of the push gateway sits in a folder the other services cannot see. Installs the `capy-kit` tool: `status`, `key`, `check`, `update`, `uninstall`.
- Docker image (linux/amd64, linux/arm64, non-root) and `docker-compose.yml`, with each key in its own volume and the push gateway behind the `push` profile.
- `capy-kit run bootstrap`: a bootstrap node of the company's own DHT, Holepunch's way (hyperdht 6.37.0). `CAPY_KIT_BOOTSTRAP` ("private" or "public", then IPv4:port each) is one setting in `/etc/capy-kit` and the Compose `.env`: in private mode the relay, the blind peer and the push gateway join that DHT. The blind peer runs Holepunch's blind-peer library from capy-kit's own entry, which takes the DHT's bootstrap nodes (blind-peer-cli does not). `capy-kit key` prints the line to paste in Capy, `capy-kit check bootstrap` pings each node. In `install.sh` with `-- bootstrap` (UDP 49742 and 49743) and in the Compose profile `private`.
- `capy-kit run watch-gateway`: capy-watch-gateway 0.1.0 for Apple Watches, which get no UDP: the HyperDHT relayed over HTTP, without custody, on `127.0.0.1:8443` behind the company's HTTPS reverse proxy, on the same DHT as the rest of the kit (`CAPY_KIT_BOOTSTRAP`), with push off. Installed from its own package, `@ciranda/capy-watch-gateway`, at a pinned version, never copied. `CAPY_KIT_WATCH_GATEWAY_URL` is its https address: `capy-kit key` prints what a watch takes, `capy-kit check watch-gateway` reaches a test server on the DHT through it as a watch does. In `install.sh` with `-- watch-gateway` and in the Compose profile `watch`.
- `install.sh` with a piece's name adds it and leaves the others running with their keys, unless it installs a new version, which restarts them all; `capy-kit uninstall <piece>` removes one. `capy-kit status` needs sudo, as `key` does: only root reads the keys.
- Fixed UDP ports, so a piece never takes another one's port at boot: the push gateway on 49804, the watch gateway's DHT node on 49803 (outgoing only).
- A wrong setting (`CAPY_KIT_BOOTSTRAP`, a missing credential or address, an empty number) exits with code 2, which systemd does not restart. `install.sh` checks `CAPY_KIT_BOOTSTRAP` as capy-kit does (spaces or commas between nodes) and refuses `$`, backticks and `\` in `CAPY_KIT_WATCH_GATEWAY_URL`.
- Ctrl-C in a terminal stops a piece once, cleanly. A watch gateway served under a path keeps its path.
- Tests: each piece on a test DHT (`npm test`), a private DHT of two kit bootstrap nodes with the relay and the blind peer on it, one node down, and public mode; end to end in Docker on Debian 13, Ubuntu 24.04 and Fedora 43, with Docker Compose, and a private DHT with no route out (`test/run.sh`).
