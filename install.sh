#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only

set -euo pipefail
umask 022
PATH=$PATH:/usr/local/sbin:/usr/sbin:/sbin # root's shell may lack them

readonly SELF=${BASH_SOURCE[0]:-} # empty when the script is piped to bash
readonly CAPY_KIT_VERSION=0.1.5
readonly CAPY_KIT_SHA256=${CAPY_KIT_TARBALL_SHA256:-d79bf0629df1ce2d6b59a54f98faa4f52e57dc6046f434e305c89ea1304224b2}
readonly NODE_VERSION=26.15.0
readonly NODE_SHA256_x64=a531f5c08156828506cb0db029ef0ed4c4411482a2961763bcb1408ff2dbc0c0
readonly NODE_SHA256_arm64=7fee839b2ac4e5f1ed4cf56c2e484b317e9ca8e06b7829fa10ba465a98251e67
readonly SCRIPT_URL=${CAPY_KIT_SCRIPT_URL:-https://raw.githubusercontent.com/ciranda-dev/capy-kit/main/install.sh}
readonly TARBALL_URL=${CAPY_KIT_TARBALL:-https://github.com/ciranda-dev/capy-kit/archive/refs/tags/v$CAPY_KIT_VERSION.tar.gz}

readonly NAME=capy-kit
readonly LIBEXEC=/usr/local/libexec/capy-kit
readonly NODE=$LIBEXEC/node
readonly APP=$LIBEXEC/app
readonly TOOL=/usr/local/bin/capy-kit
readonly CONF=/etc/capy-kit
readonly ENV_FILE=$CONF/capy-kit.env
readonly PUSH_DIR=$CONF/push
readonly CREDENTIAL=$PUSH_DIR/firebase.json
readonly WATCH_PUSH_DIR=$CONF/watch-push
readonly APNS_KEY=$WATCH_PUSH_DIR/apns.p8
readonly STATE=/var/lib/capy-kit
readonly SERVICES=(bootstrap relay blind-peer push-gateway watch-gateway)

say() { printf '%s\n' "$*"; }
die() { printf 'capy-kit: %s\n' "$*" >&2; exit 1; }

usage() {
	cat <<'EOF'
capy-kit: your company's own Capy network pieces, with Holepunch's services

  capy-kit install [SERVICE...]   install or repair; SERVICE is relay, blind-peer, push-gateway, bootstrap
                                  or watch-gateway
  capy-kit status                 is each piece running, and its key
  capy-kit key [SERVICE]          print the keys and the bootstrap nodes to add in Capy, Admin > Network
  capy-kit check SERVICE [KEY]    reach a piece from here, as a Capy device does
  capy-kit update                 install the latest version of this script and capy-kit
  capy-kit uninstall [SERVICE] [--purge]
                                  remove one piece, or all of capy-kit; --purge also deletes the keys and
                                  what the blind peer keeps
EOF
}

need_root() { [[ $EUID -eq 0 ]] || die "run it as root, for example with sudo"; }

unit_of() { say "/etc/systemd/system/capy-kit-$1.service"; }

is_piece() { [[ " ${SERVICES[*]} " == *" $1 "* ]]; }

installed_services() {
	local s
	for s in "${SERVICES[@]}"; do
		[[ -f $(unit_of "$s") ]] && say "$s"
	done
	return 0
}

ports_of() {
	case $1 in
	relay) say 49737 ;;
	blind-peer) say 49738 ;;
	push-gateway) say 49804 ;;
	bootstrap) say 49742 49743 ;;
	# with push on, blind peers reach its push receiver on its DHT node
	watch-gateway) if [[ -n $(saved CAPY_KIT_WATCH_APNS_KEY_ID) ]]; then say 49803; fi ;;
	esac
}

saved() {
	if [[ -f $ENV_FILE ]]; then
		# shellcheck source=/dev/null
		(set +u && . "$ENV_FILE" && printf '%s' "${!1:-}")
	fi
}

install_packages() {
	local apt=() dnf=()
	need() { command -v "$1" >/dev/null || { apt+=("$2") && dnf+=("$3"); }; }
	need curl curl curl
	need tar tar tar
	need gzip gzip gzip
	need useradd passwd shadow-utils
	# Node.js's own Linux builds load libatomic, which minimal images lack.
	ldconfig -p 2>/dev/null | grep -q 'libatomic\.so\.1 ' || { apt+=(libatomic1) && dnf+=(libatomic); }
	[[ -f /etc/ssl/certs/ca-certificates.crt || -f /etc/pki/tls/certs/ca-bundle.crt ]] || { apt+=(ca-certificates) && dnf+=(ca-certificates); }
	((${#apt[@]})) || return 0
	if command -v apt-get >/dev/null; then
		say "Installing ${apt[*]}"
		DEBIAN_FRONTEND=noninteractive apt-get update -qq
		DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends "${apt[@]}" >/dev/null
	elif command -v dnf >/dev/null; then
		say "Installing ${dnf[*]}"
		dnf install -y -q "${dnf[@]}"
	else
		die "install ${apt[*]} first: this script knows apt-get (Debian, Ubuntu) and dnf (Fedora)"
	fi
}

node_arch() {
	case $(uname -m) in
	x86_64 | amd64) say x64 ;;
	aarch64 | arm64) say arm64 ;;
	*) die "this server is $(uname -m); capy-kit runs on x86_64 and aarch64 (ARM64)" ;;
	esac
}

app_version() { [[ -f $APP/package.json ]] && sed -n 's/^  "version": "\(.*\)",$/\1/p' "$APP/package.json"; }

install_app() {
	if [[ -x $NODE && $("$NODE" --version) == "v$NODE_VERSION" && $(app_version) == "$CAPY_KIT_VERSION" ]]; then
		say "capy-kit $CAPY_KIT_VERSION is installed"
		return
	fi
	local arch sum tmp dist
	arch=$(node_arch)
	case $arch in
	x64) sum=$NODE_SHA256_x64 ;;
	arm64) sum=$NODE_SHA256_arm64 ;;
	esac
	tmp=$(mktemp -d /var/tmp/capy-kit.XXXXXX)
	# shellcheck disable=SC2064 # expand tmp now: it is local
	trap "rm -rf '$tmp'" EXIT
	dist=node-v$NODE_VERSION-linux-$arch
	say "Downloading Node.js $NODE_VERSION and capy-kit $CAPY_KIT_VERSION"
	curl -fsSL --retry 3 -o "$tmp/node.tar.gz" "https://nodejs.org/dist/v$NODE_VERSION/$dist.tar.gz" ||
		die "could not download Node.js from nodejs.org; check this server's internet connection and run the command again"
	printf '%s  %s\n' "$sum" "$tmp/node.tar.gz" | sha256sum -c --quiet - || die "the Node.js download does not match its checksum"
	tar -C "$tmp" -xzf "$tmp/node.tar.gz"
	mkdir "$tmp/app"
	curl -fsSL --retry 3 -o "$tmp/capy-kit.tar.gz" "$TARBALL_URL" ||
		die "could not download capy-kit from $TARBALL_URL; run the command again"
	printf '%s  %s\n' "$CAPY_KIT_SHA256" "$tmp/capy-kit.tar.gz" | sha256sum -c --quiet - || die "the capy-kit download does not match its checksum"
	tar -C "$tmp/app" -xzf "$tmp/capy-kit.tar.gz" --strip-components=1
	# No install scripts: Holepunch's native modules come prebuilt for Linux in their packages.
	(cd "$tmp/app" && PATH=$tmp/$dist/bin:$PATH npm_config_cache=$tmp/npm-cache \
		npm ci --omit=dev --ignore-scripts --no-audit --no-fund --loglevel=error) ||
		die "could not install capy-kit's dependencies (error above): the server needs to reach registry.npmjs.org"
	install -d -m 0755 "$LIBEXEC"
	install -m 0755 "$tmp/$dist/bin/node" "$NODE.new"
	mv "$NODE.new" "$NODE"
	rm -rf "$APP.new"
	cp -R "$tmp/app" "$APP.new"
	chmod -R u=rwX,go=rX "$APP.new"
	rm -rf "$APP"
	mv "$APP.new" "$APP"
	if command -v restorecon >/dev/null; then restorecon -R "$LIBEXEC"; fi
	rm -rf "$tmp"
	trap - EXIT
	"$NODE" "$APP/bin/capy-kit.js" --help >/dev/null || die "capy-kit was installed but does not run from $LIBEXEC"
	say "Installed capy-kit $(app_version) on Node.js $NODE_VERSION"
	upgraded=1
}

install_tool() {
	if [[ -f $SELF && $(readlink -f "$SELF") == "$(readlink -f "$TOOL" 2>/dev/null)" ]]; then
		return
	fi
	if [[ -f $SELF ]]; then
		install -m 0755 "$SELF" "$TOOL.new"
	else
		curl -fsSL --retry 3 -o "$TOOL.new" "$SCRIPT_URL" ||
			die "could not download the capy-kit tool from $SCRIPT_URL; run the command again"
		chmod 0755 "$TOOL.new"
	fi
	mv "$TOOL.new" "$TOOL"
}

ensure_user() {
	id -u "$NAME" >/dev/null 2>&1 && return
	useradd --system --no-create-home --home-dir "$STATE" --shell /usr/sbin/nologin "$NAME"
}

write_env() {
	local storage keys own nodes ip url apns_id team topic voip
	storage=${CAPY_KIT_MAX_STORAGE:-$(saved CAPY_KIT_MAX_STORAGE)}
	storage=${storage:-20000}
	[[ $storage =~ ^[0-9]+$ ]] || die "CAPY_KIT_MAX_STORAGE must be a number of MB, not $storage"
	keys=${CAPY_KIT_PUSH_GATEWAY_KEYS-$(saved CAPY_KIT_PUSH_GATEWAY_KEYS)}
	[[ $keys =~ ^[0-9a-zA-Z,\ ]*$ ]] || die "CAPY_KIT_PUSH_GATEWAY_KEYS must be keys separated by spaces or commas"
	own=${CAPY_KIT_PUSH_OWN_BLIND_PEERS-$(saved CAPY_KIT_PUSH_OWN_BLIND_PEERS)}
	[[ $own =~ ^[0-9a-zA-Z,\ ]*$ ]] || die "CAPY_KIT_PUSH_OWN_BLIND_PEERS must be keys separated by spaces or commas"
	nodes=${CAPY_KIT_BOOTSTRAP-$(saved CAPY_KIT_BOOTSTRAP)}
	[[ -z $nodes || $nodes =~ ^(private|public)([[:blank:],]+[0-9]{1,3}(\.[0-9]{1,3}){3}:[0-9]{1,5})+[[:blank:],]*$ ]] ||
		die "CAPY_KIT_BOOTSTRAP is \"private\" or \"public\", then each bootstrap node as IPv4:port, not $nodes"
	ip=${CAPY_KIT_PUBLIC_IP-$(saved CAPY_KIT_PUBLIC_IP)}
	[[ $ip =~ ^[0-9.]*$ ]] || die "CAPY_KIT_PUBLIC_IP is this server's public IPv4 address, not $ip"
	url=${CAPY_KIT_WATCH_GATEWAY_URL-$(saved CAPY_KIT_WATCH_GATEWAY_URL)}
	[[ -z $url || $url =~ ^https://[^[:space:]\"\$\`\\]+$ ]] || die "CAPY_KIT_WATCH_GATEWAY_URL is the watch gateway's https address, not $url"
	apns_id=${CAPY_KIT_WATCH_APNS_KEY_ID-$(saved CAPY_KIT_WATCH_APNS_KEY_ID)}
	team=${CAPY_KIT_WATCH_APNS_TEAM_ID-$(saved CAPY_KIT_WATCH_APNS_TEAM_ID)}
	topic=${CAPY_KIT_WATCH_APNS_TOPIC-$(saved CAPY_KIT_WATCH_APNS_TOPIC)}
	voip=${CAPY_KIT_WATCH_APNS_VOIP_TOPIC-$(saved CAPY_KIT_WATCH_APNS_VOIP_TOPIC)}
	[[ $apns_id =~ ^([A-Z0-9]{10})?$ && $team =~ ^([A-Z0-9]{10})?$ ]] ||
		die "CAPY_KIT_WATCH_APNS_KEY_ID and CAPY_KIT_WATCH_APNS_TEAM_ID are the 10-character ids Apple shows for the APNs key and the team"
	[[ $topic =~ ^[A-Za-z0-9.-]{0,155}$ ]] || die "CAPY_KIT_WATCH_APNS_TOPIC is the watch app's bundle id, not $topic"
	[[ -z $apns_id || (-n $team && -n $topic) ]] ||
		die "push for the watches needs CAPY_KIT_WATCH_APNS_TEAM_ID and CAPY_KIT_WATCH_APNS_TOPIC (the watch app's bundle id) with its Key ID"
	# rings go with push: turning push off turns them off too
	if [[ -z $apns_id ]]; then
		[[ -z ${CAPY_KIT_WATCH_APNS_VOIP_TOPIC:-} ]] || die "CAPY_KIT_WATCH_APNS_VOIP_TOPIC needs push on: the APNs key and its CAPY_KIT_WATCH_APNS_ settings"
		voip=
	fi
	[[ $voip =~ ^([A-Za-z0-9.-]{1,150}\.voip)?$ ]] || die "CAPY_KIT_WATCH_APNS_VOIP_TOPIC is the phone app's bundle id and .voip, not $voip"
	install -d -m 0755 "$CONF"
	cat >"$ENV_FILE.new" <<EOF
# Settings of capy-kit's services. Change them, then run: sudo capy-kit install
# Most the blind peer keeps, in MB.
CAPY_KIT_MAX_STORAGE=$storage
# The push gateway(s) the blind peer forwards pushes to, z32 or hex, separated by spaces.
CAPY_KIT_PUSH_GATEWAY_KEYS="$keys"
# With capy-enterprise's licence check: the push gateway's own blind peers, which forward with no licence.
CAPY_KIT_PUSH_OWN_BLIND_PEERS="$own"
# The company's bootstrap nodes: "private" or "public", then IPv4:port each; empty for the public DHT alone.
CAPY_KIT_BOOTSTRAP="$nodes"
# This server's public IPv4 address, for its bootstrap node in private mode.
CAPY_KIT_PUBLIC_IP="$ip"
# The https address your reverse proxy serves the watch gateway at.
CAPY_KIT_WATCH_GATEWAY_URL="$url"
# Push for the watches, only with the watch app's own APNs key: its Key ID, the Team ID and the app's bundle id.
CAPY_KIT_WATCH_APNS_KEY_ID="$apns_id"
CAPY_KIT_WATCH_APNS_TEAM_ID="$team"
CAPY_KIT_WATCH_APNS_TOPIC="$topic"
# Rings for the phone app through PushKit, with the same key: its bundle id and .voip; empty for none.
CAPY_KIT_WATCH_APNS_VOIP_TOPIC="$voip"
EOF
	chmod 0644 "$ENV_FILE.new"
	mv "$ENV_FILE.new" "$ENV_FILE"
}

write_unit() {
	local service=$1 title args hide="InaccessiblePaths=$PUSH_DIR $WATCH_PUSH_DIR" more=''
	case $service in
	relay) title='Blind relay (blind-relay-service)' args='--port 49737' ;;
	blind-peer) title='Blind peer (blind-peer)' args='--port 49738' ;;
	push-gateway) title='Push gateway (blind-push-gateway)' args="--credential $CREDENTIAL --port 49804" hide="InaccessiblePaths=$WATCH_PUSH_DIR" ;;
	bootstrap) title='Bootstrap node (hyperdht)' args='--port 49742' ;;
	watch-gateway) title='Watch gateway (capy-watch-gateway)' args='--port 8443' hide="InaccessiblePaths=$PUSH_DIR" more="Environment=CAPY_KIT_WATCH_APNS_KEY=$APNS_KEY" ;;
	esac
	cat >"$(unit_of "$service")" <<EOF
# Installed by capy-kit (https://github.com/ciranda-dev/capy-kit); "capy-kit update" rewrites it.
[Unit]
Description=Capy kit: $title
Documentation=https://github.com/ciranda-dev/capy-kit
After=network-online.target
Wants=network-online.target
StartLimitIntervalSec=0

[Service]
Type=exec
ExecStart=$NODE $APP/bin/capy-kit.js run $service $args
Environment=CAPY_KIT_DATA=$STATE
EnvironmentFile=$ENV_FILE
$hide
$more
Restart=on-failure
RestartSec=5s
RestartPreventExitStatus=2
# SIGTERM to capy-kit alone, which stops Holepunch's service cleanly before it exits
KillMode=mixed
User=$NAME
Group=$NAME
StateDirectory=capy-kit/$service
StateDirectoryMode=0700
UMask=0077
CapabilityBoundingSet=
AmbientCapabilities=
PrivateUsers=yes
NoNewPrivileges=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectSystem=strict
ProtectHome=yes
ProtectClock=yes
ProtectControlGroups=yes
ProtectHostname=yes
ProtectKernelLogs=yes
ProtectKernelModules=yes
ProtectKernelTunables=yes
ProtectProc=invisible
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX AF_NETLINK
RestrictNamespaces=yes
RestrictRealtime=yes
RestrictSUIDSGID=yes
LockPersonality=yes
RemoveIPC=yes
SystemCallArchitectures=native
SystemCallFilter=@system-service
SystemCallErrorNumber=EPERM

[Install]
WantedBy=multi-user.target
EOF
}

open_firewall() {
	local port=$1
	# LANGUAGE too: ufw translates its status by it whatever LC_ALL says
	if command -v ufw >/dev/null && LANGUAGE='' LC_ALL=C ufw status 2>/dev/null | grep -q '^Status: active'; then
		ufw allow "$port/udp" comment "$NAME" >/dev/null
		say "Opened UDP port $port in ufw"
	elif command -v firewall-cmd >/dev/null && firewall-cmd --state >/dev/null 2>&1; then
		# Both, not --reload, which drops the ports others opened without --permanent
		firewall-cmd --quiet --permanent --add-port="$port/udp"
		firewall-cmd --quiet --add-port="$port/udp"
		say "Opened UDP port $port in firewalld"
	else
		say "No ufw or firewalld is running. If this server has other firewall rules, allow UDP port $port there."
	fi
}

close_firewall() {
	local port=$1
	# Also while ufw is off: it keeps its rules for when it is on again
	if command -v ufw >/dev/null; then ufw delete allow "$port/udp" >/dev/null 2>&1 || true; fi
	if command -v firewall-cmd >/dev/null && firewall-cmd --state >/dev/null 2>&1; then
		firewall-cmd --quiet --permanent --remove-port="$port/udp" 2>/dev/null || true
		firewall-cmd --quiet --remove-port="$port/udp" 2>/dev/null || true
	fi
}

start_service() {
	local service=$1 unit=capy-kit-$1 since
	since=$(date '+%Y-%m-%d %H:%M:%S')
	systemctl enable --quiet "$unit"
	systemctl restart "$unit" || true # a unit that cannot start at all is reported below, with its log
	for _ in $(seq 1 60); do
		if journalctl -u "$unit" --since "$since" -o cat --no-pager 2>/dev/null | grep -qE ' key: |^Bootstrap node: |^Watch gateway: '; then
			return 0
		fi
		systemctl is-failed --quiet "$unit" && break
		sleep 1
	done
	journalctl -u "$unit" --since "$since" -o cat --no-pager | tail -n 20 >&2
	die "the $service did not start; its log is above. Please open an issue with it at https://github.com/ciranda-dev/capy-kit/issues"
}

# without the watch gateway's settings: its address is only printed, and its push is its own (watch_push)
settings() { grep -v -e '^#' -e '^CAPY_KIT_WATCH_' "$ENV_FILE" 2>/dev/null || true; }
watch_push() { grep '^CAPY_KIT_WATCH_APNS_' "$ENV_FILE" 2>/dev/null || true; }

capy_kit() {
	CAPY_KIT_BOOTSTRAP=$(saved CAPY_KIT_BOOTSTRAP) CAPY_KIT_WATCH_GATEWAY_URL=$(saved CAPY_KIT_WATCH_GATEWAY_URL) \
		"$NODE" "$APP/bin/capy-kit.js" "$@"
}

cmd_install() {
	need_root
	command -v systemctl >/dev/null && [[ -d /run/systemd/system ]] || die "this server does not run systemd; use the Docker way instead (see the README)"
	local s p before watch_before ports=() wanted=("$@") installed start=() upgraded=0
	for s in "${wanted[@]}"; do is_piece "$s" || die "not a piece of capy-kit: $s (relay, blind-peer, push-gateway, bootstrap or watch-gateway)"; done
	mapfile -t installed < <(installed_services)
	if ((${#wanted[@]} == 0)); then
		wanted=("${installed[@]}")
		((${#wanted[@]})) || wanted=(relay blind-peer)
	fi
	if [[ " ${wanted[*]} " == *" push-gateway "* && ! -s ${CAPY_KIT_PUSH_CREDENTIAL:-$CREDENTIAL} ]]; then
		die "the push gateway sends through Firebase: run again with CAPY_KIT_PUSH_CREDENTIAL=<the service account file of your app's Firebase project>, or leave push-gateway out (see the README)"
	fi
	if [[ " ${wanted[*]} " == *" bootstrap "* ]]; then
		[[ -n ${CAPY_KIT_BOOTSTRAP-$(saved CAPY_KIT_BOOTSTRAP)} ]] ||
			die "the bootstrap node needs CAPY_KIT_BOOTSTRAP: \"private\" or \"public\", then every bootstrap node of your company as IPv4:port, this one too (see the README)"
		[[ ${CAPY_KIT_BOOTSTRAP-$(saved CAPY_KIT_BOOTSTRAP)} == public* || -n ${CAPY_KIT_PUBLIC_IP-$(saved CAPY_KIT_PUBLIC_IP)} ]] ||
			die "a private bootstrap node needs this server's public IPv4 address: CAPY_KIT_PUBLIC_IP=<it>"
	fi
	if [[ " ${wanted[*]} " == *" watch-gateway "* && -z ${CAPY_KIT_WATCH_GATEWAY_URL-$(saved CAPY_KIT_WATCH_GATEWAY_URL)} ]]; then
		die "the watch gateway needs CAPY_KIT_WATCH_GATEWAY_URL: the https address your reverse proxy serves it at (see the README)"
	fi
	if [[ " ${wanted[*]} ${installed[*]} " == *" watch-gateway "* && -n ${CAPY_KIT_WATCH_APNS_KEY_ID-$(saved CAPY_KIT_WATCH_APNS_KEY_ID)} && ! -s ${CAPY_KIT_WATCH_APNS_KEY:-$APNS_KEY} ]]; then
		die "push for the watches needs the watch app's APNs key: run again with CAPY_KIT_WATCH_APNS_KEY=<its AuthKey_<KEYID>.p8> (see the README)"
	fi
	node_arch >/dev/null
	install_packages
	install_app
	ensure_user
	before=$(settings)
	watch_before=$(watch_push)
	write_env
	# The pieces already here run on with their keys; they restart only to take new settings or a new version
	for s in "${SERVICES[@]}"; do
		if [[ " ${wanted[*]} " == *" $s "* ]] || [[ " ${installed[*]} " == *" $s "* && ($upgraded == 1 || $(settings) != "$before") ]] ||
			[[ $s == watch-gateway && " ${installed[*]} " == *" $s "* && $(watch_push) != "$watch_before" ]]; then
			start+=("$s")
		fi
	done
	# Each push folder is its own piece's alone: the other units cannot see it (InaccessiblePaths)
	install -d -m 0750 -o root -g "$NAME" "$PUSH_DIR"
	if [[ -n ${CAPY_KIT_PUSH_CREDENTIAL:-} ]]; then
		install -m 0640 -o root -g "$NAME" "$CAPY_KIT_PUSH_CREDENTIAL" "$CREDENTIAL"
	fi
	install -d -m 0750 -o root -g "$NAME" "$WATCH_PUSH_DIR"
	if [[ -n ${CAPY_KIT_WATCH_APNS_KEY:-} ]]; then
		install -m 0640 -o root -g "$NAME" "$CAPY_KIT_WATCH_APNS_KEY" "$APNS_KEY"
	fi
	install_tool
	for s in "${start[@]}"; do write_unit "$s"; done
	systemctl daemon-reload
	for s in "${start[@]}"; do
		if [[ $s == watch-gateway && -z $(saved CAPY_KIT_WATCH_APNS_KEY_ID) ]]; then close_firewall 49803; fi
		for p in $(ports_of "$s"); do
			ports+=("$p")
			open_firewall "$p"
		done
		start_service "$s"
	done
	cat <<EOF

capy-kit is running. In Capy, open Admin > Network and add each key under its piece, with a name of your choice:

EOF
	capy_kit key --data "$STATE"
	if [[ " ${wanted[*]} " == *" push-gateway "* ]]; then
		say ""
		say "Start your blind peers with the push gateway's key: CAPY_KIT_PUSH_GATEWAY_KEYS=<it> (see the README)."
	fi
	if [[ " ${wanted[*]} " == *" watch-gateway "* ]]; then
		say ""
		say "The watch gateway listens on 127.0.0.1:8443: serve $(saved CAPY_KIT_WATCH_GATEWAY_URL) from it with your HTTPS reverse proxy (see the README)."
	fi
	if ((${#ports[@]})); then
		say ""
		say "If your provider has its own firewall (a \"security group\" or \"firewall\" page), allow UDP ${ports[*]} there too."
	fi
}

cmd_status() {
	need_root
	local s services state
	mapfile -t services < <(installed_services)
	((${#services[@]})) || die "not installed"
	say "capy-kit $(app_version || say unknown) on Node.js $("$NODE" --version 2>/dev/null || say unknown)"
	for s in "${services[@]}"; do
		state=$(systemctl is-active "capy-kit-$s" 2>/dev/null || true)
		if [[ $s == bootstrap ]]; then
			say "$s: $state, $(saved CAPY_KIT_BOOTSTRAP)"
		elif [[ $s == watch-gateway ]]; then
			say "$s: $state, $(saved CAPY_KIT_WATCH_GATEWAY_URL)"
		else
			say "$s: $state, key $(cat "$STATE/$s/public-key" 2>/dev/null || say 'not yet')"
		fi
		if [[ $state != active ]]; then say "  see its log with: journalctl -u capy-kit-$s"; fi
	done
}

cmd_update() {
	need_root
	local tmp
	tmp=$(mktemp)
	curl -fsSL --retry 3 -o "$tmp" "$SCRIPT_URL"
	bash -n "$tmp" || die "the downloaded script is not valid; nothing changed"
	install -m 0755 "$tmp" "$TOOL"
	rm -f "$tmp"
	exec "$TOOL" install
}

remove_service() {
	local p
	systemctl disable --now --quiet "capy-kit-$1" 2>/dev/null || true
	rm -f "$(unit_of "$1")"
	for p in $(ports_of "$1"); do close_firewall "$p"; done
	if [[ $1 == watch-gateway ]]; then close_firewall 49803; fi
}

cmd_uninstall() {
	need_root
	local purge=0 pieces=() s
	for s in "$@"; do
		case $s in
		--purge) purge=1 ;;
		*)
			is_piece "$s" || die "not a piece of capy-kit: $s (relay, blind-peer, push-gateway, bootstrap or watch-gateway)"
			pieces+=("$s")
			;;
		esac
	done
	if ((${#pieces[@]})); then
		for s in "${pieces[@]}"; do
			remove_service "$s"
			if ((purge)); then rm -rf "${STATE:?}/$s"; fi
			if ((purge)) && [[ $s == push-gateway ]]; then rm -f "$CREDENTIAL"; fi
			if ((purge)) && [[ $s == watch-gateway ]]; then rm -f "$APNS_KEY"; fi
			say "Removed the $s; the other pieces run on."
		done
		systemctl daemon-reload
		return
	fi
	for s in $(installed_services); do remove_service "$s"; done
	systemctl daemon-reload
	rm -rf "$LIBEXEC"
	rm -f "$TOOL"
	if ((purge)); then
		rm -rf "$CONF" "$STATE"
		userdel "$NAME" 2>/dev/null || true
		say "Removed capy-kit, its keys and what the blind peer kept."
	else
		say "Removed capy-kit. The keys and settings stay in $STATE and $CONF, so installing again gives the same keys."
		say "To delete them too: curl -fsSL $SCRIPT_URL | sudo bash -s -- uninstall --purge"
	fi
}

main() {
	local cmd=${1:-install}
	if is_piece "$cmd"; then
		cmd=install
	else
		shift || true
	fi
	case $cmd in
	install) cmd_install "$@" ;;
	status) cmd_status ;;
	key)
		need_root
		capy_kit key --data "$STATE" "$@"
		;;
	check) capy_kit check "$@" ;;
	update) cmd_update ;;
	uninstall) cmd_uninstall "$@" ;;
	help | -h | --help) usage ;;
	*)
		printf 'capy-kit: not a command: %s\n\n' "$cmd" >&2
		usage >&2
		exit 2
		;;
	esac
}

main "$@"
