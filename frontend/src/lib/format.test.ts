import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockI18n = vi.hoisted(() => ({ language: 'en-US' }));

vi.mock('i18next', () => ({ default: mockI18n }));

import { getDateLocale } from './dateLocale';
import { formatCurrency, formatDate, formatDateTime, formatFileSize, formatNumber, formatPercent, foldForSearch, lowerCase } from './format';

describe('locale-aware formatting', () => {
    beforeEach(() => {
        mockI18n.language = 'en-US';
    });

    it('formats numbers, currencies, and percentages with the active locale', () => {
        expect(formatNumber(1234.5)).toBe(
            new Intl.NumberFormat('en-US').format(1234.5)
        );
        expect(formatCurrency(1234.5, 'TRY')).toBe(
            new Intl.NumberFormat('en-US', {
                style: 'currency',
                currency: 'TRY',
                maximumFractionDigits: 2,
            }).format(1234.5)
        );
        expect(formatPercent(12.34, 1)).toBe(
            new Intl.NumberFormat('en-US', {
                style: 'percent',
                maximumFractionDigits: 1,
            }).format(0.1234)
        );
    });

    it('falls back to English when i18n has not selected a language yet', () => {
        mockI18n.language = '';

        expect(formatNumber(1234.5)).toBe(
            new Intl.NumberFormat('en').format(1234.5)
        );
    });

    it('formats finite file sizes and rejects invalid byte counts', () => {
        expect(formatFileSize(0)).toBe('0 B');
        expect(formatFileSize(1536)).toBe('1.5 KB');
        expect(formatFileSize(1024 ** 4)).toBe('1 TB');
        expect(formatFileSize(-1)).toBe('—');
        expect(formatFileSize(Number.NaN)).toBe('—');
        expect(formatFileSize(Number.POSITIVE_INFINITY)).toBe('—');
    });

    it('formats every date as "dd MMM yyyy" in the active locale and rejects invalid values', () => {
        const value = new Date(2026, 10, 19, 19, 44);
        expect(formatDate(value)).toBe('19 Nov 2026');
        expect(formatDateTime(value)).toBe('19 Nov 2026, 19:44');
        mockI18n.language = 'tr-TR';
        expect(formatDate(value)).toBe('19 Kas 2026');
        expect(formatDate('invalid')).toBe('—');
        expect(formatDateTime(null)).toBe('—');
    });

    it('lower-cases with the active locale so Turkish dotted/dotless I survive', () => {
        mockI18n.language = 'tr-TR';
        expect(lowerCase('İSTANBUL')).toBe('istanbul');
        mockI18n.language = 'en-US';
        expect(lowerCase('TITLE')).toBe('title');
    });

    it('folds search text so ASCII queries match under the Turkish UI', () => {
        for (const lang of ['tr-TR', 'en-US']) {
            mockI18n.language = lang;
            expect(foldForSearch('ISO 9001')).toContain(foldForSearch('iso'));
            expect(foldForSearch('Inverter')).toContain(foldForSearch('inv'));
            expect(foldForSearch('İstanbul')).toContain(foldForSearch('ist'));
            expect(foldForSearch('ISTANBUL')).toContain(foldForSearch('ist'));
        }
    });

    it('maps regional language tags and safely falls back for unknown locales', () => {
        mockI18n.language = 'tr-TR';
        expect(getDateLocale().code).toBe('tr');

        mockI18n.language = 'xx-YY';
        expect(getDateLocale().code).toBe('en-US');

        mockI18n.language = '';
        expect(getDateLocale().code).toBe('en-US');
    });
});
