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
# Single addresses only (IPv4, or IPv6 with prefix >= 64): no hostnames, no /0 or wide ranges, no newlines, EVERY entry checked.
bad_peer="$(valid_peer_list "$1")" || die "not a list of single IP addresses (offending entry: ${bad_peer}); nothing changed"
old="$(env_get ALLOW_IP)"
restore_old() {
    if [ -n "$old" ]; then env_set ALLOW_IP "$old"; write_allow_file "$old"; dc exec -T frontend caddy reload --config /etc/caddy/Caddyfile >/dev/null 2>&1 || true
    fi
}
env_set ALLOW_IP "$1"
write_allow_file "$1"
if ! dc exec -T frontend caddy validate --config /etc/caddy/Caddyfile >/dev/null 2>&1; then
    restore_old
    die "Caddy rejected the new config; the previous allow-list (${old:-none}) was restored"
fi
if ! dc exec -T frontend caddy reload --config /etc/caddy/Caddyfile >/dev/null 2>&1; then
    restore_old
    die "caddy reload failed; the previous allow-list (${old:-none}) was restored"
fi
log "allowed peers now: $1 (was: ${old:-none})"
dc run --rm --no-deps -T browser -e "fetch(process.env.STG_URL+'/api/health/live').then(r=>console.log('in-stack tools peer still allowed: HTTP '+r.status))"
if [ -n "$old" ]; then echo; echo "  Remove the OLD firewall rule(s):"; print_firewall_hint "$old" | grep 'remove :'; fi
print_firewall_hint "$1" | grep -E 'add    :|IPv6'
