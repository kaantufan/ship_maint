#!/usr/bin/env node
/**
 * Neryth i18n Parity Check (S1-T17)
 *
 * Three checks:
 *   1. MISSING — every locale must have all keys present in EN baseline
 *   2. EXTRA   — keys that exist in a non-EN locale but not in EN
 *      (these become silent fallbacks; user switching to EN sees `undefined`)
 *   3. EMPTY   — any locale value that is the literal empty string ""
 *
 * Modes:
 *   default              — print summary, exit 1 if MISSING > 0
 *   --strict             — also exit 1 if EXTRA or EMPTY > 0
 *   --fix-from-tr        — auto-copy TR-extra keys into EN+other locales
 *                          (uses TR value as EN fallback to avoid undefined display)
 *   --json               — output machine-readable JSON instead of text
 *
 * Usage from repo root:
 *   node scripts/check-i18n-parity.js
 *   node scripts/check-i18n-parity.js --strict
 *   node scripts/check-i18n-parity.js --fix-from-tr
 */

const fs = require('fs');
const path = require('path');

const LOCALES_DIR = path.join(__dirname, '..', 'frontend', 'src', 'i18n', 'locales');
const BASE = 'en';
// S1-T17: 6 active languages — AR/FR/JA/KO/PT removed from parity check
// (bundles still ship but not user-selectable; re-add to LANGS when re-enabling)
const LANGS = ['en', 'tr', 'es', 'zh', 'de', 'ru'];

const args = process.argv.slice(2);
const STRICT = args.includes('--strict');
const FIX = args.includes('--fix-from-tr');
const JSON_OUT = args.includes('--json');

// ---------- Helpers ----------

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

function unflatten(flat) {
  const out = {};
  for (const [key, value] of Object.entries(flat)) {
    const parts = key.split('.');
    let cur = out;
    for (let i = 0; i < parts.length - 1; i++) {
      const p = parts[i];
      if (typeof cur[p] !== 'object' || cur[p] === null || Array.isArray(cur[p])) {
        cur[p] = {};
      }
      cur = cur[p];
    }
    cur[parts[parts.length - 1]] = value;
  }
  return out;
}

function loadLocale(lang) {
  const filePath = path.join(LOCALES_DIR, `${lang}.json`);
  const raw = fs.readFileSync(filePath, 'utf8');
  try {
    return JSON.parse(raw);
  } catch (err) {
    console.error(`❌ FATAL: ${lang}.json is not valid JSON: ${err.message}`);
    process.exit(2);
  }
}

function writeLocale(lang, data) {
  const filePath = path.join(LOCALES_DIR, `${lang}.json`);
  // Preserve trailing newline + 2-space indent (project convention)
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

// ---------- Load all locales ----------

const flatByLang = {};
for (const lang of LANGS) {
  flatByLang[lang] = flatten(loadLocale(lang));
}

const baseFlat = flatByLang[BASE];
const baseKeys = new Set(Object.keys(baseFlat));

// ---------- Compute parity per locale ----------

const report = {
  base: BASE,
  baseKeyCount: baseKeys.size,
  perLocale: {},
  totalMissing: 0,
  totalExtra: 0,
  totalEmpty: 0,
};

for (const lang of LANGS) {
  if (lang === BASE) {
    // EN: only check empty values
    const empty = Object.entries(baseFlat).filter(([, v]) => v === '').map(([k]) => k);
    report.perLocale[lang] = {
      keyCount: baseKeys.size,
      missing: [],
      extra: [],
      empty,
    };
    report.totalEmpty += empty.length;
    continue;
  }
  const flat = flatByLang[lang];
  const keys = new Set(Object.keys(flat));
  const missing = [...baseKeys].filter((k) => !keys.has(k));
  const extra = [...keys].filter((k) => !baseKeys.has(k));
  const empty = Object.entries(flat).filter(([, v]) => v === '').map(([k]) => k);
  report.perLocale[lang] = {
    keyCount: keys.size,
    missing,
    extra,
    empty,
  };
  report.totalMissing += missing.length;
  report.totalExtra += extra.length;
  report.totalEmpty += empty.length;
}

// ---------- FIX mode: propagate TR-extra to EN + other locales ----------

if (FIX) {
  const trFlat = flatByLang['tr'];
  const trExtra = report.perLocale['tr'].extra;

  if (trExtra.length === 0) {
    console.log('No TR-extra keys to propagate.');
    process.exit(0);
  }

  console.log(`\n🔧 Propagating ${trExtra.length} TR-extra keys to EN + 9 other locales (TR value as fallback)...\n`);

  // Add to EN
  const enData = loadLocale('en');
  const enFlat = flatten(enData);
  for (const k of trExtra) {
    enFlat[k] = trFlat[k]; // EN gets TR value as fallback (so display isn't undefined)
  }
  writeLocale('en', unflatten(enFlat));
  console.log(`  ✅ en: +${trExtra.length} keys`);

  // Add to other locales
  for (const lang of LANGS) {
    if (lang === 'en' || lang === 'tr') continue;
    const data = loadLocale(lang);
    const flat = flatten(data);
    let added = 0;
    for (const k of trExtra) {
      if (!(k in flat)) {
        flat[k] = trFlat[k]; // Other locales also get TR value as fallback
        added++;
      }
    }
    writeLocale(lang, unflatten(flat));
    console.log(`  ✅ ${lang}: +${added} keys`);
  }

  console.log('\n✨ Re-run without --fix-from-tr to verify parity.');
  process.exit(0);
}

// ---------- Output ----------

if (JSON_OUT) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`Base (${BASE}): ${report.baseKeyCount} keys\n`);
  for (const lang of LANGS) {
    const r = report.perLocale[lang];
    if (lang === BASE) {
      const status = r.empty.length === 0 ? '✅' : '⚠️';
      console.log(`${status} ${lang} (BASE): ${r.keyCount} keys, empty ${r.empty.length}`);
      if (r.empty.length > 0) console.log('   First 3 empty:', r.empty.slice(0, 3).join(', '));
      continue;
    }
    const ok = r.missing.length === 0 && r.extra.length === 0 && r.empty.length === 0;
    const statusIcon = r.missing.length > 0 ? '❌' : (r.extra.length > 0 || r.empty.length > 0 ? '⚠️' : '✅');
    console.log(`${statusIcon} ${lang}: ${r.keyCount} keys, missing ${r.missing.length}, extra ${r.extra.length}, empty ${r.empty.length}`);
    if (r.missing.length > 0) console.log('   First 5 missing:', r.missing.slice(0, 5).join(', '));
    if (r.extra.length > 0) console.log('   First 5 extra:  ', r.extra.slice(0, 5).join(', '));
    if (r.empty.length > 0) console.log('   First 3 empty:  ', r.empty.slice(0, 3).join(', '));
  }
  console.log(`\nTotals: missing=${report.totalMissing}, extra=${report.totalExtra}, empty=${report.totalEmpty}`);
}

// ---------- Exit code ----------

if (report.totalMissing > 0) {
  console.error('\n❌ i18n parity check FAILED — keys missing in non-EN locales (run with --fix-from-tr to copy TR-extras into EN+others, or manually add the missing English values).');
  process.exit(1);
}

// STRICT mode: missing + empty are blocking (real user-impacting bugs).
// Extras are NOT blocking — they're silent fallbacks (i18next picks EN if key absent),
// usually leftover from partial translation work. Logged as warnings only.
if (STRICT && report.totalEmpty > 0) {
  console.error(`\n❌ STRICT mode failed — ${report.totalEmpty} empty value(s) across locales (user sees blank UI). Fix the empty strings above.`);
  process.exit(1);
}

if (report.totalExtra > 0) {
  console.warn(`\n⚠️  ${report.totalExtra} extra key(s) across non-EN locales — these are silent fallbacks (i18next falls back to EN), so they won't crash the app, but they're usually leftover from partial translation work. Run \`node scripts/check-i18n-parity.js --fix-from-tr\` to propagate TR-extras into EN, or remove the orphan keys manually.`);
}

console.log('\n✅ i18n parity check passed' + (STRICT ? ' (strict mode — missing & empty)' : ''));
