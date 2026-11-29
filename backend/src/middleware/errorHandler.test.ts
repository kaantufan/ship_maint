import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Response } from 'express';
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
import { captureException } from '../config/sentry';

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

    const prismaError = (code: string) =>
        Object.assign(new Error(`Invalid prisma call: column "secret_col" ${code}`), { name: 'PrismaClientKnownRequestError', code });

    it('answers a Prisma error caused by the caller\'s input with 400', () => {
        for (const code of ['P2002', 'P2003', 'P2023', 'P2025']) {
            const res = createMockRes();
            errorHandler(prismaError(code), createMockReq(), res as unknown as Response, createMockNext().next);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toEqual({ code: 'DATABASE_ERROR', message: 'Database operation failed' });
        }
        expect(captureException).not.toHaveBeenCalled();
    });

    it('answers a database fault (null refused, missing column, pool timeout, deadlock) with 500 and no Prisma text', () => {
        const originalEnv = process.env.NODE_ENV;
        process.env.NODE_ENV = 'production';
        for (const code of ['P2011', 'P2022', 'P2024', 'P2034']) {
            const res = createMockRes();
            errorHandler(prismaError(code), createMockReq(), res as unknown as Response, createMockNext().next);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toEqual({ code: 'INTERNAL_ERROR', message: 'Internal server error' });
            expect(JSON.stringify(res.body)).not.toContain('secret_col');
        }
        expect(captureException).toHaveBeenCalledTimes(4);
        process.env.NODE_ENV = originalEnv;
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
    it('returns 404 with a generic message (no route/method disclosure)', () => {
        const req = createMockReq({ method: 'GET', path: '/api/nonexistent' });
        const res = createMockRes();

        notFoundHandler(req, res as any);

        expect(res.statusCode).toBe(404);
        expect(res.body.error.code).toBe('NOT_FOUND');
        expect(res.body.error.message).toBe('Not Found');
    });
});
