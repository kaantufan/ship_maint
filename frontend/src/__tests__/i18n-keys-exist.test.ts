/**
 * V7.6 — i18n key-existence guard.
 * Statically extracts every literal t('...') / i18t('...') key referenced in
 * src and asserts it exists in en.json. Complements i18n-parity.test.ts
 * (which guarantees the other 10 locales mirror en.json's key set):
 * parity ensures locales match EACH OTHER; this ensures CODE matches locales.
 *
 * Dynamic keys (template literals like t(`modules.${x}`)) are skipped —
 * they cannot be checked statically.
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import en from '../i18n/locales/en.json';

const SRC = path.resolve(__dirname, '..');

function walk(dir: string, out: string[] = []): string[] {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) {
            if (e.name === '__tests__' || e.name === 'node_modules') continue;
            walk(p, out);
        } else if (/\.(tsx|ts)$/.test(e.name) && !/\.test\.(tsx|ts)$/.test(e.name)) {
            out.push(p);
        }
    }
    return out;
}

function keyExists(obj: any, key: string): boolean {
    // Resolves to anything defined — string, or array/object for t(k, { returnObjects: true })
    const direct = key.split('.').reduce((a: any, k: string) => (a == null ? a : a[k]), obj);
    if (direct !== undefined) return true;
    // i18next plural forms: t('x') may resolve x_one / x_other
    for (const suffix of ['_one', '_other', '_zero', '_few', '_many']) {
        const v = (key + suffix).split('.').reduce((a: any, k: string) => (a == null ? a : a[k]), obj);
        if (v !== undefined) return true;
    }
    return false;
}

describe('i18n — every referenced key exists in en.json', () => {
    it('has no unresolved t() keys', () => {
        const files = walk(SRC);
        // t('key'), i18t('key'), t("key") — first arg literal, dot-namespaced
        const re = /\bi?1?8?t\(\s*['"]([a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)+)['"]/g;
        const missing: string[] = [];
        for (const f of files) {
            const src = fs.readFileSync(f, 'utf8');
            let m: RegExpExecArray | null;
            while ((m = re.exec(src)) !== null) {
                const key = m[1];
                if (!keyExists(en, key)) {
                    missing.push(`${path.relative(SRC, f)}: ${key}`);
                }
            }
        }
        expect(missing, `Missing i18n keys:\n${missing.join('\n')}`).toEqual([]);
    });
});
