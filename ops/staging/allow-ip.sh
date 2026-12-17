#!/usr/bin/env bash
# Replace the allowed client peer list and reload Caddy. Usage: allow-ip.sh <ip[,ip...]>
# Only the Caddy gate changes. The host firewall rule is printed, never applied (old + new rule shown).
set -Eeuo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "${SCRIPT_DIR}/lib.sh"
ensure_deploy_user "$@"
[ $# -eq 1 ] || die "usage: allow-ip.sh <ip[,ip...]>"
init_log allow-ip
IFS=',' read -ra peers <<<"$1"
for p in "${peers[@]}"; do valid_peer "$p" || die "not an IP/CIDR: $p"; done
old="$(env_get ALLOW_IP)"
env_set ALLOW_IP "$1"
write_allow_file "$1"
dc exec -T frontend caddy validate --config /etc/caddy/Caddyfile >/dev/null 2>&1 || die "Caddy rejected the new config; restoring ${old}"
dc exec -T frontend caddy reload --config /etc/caddy/Caddyfile >/dev/null 2>&1 || die "caddy reload failed"
log "allowed peers now: $1 (was: ${old:-none})"
dc run --rm --no-deps -T browser -e "fetch(process.env.STG_URL+'/api/health/live').then(r=>console.log('in-stack tools peer still allowed: HTTP '+r.status))"
if [ -n "$old" ]; then echo; echo "  Remove the OLD firewall rule(s):"; print_firewall_hint "$old" | grep 'remove :'; fi
print_firewall_hint "$1" | grep -E 'add    :|IPv6'
