#!/usr/bin/env node
/**
 * V7.1 — i18n leak guard
 *
 * Plan ref: NERYTH_V71_TEST_PLAN.md §2.4
 *
 * Frontend kodbaze'inde sektör-coupled hardcoded literal veya
 * maritime-only i18n key kullanımlarını yakalar. CI'da blocking step.
 *
 * Çalıştırma: node scripts/i18n-leak-check.cjs
 * Exit 1 = leak bulundu (commit/PR fail)
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', 'frontend', 'src');

// Sektör-coupled raw literals — comment veya CSS class olmamalı
// "ease-maritime" CSS class adı false positive => kelime sınırı koruması
const FORBIDDEN_LITERALS = [
    { pattern: /['"`]Filo['"`]/, label: 'Hardcoded "Filo"' },
    { pattern: /['"`]Gemi['"`]/, label: 'Hardcoded "Gemi"' },
    { pattern: /['"`]Vessel['"`]/, label: 'Hardcoded "Vessel"' },
    { pattern: /['"`]Maritime['"`]/, label: 'Hardcoded "Maritime"' },
];

// Frontend'de t('...') ile çağrılması yasaklanan eski/coupled key'ler
const FORBIDDEN_KEYS = [
    "t('dashboard.fleetOverview'",
    "t('dashboard.totalVessels'",
    "t('dashboard.fleetHealth'",
    "t(\"dashboard.fleetOverview\"",
    "t(\"dashboard.totalVessels\"",
    "t(\"dashboard.fleetHealth\"",
];

// Allow-list: bu dosyalarda OK (sebep: sectorPresets EN baz, registry tipler vb.)
const ALLOW_LIST = [
    'frontend/src/hooks/useTerminology.ts',         // SECTOR_TERMINOLOGY blob (intentional)
    'frontend/src/components/FacilitySwitcher.tsx', // SECTOR_LABELS sabit ('Maritime' etiketi)
    'frontend/src/components/facilities/SectorPresetPreview.tsx', // sectorPresets frontend kopyası (intentional)
    'frontend/src/i18n/locales/',                    // locale JSON — terminoloji kaynağı
    'scripts/',                                      // bu script kendisi
    '/admin/',                                       // god dashboard (out of tenant scope)
    '/Pricing.tsx',                                  // Maritime: marketing copy (legacy plan)
    '/Register.tsx',                                 // Sector picker label
    '.test.tsx', '.test.ts',                         // test fixture'ları
];

function isAllowed(file) {
    return ALLOW_LIST.some((p) => file.includes(p));
}

function* walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) yield* walk(full);
        else if (entry.name.match(/\.(tsx?|jsx?|json)$/)) yield full;
    }
}

let leaks = 0;
for (const file of walk(ROOT)) {
    const rel = path.relative(path.join(__dirname, '..'), file);
    if (isAllowed(rel)) continue;
    const content = fs.readFileSync(file, 'utf-8');
    const lines = content.split('\n');
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        for (const { pattern, label } of FORBIDDEN_LITERALS) {
            if (pattern.test(line)) {
                console.log(`LEAK ${rel}:${i + 1}  [${label}]  ${line.trim().slice(0, 100)}`);
                leaks++;
            }
        }
        for (const key of FORBIDDEN_KEYS) {
            if (line.includes(key)) {
                console.log(`LEAK ${rel}:${i + 1}  [Forbidden key: ${key}]  ${line.trim().slice(0, 100)}`);
                leaks++;
            }
        }
    }
}

if (leaks > 0) {
    console.error(`\n❌ ${leaks} leak(s) found. Use useTerminology() instead of hardcoded sector terms.`);
    process.exit(1);
} else {
    console.log('✅ No i18n sector leaks found.');
    process.exit(0);
}