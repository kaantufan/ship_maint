#!/usr/bin/env bash
# Selective, admin-only control-plane transfer for a fresh Hostinger database.
# No tenant, provider, session, queue, upload, RAG, or migration-ledger row is copied.

set +x +v
unset PS4
set -euo pipefail
umask 077
unset BASH_ENV ENV CDPATH GLOBIGNORE NODE_OPTIONS NODE_PATH LD_PRELOAD \
  LD_LIBRARY_PATH DYLD_INSERT_LIBRARIES DYLD_LIBRARY_PATH DOCKER_HOST \
  DOCKER_CONTEXT DOCKER_CONFIG

SCRIPT_DIR="$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)"
readonly SCRIPT_DIR
readonly CONTROL="${SCRIPT_DIR}/verify-admin-control-plane-cutover-receipt.cjs"
readonly NODE=/usr/bin/node

usage() {
  cat <<'USAGE'
Usage:
  server-switch-admin-control-plane-transfer.sh MODE --expected-sha FULL_SHA [--target FIXED_DB]
  server-switch-admin-control-plane-transfer.sh MODE --expected-sha FULL_SHA [--target FIXED_DB] --apply APPROVAL_TOKEN

MODE is exactly one of:
  --capture-hostinger
  --capture-datahost
  --prepare-target
  --assemble-target
  --verify-target
  --prepare-reverse-rollback

Without --apply the command performs read-only planning and prints the exact
one-time approval token. Target modes require one of the fixed database names:
  neryth_cutover_rehearsal | neryth_cutover_final
  neryth_reverse_rehearsal | neryth_reverse_final
USAGE
}

MODE=''
EXPECTED_SHA=''
TARGET=''
APPROVAL_TOKEN=''

while (($#)); do
  case "$1" in
    --capture-hostinger|--capture-datahost|--prepare-target|--assemble-target|--verify-target|--prepare-reverse-rollback)
      [[ -z "$MODE" ]] || { usage >&2; exit 2; }
      MODE="${1#--}"
      ;;
    --expected-sha)
      (($# >= 2)) || { usage >&2; exit 2; }
      EXPECTED_SHA="$2"
      shift
      ;;
    --target)
      (($# >= 2)) || { usage >&2; exit 2; }
      TARGET="$2"
      shift
      ;;
    --apply)
      (($# >= 2)) || { usage >&2; exit 2; }
      APPROVAL_TOKEN="$2"
      shift
      ;;
    -h|--help)
      (($# == 1)) || { usage >&2; exit 2; }
      usage
      exit 0
      ;;
    *) usage >&2; exit 2 ;;
  esac
  shift
done

[[ -n "$MODE" && "$EXPECTED_SHA" =~ ^[a-f0-9]{40}$ ]] || { usage >&2; exit 2; }
case "$MODE" in
  capture-hostinger|capture-datahost)
    [[ -z "$TARGET" ]] || { usage >&2; exit 2; }
    ;;
  prepare-target|assemble-target|verify-target|prepare-reverse-rollback)
    case "$TARGET" in
      neryth_cutover_rehearsal|neryth_cutover_final|neryth_reverse_rehearsal|neryth_reverse_final) ;;
      *) usage >&2; exit 2 ;;
    esac
    ;;
esac
[[ -z "$APPROVAL_TOKEN" || "$APPROVAL_TOKEN" =~ ^[a-f0-9]{64}$ ]] || { usage >&2; exit 2; }
[[ -x "$NODE" && -f "$CONTROL" && ! -L "$CONTROL" ]] || {
  echo 'ERROR: fixed admin cutover control executable is unavailable.' >&2
  exit 1
}

arguments=(--control "$MODE" --expected-sha "$EXPECTED_SHA")
[[ -z "$TARGET" ]] || arguments+=(--target "$TARGET")
[[ -z "$APPROVAL_TOKEN" ]] || arguments+=(--apply "$APPROVAL_TOKEN")
exec /usr/bin/node "$CONTROL" "${arguments[@]}"
