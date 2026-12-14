#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# End-to-end tests in Docker. install.sh runs on Debian 13, Ubuntu 24.04 and Fedora 43 with systemd as on a VPS,
# then the image runs with docker compose. Each piece joins the public HyperDHT, as on a real server, and a
# harness container reaches it with capy-kit check, as a Capy device would; then a bootstrap node is added and
# the kit moves to its private DHT. "private" runs two bootstrap nodes, the relay and the blind peer with Docker
# Compose on a network with no route out. Needs Docker and internet.
#
#   test/run.sh [debian] [ubuntu] [fedora] [compose] [private] [ubuntu-amd64]   (all by default; ubuntu-amd64 runs
#                                                                                 emulated on an arm64 host, so it is slow)

set -euo pipefail
cd "$(dirname "$0")/.."

readonly DEBIAN=debian:13@sha256:3cda3ca472ce45507a5109c6a3907093e24d9ae67d55954c9a07a45665dafba2
readonly UBUNTU=ubuntu:24.04@sha256:168a88cc61bdd95c8f871e3903d4e0a525e340c2b28a70dadd6d1503ecc7c391
readonly FEDORA=fedora:43@sha256:f01112b9a1f1d0504ad962d9adfa401425033f8ab067e0a821904ebdde5b8ca5
readonly NODE_IMAGE=node:26.15.0-trixie-slim@sha256:d1bc497dd8ceb2b022365a924f667bca16d1cfe64079911ede70f426a8346818
readonly P=capy-kit-test
readonly NET=$P
readonly HARNESS=$P-harness
readonly IMAGE=ghcr.io/ciranda-dev/capy-kit:latest
readonly MAX_EXPOSURE=2.0 # systemd-analyze security score of each unit, lower is safer
readonly Z32='^[ybndrfg8ejkmcpqxot1uwisza345h769]{52}$'

work=$(mktemp -d)
failed=0
C=
ARCH=

cleanup() {
	docker rm -f "$HARNESS" "$P-node2" "$P-debian" "$P-ubuntu" "$P-fedora" "$P-ubuntu-amd64" >/dev/null 2>&1 || true
	docker compose -p "$P" --profile push --profile watch down -v --remove-orphans >/dev/null 2>&1 || true
	private_compose --profile private --profile watch --profile device down -v --remove-orphans >/dev/null 2>&1 || true
	docker network rm "$NET" >/dev/null 2>&1 || true
}
trap 'cleanup; rm -rf "$work"' EXIT

step() { printf '\n== %s\n' "$*"; }
ok() { printf 'ok: %s\n' "$*"; }
fail() {
	printf 'FAIL: %s\n' "$*"
	failed=1
}

# check DESCRIPTION COMMAND...: runs the command and records the result.
check() {
	local d=$1
	shift
	if "$@"; then ok "$d"; else fail "$d"; fi
}
matches() { [[ $1 =~ $2 ]]; }
in_c() { docker exec "$C" bash -c "$1"; }

# booted: waits for the container's systemd to finish starting; its bus may not be up at first.
booted() {
	for _ in $(seq 1 60); do
		in_c 'systemctl is-system-running --wait 2>/dev/null | grep -qE "^(running|degraded)$"' && return
		sleep 1
	done
}
key_of() { in_c "cat /var/lib/capy-kit/$1/public-key"; }

# reach SERVICE KEY: capy-kit check from the harness, a machine of its own, over the public DHT.
reach() { docker exec "$HARNESS" node /w/app/bin/capy-kit.js check "$1" "$2"; }
# reach_on NODES SERVICE [KEY]: the same over the DHT of CAPY_KIT_BOOTSTRAP=NODES.
reach_on() { docker exec -e "CAPY_KIT_BOOTSTRAP=$1" "$HARNESS" node /w/app/bin/capy-kit.js check "${@:2}"; }
main_pid() { in_c "systemctl show -p MainPID --value capy-kit-$1"; }
ip_of() { docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$1"; }

# run_logged NAME COMMAND...: runs the command with its output in a log, shown if it fails.
run_logged() {
	local log=$work/$1.log
	shift
	if "$@" >"$log" 2>&1; then return 0; fi
	cat "$log"
	return 1
}

setup() {
	step "harness"
	cleanup
	ARCH=$(docker version -f '{{.Server.Arch}}')
	mkdir -p "$work/src/capy-kit"
	cp -R package.json package-lock.json bin lib "$work/src/capy-kit/"
	COPYFILE_DISABLE=1 tar --no-xattrs -C "$work/src" -czf "$work/capy-kit.tgz" capy-kit
	docker network create "$NET" >/dev/null
	docker run -d --platform "linux/$ARCH" --name "$HARNESS" --network "$NET" -v "$work:/w" "$NODE_IMAGE" sleep infinity >/dev/null
	docker exec "$HARNESS" bash -c 'apt-get update -qq && apt-get install -y -qq --no-install-recommends git >/dev/null'
	docker exec "$HARNESS" bash -c 'cp -R /w/src/capy-kit /w/app && cd /w/app && npm ci --ignore-scripts --omit=dev --no-audit --no-fund --loglevel=error'
	# A Firebase service account of nobody's project: enough for the gateway to start, never to send.
	docker exec "$HARNESS" node -e '
		const { privateKey } = require("crypto").generateKeyPairSync("rsa", { modulusLength: 2048 })
		console.log(JSON.stringify({
			type: "service_account",
			project_id: "capy-kit-test",
			private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
			client_email: "test@capy-kit-test.iam.gserviceaccount.com"
		}))' >"$work/firebase.json"
}

# server NAME BASE EXTRA_PACKAGES ARCH: a systemd container on the test network.
server() {
	C=$P-$1
	use_image "$2" "$4"
	docker build -q --platform "linux/$4" -t "$C" --build-arg "BASE=$2" --build-arg "EXTRA=$3" -f test/systemd.Dockerfile test >/dev/null
	docker run -d --platform "linux/$4" --name "$C" --hostname "$1" --network "$NET" --privileged --cgroupns=host \
		-v /sys/fs/cgroup:/sys/fs/cgroup:rw --tmpfs /run --tmpfs /run/lock "$C" >/dev/null
	booted
	docker cp install.sh "$C:/root/install.sh" >/dev/null
	docker cp "$work/capy-kit.tgz" "$C:/root/capy-kit.tgz" >/dev/null
	docker cp "$work/firebase.json" "$C:/root/firebase.json" >/dev/null
}

# use_image IMAGE ARCH: Docker keeps one platform per digest, so a cached copy for another architecture goes first.
use_image() {
	if [[ $(docker image inspect -f '{{.Architecture}}' "$1" 2>/dev/null) != "$2" ]]; then
		docker image rm -f "$1" >/dev/null 2>&1 || true
		docker pull -q --platform "linux/$2" "$1" >/dev/null
	fi
}

# run_install NAME [ENV...] -- [ARGS...]: install.sh as the README runs it, the script on stdin, from the local tarball.
run_install() {
	local name=$1 env=(-e CAPY_KIT_TARBALL=file:///root/capy-kit.tgz -e CAPY_KIT_SCRIPT_URL=file:///root/install.sh)
	shift
	while [[ $# -gt 0 && $1 != -- ]]; do
		env+=(-e "$1")
		shift
	done
	shift || true
	run_logged "$name" docker exec "${env[@]}" "$C" bash -c "bash -s -- $* </root/install.sh"
}

# test_install NAME BASE EXTRA FIREWALL [ARCH]
test_install() {
	local name=$1 firewall=$4 arch=${5:-$ARCH} relay peer gateway s pid ip ip2 nodes
	step "install.sh on $name ($arch)"
	server "$name" "$2" "$3" "$arch"
	case $firewall in
	ufw) in_c 'ufw --force enable' >/dev/null ;;
	firewalld) in_c 'systemctl enable --now firewalld' >/dev/null ;;
	esac

	if ! run_install "$name-install"; then
		fail "$name: install.sh failed"
		return
	fi
	tail -n 8 "$work/$name-install.log"
	local machine=aarch64
	if [[ $arch == amd64 ]]; then machine=x86_64; fi
	check "$name: the server is $machine" test "$(in_c 'uname -m')" = "$machine"
	relay=$(key_of relay) peer=$(key_of blind-peer)
	check "$name: relay key" matches "$relay" "$Z32"
	check "$name: blind peer key" matches "$peer" "$Z32"
	check "$name: install printed both keys" bash -c "grep -q 'Blind relay *$relay' '$work/$name-install.log' && grep -q 'Blind peer *$peer' '$work/$name-install.log'"
	check "$name: no push gateway unless asked" in_c '! test -e /etc/systemd/system/capy-kit-push-gateway.service'
	check "$name: capy-kit key prints them" in_c "capy-kit key | grep -q $relay"
	check "$name: status says both run" bash -c "docker exec $C capy-kit status | grep -c ': active, key' | grep -qx 2"
	check "$name: status asks for root, which reads the keys" bash -c "docker exec -u nobody $C capy-kit status 2>&1 | grep -q 'run it as root'"
	# shellcheck disable=SC2016 # the $(id) is the setting itself, which must never run
	check "$name: a watch gateway address with shell syntax is refused" \
		bash -c '! docker exec -e "$1" "$2" bash /root/install.sh >/dev/null 2>&1' _ 'CAPY_KIT_WATCH_GATEWAY_URL=https://watch.example.com/$(id)' "$C"
	# shellcheck disable=SC2016
	check "$name: a bootstrap node capy-kit would refuse is refused" \
		bash -c '! docker exec -e "$1" "$2" bash /root/install.sh >/dev/null 2>&1' _ 'CAPY_KIT_BOOTSTRAP=private 1.2:5' "$C"
	check "$name: the relay works through the public DHT" reach relay "$relay"
	check "$name: the blind peer answers" reach blind-peer "$peer"

	for s in relay blind-peer; do
		check "$name: $s keeps its files to itself" \
			in_c "[[ \$(stat -c '%U %a' /var/lib/capy-kit/$s /var/lib/capy-kit/$s/public-key | tr '\n' ' ') == 'capy-kit 700 capy-kit 600 ' ]]"
		in_c "systemd-analyze security capy-kit-$s --no-pager | tail -n 1" || true
		check "$name: $s systemd exposure at most $MAX_EXPOSURE" in_c "systemd-analyze security --threshold=${MAX_EXPOSURE/./} capy-kit-$s >/dev/null 2>&1"
	done
	check "$name: the services run as capy-kit" in_c "[[ \$(ps -eo user=,args= | awk '/libexec\/capy-kit\/node/ {print \$1}' | sort -u) == capy-kit ]]"
	case $firewall in
	ufw) check "$name: ufw rules" in_c "ufw status | grep -q '^49737/udp .*ALLOW' && ufw status | grep -q '^49738/udp .*ALLOW'" ;;
	firewalld) check "$name: firewalld rules" in_c "firewall-cmd --list-ports | grep -qw 49737/udp && firewall-cmd --list-ports | grep -qw 49738/udp" ;;
	esac

	step "$name: the push gateway, and the blind peer forwarding to it"
	check "$name: push-gateway without a credential is refused" bash -c "! docker exec $C bash /root/install.sh push-gateway >/dev/null 2>&1"
	pid=$(main_pid relay)
	if run_install "$name-push" CAPY_KIT_PUSH_CREDENTIAL=/root/firebase.json -- push-gateway; then
		gateway=$(key_of push-gateway)
		check "$name: adding a piece leaves the others running" test "$(main_pid relay)" = "$pid"
		check "$name: push gateway key" matches "$gateway" "$Z32"
		check "$name: the credential is root's, read by capy-kit" in_c "[[ \$(stat -c '%U %G %a' /etc/capy-kit/push/firebase.json) == 'root capy-kit 640' ]]"
		check "$name: the gateway names it by path" in_c "grep -q '\"certPath\": \"/etc/capy-kit/push/firebase.json\"' /var/lib/capy-kit/push-gateway/config.json"
		check "$name: the gateway reads it" in_c "nsenter -t \$(pgrep -o -f '[l]ib/push-gateway.js') -m cat /etc/capy-kit/push/firebase.json >/dev/null"
		check "$name: the relay cannot" in_c "! nsenter -t \$(pgrep -o -f '[b]lind-relay-service') -m cat /etc/capy-kit/push/firebase.json 2>/dev/null"
		case $firewall in
		ufw) check "$name: ufw rule for the push gateway" in_c "ufw status | grep -q '^49804/udp .*ALLOW'" ;;
		firewalld) check "$name: firewalld rule for the push gateway" in_c "firewall-cmd --list-ports | grep -qw 49804/udp" ;;
		esac
		check "$name: the push gateway answers" in_c "capy-kit check push-gateway $gateway"
		check "$name: blind peer forwards to it" run_install "$name-forward" "CAPY_KIT_PUSH_GATEWAY_KEYS=$gateway"
		check "$name: with --push-gateway-key" in_c "tr '\0' ' ' </proc/\$(pgrep -o -f '[l]ib/blind-peer.js')/cmdline | grep -q -- '--push-gateway-key $gateway'"
	else
		fail "$name: install push-gateway"
	fi

	step "$name: a bootstrap node added, the kit on a private DHT with a second node on another server, the node removed"
	docker run -d --platform "linux/$ARCH" --name "$P-node2" --network "$NET" -v "$work:/w" "$NODE_IMAGE" sleep infinity >/dev/null
	ip=$(ip_of "$C") ip2=$(ip_of "$P-node2")
	nodes="private $ip:49742 $ip2:49742"
	docker exec -d -e "CAPY_KIT_PUBLIC_IP=$ip2" -e "CAPY_KIT_BOOTSTRAP=$nodes" "$P-node2" node /w/app/bin/capy-kit.js run bootstrap
	check "$name: bootstrap without CAPY_KIT_BOOTSTRAP is refused" bash -c "! docker exec $C bash /root/install.sh bootstrap >/dev/null 2>&1"
	if run_install "$name-bootstrap" "CAPY_KIT_PUBLIC_IP=$ip" "CAPY_KIT_BOOTSTRAP=$nodes" -- bootstrap; then
		check "$name: the bootstrap node runs" in_c 'systemctl is-active --quiet capy-kit-bootstrap'
		check "$name: the other pieces keep their keys" test "$(key_of relay) $(key_of blind-peer) $(key_of push-gateway)" = "$relay $peer $gateway"
		check "$name: the relay moved to the private DHT" in_c "tr '\0' ' ' </proc/\$(pgrep -o -f '[b]lind-relay-service')/cmdline | grep -q -- '--bootstrap'"
		check "$name: capy-kit key prints the line for Capy" in_c "capy-kit key | grep -qx 'Bootstrap nodes *$nodes'"
		check "$name: both bootstrap nodes answer" reach_on "$nodes" bootstrap
		check "$name: the relay works through the private DHT" reach_on "$nodes" relay "$relay"
		check "$name: the blind peer answers on the private DHT" reach_on "$nodes" blind-peer "$peer"
		case $firewall in
		ufw) check "$name: ufw rules for the bootstrap node" in_c "ufw status | grep -q '^49742/udp .*ALLOW' && ufw status | grep -q '^49743/udp .*ALLOW'" ;;
		firewalld) check "$name: firewalld rules for the bootstrap node" in_c "firewall-cmd --list-ports | grep -qw 49742/udp && firewall-cmd --list-ports | grep -qw 49743/udp" ;;
		esac
		pid=$(main_pid relay)
		check "$name: uninstall bootstrap" in_c 'capy-kit uninstall bootstrap >/dev/null'
		check "$name: only the bootstrap node is gone" in_c '! test -e /etc/systemd/system/capy-kit-bootstrap.service && systemctl is-active --quiet capy-kit-relay capy-kit-blind-peer capy-kit-push-gateway'
		check "$name: and the others ran on" test "$(main_pid relay)" = "$pid"
		case $firewall in
		ufw) check "$name: its ufw rules removed" in_c "! ufw status | grep -q '^4974[23]/udp'" ;;
		firewalld) check "$name: its firewalld rules removed" in_c "! firewall-cmd --list-ports | grep -qw 49742/udp" ;;
		esac
		check "$name: CAPY_KIT_BOOTSTRAP takes commas, as capy-kit does" run_install "$name-commas" "CAPY_KIT_BOOTSTRAP=public $ip:49742,$ip2:49742"
		check "$name: back to the public DHT" run_install "$name-public" "CAPY_KIT_BOOTSTRAP="
	else
		fail "$name: install bootstrap"
	fi
	docker rm -f "$P-node2" >/dev/null

	step "$name: the watch gateway added and removed"
	check "$name: watch-gateway without its address is refused" bash -c "! docker exec $C bash /root/install.sh watch-gateway >/dev/null 2>&1"
	pid=$(main_pid relay)
	if run_install "$name-watch" CAPY_KIT_WATCH_GATEWAY_URL=https://watch.example.com -- watch-gateway; then
		check "$name: the watch gateway runs" in_c 'systemctl is-active --quiet capy-kit-watch-gateway'
		check "$name: adding it leaves the others running" test "$(main_pid relay)" = "$pid"
		check "$name: another machine cannot reach it, only the proxy on the server" docker exec "$HARNESS" node -e "fetch('http://$(ip_of "$C"):8443/v1/relay').then(() => process.exit(1), () => process.exit(0))"
		check "$name: capy-kit key prints the line for Capy" in_c "capy-kit key | grep -qx 'Watch gateway *https://watch.example.com/v1/relay'"
		check "$name: a watch reaches the DHT through it" in_c 'capy-kit check watch-gateway http://127.0.0.1:8443'
		check "$name: watch gateway systemd exposure at most $MAX_EXPOSURE" in_c "systemd-analyze security --threshold=${MAX_EXPOSURE/./} capy-kit-watch-gateway >/dev/null 2>&1"
		check "$name: uninstall watch-gateway" in_c 'capy-kit uninstall watch-gateway >/dev/null'
		check "$name: only the watch gateway is gone" in_c '! test -e /etc/systemd/system/capy-kit-watch-gateway.service && systemctl is-active --quiet capy-kit-relay capy-kit-blind-peer capy-kit-push-gateway'
		check "$name: and the others ran on" test "$(main_pid relay)" = "$pid"
	else
		fail "$name: install watch-gateway"
	fi

	step "$name: a new version restarts the pieces already running, also when the install names another"
	in_c "sed -i 's/^  \"version\": \".*\",\$/  \"version\": \"0.0.0\",/' /usr/local/libexec/capy-kit/app/package.json"
	pid=$(main_pid relay)
	check "$name: install blind-peer over an older version" run_install "$name-upgrade" -- blind-peer
	check "$name: the relay restarted on the new version" test "$(main_pid relay)" != "$pid"

	step "$name: again, after a reboot, update"
	check "$name: second install" run_install "$name-again"
	docker restart "$C" >/dev/null
	booted
	wait_for "$name: all three run after the reboot" bash -c "docker exec $C capy-kit status | grep -c ': active, key' | grep -qx 3"
	check "$name: update" run_logged "$name-update" docker exec -e CAPY_KIT_SCRIPT_URL=file:///root/install.sh -e CAPY_KIT_TARBALL=file:///root/capy-kit.tgz "$C" capy-kit update
	check "$name: same keys after install, reboot and update" test "$(key_of relay) $(key_of blind-peer)" = "$relay $peer"
	check "$name: the relay works after reboot and update" reach relay "$relay"
	check "$name: stop is clean" bash -c "docker exec $C systemctl stop capy-kit-relay && ! docker exec $C systemctl is-failed --quiet capy-kit-relay"

	step "$name: uninstall"
	check "$name: uninstall" in_c 'capy-kit uninstall >/dev/null'
	check "$name: uninstall kept only the keys and settings" \
		in_c '! test -e /usr/local/bin/capy-kit && ! test -e /etc/systemd/system/capy-kit-relay.service && ! test -e /usr/local/libexec/capy-kit && test -s /var/lib/capy-kit/relay/public-key'
	case $firewall in
	ufw) check "$name: ufw rules removed" in_c "! ufw status | grep -q '^4973[78]/udp'" ;;
	firewalld) check "$name: firewalld rules removed" in_c "! firewall-cmd --list-ports | grep -qw 49737/udp" ;;
	esac
	check "$name: install after uninstall" run_install "$name-reinstall"
	check "$name: same keys after uninstall and install" test "$(key_of relay) $(key_of blind-peer)" = "$relay $peer"
	check "$name: uninstall --purge" in_c 'capy-kit uninstall --purge >/dev/null'
	check "$name: --purge removed everything" in_c '! test -e /var/lib/capy-kit && ! test -e /etc/capy-kit && ! id capy-kit 2>/dev/null'
	docker rm -f "$C" >/dev/null
}

# Under QEMU's user-mode emulation systemd cannot set up the services' user namespace (PrivateUsers=yes),
# so on amd64 this checks everything up to their start: Node.js for x86_64, the locked dependencies and
# Holepunch's prebuilt x86_64 addons.
test_emulated_amd64() {
	local mod
	step "install.sh on ubuntu (amd64, emulated)"
	server ubuntu-amd64 "$UBUNTU" procps amd64
	run_install ubuntu-amd64-install || true
	check "ubuntu-amd64: the server is x86_64" test "$(in_c 'uname -m')" = x86_64
	check "ubuntu-amd64: Node.js and capy-kit installed" grep -q 'Installed capy-kit .* on Node.js' "$work/ubuntu-amd64-install.log"
	for mod in sodium-native udx-native rocksdb-native; do
		check "ubuntu-amd64: $mod loads" in_c "cd /usr/local/libexec/capy-kit/app && ../node -e 'require(\"$mod\")'"
	done
	check "ubuntu-amd64: the units are written" in_c 'test -s /etc/systemd/system/capy-kit-relay.service'
	docker rm -f "$C" >/dev/null
}

compose() { docker compose -p "$P" -f docker-compose.yml -f test/compose.ports.yml "$@"; }
private_compose() { docker compose -p "$P-private" -f docker-compose.yml -f test/compose.private.yml "$@"; }
on_device() { private_compose run --rm -T device "$@"; }
private_key() { private_compose logs "$1" 2>/dev/null | sed -n 's/.* key: \([a-z0-9]\{52\}\)$/\1/p' | tail -n 1; }
has_private_key() { [[ -n $(private_key "$1") ]]; }
private_watch_started() { private_compose logs watch-gateway 2>/dev/null | grep -q 'Watch gateway: '; }
nodes_reached() { on_device check bootstrap | grep -c ': reached'; }
# no_public_dht: a bootstrap node of the public HyperDHT (node1.hyperdht.org) is out of reach.
no_public_dht() { ! on_device check bootstrap 88.99.3.86:49737 >/dev/null; }
compose_key() { compose logs "$1" 2>/dev/null | sed -n 's/.* key: \([a-z0-9]\{52\}\)$/\1/p' | tail -n 1; }
has_key() { [[ -n $(compose_key "$1") ]]; }
watch_started() { compose logs watch-gateway 2>/dev/null | grep -q 'Watch gateway: https://watch.example.com/v1/relay'; }
peer_args() { compose exec -T blind-peer sh -c 'cat /proc/[0-9]*/cmdline 2>/dev/null' | tr '\0' ' '; }

# wait_for DESCRIPTION COMMAND...: retries the command for 60 seconds.
wait_for() {
	local d=$1
	shift
	for _ in $(seq 1 60); do
		if "$@" >/dev/null 2>&1; then
			ok "$d"
			return
		fi
		sleep 1
	done
	fail "$d"
}

test_compose() {
	local relay peer gateway t0 other=amd64
	step "docker compose"
	compose build -q
	docker image inspect -f 'image: user {{.Config.User}}, {{.Size}} bytes, {{.Architecture}}' "$IMAGE"
	check "non-root image" matches "$(docker image inspect -f '{{.Config.User}}' "$IMAGE")" '^node$'

	# As in the README: no .env and no credential file
	compose up -d
	wait_for "compose: the relay printed its key" has_key relay
	wait_for "compose: the blind peer printed its key" has_key blind-peer
	check "compose: no push gateway unless asked" test -z "$(compose ps -q push-gateway)"
	relay=$(compose_key relay) peer=$(compose_key blind-peer)
	check "compose: the relay works through the public DHT" reach relay "$relay"
	check "compose: the blind peer answers" reach blind-peer "$peer"

	chmod 0644 "$work/firebase.json"
	CAPY_KIT_PUSH_CREDENTIAL_FILE=$work/firebase.json compose --profile push up -d
	wait_for "compose: the push gateway printed its key" has_key push-gateway
	gateway=$(compose_key push-gateway)
	check "compose: the push gateway answers" compose exec -T push-gateway node /app/bin/capy-kit.js check push-gateway "$gateway"

	t0=$SECONDS
	compose stop -t 30 relay >/dev/null 2>&1
	check "compose: stop is quick (the signal reaches the service)" test $((SECONDS - t0)) -lt 10
	check "compose: and clean" grep -q 'Shut down blind relay' <(compose logs relay)

	CAPY_KIT_PUSH_GATEWAY_KEYS=$gateway CAPY_KIT_PUSH_CREDENTIAL_FILE=$work/firebase.json compose up -d --force-recreate
	wait_for "compose: the relay is back" has_key relay
	wait_for "compose: the blind peer is back" has_key blind-peer
	check "compose: same keys after the containers were recreated" test "$(compose_key relay) $(compose_key blind-peer)" = "$relay $peer"
	check "compose: the blind peer forwards to the gateway" grep -q -- "--push-gateway-key $gateway" <(peer_args)
	CAPY_KIT_WATCH_GATEWAY_URL=https://watch.example.com compose --profile watch up -d watch-gateway
	wait_for "compose: the watch gateway started" watch_started
	check "compose: a watch reaches the DHT through it" compose exec -T watch-gateway node /app/bin/capy-kit.js check watch-gateway http://127.0.0.1:8443
	compose --profile push --profile watch down -v >/dev/null 2>&1

	step "image for the other architecture"
	if [[ $ARCH == amd64 ]]; then other=arm64; fi
	check "linux/$other image builds" docker build -q --platform "linux/$other" -t "$P-image-$other" .
	check "linux/$other image is $other" test "$(docker image inspect -f '{{.Architecture}}' "$P-image-$other")" = "$other"
	docker rmi "$P-image-$other" >/dev/null 2>&1 || true
}

test_private() {
	local relay peer
	step "a private DHT with Docker Compose: two bootstrap nodes, the relay and the blind peer, no route out"
	private_compose build -q
	private_compose --profile private up -d
	wait_for "private: the relay printed its key" has_private_key relay
	wait_for "private: the blind peer printed its key" has_private_key blind-peer
	relay=$(private_key relay) peer=$(private_key blind-peer)
	check "private: both bootstrap nodes answer" test "$(nodes_reached)" = 2
	check "private: no route to the public DHT" no_public_dht
	check "private: the relay works" on_device check relay "$relay"
	check "private: the blind peer answers" on_device check blind-peer "$peer"
	private_compose --profile watch up -d watch-gateway
	wait_for "private: the watch gateway started" private_watch_started
	check "private: a watch reaches the private DHT through the watch gateway" on_device check watch-gateway http://10.97.0.23:8443
	private_compose stop bootstrap >/dev/null 2>&1
	check "private: one bootstrap node down, the other answers" test "$(nodes_reached)" = 1
	check "private: the relay works with one node down" on_device check relay "$relay"
	check "private: the blind peer answers with one node down" on_device check blind-peer "$peer"
	private_compose --profile private --profile watch --profile device down -v >/dev/null 2>&1
}

targets=("$@")
((${#targets[@]})) || targets=(debian ubuntu fedora compose private ubuntu-amd64)
setup
for t in "${targets[@]}"; do
	case $t in
	debian) test_install debian "$DEBIAN" procps none ;;
	ubuntu) test_install ubuntu "$UBUNTU" "ufw procps" ufw ;;
	fedora) test_install fedora "$FEDORA" "firewalld procps-ng util-linux" firewalld ;;
	ubuntu-amd64)
		if use_image "$UBUNTU" amd64 && docker run --rm --platform linux/amd64 "$UBUNTU" true >/dev/null 2>&1; then
			test_emulated_amd64
		else
			printf '\nskip: ubuntu-amd64 needs amd64 emulation in Docker (Rosetta or QEMU), which this host lacks\n'
		fi
		;;
	compose) test_compose ;;
	private) test_private ;;
	*) fail "unknown target $t" ;;
	esac
done
step "result"
if ((failed)); then
	echo "FAILED"
	exit 1
fi
echo "all passed"
