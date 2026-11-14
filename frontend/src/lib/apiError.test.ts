import { describe, expect, it } from 'vitest';
import i18next from 'i18next';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
import { apiErrorCode, apiErrorMessage, apiErrorReason, localizeApiErrorMessage } from './apiError';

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
});
