import { describe, it, expect } from 'vitest';
import { ErrorCode, buildErrorResponse } from './errors';

describe('ErrorCode constants', () => {
    it('has all required error codes', () => {
        expect(ErrorCode.VALIDATION_ERROR).toBe('VALIDATION_ERROR');
        expect(ErrorCode.NOT_FOUND).toBe('NOT_FOUND');
        expect(ErrorCode.ALREADY_EXISTS).toBe('ALREADY_EXISTS');
        expect(ErrorCode.CONFLICT).toBe('CONFLICT');
        expect(ErrorCode.UNAUTHORIZED).toBe('UNAUTHORIZED');
        expect(ErrorCode.FORBIDDEN).toBe('FORBIDDEN');
        expect(ErrorCode.TOKEN_EXPIRED).toBe('TOKEN_EXPIRED');
        expect(ErrorCode.INVALID_TOKEN).toBe('INVALID_TOKEN');
        expect(ErrorCode.ACCOUNT_LOCKED).toBe('ACCOUNT_LOCKED');
        expect(ErrorCode.INVALID_CREDENTIALS).toBe('INVALID_CREDENTIALS');
        expect(ErrorCode.BUSINESS_RULE).toBe('BUSINESS_RULE');
        expect(ErrorCode.INVALID_STATUS_TRANSITION).toBe('INVALID_STATUS_TRANSITION');
        expect(ErrorCode.OPTIMISTIC_LOCK).toBe('OPTIMISTIC_LOCK');
        expect(ErrorCode.PLAN_LIMIT_REACHED).toBe('PLAN_LIMIT_REACHED');
        expect(ErrorCode.FEATURE_NOT_AVAILABLE).toBe('FEATURE_NOT_AVAILABLE');
        expect(ErrorCode.INSUFFICIENT_STOCK).toBe('INSUFFICIENT_STOCK');
        expect(ErrorCode.INTERNAL_ERROR).toBe('INTERNAL_ERROR');
        expect(ErrorCode.DATABASE_ERROR).toBe('DATABASE_ERROR');
        expect(ErrorCode.SERVICE_UNAVAILABLE).toBe('SERVICE_UNAVAILABLE');
        expect(ErrorCode.RATE_LIMITED).toBe('RATE_LIMITED');
    });

    it('has exactly 20 error codes', () => {
        expect(Object.keys(ErrorCode)).toHaveLength(20);
    });
});

describe('buildErrorResponse', () => {
    it('creates a basic error response', () => {
        const result = buildErrorResponse('NOT_FOUND', 'Item not found');

        expect(result).toEqual({
            success: false,
            error: { code: 'NOT_FOUND', message: 'Item not found' },
        });
    });

    it('includes details when provided', () => {
        const details = [{ field: 'email', msg: 'required' }];
        const result = buildErrorResponse('VALIDATION_ERROR', 'Invalid input', details);

        expect(result).toEqual({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Invalid input' },
            details,
        });
    });

    it('omits details when undefined', () => {
        const result = buildErrorResponse('INTERNAL_ERROR', 'Server error');

        expect(result).not.toHaveProperty('details');
    });

    it('includes details even when null', () => {
        const result = buildErrorResponse('INTERNAL_ERROR', 'Server error', null);

        expect(result.details).toBeNull();
    });

    it('always has success: false', () => {
        const result = buildErrorResponse('NOT_FOUND', 'test');

        expect(result.success).toBe(false);
    });

    it('preserves custom error codes', () => {
        const result = buildErrorResponse('CUSTOM_CODE', 'Custom error');

        expect(result.error.code).toBe('CUSTOM_CODE');
    });
});
