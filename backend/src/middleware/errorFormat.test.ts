import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMockReq, createMockRes, createMockNext } from '../__tests__/helpers';
import { normalizeErrorResponse } from './errorFormat';

describe('normalizeErrorResponse middleware', () => {
    let req: any;
    let res: any;
    let next: any;

    beforeEach(() => {
        req = createMockReq();
        res = createMockRes();
        const mockNext = createMockNext();
        next = mockNext.next;
    });

    it('calls next to pass control', () => {
        normalizeErrorResponse(req, res as any, next);
        expect(next).toHaveBeenCalled();
    });

    it('transforms legacy string error to structured format', () => {
        normalizeErrorResponse(req, res as any, next);
        res.status(400);
        res.json({ success: false, error: 'Validation failed' });

        expect(res.body.success).toBe(false);
        expect(res.body.error).toEqual({
            code: 'VALIDATION_ERROR',
            message: 'Validation failed',
        });
    });

    it('normalizes a bare string error returned by a legacy route', () => {
        normalizeErrorResponse(req, res as any, next);
        res.status(404);
        res.json({ error: 'Facility not found' });

        expect(res.body).toEqual({
            error: { code: 'NOT_FOUND', message: 'Facility not found' },
        });
    });

    it('leaves a string error field untouched in a successful response', () => {
        normalizeErrorResponse(req, res as any, next);
        res.status(200);
        res.json({ data: null, error: 'non-fatal provider warning' });

        expect(res.body).toEqual({ data: null, error: 'non-fatal provider warning' });
    });

    it('does not modify success responses', () => {
        normalizeErrorResponse(req, res as any, next);
        res.json({ success: true, data: { id: '1' } });

        expect(res.body).toEqual({ success: true, data: { id: '1' } });
    });

    it('does not modify already-structured error responses', () => {
        normalizeErrorResponse(req, res as any, next);
        const structured = { code: 'NOT_FOUND', message: 'Item not found' };
        res.status(404);
        res.json({ success: false, error: structured });

        // Should remain as-is (error is already an object)
        expect(res.body.error).toEqual(structured);
    });

    it('infers NOT_FOUND for 404 status', () => {
        normalizeErrorResponse(req, res as any, next);
        res.status(404);
        res.json({ success: false, error: 'Facility not found' });

        expect(res.body.error.code).toBe('NOT_FOUND');
    });

    it('infers UNAUTHORIZED for 401 status', () => {
        normalizeErrorResponse(req, res as any, next);
        res.status(401);
        res.json({ success: false, error: 'No token provided' });

        expect(res.body.error.code).toBe('INVALID_TOKEN');
    });

    it('infers TOKEN_EXPIRED for 401 with expired message', () => {
        normalizeErrorResponse(req, res as any, next);
        res.status(401);
        res.json({ success: false, error: 'Token expired' });

        expect(res.body.error.code).toBe('TOKEN_EXPIRED');
    });

    it('infers INVALID_CREDENTIALS for 401 with credentials message', () => {
        normalizeErrorResponse(req, res as any, next);
        res.status(401);
        res.json({ success: false, error: 'Invalid credentials' });

        expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
    });

    it('infers FORBIDDEN for 403 status', () => {
        normalizeErrorResponse(req, res as any, next);
        res.status(403);
        res.json({ success: false, error: 'Insufficient permissions' });

        expect(res.body.error.code).toBe('FORBIDDEN');
    });

    it('infers OPTIMISTIC_LOCK for 409 with version message', () => {
        normalizeErrorResponse(req, res as any, next);
        res.status(409);
        res.json({ success: false, error: 'Record was modified by another user' });

        expect(res.body.error.code).toBe('OPTIMISTIC_LOCK');
    });

    it('infers ACCOUNT_LOCKED for 429 with locked message', () => {
        normalizeErrorResponse(req, res as any, next);
        res.status(429);
        res.json({ success: false, error: 'Account temporarily locked' });

        expect(res.body.error.code).toBe('ACCOUNT_LOCKED');
    });

    it('infers RATE_LIMITED for 429 without locked message', () => {
        normalizeErrorResponse(req, res as any, next);
        res.status(429);
        res.json({ success: false, error: 'Too many requests' });

        expect(res.body.error.code).toBe('RATE_LIMITED');
    });

    it('infers INTERNAL_ERROR for 500 status', () => {
        normalizeErrorResponse(req, res as any, next);
        res.status(500);
        res.json({ success: false, error: 'Failed to fetch data' });

        expect(res.body.error.code).toBe('INTERNAL_ERROR');
    });

    it('infers ALREADY_EXISTS for 400 with "already exists" message', () => {
        normalizeErrorResponse(req, res as any, next);
        res.status(400);
        res.json({ success: false, error: 'Identifier already exists' });

        expect(res.body.error.code).toBe('ALREADY_EXISTS');
    });

    it('infers ALREADY_EXISTS for "already in use" message', () => {
        normalizeErrorResponse(req, res as any, next);
        res.status(400);
        res.json({ success: false, error: 'Email already in use' });

        expect(res.body.error.code).toBe('ALREADY_EXISTS');
    });

    it('preserves existing legacy code field', () => {
        normalizeErrorResponse(req, res as any, next);
        res.status(429);
        res.json({ success: false, error: 'Account temporarily locked. Try again in 15 minutes.', code: 'ACCOUNT_LOCKED' });

        expect(res.body.error.code).toBe('ACCOUNT_LOCKED');
        expect(res.body.error.message).toContain('Account temporarily locked');
        // Legacy top-level 'code' field should be removed
        expect(res.body.code).toBeUndefined();
    });

    it('preserves details field alongside structured error', () => {
        normalizeErrorResponse(req, res as any, next);
        res.status(400);
        res.json({ success: false, error: 'Invalid input', details: [{ field: 'name', message: 'required' }] });

        expect(res.body.error.code).toBe('VALIDATION_ERROR');
        expect(res.body.error.message).toBe('Invalid input');
        expect(res.body.details).toEqual([{ field: 'name', message: 'required' }]);
    });

    it('infers PLAN_LIMIT_REACHED for 403 with plan message', () => {
        normalizeErrorResponse(req, res as any, next);
        res.status(403);
        res.json({ success: false, error: 'Plan limit reached' });

        expect(res.body.error.code).toBe('PLAN_LIMIT_REACHED');
    });

    it('infers FEATURE_NOT_AVAILABLE for 403 with feature message', () => {
        normalizeErrorResponse(req, res as any, next);
        res.status(403);
        res.json({ success: false, error: 'Feature not available on your plan' });

        expect(res.body.error.code).toBe('FEATURE_NOT_AVAILABLE');
    });

    it('infers BUSINESS_RULE for 422 status', () => {
        normalizeErrorResponse(req, res as any, next);
        res.status(422);
        res.json({ success: false, error: 'Cannot complete work order without checklist' });

        expect(res.body.error.code).toBe('BUSINESS_RULE');
    });

    it('infers DATABASE_ERROR for 400 with database message', () => {
        normalizeErrorResponse(req, res as any, next);
        res.status(400);
        res.json({ success: false, error: 'Database operation failed' });

        expect(res.body.error.code).toBe('DATABASE_ERROR');
    });

    it('infers SERVICE_UNAVAILABLE for 503 status', () => {
        normalizeErrorResponse(req, res as any, next);
        res.status(503);
        res.json({ success: false, error: 'Service temporarily unavailable' });

        expect(res.body.error.code).toBe('SERVICE_UNAVAILABLE');
    });
});
