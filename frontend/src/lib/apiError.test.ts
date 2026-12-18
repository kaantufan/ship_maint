import { describe, expect, it, vi } from 'vitest';
import i18next from 'i18next';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
import { SUPPORT_EMAIL } from '../config/contact';
import { aiFailureKey, apiErrorCode, apiErrorMessage, apiErrorReason, localizeApiErrorMessage } from './apiError';

describe('apiError helpers', () => {
    it('extracts canonical and legacy error codes in priority order', () => {
        expect(apiErrorCode({
            response: {
                data: {
                    errorCode: 'LEGACY_CODE',
                    error: { code: 'CANONICAL_CODE' },
                },
            },
        })).toBe('LEGACY_CODE');
        expect(apiErrorCode({
            response: {
                data: {
                    error: { code: 'CANONICAL_CODE' },
                },
            },
        })).toBe('CANONICAL_CODE');
    });

    it.each([
        null,
        'network failure',
        {},
        { response: {} },
        { response: { data: { errorCode: 404 } } },
        { response: { data: { error: 'plain error' } } },
        { response: { data: { error: { code: 409 } } } },
    ])('returns no code for a non-coded payload: %j', (error) => {
        expect(apiErrorCode(error)).toBeUndefined();
    });

    it('extracts legacy string and canonical object messages', () => {
        expect(apiErrorMessage({
            response: { data: { error: 'Legacy failure' } },
        }, 'Fallback')).toBe('Legacy failure');
        expect(apiErrorMessage({
            response: { data: { error: { message: 'Canonical failure' } } },
        }, 'Fallback')).toBe('Canonical failure');
    });

    it.each([
        null,
        'network failure',
        {},
        { response: {} },
        { response: { data: { error: 500 } } },
        { response: { data: { error: { message: 500 } } } },
    ])('uses the caller fallback for a non-message payload: %j', (error) => {
        expect(apiErrorMessage(error, 'Fallback')).toBe('Fallback');
    });
});

describe('apiErrorReason', () => {
    it('reads details.reason from the response body', () => {
        expect(apiErrorReason({ response: { data: { details: { reason: 'DOMAIN_NOT_FOUND' } } } })).toBe('DOMAIN_NOT_FOUND');
    });

    it.each([null, 'boom', {}, { response: { data: {} } }, { response: { data: { details: { reason: 7 } } } }])(
        'is undefined without a string reason: %j',
        (error) => expect(apiErrorReason(error)).toBeUndefined(),
    );
});

describe('localizeApiErrorMessage', () => {
    it('translates known codes and hides untranslated English backend text outside English', async () => {
        await i18next.init({ lng: 'tr', fallbackLng: 'en', resources: { en: { translation: en }, tr: { translation: tr } } });

        expect(localizeApiErrorMessage('TURNSTILE_FAILED', 'Bot verification failed. Refresh the page and try again.'))
            .toBe(tr.errors.TURNSTILE_FAILED);
        expect(localizeApiErrorMessage('SOME_UNMAPPED_CODE', 'Quantity exceeds stock')).toBe(tr.errors.generic);
        expect(localizeApiErrorMessage(undefined, 'Request failed')).toBe(tr.errors.generic);

        await i18next.changeLanguage('en');
        expect(localizeApiErrorMessage('SOME_UNMAPPED_CODE', 'Quantity exceeds stock')).toBe('Quantity exceeds stock');
        expect(localizeApiErrorMessage('TURNSTILE_FAILED', 'raw')).toBe(en.errors.TURNSTILE_FAILED);
    });

    it('shows the sign-in lockout wait from the server message, in minutes, then in hours rounded up', async () => {
        await i18next.changeLanguage('tr');
        const wait = (message: string) => localizeApiErrorMessage('ACCOUNT_LOCKED', message, 429);
        expect(wait('Account temporarily locked. Try again in 15 minutes.')).toBe('Çok fazla başarısız deneme yapıldı. 15 dakika sonra tekrar deneyin.');
        expect(wait('Account temporarily locked. Try again in 1 minutes.')).toContain('1 dakika');
        expect(wait('Account temporarily locked. Try again in 90 minutes.')).toContain('2 saat');
        expect(wait('Account temporarily locked. Try again in 1440 minutes.')).toContain('24 saat');

        await i18next.changeLanguage('en');
        expect(wait('Account temporarily locked. Try again in 15 minutes.')).toBe('Too many failed attempts. Try again in 15 minutes.');
        expect(wait('Account temporarily locked. Try again in 60 minutes.')).toBe('Too many failed attempts. Try again in 1 hour.');
    });

    it('falls back to the plain lockout text when the browser throws on Intl unit formatting', async () => {
        await i18next.changeLanguage('en');
        const intl = vi.spyOn(Intl, 'NumberFormat').mockImplementation(function () {
            throw new RangeError('Invalid style unit for Intl.NumberFormat');
        });
        try {
            for (const minutes of [15, 90]) {
                expect(localizeApiErrorMessage('ACCOUNT_LOCKED', `Account temporarily locked. Try again in ${minutes} minutes.`, 429))
                    .toBe(en.errors.ACCOUNT_LOCKED);
            }
        } finally {
            intl.mockRestore();
        }
    });

    it('claims no wait time when the lockout message has no number (re-authentication lockouts)', async () => {
        await i18next.changeLanguage('tr');
        const plain = localizeApiErrorMessage('ACCOUNT_LOCKED', 'Too many failed password attempts. Try again later.', 429);
        expect(plain).toBe(tr.errors.ACCOUNT_LOCKED);
        expect(plain).not.toMatch(/dakika|saat/);
        await i18next.changeLanguage('en');
    });

    it.each(['FACILITY_LIMIT_REACHED', 'USER_LIMIT_REACHED', 'SUBSCRIPTION_AI_LIMIT_REACHED', 'AI_BURST_LIMIT', 'AI_DAILY_LIMIT'])(
        'gives plan-limit code %s its own Turkish and English message (no generic fallback, no "upgrade")',
        async (code) => {
            await i18next.changeLanguage('tr');
            const turkish = localizeApiErrorMessage(code, 'English backend text');
            expect(turkish).toBe((tr.errors as Record<string, string>)[code]);
            expect(turkish).not.toBe(tr.errors.generic);

            await i18next.changeLanguage('en');
            expect(localizeApiErrorMessage(code, 'x')).toBe((en.errors as Record<string, string>)[code]);
            expect((en.errors as Record<string, string>)[code]).not.toMatch(/upgrade/i);
        },
    );
});

describe('localizeApiErrorMessage status fallback', () => {
    it.each([
        [403, 'FORBIDDEN'],
        [404, 'NOT_FOUND'],
        [409, 'CONFLICT'],
        [500, 'INTERNAL_ERROR'],
        [503, 'INTERNAL_ERROR'],
    ])('uses the %i text for an untranslated code outside English', async (status, generic) => {
        await i18next.changeLanguage('tr');
        expect(localizeApiErrorMessage('SOME_UNMAPPED_CODE', 'English text', status))
            .toBe((tr.errors as Record<string, string>)[generic]);
    });

    it.each(['TRIAL_EXPIRED', 'SUBSCRIPTION_EXPIRED', 'TENANT_SUSPENDED', 'FACILITY_INACTIVE', 'FEATURE_DISABLED'])(
        'gives the non-permission 403 code %s its own text instead of "no permission"',
        async (code) => {
            await i18next.changeLanguage('tr');
            const text = localizeApiErrorMessage(code, 'English text', 403);
            expect(text).toBe((tr.errors as Record<string, string>)[code]);
            expect(text).not.toBe(tr.errors.FORBIDDEN);
        },
    );

    it.each(['TRIAL_EXPIRED', 'SUBSCRIPTION_EXPIRED', 'TENANT_SUSPENDED', 'COMPANY_INACTIVE'])(
        'tells a locked-out tenant how to reach Neryth in %s, with the address the app already publishes',
        (code) => {
            for (const locale of [en, tr]) {
                expect((locale.errors as Record<string, string>)[code]).toContain(SUPPORT_EMAIL);
                // Nobody in a locked-out workspace can sign in, so no text may send them to an in-app page.
                expect((locale.errors as Record<string, string>)[code]).not.toContain(locale.nav.subscription);
            }
        },
    );

    it('keeps the generic text for other statuses and the English text in English', async () => {
        await i18next.changeLanguage('tr');
        expect(localizeApiErrorMessage('SOME_UNMAPPED_CODE', 'English text', 422)).toBe(tr.errors.generic);
        await i18next.changeLanguage('en');
        expect(localizeApiErrorMessage('SOME_UNMAPPED_CODE', 'English text', 404)).toBe('English text');
    });

    it('prefers the caller text that names the action on a server failure, and the server text on a refusal', () => {
        expect(apiErrorMessage({ response: { status: 500, data: { error: 'Server-side text' } } }, 'Could not delete survey'))
            .toBe('Could not delete survey');
        expect(apiErrorMessage({ response: { status: 503, data: { error: { code: 'X', message: 'Down' } } } }, 'Could not delete survey'))
            .toBe('Could not delete survey');
        expect(apiErrorMessage({ request: {} }, 'Could not delete survey')).toBe('Could not delete survey');
        expect(apiErrorMessage({ response: { status: 409, data: { error: 'A completed survey cannot be reopened.' } } }, 'Could not delete survey'))
            .toBe('A completed survey cannot be reopened.');
    });

    it('still shows a 5xx that carries its own translated code, and the caller text for a generic one', async () => {
        await i18next.changeLanguage('tr');
        // The interceptor has replaced the body by then; the code stays in errorCode.
        const blocked = { response: { status: 503, data: { error: 'translated', errorCode: 'CUTOVER_WRITES_BLOCKED' } } };
        expect(apiErrorMessage(blocked, 'İş emri oluşturulamadı')).toBe((tr.errors as Record<string, string>).CUTOVER_WRITES_BLOCKED);
        expect(apiErrorMessage({ response: { status: 503, data: { error: { code: 'CUTOVER_WRITES_BLOCKED', message: 'Writes are blocked' } } } }, 'x'))
            .toBe((tr.errors as Record<string, string>).CUTOVER_WRITES_BLOCKED);
        for (const code of ['INTERNAL_ERROR', 'SERVICE_UNAVAILABLE', 'SOME_UNTRANSLATED_CODE']) {
            expect(apiErrorMessage({ response: { status: 500, data: { error: 'x', errorCode: code } } }, 'İş emri oluşturulamadı'))
                .toBe('İş emri oluşturulamadı');
        }
        await i18next.changeLanguage('en');
    });

    it('translates a structured message that apiErrorMessage reads from a 2xx body', async () => {
        await i18next.changeLanguage('tr');
        expect(apiErrorMessage({ response: { status: 200, data: { error: { code: 'WORK_ORDER_CLOSED', message: 'Closed' } } } }, 'Fallback'))
            .toBe((tr.errors as Record<string, string>).WORK_ORDER_CLOSED);
        await i18next.changeLanguage('en');
    });
});

describe('aiFailureKey', () => {
    it('maps the AI quota and rate-limit codes and falls back to the caller key otherwise', () => {
        expect(aiFailureKey('SUBSCRIPTION_AI_LIMIT_REACHED', 'chat.error')).toBe('errors.SUBSCRIPTION_AI_LIMIT_REACHED');
        expect(aiFailureKey('AI_BURST_LIMIT', 'chat.error')).toBe('errors.AI_BURST_LIMIT');
        expect(aiFailureKey('AI_DAILY_LIMIT', 'chat.error')).toBe('errors.AI_DAILY_LIMIT');
        expect(aiFailureKey('RATE_LIMITED', 'chat.error')).toBe('chat.error');
        expect(aiFailureKey(undefined, 'chat.error')).toBe('chat.error');
    });
});
