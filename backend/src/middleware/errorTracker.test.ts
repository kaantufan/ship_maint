import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Response } from 'express';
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
});
