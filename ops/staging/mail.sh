#!/usr/bin/env bash
# Captured e-mail (nothing was ever sent to the internet).
#   mail.sh list [address-fragment]   mail.sh show <n>   mail.sh link <n>   mail.sh clear
set -Eeuo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "${SCRIPT_DIR}/lib.sh"
ensure_deploy_user "$@"
fetch() { dc exec -T mailcatch wget -q -O - "http://127.0.0.1:8025$1"; }
case "${1:-list}" in
    list) fetch "/list${2:+?to=$2}" | python3 -c '
import json,sys
for m in json.load(sys.stdin):
    print("%4d  %-26s  %-44s  %s" % (m["n"], m["date"][:26], m["to"][:44], m["subject"][:70]))' ;;
    show) [ -n "${2:-}" ] || die "usage: mail.sh show <n>"; fetch "/msg/$2" ;;
    link) [ -n "${2:-}" ] || die "usage: mail.sh link <n>"
        fetch "/msg/$2" | python3 -c '
import quopri,re,sys
raw=quopri.decodestring(sys.stdin.read().encode("latin1")).decode("utf8","replace")
seen=[]
for u in re.findall(r"https://[^\s\"<>)]+", raw):
    u=u.replace("&amp;","&")
    if u not in seen: seen.append(u); print(u)' ;;
    clear) dc exec -T mailcatch sh -c 'rm -f /mail/*.eml' && log "captured mail cleared" ;;
    *) die "usage: mail.sh list [fragment] | show <n> | link <n> | clear" ;;
esac
