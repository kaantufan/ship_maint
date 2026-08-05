#!/usr/bin/env node

import { readFile, readdir } from 'node:fs/promises';
import { extname, join, relative, resolve } from 'node:path';

const root = resolve(new URL('../..', import.meta.url).pathname);
const roots = ['docs/mobile-v1', 'stress-test/mobile-v1', 'scripts/mobile-security'];
const files = [];
async function walk(path) {
  for (const entry of await readdir(path, { withFileTypes: true })) {
    const child = join(path, entry.name);
    if (entry.isDirectory()) await walk(child);
    else files.push(child);
  }
}
for (const path of roots) await walk(join(root, path));

const errors = [];
const detectorSources = new Set([
  'scripts/mobile-security/validate-store-metadata.mjs',
  'scripts/mobile-security/validate-artifact-attestation.mjs',
  'scripts/mobile-security/scan-secrets.sh',
  'scripts/mobile-security/validate-task7-artifacts.mjs',
  'stress-test/mobile-v1/mobile-capacity.js',
]);
const placeholder = /(?:\bTODO\b|\bTBD\b|\bFIXME\b|\bREPLACE_ME\b|lorem ipsum)/iu;
const secrets = /(?:-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|\bsk-(?:live|proj)-[A-Za-z0-9_-]{12,}|\bAKIA[0-9A-Z]{16}\b|\bgh[opsu]_[A-Za-z0-9]{30,}|\bxox[baprs]-[A-Za-z0-9-]{20,})/u;
for (const file of files) {
  const rel = relative(root, file);
  const raw = await readFile(file, 'utf8');
  if (extname(file) === '.json') {
    try { JSON.parse(raw); } catch (error) { errors.push(`${rel}: invalid JSON (${error.message})`); }
  }
  if (!detectorSources.has(rel) && placeholder.test(raw)) errors.push(`${rel}: placeholder text`);
  if (!detectorSources.has(rel) && secrets.test(raw)) errors.push(`${rel}: resembles a live secret`);
}
if (errors.length) {
  console.error(`FAIL: Task 7 artifact validation found ${errors.length} issue(s):`);
  for (const error of errors) console.error(`- ${error}`);
  process.exit(1);
}
console.log(`PASS: ${files.length} Task 7 artifact(s), JSON parse, no placeholder text, no high-signal live-secret pattern`);
