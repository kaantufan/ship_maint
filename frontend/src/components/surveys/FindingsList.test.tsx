import { fireEvent, render, screen } from '@testing-library/react';
import { createInstance } from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { describe, expect, it, vi } from 'vitest';
import tr from '../../i18n/locales/tr.json';
import de from '../../i18n/locales/de.json';
import es from '../../i18n/locales/es.json';
import fr from '../../i18n/locales/fr.json';
import ko from '../../i18n/locales/ko.json';
import pt from '../../i18n/locales/pt.json';
import ru from '../../i18n/locales/ru.json';
import zh from '../../i18n/locales/zh.json';
import ar from '../../i18n/locales/ar.json';
import { FindingsList, type SurveyFinding } from './FindingsList';

const resources = { tr, de, ar } as const;
const finding: SurveyFinding = {
    id: 'finding-1',
    description: 'Valve evidence',
    severity: 'minor',
    status: 'open',
};

async function renderLocalized(language: keyof typeof resources) {
    const instance = createInstance();
    await instance.use(initReactI18next).init({
        resources: { [language]: { translation: resources[language] } },
        lng: language,
        fallbackLng: false,
        interpolation: { escapeValue: false },
    });

    const onChange = vi.fn();
    render(
        <I18nextProvider i18n={instance}>
            <FindingsList findings={[finding]} onChange={onChange} />
        </I18nextProvider>,
    );
    return onChange;
}

describe('FindingsList localization', () => {
    it.each(['tr', 'de', 'ar'] as const)(
        'localizes severity, status, actions, placeholders and aria labels in %s',
        async (language) => {
            const locale = resources[language];
            await renderLocalized(language);

            expect(screen.getByText(locale.surveys.findingSeverities.minor)).toBeInTheDocument();
            expect(screen.getByText(locale.surveys.findingStatuses.open)).toBeInTheDocument();
            expect(screen.getByRole('button', { name: locale.surveys.markFindingResolved })).toBeInTheDocument();
            expect(screen.getByRole('button', { name: locale.common.edit })).toBeInTheDocument();
            expect(screen.getByRole('button', { name: locale.common.delete })).toBeInTheDocument();

            fireEvent.click(screen.getByRole('button', { name: locale.surveys.addFinding }));

            expect(screen.getByPlaceholderText(locale.surveys.findingDescriptionPlaceholder)).toHaveAccessibleName(
                locale.surveys.findingDescription,
            );
            expect(screen.getByPlaceholderText(locale.surveys.findingNotesPlaceholder)).toHaveAccessibleName(
                locale.surveys.findingNotes,
            );
            expect(document.body.textContent).not.toContain('Title');
            expect(document.body.textContent).not.toMatch(/Add Finding|Mark as resolved|Finding description/);
        },
    );

    it('keeps Turkish and German Manuals terminology canonical', () => {
        expect(tr.nav.manuals).toBe('Kılavuzlar');
        expect(tr.manuals.title).toBe('Kılavuzlar');
        expect(tr.modules.manuals).toBe('Kılavuzlar');
        expect(de.nav.manuals).toBe('Handbücher');
        expect(de.manuals.title).toBe('Handbücher');
    });

    it.each(['tr', 'de', 'ar'] as const)('%s uses a localized survey title', (language) => {
        expect(resources[language].surveys.title).not.toBe('Title');
        expect(resources[language].surveys.title.trim()).not.toBe('');
    });

    it('replaces every known Title echo with the actual localized Surveys label', () => {
        expect({
            de: de.surveys.title,
            es: es.surveys.title,
            fr: fr.surveys.title,
            ko: ko.surveys.title,
            pt: pt.surveys.title,
            ru: ru.surveys.title,
            zh: zh.surveys.title,
            ar: ar.surveys.title,
        }).toEqual({
            de: 'Besichtigungen',
            es: 'Inspecciones',
            fr: 'Inspections',
            ko: '검사',
            pt: 'Vistorias',
            ru: 'Освидетельствования',
            zh: '检验',
            ar: 'المعاينات',
        });
    });
});
