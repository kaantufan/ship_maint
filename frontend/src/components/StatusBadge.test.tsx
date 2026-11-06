import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const WORK_ORDER_STATUSES = ['DRAFT', 'OPEN', 'IN_PROGRESS', 'ON_HOLD', 'COMPLETED', 'CANCELLED'];
const localesDir = join(__dirname, '../i18n/locales');

describe('StatusBadge work-order status labels', () => {
    it('has a translated badge label for every work-order status in every locale', () => {
        for (const file of readdirSync(localesDir).filter((name) => name.endsWith('.json'))) {
            const { status } = JSON.parse(readFileSync(join(localesDir, file), 'utf8'));
            for (const key of WORK_ORDER_STATUSES) {
                expect(status[key], `${file} status.${key}`).toEqual(expect.any(String));
            }
        }
    });
});
