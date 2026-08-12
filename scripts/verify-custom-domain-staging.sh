#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BASE_URL="${CUSTOM_DOMAIN_STAGING_BASE_URL:-http://127.0.0.1:5173}"
EXPECTED_SHA="${NERYTH_RELEASE_EXPECTED_SHA:-}"
DOMAIN=""
DRY_RUN=1

usage() {
  echo "Usage: $0 --domain <hostname> [--expected-sha <full-sha>] [--dry-run|--execute]" >&2
}

while (($#)); do
  case "$1" in
    --domain) DOMAIN="${2:-}"; shift 2 ;;
    --expected-sha) EXPECTED_SHA="${2:-}"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    --execute) DRY_RUN=0; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage; exit 2 ;;
  esac
done

[[ -n "$DOMAIN" ]] || { echo "A domain is required." >&2; exit 2; }
[[ "$DOMAIN" != *"*"* && "$DOMAIN" != */* && "$DOMAIN" != *:* ]] || { echo "Wildcard, URL, and IP-like values are refused." >&2; exit 2; }
[[ "$EXPECTED_SHA" == "" || "$EXPECTED_SHA" =~ ^[0-9a-f]{40}$ ]] || { echo "Expected SHA must be a full hexadecimal commit." >&2; exit 2; }

node - "$DOMAIN" "$BASE_URL" <<'NODE'
const domain = process.argv[2];
const raw = process.argv[3];
let url;
try { url = new URL(raw); } catch { throw new Error('Staging base URL is invalid.'); }
if (!['http:', 'https:'].includes(url.protocol) || !['localhost', '127.0.0.1', '::1'].includes(url.hostname.toLowerCase()) || url.username || url.password) {
  throw new Error('Custom-domain staging refuses non-loopback targets.');
}
if (!domain || domain.length > 253 || domain.endsWith('.') || domain.includes('..')) throw new Error('Domain shape is invalid.');
NODE

if [[ "$DRY_RUN" == 0 ]]; then
  [[ "${CUSTOM_DOMAIN_STAGING_ENABLE:-}" == "1" ]] || { echo "Execute requires CUSTOM_DOMAIN_STAGING_ENABLE=1." >&2; exit 2; }
  [[ "$NODE_ENV" != "production" ]] || { echo "Production custom-domain mutation is forbidden in this script." >&2; exit 2; }
  [[ -n "$EXPECTED_SHA" ]] || { echo "Execute requires an exact expected SHA." >&2; exit 2; }
  [[ "$(git -C "$ROOT_DIR" rev-parse HEAD)" == "$EXPECTED_SHA" ]] || { echo "HEAD does not match expected SHA." >&2; exit 2; }
  [[ -z "$(git -C "$ROOT_DIR" status --porcelain --untracked-files=all)" ]] || { echo "Execute requires a clean worktree." >&2; exit 2; }
  echo "STAGING_EXTERNAL_GATE_REQUIRED: DNS/TLS provider readback is not executed by this local harness." >&2
  exit 3
fi

printf 'CUSTOM_DOMAIN_STAGING_DRY_RUN domain=%s base=loopback expected_sha=%s\n' "$DOMAIN" "${EXPECTED_SHA:-unset}"
