#!/bin/bash
# Install the zero-cost encrypted production-backup puller as a user LaunchAgent.

set -euo pipefail
umask 077

if [ "$(uname -s)" != Darwin ] || [ "$(id -u)" -eq 0 ]; then
    echo "❌ Owner Mac backup pull installation requires a non-root macOS user." >&2
    exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
INSTALL_ROOT="${HOME}/Library/Application Support/NerythBackupPull"
INSTALL_SCRIPTS="${INSTALL_ROOT}/scripts"
INSTALL_LIB="${INSTALL_SCRIPTS}/lib"
LOG_DIR="${HOME}/Library/Logs/Neryth"
PLIST_PATH="${HOME}/Library/LaunchAgents/com.neryth.owner-backup-pull.plist"
LABEL=com.neryth.owner-backup-pull
DOMAIN="gui/$(id -u)"

for directory in "$INSTALL_ROOT" "$INSTALL_SCRIPTS" "$INSTALL_LIB" "$LOG_DIR" "$(dirname "$PLIST_PATH")"; do
    if [ -L "$directory" ]; then
        echo "❌ LaunchAgent installation directory must not be a symlink." >&2
        exit 1
    fi
    mkdir -p "$directory"
done
chmod 700 "$INSTALL_ROOT" "$INSTALL_SCRIPTS" "$INSTALL_LIB" "$LOG_DIR"

install -m 700 "${SCRIPT_DIR}/pull-encrypted-backup.sh" "${INSTALL_SCRIPTS}/pull-encrypted-backup.sh"
install -m 600 "${SCRIPT_DIR}/lib/backup-manifest.sh" "${INSTALL_LIB}/backup-manifest.sh"

PLIST_TEMP=$(mktemp "${HOME}/Library/LaunchAgents/.neryth-backup-pull.XXXXXX")
trap 'rm -f -- "$PLIST_TEMP"' EXIT
cat > "$PLIST_TEMP" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>${INSTALL_SCRIPTS}/pull-encrypted-backup.sh</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>StartInterval</key><integer>1800</integer>
  <key>StandardOutPath</key><string>${LOG_DIR}/backup-pull.log</string>
  <key>StandardErrorPath</key><string>${LOG_DIR}/backup-pull.error.log</string>
  <key>ProcessType</key><string>Background</string>
</dict>
</plist>
EOF
chmod 600 "$PLIST_TEMP"
plutil -lint "$PLIST_TEMP" >/dev/null

launchctl bootout "$DOMAIN" "$PLIST_PATH" >/dev/null 2>&1 || true
mv -f -- "$PLIST_TEMP" "$PLIST_PATH"
PLIST_TEMP=""
trap - EXIT
launchctl bootstrap "$DOMAIN" "$PLIST_PATH"

echo "✅ Owner Mac encrypted-backup pull LaunchAgent installed (every 30 minutes)."
