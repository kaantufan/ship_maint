import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import i18n from '../i18n';
import en from '../i18n/locales/en.json';
import { formatCurrency, formatDateTime } from './format';
import { ClassSociety, SurveyStatus, SurveyType } from '../services/api/surveys';
import {
    CLASS_SOCIETY_DEFINITIONS,
    FINDING_SEVERITY_DEFINITIONS,
    FINDING_STATUS_DEFINITIONS,
    SURVEY_STATUS_DEFINITIONS,
    SURVEY_TYPE_DEFINITIONS,
    resolveClassSocietyLabel,
    resolveFindingSeverityLabel,
    resolveFindingStatusLabel,
    resolveSurveyStatusLabel,
    resolveSurveyTypeLabel,
} from './surveyLabels';

const t = ((key: string) => key) as TFunction;

function expectExactCoverage(actual: readonly string[], expected: readonly string[]) {
    expect(actual).toHaveLength(new Set(actual).size);
    expect([...actual].sort()).toEqual([...expected].sort());
}

function localeHasKey(key: string): boolean {
    let current: unknown = en;
    for (const segment of key.split('.')) {
        if (!current || typeof current !== 'object' || !(segment in current)) return false;
        current = (current as Record<string, unknown>)[segment];
    }
    return typeof current === 'string' && current.trim().length > 0;
}

describe('survey label contract', () => {
    it('covers every supported survey and class-society type exactly once', () => {
        expectExactCoverage(
            SURVEY_TYPE_DEFINITIONS.map(({ value }) => value),
            Object.values(SurveyType),
        );
        expectExactCoverage(
            CLASS_SOCIETY_DEFINITIONS.map(({ value }) => value),
            Object.values(ClassSociety),
        );
    });

    it('covers every supported survey and finding status exactly once', () => {
        expectExactCoverage(
            SURVEY_STATUS_DEFINITIONS.map(({ value }) => value),
            Object.values(SurveyStatus),
        );
        expectExactCoverage(
            FINDING_SEVERITY_DEFINITIONS.map(({ value }) => value),
            ['minor', 'major', 'critical'],
        );
        expectExactCoverage(
            FINDING_STATUS_DEFINITIONS.map(({ value }) => value),
            ['open', 'in_progress', 'resolved'],
        );
    });

    it('resolves literal keys and fails closed for unknown API values', () => {
        expect(resolveSurveyTypeLabel(SurveyType.ANNUAL, t)).toBe('surveys.types.ANNUAL');
        expect(resolveClassSocietyLabel(ClassSociety.DNV, t)).toBe('surveys.classSocieties.DNV');
        expect(resolveSurveyStatusLabel(SurveyStatus.OVERDUE, t)).toBe('surveys.statuses.OVERDUE');
        expect(resolveFindingSeverityLabel('critical', t)).toBe('surveys.findingSeverities.critical');
        expect(resolveFindingStatusLabel('resolved', t)).toBe('surveys.findingStatuses.resolved');

        expect(resolveSurveyTypeLabel('HOSTILE_TYPE', t)).toBe('surveys.unknownType');
        expect(resolveClassSocietyLabel('HOSTILE_CLASS', t)).toBe('surveys.unknownClassSociety');
        expect(resolveSurveyStatusLabel('HOSTILE_STATUS', t)).toBe('surveys.unknownStatus');
        expect(resolveFindingSeverityLabel('<script>', t)).toBe('surveys.unknownFindingSeverity');
        expect(resolveFindingStatusLabel('DROP_TABLE', t)).toBe('surveys.unknownFindingStatus');
    });

    it('references non-empty literal keys in the base locale', () => {
        const definitionKeys = [
            ...SURVEY_TYPE_DEFINITIONS,
            ...CLASS_SOCIETY_DEFINITIONS,
            ...SURVEY_STATUS_DEFINITIONS,
            ...FINDING_SEVERITY_DEFINITIONS,
            ...FINDING_STATUS_DEFINITIONS,
        ].map(({ labelKey }) => labelKey);
        const fallbackKeys = [
            'surveys.unknownType',
            'surveys.unknownClassSociety',
            'surveys.unknownStatus',
            'surveys.unknownFindingSeverity',
            'surveys.unknownFindingStatus',
        ];

        expect([...definitionKeys, ...fallbackKeys].every(localeHasKey)).toBe(true);
    });

    it('keeps dates and costs aligned with the selected locale format utilities', () => {
        const previousLanguage = i18n.language;
        i18n.language = 'de';
        const date = '2030-03-01T12:30:00.000Z';

        expect(formatDateTime(date)).toBe(new Intl.DateTimeFormat('de', {
            dateStyle: 'medium',
            timeStyle: 'short',
        }).format(new Date(date)));
        expect(formatCurrency(1234.5)).toBe(new Intl.NumberFormat('de', {
            style: 'currency',
            currency: 'USD',
            maximumFractionDigits: 2,
        }).format(1234.5));

        i18n.language = previousLanguage;
    });
});
