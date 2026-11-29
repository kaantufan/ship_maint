import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';
import { createMockReq, createMockRes } from '../__tests__/helpers';

const db = vi.hoisted(() => ({ errorTrackingLog: { create: vi.fn().mockResolvedValue({}) } }));
vi.mock('../config/database', () => ({ prisma: db }));
vi.mock('../config/logger', () => ({ default: { error: vi.fn() } }));

import { errorTracker } from './errorTracker';

describe('errorTracker', () => {
    afterEach(() => { vi.unstubAllEnvs(); });

    it('records the running release with a server error', async () => {
        vi.stubEnv('NERYTH_RELEASE_SHA', 'a'.repeat(40));
        const res = createMockRes();
        res.statusCode = 500;
        const next = vi.fn();
        const error = new Error('boom');

        await errorTracker(error, createMockReq({ originalUrl: '/api/v1/work-orders' }), res as unknown as Response, next);

        expect(db.errorTrackingLog.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                type: 'SERVER_ERROR',
                metadata: expect.objectContaining({ release: 'a'.repeat(40) }),
            }),
        });
        expect(next).toHaveBeenCalledWith(error);
    });

    const track = async (error: Error, responseStatus = 200) => {
        db.errorTrackingLog.create.mockClear();
        const res = createMockRes();
        res.statusCode = responseStatus;
        await errorTracker(error, createMockReq({ originalUrl: '/api/anything', method: 'POST', user: { id: 'user-1', companyId: 'company-1' } as Request['user'] }), res as unknown as Response, vi.fn());
        return db.errorTrackingLog.create.mock.calls[0][0].data as { type: string; statusCode: number };
    };

    it('stores no row for an anonymous client error, but still stores anonymous server errors and god sessions', async () => {
        const parseError = Object.assign(new SyntaxError('Unexpected token x in JSON at position 0'), { status: 400, type: 'entity.parse.failed' });
        const anonymous = async (error: Error, extra: Record<string, unknown> = {}) => {
            db.errorTrackingLog.create.mockClear();
            const next = vi.fn();
            await errorTracker(error, createMockReq({ originalUrl: '/api/auth/login', method: 'POST', ...extra }), createMockRes() as unknown as Response, next);
            expect(next).toHaveBeenCalledWith(error);
            return db.errorTrackingLog.create.mock.calls.length;
        };

        expect(await anonymous(parseError)).toBe(0);
        expect(await anonymous(Object.assign(new Error('request entity too large'), { status: 413 }))).toBe(0);
        expect(await anonymous(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }))).toBe(0);
        expect(await anonymous(new Error('boom'))).toBe(1);
        expect(await anonymous(parseError, { isGodSession: true })).toBe(1);
    });

    it('stores a malformed JSON body (body-parser SyntaxError, status 400) as a client error, not a server row', async () => {
        const parseError = Object.assign(new SyntaxError('Unexpected token x in JSON at position 0'), { status: 400, type: 'entity.parse.failed' });
        expect(await track(parseError)).toMatchObject({ type: 'CLIENT_ERROR', statusCode: 400 });
        // Even without a status field, a SyntaxError is what errorHandler answers with 400.
        expect(await track(new SyntaxError('Unexpected token'))).toMatchObject({ type: 'CLIENT_ERROR', statusCode: 400 });
    });

    it('takes the status from the error, then from the response, then 500', async () => {
        expect(await track(new Error('no status'))).toMatchObject({ type: 'SERVER_ERROR', statusCode: 500 });
        expect(await track(Object.assign(new Error('upstream down'), { status: 503 }))).toMatchObject({ type: 'SERVER_ERROR', statusCode: 503 });
        expect(await track(Object.assign(new Error('missing'), { statusCode: 404 }))).toMatchObject({ type: 'NOT_FOUND', statusCode: 404 });
        expect(await track(new Error('already set'), 409)).toMatchObject({ type: 'CONFLICT', statusCode: 409 });
        expect(await track(Object.assign(new Error('nonsense'), { status: 42 }))).toMatchObject({ type: 'SERVER_ERROR', statusCode: 500 });
    });

    it('classifies the other client-caused errors errorHandler answers with 4xx', async () => {
        expect(await track(new Error('Origin not allowed by CORS'))).toMatchObject({ statusCode: 403 });
        expect(await track(Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' }))).toMatchObject({ type: 'NOT_FOUND', statusCode: 404 });
        expect(await track(Object.assign(new Error('Unique constraint'), { name: 'PrismaClientKnownRequestError', code: 'P2002' }))).toMatchObject({ type: 'CLIENT_ERROR', statusCode: 400 });
        expect(await track(Object.assign(new Error('Error creating UUID'), { name: 'PrismaClientKnownRequestError', code: 'P2023' }))).toMatchObject({ type: 'CLIENT_ERROR', statusCode: 400 });
    });

    it('keeps database faults that are not the caller\'s doing in the server view', async () => {
        // a null the database refused (schema drift), a column missing after a bad migration, a pool timeout, a deadlock
        for (const code of ['P2011', 'P2022', 'P2024', 'P2034']) {
            expect(await track(Object.assign(new Error('database fault'), { name: 'PrismaClientKnownRequestError', code }))).toMatchObject({ type: 'SERVER_ERROR', statusCode: 500 });
        }
    });
});
