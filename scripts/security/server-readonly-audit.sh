#!/usr/bin/env bash

set -u -o pipefail

APP_ROOT=${NERYTH_APP_ROOT:-/home/kaan/neryth}

section() {
  echo
  echo "## $1"
}

section "audit metadata"
date -u +'%Y-%m-%dT%H:%M:%SZ'
uname -srmo 2>/dev/null || true

section "listening TCP sockets"
if command -v ss >/dev/null 2>&1; then
  ss -lntH 2>/dev/null | awk '{print $4}' | sed -E 's/.*:([0-9]+)$/port=\1/' | sort -u
else
  echo "SKIPPED: ss unavailable"
fi

section "service state"
if command -v systemctl >/dev/null 2>&1; then
  for service in docker fail2ban unattended-upgrades systemd-timesyncd auditd; do
    state=$(systemctl is-active "$service" 2>/dev/null || true)
    printf '%s=%s\n' "$service" "${state:-unknown}"
  done
else
  echo "SKIPPED: systemctl unavailable"
fi

section "time synchronization"
if command -v timedatectl >/dev/null 2>&1; then
  timedatectl show -p NTPSynchronized -p TimeUSec 2>/dev/null || true
else
  echo "SKIPPED: timedatectl unavailable"
fi

section "sshd effective controls"
if command -v sshd >/dev/null 2>&1; then
  sshd -T 2>/dev/null | awk '$1 ~ /^(passwordauthentication|kbdinteractiveauthentication|permitrootlogin|pubkeyauthentication|x11forwarding|maxauthtries|allowusers|allowgroups)$/' || \
    echo "SKIPPED: effective sshd config needs elevated access"
else
  echo "SKIPPED: sshd unavailable"
fi

section "sensitive path modes"
for target in "$APP_ROOT/.env" "$APP_ROOT/backups" "$APP_ROOT/.git"; do
  if [[ -e "$target" ]]; then
    if stat -c '%a %U:%G %n' "$target" >/dev/null 2>&1; then
      stat -c '%a %U:%G %n' "$target"
    else
      stat -f '%Lp %Su:%Sg %N' "$target" 2>/dev/null || true
    fi
  fi
done

section "container posture"
if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
  docker ps -q | while read -r container_id; do
    docker inspect --format '{{.Name}} image={{.Config.Image}} user={{.Config.User}} readonly={{.HostConfig.ReadonlyRootfs}} privileged={{.HostConfig.Privileged}} pids={{.HostConfig.PidsLimit}} memory={{.HostConfig.Memory}} securityOpt={{json .HostConfig.SecurityOpt}} capDrop={{json .HostConfig.CapDrop}}' "$container_id"
  done
else
  echo "SKIPPED: Docker socket unavailable"
fi

section "available package update count"
if command -v apt-get >/dev/null 2>&1; then
  count=$(apt list --upgradable 2>/dev/null | awk 'NR > 1 {count += 1} END {print count + 0}')
  echo "upgradable_packages=$count"
else
  echo "SKIPPED: apt unavailable"
fi

echo
echo "Audit is read-only and intentionally omits environment values, private keys, payloads and backup contents."
