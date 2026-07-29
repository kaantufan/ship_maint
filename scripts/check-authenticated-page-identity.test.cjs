'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
    collectAuthenticatedLiteralFindings,
    collectVisibleLiteralFindingsForSource,
} = require('./check-authenticated-page-identity.cjs');

test('authenticated literal scanner rejects hostile visible fixture copy', () => {
    const findings = collectVisibleLiteralFindingsForSource(
        'fixture/HostileSurvey.tsx',
        `
            const rawAction = 'Raw action label';
            const rawToast = 'Raw toast failure';
            export function HostileSurvey() {
                toast.error(rawToast);
                window.confirm('Raw destructive confirmation');
                return (
                    <section>
                        <h1>Raw survey heading</h1>
                        <input
                            placeholder="Raw finding placeholder"
                            title="Raw field title"
                            aria-label="Raw field label"
                        />
                        <button>{rawAction}</button>
                    </section>
                );
            }
        `,
    );

    assert.equal(findings.length, 7);
    assert.ok(findings.every((finding) => finding.code === 'AUTHENTICATED_VISIBLE_LITERAL'));
});

test('authenticated literal scanner permits translated copy and intentional acronyms', () => {
    const findings = collectVisibleLiteralFindingsForSource(
        'fixture/LocalizedSurvey.tsx',
        `
            export function LocalizedSurvey() {
                toast.error(i18t('surveys.createFailed'));
                return (
                    <section>
                        <h1>{i18t('surveys.title')}</h1>
                        <input
                            placeholder={i18t('surveys.searchPlaceholder')}
                            title={i18t('common.edit')}
                            aria-label={i18t('common.edit')}
                        />
                        <span>PDF</span>
                    </section>
                );
            }
        `,
    );

    assert.deepEqual(findings, []);
});

test('authenticated production surfaces contain no visible literal drift', () => {
    assert.deepEqual(collectAuthenticatedLiteralFindings(), []);
});
