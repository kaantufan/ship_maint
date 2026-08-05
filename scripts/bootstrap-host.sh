#!/usr/bin/env bash
# Idempotent Ubuntu 24.04 production-host bootstrap for Neryth.

set -Eeuo pipefail
umask 077

SCRIPT_PATH_DIR="${0%/*}"
[ "$SCRIPT_PATH_DIR" != "$0" ] || SCRIPT_PATH_DIR=.
SCRIPT_DIR="$(cd "$SCRIPT_PATH_DIR" && pwd)"
# shellcheck source=scripts/lib/bootstrap-ssh-confirmation.sh
source "$SCRIPT_DIR/lib/bootstrap-ssh-confirmation.sh"

MODE=""
INVENTORY=""
CONFIRM_SSH_ACCESS=false
TEMP_DIR=""
STATE_STAGING=""

cleanup() {
    if [ -n "$TEMP_DIR" ] && [ -d "$TEMP_DIR" ]; then
        rm -rf -- "$TEMP_DIR"
    fi
    if [ -n "$STATE_STAGING" ]; then
        rm -f -- "$STATE_STAGING"
    fi
}

handle_signal() {
    local status="$1"
    trap - HUP INT TERM
    exit "$status"
}

trap cleanup EXIT
trap 'handle_signal 129' HUP
trap 'handle_signal 130' INT
trap 'handle_signal 143' TERM

fail() { printf 'ERROR: %s\n' "$1" >&2; exit 1; }
usage() { printf 'Usage: %s (--dry-run|--apply) --inventory /absolute/path/inventory.json [--confirm-ssh-access]\n' "$0"; }

while [ "$#" -gt 0 ]; do
    case "$1" in
        --dry-run|--apply)
            [ -z "$MODE" ] || fail 'choose exactly one of --dry-run or --apply'
            MODE="${1#--}"
            shift
            ;;
        --inventory)
            [ "$#" -ge 2 ] || fail '--inventory requires a value'
            [ -z "$INVENTORY" ] || fail 'duplicate --inventory'
            INVENTORY="$2"
            shift 2
            ;;
        --confirm-ssh-access)
            [ "$CONFIRM_SSH_ACCESS" = false ] || fail 'duplicate --confirm-ssh-access'
            CONFIRM_SSH_ACCESS=true
            shift
            ;;
        -h|--help) usage; exit 0 ;;
        *) fail "unknown argument" ;;
    esac
done

[ -n "$MODE" ] || fail 'choose --dry-run or --apply'
[ -n "$INVENTORY" ] || fail '--inventory is required'
[ "$MODE" = apply ] || [ "$CONFIRM_SSH_ACCESS" = false ] || fail '--confirm-ssh-access is valid only with --apply'
case "$INVENTORY" in /*) ;; *) fail 'inventory path must be absolute' ;; esac
[ -f "$INVENTORY" ] && [ ! -L "$INVENTORY" ] || fail 'inventory must be a regular non-symlink file'
command -v python3 >/dev/null 2>&1 || fail 'python3 is required for inventory validation'

python3 - "$INVENTORY" <<'PY' >/dev/null || fail 'inventory schema is invalid'
import json
import os
import sys

def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError('duplicate JSON key')
        result[key] = value
    return result

path = sys.argv[1]
if os.path.getsize(path) > 65536:
    raise ValueError('inventory too large')
with open(path, encoding='utf-8') as handle:
    data = json.load(handle, object_pairs_hook=unique_object)
expected = {
    'schemaVersion', 'hostname', 'deployUser', 'publicInterface', 'sshPort',
    'sshAllowedCidrs', 'deploySshPublicKeys',
}
if type(data) is not dict or set(data) != expected or data['schemaVersion'] != 1:
    raise ValueError('invalid schema')
if any(type(data[key]) is not str for key in ('hostname', 'deployUser', 'publicInterface')):
    raise ValueError('invalid scalar')
if type(data['sshPort']) is not int or not 1 <= data['sshPort'] <= 65535:
    raise ValueError('invalid port')
for key, minimum in (('sshAllowedCidrs', 1), ('deploySshPublicKeys', 2)):
    values = data[key]
    if type(values) is not list or len(values) < minimum or any(type(value) is not str for value in values):
        raise ValueError('invalid array')
    if len(values) != len(set(values)):
        raise ValueError('duplicate array value')
for value in [data['hostname'], data['deployUser'], data['publicInterface'], *data['sshAllowedCidrs'], *data['deploySshPublicKeys']]:
    if any(ord(character) < 32 or ord(character) == 127 for character in value):
        raise ValueError('control character')
PY

inventory_scalar() {
    python3 - "$INVENTORY" "$1" <<'PY'
import json, sys
with open(sys.argv[1], encoding='utf-8') as handle:
    print(json.load(handle)[sys.argv[2]], end='')
PY
}

inventory_array() {
    python3 - "$INVENTORY" "$1" <<'PY'
import json, sys
with open(sys.argv[1], encoding='utf-8') as handle:
    for value in json.load(handle)[sys.argv[2]]:
        print(value)
PY
}

inventory_count() {
    python3 - "$INVENTORY" "$1" <<'PY'
import json, sys
with open(sys.argv[1], encoding='utf-8') as handle:
    print(len(json.load(handle)[sys.argv[2]]))
PY
}

HOSTNAME_VALUE="$(inventory_scalar hostname)"
DEPLOY_USER="$(inventory_scalar deployUser)"
PUBLIC_INTERFACE="$(inventory_scalar publicInterface)"
SSH_PORT="$(inventory_scalar sshPort)"
[[ "$HOSTNAME_VALUE" =~ ^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$ ]] || fail 'hostname is invalid'
[[ "$DEPLOY_USER" =~ ^[a-z_][a-z0-9_-]{0,30}$ ]] || fail 'deployUser is invalid'
[ "$DEPLOY_USER" != root ] || fail 'deployUser must not be root'
[[ "$PUBLIC_INTERFACE" =~ ^[A-Za-z0-9_.:-]{1,32}$ ]] || fail 'publicInterface is invalid'

while IFS= read -r cidr; do
    python3 - "$cidr" <<'PY' >/dev/null || fail 'sshAllowedCidrs contains an invalid CIDR'
import ipaddress, sys
ipaddress.ip_network(sys.argv[1], strict=False)
PY
done < <(inventory_array sshAllowedCidrs)
read -r SSH_ALLOWED_CIDRS_CSV SSH_ALLOWED_CIDRS_SHA256 < <(python3 - "$INVENTORY" <<'PY'
import hashlib, json, sys
with open(sys.argv[1], encoding='utf-8') as handle:
    value = ','.join(json.load(handle)['sshAllowedCidrs'])
print(value, hashlib.sha256(value.encode()).hexdigest())
PY
)
[ -n "$SSH_ALLOWED_CIDRS_CSV" ] || fail 'sshAllowedCidrs cannot be empty'
[[ "$SSH_ALLOWED_CIDRS_SHA256" =~ ^[0-9a-f]{64}$ ]] || fail 'sshAllowedCidrs digest failed'

while IFS= read -r public_key; do
    [[ "$public_key" =~ ^(ssh-ed25519|sk-ssh-ed25519@openssh.com)[[:space:]][A-Za-z0-9+/=]+([[:space:]].*)?$ ]] || \
        fail 'deploySshPublicKeys must contain only Ed25519 public keys'
done < <(inventory_array deploySshPublicKeys)

printf 'Inventory valid: host=%s deploy_user=%s ssh_port=%s cidrs=%s keys=%s\n' \
    "$HOSTNAME_VALUE" "$DEPLOY_USER" "$SSH_PORT" \
    "$(inventory_count sshAllowedCidrs)" \
    "$(inventory_count deploySshPublicKeys)"

if [ "$MODE" = dry-run ]; then
    printf 'DRY_RUN_OK no host changes applied\n'
    exit 0
fi

command -v flock >/dev/null 2>&1 || fail 'flock is required before package bootstrap'
[ "$(id -u)" -ne 0 ] && fail '--apply must run as root'
# shellcheck disable=SC1091
source /etc/os-release
[ "${ID:-}" = ubuntu ] && [ "${VERSION_ID:-}" = "24.04" ] || fail '--apply requires Ubuntu 24.04 LTS'
[ "$(stat -c '%u' "$INVENTORY")" = 0 ] || fail 'apply inventory must be root-owned'
INVENTORY_MODE="$(stat -c '%a' "$INVENTORY")"
case "$INVENTORY_MODE" in 600|640) ;; *) fail 'apply inventory mode must be 0600 or 0640' ;; esac
CANONICAL_INVENTORY="$(readlink -f -- "$INVENTORY")" || fail 'apply inventory path cannot be resolved safely'
[ "$CANONICAL_INVENTORY" = "$INVENTORY" ] || fail 'apply inventory path must be canonical with no symlinked components'
case "$CANONICAL_INVENTORY" in /root/*|/etc/neryth/*) ;; *) fail 'apply inventory must be below /root or /etc/neryth' ;; esac
ip link show dev "$PUBLIC_INTERFACE" >/dev/null 2>&1 || fail 'publicInterface does not exist'
SSHD_BINARY="$(command -v sshd 2>/dev/null || true)"
[ -n "$SSHD_BINARY" ] || [ ! -x /usr/sbin/sshd ] || SSHD_BINARY=/usr/sbin/sshd
[ -n "$SSHD_BINARY" ] || fail 'sshd is required before host bootstrap'
"$SSHD_BINARY" -T 2>/dev/null | awk '$1 == "port" { print $2 }' | grep -Fxq "$SSH_PORT" || \
    fail 'inventory sshPort must already be an effective sshd port before phase one'

# Refuse an already-used or tampered host before apt can restart Docker or alter
# the firewall. The locked check below repeats this after packages are present.
PRE_STATE_DIR=/var/lib/neryth-bootstrap
[ ! -L "$PRE_STATE_DIR" ] || fail 'bootstrap state directory is unsafe'
PRE_INVENTORY_SHA="$(sha256sum "$INVENTORY" | awk '{print $1}')"
for marker in "$PRE_STATE_DIR/inventory.sha256" "$PRE_STATE_DIR/inventory.pending.sha256"; do
    if [ -e "$marker" ] || [ -L "$marker" ]; then
        [ -f "$marker" ] && [ ! -L "$marker" ] || fail 'bootstrap state marker is unsafe before package installation'
        [ "$(stat -c '%u' "$marker")" = 0 ] || fail 'bootstrap state marker must be root-owned before package installation'
        [ "$(stat -c '%a' "$marker")" = 600 ] || fail 'bootstrap state marker mode must be 0600 before package installation'
        [ "$(cat "$marker")" = "$PRE_INVENTORY_SHA" ] || fail 'bootstrap state marker is for a different inventory'
    fi
done
if [ ! -e "$PRE_STATE_DIR/inventory.sha256" ] && [ ! -e "$PRE_STATE_DIR/inventory.pending.sha256" ]; then
    if command -v docker >/dev/null 2>&1 && [ -n "$(docker container ls -a -q 2>/dev/null || true)" ]; then
        fail 'unmanaged Docker containers exist on this unbootstrapped host'
    fi
    if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -Fq 'Status: active'; then
        fail 'an unmanaged active UFW policy exists on this unbootstrapped host'
    fi
fi

STATE_DIR=/var/lib/neryth-bootstrap
STATE_FILE="$STATE_DIR/inventory.sha256"
PENDING_STATE_FILE="$STATE_DIR/inventory.pending.sha256"
SSH_CHALLENGE_FILE="$STATE_DIR/ssh-access-challenge"
SSH_CONFIRM_HELPER=/usr/local/sbin/neryth-confirm-ssh-access
BOOTSTRAP_FINALIZED=false
install -d -m 700 -o root -g root "$STATE_DIR"
[ ! -L "$STATE_DIR/bootstrap.lock" ] || fail 'bootstrap lock path is unsafe'
exec 9>"$STATE_DIR/bootstrap.lock"
flock -n 9 || fail 'another host bootstrap is running'
INVENTORY_SHA="$(sha256sum "$INVENTORY" | awk '{print $1}')"

validate_state_marker() {
    local marker="$1"
    [ -f "$marker" ] && [ ! -L "$marker" ] || return 1
    [ "$(stat -c '%u' "$marker")" = 0 ] || return 1
    [ "$(stat -c '%a' "$marker")" = 600 ] || return 1
    [ "$(cat "$marker")" = "$INVENTORY_SHA" ]
}

write_state_marker() {
    local target="$1"
    STATE_STAGING="$(mktemp "${target}.tmp.XXXXXX")" || return 1
    printf '%s\n' "$INVENTORY_SHA" > "$STATE_STAGING"
    chmod 600 "$STATE_STAGING"
    chown root:root "$STATE_STAGING"
    mv -f -- "$STATE_STAGING" "$target"
    STATE_STAGING=""
    validate_state_marker "$target"
}

if [ -e "$STATE_FILE" ] || [ -L "$STATE_FILE" ]; then
    validate_state_marker "$STATE_FILE" || fail 'bootstrap state marker is unsafe, malformed, or for a different inventory'
    BOOTSTRAP_FINALIZED=true
fi
if [ -e "$PENDING_STATE_FILE" ] || [ -L "$PENDING_STATE_FILE" ]; then
    validate_state_marker "$PENDING_STATE_FILE" || fail 'pending bootstrap marker is unsafe, malformed, or for a different inventory'
fi
if [ ! -e "$STATE_FILE" ] && [ ! -e "$PENDING_STATE_FILE" ]; then
    if command -v docker >/dev/null 2>&1 && [ -n "$(docker container ls -a -q 2>/dev/null || true)" ]; then
        fail 'unmanaged Docker containers exist on this unbootstrapped host'
    fi
    if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -Fq 'Status: active'; then
        fail 'an unmanaged active UFW policy exists on this unbootstrapped host'
    fi
    write_state_marker "$PENDING_STATE_FILE" || fail 'could not persist the pending bootstrap marker'
fi

# The durable pending marker and process lock precede every package or service
# mutation, so interruption and concurrent invocation are both retry-safe.
TEMP_DIR="$(mktemp -d /var/tmp/neryth-host-bootstrap.XXXXXX)"
export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y ca-certificates curl gnupg jq git openssl dnsutils util-linux \
    fail2ban unattended-upgrades chrony ufw rclone msmtp-mta bsd-mailx \
    docker.io docker-compose-v2

prepare_ssh_access_confirmation() {
    local issued_at expires_at challenge helper_stage confirmation_parent
    confirmation_parent="$(dirname "$SSH_CONFIRMATION_FILE")"
    if [ -e "$SSH_CHALLENGE_FILE" ] || [ -L "$SSH_CHALLENGE_FILE" ]; then
        bootstrap_require_secure_file "$SSH_CHALLENGE_FILE" 0 600 || \
            fail 'existing SSH access challenge is unsafe'
        rm -f -- "$SSH_CHALLENGE_FILE"
    fi
    if [ -e "$SSH_CONFIRMATION_FILE" ] || [ -L "$SSH_CONFIRMATION_FILE" ]; then
        bootstrap_require_secure_file "$SSH_CONFIRMATION_FILE" "$DEPLOY_UID" 600 || \
            fail 'existing SSH access confirmation is unsafe'
        rm -f -- "$SSH_CONFIRMATION_FILE"
    fi
    if [ -e "$SSH_CONFIRM_HELPER" ] || [ -L "$SSH_CONFIRM_HELPER" ]; then
        bootstrap_require_secure_file "$SSH_CONFIRM_HELPER" 0 755 || \
            fail 'existing SSH access confirmation helper is unsafe'
    fi
    bootstrap_require_secure_directory "$confirmation_parent" "$DEPLOY_UID" 700 || \
        fail 'SSH access confirmation directory is unsafe'

    issued_at="$(date -u +%s)"
    expires_at=$((issued_at + 1800))
    challenge="$(openssl rand -hex 32)"
    [[ "$challenge" =~ ^[0-9a-f]{64}$ ]] || fail 'could not generate the SSH access challenge'
    STATE_STAGING="$(mktemp "${SSH_CHALLENGE_FILE}.tmp.XXXXXX")"
    {
        printf 'schema_version=2\n'
        printf 'inventory_sha=%s\n' "$INVENTORY_SHA"
        printf 'deploy_user=%s\n' "$DEPLOY_USER"
        printf 'ssh_port=%s\n' "$SSH_PORT"
        printf 'ssh_allowed_cidrs_sha256=%s\n' "$SSH_ALLOWED_CIDRS_SHA256"
        printf 'challenge=%s\n' "$challenge"
        printf 'issued_at=%s\n' "$issued_at"
        printf 'expires_at=%s\n' "$expires_at"
    } > "$STATE_STAGING"
    chmod 600 "$STATE_STAGING"
    chown root:root "$STATE_STAGING"
    mv -f -- "$STATE_STAGING" "$SSH_CHALLENGE_FILE"
    STATE_STAGING=""

    helper_stage="$TEMP_DIR/neryth-confirm-ssh-access"
    cat > "$helper_stage" <<EOF
#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
EXPECTED_USER='$DEPLOY_USER'
INVENTORY_SHA='$INVENTORY_SHA'
EXPECTED_SSH_PORT='$SSH_PORT'
EXPECTED_ALLOWED_CIDRS='$SSH_ALLOWED_CIDRS_CSV'
EXPECTED_ALLOWED_CIDRS_SHA256='$SSH_ALLOWED_CIDRS_SHA256'
CHALLENGE='$challenge'
EXPIRES_AT='$expires_at'
CONFIRMATION_DIR='$SSH_CONFIRM_DIR'
CONFIRMATION_FILE='$SSH_CONFIRMATION_FILE'
fail() { printf 'ERROR: %s\\n' "\$1" >&2; exit 1; }
[ "\$(id -un)" = "\$EXPECTED_USER" ] || fail 'run this helper as the deploy user'
[ -n "\${SSH_CONNECTION:-}" ] || fail 'a real SSH connection is required'
[ -n "\${SSH_TTY:-}" ] && [ -c "\$SSH_TTY" ] || fail 'run through a separate allocated SSH TTY'
pid="\$PPID"
sshd_ancestor=false
for _ in \$(seq 1 32); do
    [ "\$pid" -gt 1 ] || break
    comm="\$(cat "/proc/\$pid/comm" 2>/dev/null || true)"
    if [ "\$comm" = sshd ]; then sshd_ancestor=true; break; fi
    pid="\$(awk '/^PPid:/ {print \$2}' "/proc/\$pid/status" 2>/dev/null || true)"
    [[ "\$pid" =~ ^[0-9]+$ ]] || break
done
[ "\$sshd_ancestor" = true ] || fail 'the confirmation must descend from sshd'
read -r remote_ip remote_port local_ip local_port extra <<<"\$SSH_CONNECTION"
[ -z "\${extra:-}" ] || fail 'SSH connection metadata is malformed'
[[ "\$remote_ip" =~ ^[0-9A-Fa-f:.]+$ ]] || fail 'SSH remote address is malformed'
[[ "\$remote_port" =~ ^[1-9][0-9]{0,4}$ ]] && [ "\$remote_port" -le 65535 ] || fail 'SSH remote port is malformed'
[[ "\$local_ip" =~ ^[0-9A-Fa-f:.]+$ ]] || fail 'SSH local address is malformed'
[[ "\$local_port" =~ ^[1-9][0-9]{0,4}$ ]] && [ "\$local_port" -le 65535 ] || fail 'SSH local port is malformed'
[ "\$local_port" = "\$EXPECTED_SSH_PORT" ] || fail 'SSH connection did not use the inventory target port'
IFS=',' read -r -a allowed_cidrs <<<"\$EXPECTED_ALLOWED_CIDRS"
python3 - "\$remote_ip" "\${allowed_cidrs[@]}" <<'PYSSH' >/dev/null || fail 'SSH remote address is outside inventory sshAllowedCidrs'
import ipaddress, sys
address = ipaddress.ip_address(sys.argv[1])
if not any(address in ipaddress.ip_network(value, strict=False) for value in sys.argv[2:]):
    raise SystemExit(1)
PYSSH
[ -d "\$CONFIRMATION_DIR" ] && [ ! -L "\$CONFIRMATION_DIR" ] || fail 'confirmation directory is unsafe'
[ "\$(stat -c '%u' "\$CONFIRMATION_DIR")" = "\$(id -u)" ] || fail 'confirmation directory owner is unsafe'
[ "\$(stat -c '%a' "\$CONFIRMATION_DIR")" = 700 ] || fail 'confirmation directory mode is unsafe'
now="\$(date -u +%s)"
[ "\$now" -le "\$EXPIRES_AT" ] || fail 'SSH access challenge expired; rerun phase one'
connection_sha="\$(printf '%s' "\$SSH_CONNECTION" | sha256sum | awk '{print \$1}')"
staging="\$(mktemp "\$CONFIRMATION_DIR/.ssh-access-confirmation.tmp.XXXXXX")"
cleanup() { [ -z "\${staging:-}" ] || rm -f -- "\$staging"; }
trap cleanup EXIT
{
    printf 'schema_version=2\\n'
    printf 'inventory_sha=%s\\n' "\$INVENTORY_SHA"
    printf 'deploy_user=%s\\n' "\$EXPECTED_USER"
    printf 'ssh_port=%s\\n' "\$EXPECTED_SSH_PORT"
    printf 'ssh_allowed_cidrs_sha256=%s\\n' "\$EXPECTED_ALLOWED_CIDRS_SHA256"
    printf 'challenge=%s\\n' "\$CHALLENGE"
    printf 'confirmed_at=%s\\n' "\$now"
    printf 'ssh_connection_sha256=%s\\n' "\$connection_sha"
    printf 'remote_ip=%s\\n' "\$remote_ip"
    printf 'remote_port=%s\\n' "\$remote_port"
    printf 'local_ip=%s\\n' "\$local_ip"
    printf 'local_port=%s\\n' "\$local_port"
} > "\$staging"
chmod 600 "\$staging"
mv -f -- "\$staging" "\$CONFIRMATION_FILE"
staging=""
printf 'SSH_ACCESS_CONFIRMED inventory=%s expires_at=%s\\n' "\$INVENTORY_SHA" "\$EXPIRES_AT"
EOF
    install -m 755 -o root -g root "$helper_stage" "$SSH_CONFIRM_HELPER"
    printf 'SSH_ACCESS_CONFIRMATION_REQUIRED inventory=%s expires_at=%s\n' "$INVENTORY_SHA" "$expires_at"
    printf 'From a separate terminal run: ssh -t %s@<host> %s\n' "$DEPLOY_USER" "$SSH_CONFIRM_HELPER"
    printf 'Then rerun this bootstrap from the privileged session with --confirm-ssh-access. No SSH/firewall hardening was applied.\n'
}

verify_sshd_login_evidence() {
    local until_epoch evidence exact_record
    until_epoch=$((BOOTSTRAP_CONFIRM_CONFIRMED_AT + 5))
    exact_record="Accepted publickey for ${DEPLOY_USER} from ${BOOTSTRAP_CONFIRM_REMOTE_IP} port ${BOOTSTRAP_CONFIRM_REMOTE_PORT} "
    evidence="$(journalctl \
        --since "@${BOOTSTRAP_CHALLENGE_ISSUED_AT}" \
        --until "@${until_epoch}" \
        _COMM=sshd --no-pager -o cat)" || return 1
    printf '%s\n' "$evidence" | grep -Fq "$exact_record"
}

hostnamectl set-hostname "$HOSTNAME_VALUE"
if ! id "$DEPLOY_USER" >/dev/null 2>&1; then
    useradd --create-home --shell /bin/bash "$DEPLOY_USER"
fi
DEPLOY_HOME="$(getent passwd "$DEPLOY_USER" | cut -d: -f6)"
[[ "$DEPLOY_HOME" == /home/* ]] || fail 'deploy user home must be below /home'
[ -d "$DEPLOY_HOME" ] && [ ! -L "$DEPLOY_HOME" ] || fail 'deploy user home must be a real directory'
DEPLOY_UID="$(id -u "$DEPLOY_USER")"
[[ "$DEPLOY_UID" =~ ^[0-9]+$ ]] || fail 'deploy user UID is invalid'
[ ! -L "$DEPLOY_HOME/.ssh" ] || fail 'deploy user SSH directory must not be a symlink'
install -d -m 700 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "$DEPLOY_HOME/.ssh"
[ ! -L "$DEPLOY_HOME/.ssh/authorized_keys" ] || fail 'authorized_keys must not be a symlink'
inventory_array deploySshPublicKeys > "$TEMP_DIR/authorized_keys"
KEY_CHECK_FILE="$TEMP_DIR/key-check.pub"
while IFS= read -r public_key; do
    printf '%s\n' "$public_key" > "$KEY_CHECK_FILE"
    ssh-keygen -l -f "$KEY_CHECK_FILE" >/dev/null || fail 'an SSH public key is malformed'
done < "$TEMP_DIR/authorized_keys"
rm -f -- "$KEY_CHECK_FILE"
install -m 600 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "$TEMP_DIR/authorized_keys" "$DEPLOY_HOME/.ssh/authorized_keys"
SSH_CONFIRM_DIR="$DEPLOY_HOME/.neryth-bootstrap"
SSH_CONFIRMATION_FILE="$SSH_CONFIRM_DIR/ssh-access-confirmation"
if [ -e "$SSH_CONFIRM_DIR" ] || [ -L "$SSH_CONFIRM_DIR" ]; then
    bootstrap_require_secure_directory "$SSH_CONFIRM_DIR" "$DEPLOY_UID" 700 || \
        fail 'SSH access confirmation directory is unsafe'
else
    install -d -m 700 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "$SSH_CONFIRM_DIR"
fi

if [ "$BOOTSTRAP_FINALIZED" = false ]; then
    if [ "$CONFIRM_SSH_ACCESS" = false ]; then
        prepare_ssh_access_confirmation
        exit 10
    fi
    bootstrap_validate_ssh_confirmation \
        "$SSH_CHALLENGE_FILE" "$SSH_CONFIRMATION_FILE" "$INVENTORY_SHA" \
        "$DEPLOY_USER" "$DEPLOY_UID" 0 "$(date -u +%s)" \
        "$SSH_PORT" "$SSH_ALLOWED_CIDRS_CSV" || \
        fail 'SSH access confirmation is missing, stale, unsafe, or for a different inventory'
    verify_sshd_login_evidence || \
        fail 'no exact successful public-key sshd login evidence matches the confirmation'
    printf 'SSH_ACCESS_CONFIRMATION_ACCEPTED inventory=%s\n' "$INVENTORY_SHA"
fi

# Docker membership is root-equivalent and is granted only after a separate
# deploy-user SSH session has proved the new access path.
usermod -aG docker "$DEPLOY_USER"

cat > "$TEMP_DIR/90-neryth-hardening.conf" <<EOF
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
PubkeyAuthentication yes
Port $SSH_PORT
AllowUsers $DEPLOY_USER
ClientAliveInterval 300
ClientAliveCountMax 2
MaxAuthTries 4
EOF
install -m 644 -o root -g root "$TEMP_DIR/90-neryth-hardening.conf" /etc/ssh/sshd_config.d/90-neryth-hardening.conf
sshd -t
systemctl reload ssh

cat > "$TEMP_DIR/jail.local" <<EOF
[sshd]
enabled = true
port = $SSH_PORT
bantime = 1h
findtime = 10m
maxretry = 5
EOF
install -m 644 -o root -g root "$TEMP_DIR/jail.local" /etc/fail2ban/jail.d/neryth.local
systemctl enable --now fail2ban chrony unattended-upgrades docker
cat > "$TEMP_DIR/20auto-upgrades" <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
EOF
install -m 644 -o root -g root "$TEMP_DIR/20auto-upgrades" /etc/apt/apt.conf.d/20auto-upgrades

ufw --force reset
ufw default deny incoming
ufw default allow outgoing
while IFS= read -r cidr; do
    ufw allow from "$cidr" to any port "$SSH_PORT" proto tcp
done < <(inventory_array sshAllowedCidrs)
ufw allow 80/tcp
ufw allow 443/tcp
ufw --force enable

if [ -s /etc/docker/daemon.json ]; then
    jq -e 'type == "object"' /etc/docker/daemon.json >/dev/null || fail '/etc/docker/daemon.json is not valid JSON'
    jq '. + {"log-driver":"json-file","log-opts":{"max-size":"10m","max-file":"5"}}' /etc/docker/daemon.json > "$TEMP_DIR/daemon.json"
else
    jq -n '{"log-driver":"json-file","log-opts":{"max-size":"10m","max-file":"5"}}' > "$TEMP_DIR/daemon.json"
fi
install -m 644 -o root -g root "$TEMP_DIR/daemon.json" /etc/docker/daemon.json
systemctl restart docker

cat > "$TEMP_DIR/neryth-docker-firewall" <<EOF
#!/usr/bin/env bash
set -Eeuo pipefail
for tool in iptables ip6tables; do
  "\$tool" -N DOCKER-USER 2>/dev/null || true
  "\$tool" -N NERYTH-INGRESS 2>/dev/null || true
  "\$tool" -F NERYTH-INGRESS
  "\$tool" -C FORWARD -j DOCKER-USER 2>/dev/null || "\$tool" -I FORWARD 1 -j DOCKER-USER
  "\$tool" -C DOCKER-USER -j NERYTH-INGRESS 2>/dev/null || "\$tool" -I DOCKER-USER 1 -j NERYTH-INGRESS
  "\$tool" -A NERYTH-INGRESS -i "$PUBLIC_INTERFACE" -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN
  "\$tool" -A NERYTH-INGRESS -i "$PUBLIC_INTERFACE" -p tcp -m multiport --dports 80,443 -j RETURN
  "\$tool" -A NERYTH-INGRESS -i "$PUBLIC_INTERFACE" -j DROP
  "\$tool" -A NERYTH-INGRESS -j RETURN
done
EOF
install -m 755 -o root -g root "$TEMP_DIR/neryth-docker-firewall" /usr/local/sbin/neryth-docker-firewall
cat > "$TEMP_DIR/neryth-docker-firewall.service" <<'EOF'
[Unit]
Description=Neryth Docker ingress firewall
After=docker.service network-online.target
Requires=docker.service
[Service]
Type=oneshot
ExecStart=/usr/local/sbin/neryth-docker-firewall
RemainAfterExit=yes
[Install]
WantedBy=multi-user.target
EOF
install -m 644 -o root -g root "$TEMP_DIR/neryth-docker-firewall.service" /etc/systemd/system/neryth-docker-firewall.service

cat > "$TEMP_DIR/neryth-host-baseline" <<EOF
#!/usr/bin/env bash
set -Eeuo pipefail
systemctl is-active --quiet docker fail2ban chrony unattended-upgrades neryth-docker-firewall
sshd -t
iptables -C DOCKER-USER -j NERYTH-INGRESS
ip6tables -C DOCKER-USER -j NERYTH-INGRESS
iptables -C FORWARD -j DOCKER-USER
ip6tables -C FORWARD -j DOCKER-USER
timedatectl show -p NTPSynchronized --value | grep -Fx true
EOF
install -m 755 -o root -g root "$TEMP_DIR/neryth-host-baseline" /usr/local/sbin/neryth-host-baseline
cat > "$TEMP_DIR/neryth-host-baseline.service" <<'EOF'
[Unit]
Description=Verify Neryth host security baseline
[Service]
Type=oneshot
ExecStart=/usr/local/sbin/neryth-host-baseline
EOF
cat > "$TEMP_DIR/neryth-host-baseline.timer" <<'EOF'
[Unit]
Description=Daily Neryth host security baseline verification
[Timer]
OnBootSec=10min
OnUnitActiveSec=1d
Persistent=true
[Install]
WantedBy=timers.target
EOF
install -m 644 -o root -g root "$TEMP_DIR/neryth-host-baseline.service" /etc/systemd/system/neryth-host-baseline.service
install -m 644 -o root -g root "$TEMP_DIR/neryth-host-baseline.timer" /etc/systemd/system/neryth-host-baseline.timer

systemctl daemon-reload
systemctl enable --now neryth-docker-firewall.service neryth-host-baseline.timer
baseline_ready=false
for attempt in $(seq 1 12); do
    if /usr/local/sbin/neryth-host-baseline; then
        baseline_ready=true
        break
    fi
    sleep 5
done
[ "$baseline_ready" = true ] || fail 'host baseline did not become healthy within 60 seconds'
write_state_marker "$STATE_FILE" || fail 'could not atomically commit the bootstrap state marker'
rm -f -- "$PENDING_STATE_FILE"
[ ! -e "$PENDING_STATE_FILE" ] && [ ! -L "$PENDING_STATE_FILE" ] || fail 'pending bootstrap marker cleanup failed'
printf 'APPLY_OK host baseline converged; rerun with the same inventory to verify idempotently\n'
