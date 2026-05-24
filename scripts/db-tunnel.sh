#!/usr/bin/env bash
# Neryth — SSH tunnel to self-hosted Postgres
# Forwards local port (default 5433) → remote Postgres (default 5432).
# Use autossh if installed (auto-reconnect on drop), fallback to ssh.
#
# Usage:
#   ./scripts/db-tunnel.sh           # foreground
#   ./scripts/db-tunnel.sh &         # background
#   pkill -f 'ssh.*5433:localhost:5432'   # to stop
#
# Reads from .env.claude (if present) or environment.

set -euo pipefail

# Load .env.claude if present (silently)
if [ -f "$(dirname "$0")/../.env.claude" ]; then
  # shellcheck disable=SC1090
  set -o allexport
  source "$(dirname "$0")/../.env.claude"
  set +o allexport
fi

SSH_HOST="${NERYTH_DB_HOST:?NERYTH_DB_HOST not set — set in .env.claude or environment}"
SSH_USER="${NERYTH_DB_SSH_USER:?NERYTH_DB_SSH_USER not set}"
LOCAL_PORT="${NERYTH_DB_LOCAL_PORT:-5433}"
REMOTE_PORT="${NERYTH_DB_REMOTE_PORT:-5432}"

# Check if port already forwarded
if lsof -iTCP:"${LOCAL_PORT}" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "Port ${LOCAL_PORT} already in use — tunnel may already be open."
  echo "Test with: psql postgresql://USER:PASS@localhost:${LOCAL_PORT}/neryth -c 'SELECT 1'"
  exit 0
fi

echo "Opening SSH tunnel: localhost:${LOCAL_PORT} → ${SSH_USER}@${SSH_HOST}:${REMOTE_PORT}"

if command -v autossh >/dev/null 2>&1; then
  exec autossh -M 0 -N \
    -o "ServerAliveInterval 30" \
    -o "ServerAliveCountMax 3" \
    -o "ExitOnForwardFailure yes" \
    -L "${LOCAL_PORT}:localhost:${REMOTE_PORT}" \
    "${SSH_USER}@${SSH_HOST}"
else
  echo "WARN: autossh not found — falling back to plain ssh (no auto-reconnect)."
  echo "      Install with: brew install autossh"
  exec ssh -N \
    -o "ServerAliveInterval 30" \
    -o "ServerAliveCountMax 3" \
    -o "ExitOnForwardFailure yes" \
    -L "${LOCAL_PORT}:localhost:${REMOTE_PORT}" \
    "${SSH_USER}@${SSH_HOST}"
fi
