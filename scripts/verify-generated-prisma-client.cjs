#!/usr/bin/env node
'use strict';

const { createHash, timingSafeEqual } = require('node:crypto');
const { lstatSync, readFileSync } = require('node:fs');

function fail(message) {
  process.stderr.write(`Generated Prisma client precondition failed: ${message}\n`);
  process.exit(1);
}

if (process.argv.length !== 4) {
  fail('expected source and generated schema paths');
}

const [sourcePath, generatedPath] = process.argv.slice(2);

function readRegularFile(filePath, label) {
  let stat;
  try {
    stat = lstatSync(filePath);
  } catch {
    fail(`${label} schema is missing`);
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    fail(`${label} schema must be a regular non-symlink file`);
  }
  return readFileSync(filePath);
}

const source = readRegularFile(sourcePath, 'source');
const generated = readRegularFile(generatedPath, 'generated client');
if (source.length !== generated.length || !timingSafeEqual(source, generated)) {
  fail('generated client schema is stale; run the approved exact backend install/generate preparation');
}

const digest = createHash('sha256').update(source).digest('hex');
process.stdout.write(`PRISMA_CLIENT_SCHEMA_MATCH sha256=${digest}\n`);
