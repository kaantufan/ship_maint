import { describe, expect, it } from 'vitest';
import {
    parseSingleMailbox,
    safeEmailDomain,
    safeEmailErrorMetadata,
} from './emailSafety';

describe('email safety metadata', () => {
    it('parses one mailbox and normalizes only the domain casing', () => {
        expect(parseSingleMailbox('Neryth <Sender@Example.Test>', { errorCode: 'INVALID' })).toEqual({
            name: 'Neryth',
            address: 'Sender@example.test',
        });
    });

    it.each([
        'user@example.test\nsecret-value',
        'first@example.test,second@example.test',
        'not-an-email',
        'user@localhost',
        'user@example..test',
    ])('omits unsafe recipient domain metadata for %s', (value) => {
        expect(safeEmailDomain(value)).toBeUndefined();
    });

    it('returns fixed safe error metadata without message or raw provider fields', () => {
        const error = Object.assign(new Error('recipient@example.test secret-token'), {
            name: 'EmailSubmissionError',
            code: 'EMAIL_SUBMISSION_EXHAUSTED',
            response: 'raw SMTP response',
        });

        expect(safeEmailErrorMetadata(error)).toEqual({
            errorCode: 'EMAIL_SUBMISSION_EXHAUSTED',
            errorType: 'EmailSubmissionError',
        });
    });

    it('does not trust an attacker-controlled uppercase error code as safe metadata', () => {
        expect(safeEmailErrorMetadata(Object.assign(new Error('secret'), {
            name: 'EmailSubmissionError',
            code: 'SECRET_TOKEN_VALUE',
        }))).toEqual({ errorType: 'EmailSubmissionError' });
    });

    it('normalizes only a fixed unrecoverable email recipient code from the error message', () => {
        expect(safeEmailErrorMetadata(Object.assign(new Error('EMAIL_RECIPIENT_INVALID'), {
            name: 'UnrecoverableError',
        }))).toEqual({
            errorCode: 'EMAIL_RECIPIENT_INVALID',
            errorType: 'UnrecoverableError',
        });

        expect(safeEmailErrorMetadata(Object.assign(new Error('SECRET_TOKEN_VALUE'), {
            name: 'UnrecoverableError',
        }))).toEqual({ errorType: 'UnrecoverableError' });
    });
});
