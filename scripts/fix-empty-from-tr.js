#!/usr/bin/env node
// One-shot helper: copy TR values into empty strings of given locales.
// Usage: node scripts/fix-empty-from-tr.js es zh ru
const fs = require('fs');
const path = require('path');
const LOCALES_DIR = path.join(__dirname, '..', 'frontend', 'src', 'i18n', 'locales');

function flatten(obj, prefix = '') {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    const p = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) Object.assign(out, flatten(v, p));
    else out[p] = v;
  }
  return out;
}
function unflatten(flat) {
  const out = {};
  for (const [key, value] of Object.entries(flat)) {
    const parts = key.split('.');
    let cur = out;
    for (let i = 0; i < parts.length - 1; i++) {
      const p = parts[i];
      if (typeof cur[p] !== 'object' || cur[p] === null || Array.isArray(cur[p])) cur[p] = {};
      cur = cur[p];
    }
    cur[parts[parts.length - 1]] = value;
  }
  return out;
}

const targets = process.argv.slice(2);
if (targets.length === 0) { console.error('Usage: node scripts/fix-empty-from-tr.js <lang1> <lang2> ...'); process.exit(1); }

const trFlat = flatten(JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, 'tr.json'), 'utf8')));

for (const lang of targets) {
  const filePath = path.join(LOCALES_DIR, `${lang}.json`);
  const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  const flat = flatten(data);
  let filled = 0;
  for (const [k, v] of Object.entries(flat)) {
    if (v === '' && trFlat[k] !== undefined && trFlat[k] !== '') {
      flat[k] = trFlat[k];
      filled++;
    }
  }
  fs.writeFileSync(filePath, JSON.stringify(unflatten(flat), null, 2) + '\n', 'utf8');
  console.log(`  ✅ ${lang}: filled ${filled} empty keys from TR`);
}
