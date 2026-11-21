import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import StatusBadge from './StatusBadge';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (_key: string, fallback?: string) => fallback ?? _key }) }));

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

describe('StatusBadge text contrast (A11Y-05)', () => {
    it.each([
        ['COMPLETED', '--n-ok-strong'],
        ['CRITICAL', '--n-crit-text'],
    ])('%s draws its text with %s', (status, textVar) => {
        render(<StatusBadge status={status} />);
        const badge = screen.getByText(/./, { selector: 'span' }).closest('span[style]') as HTMLElement;
        expect(badge.getAttribute('style')).toContain(`color: rgb(var(${textVar}))`);
    });
});
