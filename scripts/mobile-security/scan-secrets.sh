#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
export SECRET_SCAN_ROOT="$REPO_ROOT"

node <<'NODE'
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');

const root = process.env.SECRET_SCAN_ROOT;
const output = execFileSync('git', ['-C', root, 'ls-files', '--cached', '--others', '--exclude-standard', '-z']);
const files = output.toString('utf8').split('\0').filter(Boolean);
const detectorSources = new Set([
  'scripts/mobile-security/scan-secrets.sh',
  'scripts/mobile-security/validate-store-metadata.mjs',
  'scripts/mobile-security/validate-artifact-attestation.mjs',
  'stress-test/mobile-v1/mobile-capacity.js',
]);
const patterns = [
  ['private-key', /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/u],
  ['openai-key', /\bsk-(?:live|proj)-[A-Za-z0-9_-]{12,}\b/u],
  ['aws-access-key', /\bAKIA[0-9A-Z]{16}\b/u],
  ['github-token', /\bgh[opsu]_[A-Za-z0-9]{30,}\b/u],
  ['slack-token', /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/u],
];
// Existing AI redaction tests intentionally share one synthetic key-shaped fixture.
// Bind the exception to the exact value digest instead of skipping test files.
const knownSyntheticSecretFingerprints = new Set([
  '02d41c2e58900657c03c400f7698d93f55edb7558ba2819d0b66df821505df52',
]);
const findings = [];
for (const file of files) {
  if (detectorSources.has(file)) continue;
  let value;
  try { value = readFileSync(resolve(root, file), 'utf8'); } catch { continue; }
  for (const [kind, pattern] of patterns) {
    const globalPattern = new RegExp(pattern.source, `${pattern.flags}g`);
    for (const match of value.matchAll(globalPattern)) {
      const fingerprint = createHash('sha256').update(match[0]).digest('hex');
      if (!knownSyntheticSecretFingerprints.has(fingerprint)) findings.push({ file, kind });
    }
  }
}
if (findings.length) {
  console.error(`FAIL: ${findings.length} high-signal secret candidate(s); values are intentionally suppressed`);
  for (const finding of findings) console.error(`- ${finding.file}: ${finding.kind}`);
  process.exit(1);
}
console.log(`PASS: ${files.length} tracked/unignored file(s), no high-signal live-secret pattern (secret values never printed)`);
NODE
