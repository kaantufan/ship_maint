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
  server-switch-admin-control-plane-transfer.sh MODE --expected-sha FULL_SHA [--target FIXED_DB] --finalize-signatures --request-id REQUEST_ID
  server-switch-admin-control-plane-transfer.sh --export-sign-request --request-id REQUEST_ID
  server-switch-admin-control-plane-transfer.sh --export-sign-payload --request-id REQUEST_ID --payload-index INDEX
  server-switch-admin-control-plane-transfer.sh --stage-signature --request-id REQUEST_ID --payload-index INDEX

MODE is exactly one of:
  --capture-hostinger
  --capture-datahost
  --prepare-target
  --assemble-target
  --verify-target
  --prepare-reverse-rollback

An unsigned plan first returns SIGNATURE_REQUIRED. Only after the owner-Mac
signature is finalized does the read-only plan print its one-time approval
token. A mutation likewise returns SIGNATURE_REQUIRED until every encrypted
artifact and mode receipt signature has been finalized. Target modes require:
  neryth_cutover_rehearsal | neryth_cutover_final
  neryth_reverse_rehearsal | neryth_reverse_final
USAGE
}

MODE=''
EXPECTED_SHA=''
TARGET=''
APPROVAL_TOKEN=''
REQUEST_ID=''
FINALIZE_SIGNATURES=false
EXPORT_SIGN_REQUEST=false
EXPORT_SIGN_PAYLOAD=false
STAGE_SIGNATURE=false
PAYLOAD_INDEX=''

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
    --request-id)
      (($# >= 2)) || { usage >&2; exit 2; }
      [[ -z "$REQUEST_ID" ]] || { usage >&2; exit 2; }
      REQUEST_ID="$2"
      shift
      ;;
    --finalize-signatures)
      [[ "$FINALIZE_SIGNATURES" == false ]] || { usage >&2; exit 2; }
      FINALIZE_SIGNATURES=true
      ;;
    --export-sign-request)
      [[ "$EXPORT_SIGN_REQUEST" == false ]] || { usage >&2; exit 2; }
      EXPORT_SIGN_REQUEST=true
      ;;
    --export-sign-payload)
      [[ "$EXPORT_SIGN_PAYLOAD" == false ]] || { usage >&2; exit 2; }
      EXPORT_SIGN_PAYLOAD=true
      ;;
    --stage-signature)
      [[ "$STAGE_SIGNATURE" == false ]] || { usage >&2; exit 2; }
      STAGE_SIGNATURE=true
      ;;
    --payload-index)
      (($# >= 2)) || { usage >&2; exit 2; }
      [[ -z "$PAYLOAD_INDEX" ]] || { usage >&2; exit 2; }
      PAYLOAD_INDEX="$2"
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

[[ -z "$REQUEST_ID" || "$REQUEST_ID" =~ ^[a-f0-9]{64}$ ]] || { usage >&2; exit 2; }
if [[ "$EXPORT_SIGN_REQUEST" == true || "$EXPORT_SIGN_PAYLOAD" == true || "$STAGE_SIGNATURE" == true ]]; then
  export_action_count=0
  if [[ "$EXPORT_SIGN_REQUEST" == true ]]; then ((export_action_count+=1)); fi
  if [[ "$EXPORT_SIGN_PAYLOAD" == true ]]; then ((export_action_count+=1)); fi
  if [[ "$STAGE_SIGNATURE" == true ]]; then ((export_action_count+=1)); fi
  [[ "$FINALIZE_SIGNATURES" == false && "$export_action_count" == 1 \
    && -z "$MODE" && -z "$EXPECTED_SHA" && -z "$TARGET" && -z "$APPROVAL_TOKEN" \
    && -n "$REQUEST_ID" ]] || { usage >&2; exit 2; }
  if [[ "$EXPORT_SIGN_REQUEST" == true ]]; then
    [[ -z "$PAYLOAD_INDEX" ]] || { usage >&2; exit 2; }
  else
    [[ "$PAYLOAD_INDEX" =~ ^(0|[1-9]|1[0-5])$ ]] || { usage >&2; exit 2; }
  fi
  [[ -x "$NODE" && -f "$CONTROL" && ! -L "$CONTROL" ]] || {
    echo 'ERROR: fixed admin cutover control executable is unavailable.' >&2
    exit 1
  }
  if [[ "$EXPORT_SIGN_REQUEST" == true ]]; then
    exec /usr/bin/node "$CONTROL" --export-sign-request "$REQUEST_ID"
  fi
  if [[ "$EXPORT_SIGN_PAYLOAD" == true ]]; then
    exec /usr/bin/node "$CONTROL" --export-sign-payload "$REQUEST_ID" "$PAYLOAD_INDEX"
  fi
  exec /usr/bin/node "$CONTROL" --stage-signature "$REQUEST_ID" "$PAYLOAD_INDEX"
fi

[[ -z "$PAYLOAD_INDEX" ]] || { usage >&2; exit 2; }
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
if [[ "$FINALIZE_SIGNATURES" == true ]]; then
  [[ -z "$APPROVAL_TOKEN" && -n "$REQUEST_ID" ]] || { usage >&2; exit 2; }
else
  [[ -z "$REQUEST_ID" ]] || { usage >&2; exit 2; }
fi
[[ -x "$NODE" && -f "$CONTROL" && ! -L "$CONTROL" ]] || {
  echo 'ERROR: fixed admin cutover control executable is unavailable.' >&2
  exit 1
}

if [[ "$FINALIZE_SIGNATURES" == true ]]; then
  arguments=(--control-finalize "$MODE" --expected-sha "$EXPECTED_SHA" --request-id "$REQUEST_ID")
else
  arguments=(--control "$MODE" --expected-sha "$EXPECTED_SHA")
fi
[[ -z "$TARGET" ]] || arguments+=(--target "$TARGET")
[[ -z "$APPROVAL_TOKEN" ]] || arguments+=(--apply "$APPROVAL_TOKEN")
exec /usr/bin/node "$CONTROL" "${arguments[@]}"
