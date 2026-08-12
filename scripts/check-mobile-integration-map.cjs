#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const mapIndex = process.argv.indexOf('--map');
const mapPath = mapIndex >= 0 ? process.argv[mapIndex + 1] : path.join(root, 'docs/reports/neryth-prod-12aug/mobile-commit-integration-map.md');
const mobileRepo = process.env.NERYTH_MOBILE_REPO || '/Users/kaantufan/Desktop/neryth-mobile-v1';
const order = ['shared', 'schema', 'auth/device', 'sync', 'attachment', 'field operations', 'ops', 'native runtime', 'e2e/build'];
const forbidden = /git\s+merge\s+codex\/mobile-app-v1|whatsapp|billing|payment|telemetry|sensor|ocr/i;

function fail(message) { console.error(`MOBILE_INTEGRATION_MAP_FAILED: ${message}`); process.exit(1); }
if (!mapPath || !fs.existsSync(mapPath)) fail('map file missing');
const source = fs.readFileSync(mapPath, 'utf8');
if (forbidden.test(source)) fail('wholesale merge or excluded capability found');
const rows = source.split('\n').filter((line) => line.trim().startsWith('|')).slice(2);
if (rows.length < 5) fail('at least five immutable candidates are required');
let previousRank = -1;
const seen = new Set();
for (const [index, line] of rows.entries()) {
  const cells = line.split('|').slice(1, -1).map((cell) => cell.trim().replace(/`/g, ''));
  if (cells.length !== 8) fail(`row ${index + 3} must have 8 columns`);
  const [sha, category, depends, paths, migration, evidence, security, decision] = cells;
  if (!/^[0-9a-f]{40}$/.test(sha)) fail(`row ${index + 3} has non-immutable SHA: ${sha}`);
  if (seen.has(sha)) fail(`duplicate SHA: ${sha}`);
  seen.add(sha);
  const rank = order.indexOf(category);
  if (rank < 0) fail(`unknown category: ${category}`);
  if (rank < previousRank) fail(`dependency order regresses at row ${index + 3}`);
  previousRank = rank;
  for (const value of [depends, paths, migration, evidence, security, decision]) if (!value) fail(`row ${index + 3} has an empty contract column`);
  if (fs.existsSync(path.join(mobileRepo, '.git'))) {
    try { execFileSync('git', ['-C', mobileRepo, 'cat-file', '-e', `${sha}^{commit}`], { stdio: 'ignore' }); }
    catch { fail(`SHA not found in mobile repository: ${sha}`); }
  }
}
console.log(`MOBILE_INTEGRATION_MAP_OK candidates=${rows.length} mobileRepo=${mobileRepo}`);
