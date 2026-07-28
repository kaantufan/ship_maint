import { describe, expect, it } from 'vitest';
import { apiErrorCode, apiErrorMessage } from './apiError';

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
