#!/usr/bin/env node

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, readlinkSync } from 'node:fs';
import { resolve } from 'node:path';

const patterns = [
  ['private-key', /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/gu],
  ['openai-key', /\bsk-(?:live|proj)-[A-Za-z0-9_-]{12,}\b/gu],
  ['aws-access-key', /\bAKIA[0-9A-Z]{16}\b/gu],
  ['github-token', /\bgh[opsu]_[A-Za-z0-9]{30,}\b/gu],
  ['slack-token', /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/gu],
];

// Existing AI redaction tests intentionally share one synthetic key-shaped fixture.
// The exception is bound to both its exact value digest and reviewed fixture paths.
const knownSyntheticSecretFingerprints = new Map([
  ['backend/src/services/ai/chatService.test.ts', new Set(['02d41c2e58900657c03c400f7698d93f55edb7558ba2819d0b66df821505df52'])],
  ['backend/src/services/ai/embeddingService.test.ts', new Set(['02d41c2e58900657c03c400f7698d93f55edb7558ba2819d0b66df821505df52'])],
  ['backend/src/services/ai/providerDataBoundary.test.ts', new Set(['02d41c2e58900657c03c400f7698d93f55edb7558ba2819d0b66df821505df52'])],
]);

export function scanRepository(repositoryRoot) {
  const root = resolve(repositoryRoot);
  const output = execFileSync('git', ['-C', root, 'ls-files', '--cached', '--others', '--exclude-standard', '-z']);
  const files = output.toString('utf8').split('\0').filter(Boolean);
  const findings = [];
  const unreadable = [];
  for (const file of files) {
    const path = resolve(root, file);
    let value;
    try {
      if (existsSync(path)) {
        const stat = lstatSync(path);
        value = stat.isSymbolicLink() ? readlinkSync(path, 'utf8') : readFileSync(path, 'utf8');
      } else {
        value = execFileSync('git', ['-C', root, 'show', `:${file}`], { encoding: 'utf8' });
      }
    } catch {
      unreadable.push(file);
      continue;
    }
    for (const [kind, pattern] of patterns) {
      pattern.lastIndex = 0;
      for (const match of value.matchAll(pattern)) {
        const fingerprint = createHash('sha256').update(match[0]).digest('hex');
        if (!knownSyntheticSecretFingerprints.get(file)?.has(fingerprint)) findings.push({ file, kind });
      }
    }
  }
  return { files: files.length, findings, unreadable };
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)) {
  const root = process.argv[2];
  if (!root) {
    console.error('Usage: scan-secrets.mjs REPOSITORY_ROOT');
    process.exit(2);
  }
  try {
    const result = scanRepository(root);
    if (result.unreadable.length > 0) {
      console.error(`FAIL: ${result.unreadable.length} tracked/unignored file(s) could not be scanned`);
      for (const file of result.unreadable) console.error(`- ${file}: unreadable`);
      process.exit(1);
    }
    if (result.findings.length > 0) {
      console.error(`FAIL: ${result.findings.length} high-signal secret candidate(s); values are intentionally suppressed`);
      for (const finding of result.findings) console.error(`- ${finding.file}: ${finding.kind}`);
      process.exit(1);
    }
    console.log(`PASS: ${result.files} tracked/unignored file(s), no high-signal live-secret pattern (secret values never printed)`);
  } catch (error) {
    console.error(`FAIL: secret scan could not start: ${error.message}`);
    process.exit(1);
  }
}
