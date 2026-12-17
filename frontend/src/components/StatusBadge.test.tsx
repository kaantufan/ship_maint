import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import StatusBadge, { DaysBadge } from './StatusBadge';

vi.mock('react-i18next', () => ({ useTranslation: () => ({
    t: (key: string, options?: string | { value?: number }) => (
        typeof options === 'string' ? options : options?.value !== undefined ? `${key}:${options.value}` : key
    ),
}) }));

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
    // The tone class sets --tone to the AA-safe -strong / -text token (checked in on-color-contrast.test.ts).
    it.each([
        ['COMPLETED', 'badge-success'],
        ['CRITICAL', 'badge-danger'],
    ])('%s uses the %s tone', (status, toneClass) => {
        render(<StatusBadge status={status} />);
        const badge = screen.getByText(/./, { selector: 'span' });
        expect(badge).toHaveClass(toneClass);
    });
});

describe('DaysBadge wording', () => {
    it('says "due today" for 0 days, like the maintenance plan, and keeps days left and overdue otherwise', () => {
        const { rerender } = render(<DaysBadge days={0} />);
        expect(screen.getByText('maintenancePlan.dueToday')).toBeInTheDocument();
        rerender(<DaysBadge days={3} />);
        expect(screen.getByText('maintenancePlan.daysLeft:3')).toBeInTheDocument();
        rerender(<DaysBadge days={-1} />);
        expect(screen.getByText('maintenancePlan.overdueDays:1')).toBeInTheDocument();
        rerender(<DaysBadge days={0} unit="hours" />);
        expect(screen.getByText('maintenancePlan.hoursLeft:0')).toBeInTheDocument();
    });
});