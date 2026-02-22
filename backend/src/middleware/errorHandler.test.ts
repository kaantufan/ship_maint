import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMockReq, createMockRes, createMockNext } from '../__tests__/helpers';

// Mock logger and sentry to avoid side effects
vi.mock('../config/logger', () => ({
    default: {
        error: vi.fn(),
        warn: vi.fn(),
        info: vi.fn(),
    },
}));

vi.mock('../config/sentry', () => ({
    captureException: vi.fn(),
}));

import { errorHandler, notFoundHandler } from './errorHandler';

describe('errorHandler middleware', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('handles generic errors with 500', () => {
        const err = new Error('Something went wrong');
        const req = createMockReq();
        const res = createMockRes();
        const { next } = createMockNext();

        errorHandler(err, req, res as any, next);

        expect(res.statusCode).toBe(500);
        expect(res.body.success).toBe(false);
        expect(res.body.error).toEqual({ code: 'INTERNAL_ERROR', message: 'Internal server error' });
    });

    it('handles PrismaClientKnownRequestError with 400', () => {
        const err = new Error('Unique constraint failed');
        err.name = 'PrismaClientKnownRequestError';
        const req = createMockReq();
        const res = createMockRes();
        const { next } = createMockNext();

        errorHandler(err, req, res as any, next);

        expect(res.statusCode).toBe(400);
        expect(res.body.error).toEqual({ code: 'DATABASE_ERROR', message: 'Database operation failed' });
    });

    it('handles ValidationError with 400', () => {
        const err = new Error('Email is required');
        err.name = 'ValidationError';
        const req = createMockReq();
        const res = createMockRes();
        const { next } = createMockNext();

        errorHandler(err, req, res as any, next);

        expect(res.statusCode).toBe(400);
        expect(res.body.error).toEqual({ code: 'VALIDATION_ERROR', message: 'Email is required' });
    });

    it('includes error details in development mode', () => {
        const originalEnv = process.env.NODE_ENV;
        process.env.NODE_ENV = 'development';

        const err = new Error('Debug info');
        const req = createMockReq();
        const res = createMockRes();
        const { next } = createMockNext();

        errorHandler(err, req, res as any, next);

        expect(res.body.details).toBe('Debug info');

        process.env.NODE_ENV = originalEnv;
    });

    it('hides error details in production mode', () => {
        const originalEnv = process.env.NODE_ENV;
        process.env.NODE_ENV = 'production';

        const err = new Error('Secret debug info');
        const req = createMockReq();
        const res = createMockRes();
        const { next } = createMockNext();

        errorHandler(err, req, res as any, next);

        expect(res.body.details).toBeUndefined();

        process.env.NODE_ENV = originalEnv;
    });
});

describe('notFoundHandler', () => {
    it('returns 404 with route info', () => {
        const req = createMockReq({ method: 'GET', path: '/api/nonexistent' });
        const res = createMockRes();

        notFoundHandler(req, res as any);

        expect(res.statusCode).toBe(404);
        expect(res.body.error.code).toBe('NOT_FOUND');
        expect(res.body.error.message).toContain('GET');
        expect(res.body.error.message).toContain('/api/nonexistent');
    });
});
