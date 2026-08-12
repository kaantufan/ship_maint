#!/usr/bin/env bash
set -euo pipefail

# Guarded staging acceptance entrypoint. It intentionally does not provision
# data, contact a provider, launch a browser, or mutate deployment state. A
# future live runner must be added behind a separate reviewed implementation;
# accepting live-looking environment variables here is not sufficient proof.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
MODE="static"
REPORT_PATH=""
EXPECTED_SHA="${NERYTH_AUTH_MAIL_EXPECTED_SHA:-}"

usage() {
  cat <<'USAGE'
Usage: scripts/run-auth-mail-acceptance.sh [--mode static|live] [--report PATH]

Default mode emits a secret-free PARTIAL_STATIC_ONLY evidence envelope. Live
mode is deliberately refused until a separately reviewed external runner is
installed and explicitly enabled.
USAGE
}

while (($# > 0)); do
  case "$1" in
    --mode)
      [[ $# -ge 2 ]] || { usage >&2; exit 64; }
      MODE="$2"
      shift 2
      ;;
    --report)
      [[ $# -ge 2 ]] || { usage >&2; exit 64; }
      REPORT_PATH="$2"
      shift 2
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    *)
      usage >&2
      exit 64
      ;;
  esac
done

CURRENT_SHA="$(git -C "$ROOT_DIR" rev-parse --verify HEAD^{commit} 2>/dev/null || true)"

emit_evidence() {
  local status="$1"
  local reason="${2:-}"
  local exit_code="${3:-0}"
  local report_path="$REPORT_PATH"
  node - "$status" "$reason" "$MODE" "$CURRENT_SHA" "${EXPECTED_SHA:-$CURRENT_SHA}" "$report_path" "$ROOT_DIR" "${NERYTH_AUTH_MAIL_ALLOW_TEST_REPORT:-0}" <<'NODE'
const fs = require('node:fs');
const path = require('node:path');

const [status, reason, mode, releaseSha, expectedSha, reportPath, rootDir, allowTestReport] = process.argv.slice(2);
const generatedAt = new Date().toISOString();
const isSha = (value) => /^[a-f0-9]{40}$/.test(value);
const evidence = {
  schema_version: 1,
  kind: 'auth-mail-staging-acceptance',
  status,
  mode,
  release_sha: releaseSha,
  expected_sha: expectedSha,
  generated_at: generatedAt,
  reason: reason || null,
  external_writes: false,
  cleanup: 'NOT_RUN',
  external: {
    database: 'SKIPPED_UNAVAILABLE',
    mail_provider: 'SKIPPED_UNAVAILABLE',
    browser: 'SKIPPED_UNAVAILABLE',
  },
  events: status === 'PARTIAL_STATIC_ONLY'
    ? [
      { name: 'disposable_data_provision', status: 'skipped', reason: 'DATABASE_UNAVAILABLE' },
      { name: 'mail_provider_delivery_feedback', status: 'skipped', reason: 'MAIL_PROVIDER_UNAVAILABLE' },
      { name: 'browser_auth_mail_lifecycle', status: 'skipped', reason: 'BROWSER_UNAVAILABLE' },
    ]
    : [],
  safety: {
    secrets_logged: false,
    raw_addresses_logged: false,
    tokens_logged: false,
    deployment_mutation: false,
  },
};

if (!isSha(releaseSha)) {
  evidence.status = 'FAILED_GUARD';
  evidence.reason = 'HEAD_SHA_UNAVAILABLE';
}

const serialized = `${JSON.stringify(evidence, null, 2)}\n`;
if (/Bearer\s|refreshToken|setupToken|csrf-token/i.test(serialized)
  || /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(serialized)) {
  throw new Error('Static evidence redaction invariant failed.');
}

if (reportPath) {
  const absolute = path.isAbsolute(reportPath) ? path.normalize(reportPath) : path.resolve(rootDir, reportPath);
  const approved = path.normalize(path.join(rootDir, 'docs/reports/neryth-prod-12aug/phase-a-auth-mail.md'));
  if (allowTestReport !== '1' && absolute !== approved) {
    throw new Error('Report path is outside the approved phase-A report location.');
  }
  const parent = path.dirname(absolute);
  const parentStat = fs.lstatSync(parent);
  if (!parentStat.isDirectory() || parentStat.isSymbolicLink()) {
    throw new Error('Report parent must be an existing real directory.');
  }
  const report = [
    '# Phase A — Auth/mail staging acceptance',
    '',
    `- Status: **${evidence.status}**`,
    `- Release SHA observed at run time: \`${evidence.release_sha}\``,
    `- Expected SHA: \`${evidence.expected_sha}\``,
    `- Generated at (UTC): ${evidence.generated_at}`,
    '- External writes: **false**',
    '- Cleanup: **NOT_RUN** (no disposable data was allocated)',
    '',
    '## Evidence boundary',
    '',
    'The guarded runner did not contact PostgreSQL, a mail provider, a browser, DNS, deployment, or production data. It therefore cannot claim register, invite, verify, workspace-select, forgot/reset, password-change, disable, delete, delivery, bounce, or webhook acceptance.',
    '',
    'Each unavailable external dependency is recorded as an explicit skip. No credential, raw address, token, cookie, or provider payload is emitted.',
    '',
    '## External gates',
    '',
    '| Gate | Result |',
    '| --- | --- |',
    '| Disposable DB/company/user/facility | SKIPPED_UNAVAILABLE |',
    '| Approved test inbox/provider feedback | SKIPPED_UNAVAILABLE |',
    '| Real browser lifecycle | SKIPPED_UNAVAILABLE |',
    '| Deployment/DNS/provider/store/live data | NOT_RUN |',
    '',
    '## Required next run',
    '',
    'Run only with an approved disposable environment, owner readback, test inbox/provider webhook signature evidence, and a real Playwright browser. A later runner must bind every result to an immutable expected SHA and fail closed on cleanup or evidence mismatch.',
    '',
  ].join('\n');
  const descriptor = fs.openSync(absolute, 'wx', 0o600);
  try {
    fs.writeFileSync(descriptor, report, { encoding: 'utf8' });
    fs.fchmodSync(descriptor, 0o600);
  } finally {
    fs.closeSync(descriptor);
  }
}

process.stdout.write(serialized);
process.exitCode = evidence.status === 'PARTIAL_STATIC_ONLY' ? 0 : 1;
NODE
  return "$exit_code"
}

if [[ ! "$CURRENT_SHA" =~ ^[a-f0-9]{40}$ ]]; then
  EXPECTED_SHA="${EXPECTED_SHA:-unknown}"
  emit_evidence "FAILED_GUARD" "HEAD_SHA_UNAVAILABLE" 1
  exit 1
fi

if [[ -z "$EXPECTED_SHA" ]]; then
  EXPECTED_SHA="$CURRENT_SHA"
elif [[ ! "$EXPECTED_SHA" =~ ^[a-f0-9]{40}$ ]]; then
  emit_evidence "FAILED_GUARD" "EXPECTED_SHA_INVALID" 1
  exit 1
elif [[ "$EXPECTED_SHA" != "$CURRENT_SHA" ]]; then
  emit_evidence "FAILED_GUARD" "EXPECTED_SHA_MISMATCH" 1
  exit 1
fi

case "$MODE" in
  static)
    emit_evidence "PARTIAL_STATIC_ONLY" "EXTERNAL_ACCEPTANCE_NOT_AVAILABLE" 0
    ;;
  live)
    # Do not let an environment variable turn this placeholder into a live
    # mutation path. Live acceptance needs a separate review and runner.
    emit_evidence "BLOCKED_EXTERNAL_PREREQUISITES" "LIVE_ACCEPTANCE_DISABLED" 1
    exit 1
    ;;
  *)
    emit_evidence "FAILED_GUARD" "MODE_INVALID" 1
    exit 1
    ;;
esac
