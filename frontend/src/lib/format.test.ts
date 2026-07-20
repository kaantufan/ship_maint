import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockI18n = vi.hoisted(() => ({ language: 'en-US' }));

vi.mock('../i18n', () => ({ default: mockI18n }));

import { getDateLocale } from './dateLocale';
import { formatCurrency, formatDateTime, formatFileSize, formatNumber, formatPercent } from './format';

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

    it('formats timestamps with the active locale and rejects invalid values', () => {
        const value = '2026-07-18T09:00:00.000Z';
        expect(formatDateTime(value)).toBe(new Intl.DateTimeFormat('en-US', {
            dateStyle: 'medium',
            timeStyle: 'short',
        }).format(new Date(value)));
        expect(formatDateTime('invalid')).toBe('—');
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
