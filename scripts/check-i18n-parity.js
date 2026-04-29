#!/usr/bin/env node
// Faz 5: CI guard — ensures every locale has the same keys as EN.
// Exits non-zero if any locale is missing keys. Run from repo root:
//   node scripts/check-i18n-parity.js
const fs = require('fs');
const path = require('path');

const LOCALES_DIR = path.join(__dirname, '..', 'frontend', 'src', 'i18n', 'locales');
const BASE = 'en';
const LANGS = ['tr', 'en', 'ar', 'de', 'es', 'fr', 'ja', 'ko', 'pt', 'ru', 'zh'];

function flatten(obj, prefix = '') {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    const p = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      Object.assign(out, flatten(v, p));
    } else {
      out[p] = v;
    }
  }
  return out;
}

const baseFlat = flatten(JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, `${BASE}.json`))));
const baseKeys = new Set(Object.keys(baseFlat));

let hasMissing = false;
console.log(`Base (${BASE}): ${baseKeys.size} keys\n`);

for (const lang of LANGS) {
  if (lang === BASE) continue;
  const flat = flatten(JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, `${lang}.json`))));
  const keys = new Set(Object.keys(flat));
  const missing = [...baseKeys].filter((k) => !keys.has(k));
  const extra = [...keys].filter((k) => !baseKeys.has(k));

  const status = missing.length === 0 ? '✅' : '❌';
  console.log(`${status} ${lang}: ${keys.size} keys, missing ${missing.length}, extra ${extra.length}`);

  if (missing.length > 0) {
    hasMissing = true;
    console.log('   First 5 missing:', missing.slice(0, 5).join(', '));
  }
}

if (hasMissing) {
  console.error('\n❌ i18n parity check FAILED');
  process.exit(1);
}
console.log('\n✅ i18n parity check passed');
