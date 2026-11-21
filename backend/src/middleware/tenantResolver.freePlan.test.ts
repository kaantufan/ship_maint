import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockNext, createMockReq, createMockRes } from '../__tests__/helpers';

const { mockPrisma } = vi.hoisted(() => ({
    mockPrisma: {
        company: { findUnique: vi.fn() },
        tenantDomain: { findUnique: vi.fn() },
    },
}));

vi.mock('../config/database', () => ({ prisma: mockPrisma }));
vi.mock('../config/logger', () => ({
    default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock('../config', () => ({ config: { appDomain: 'example.com' } }));

import { resolveTenant } from './tenantResolver';

// An activated open-sign-up Free tenant: active, both end dates null (never expires).
const freeTenant = {
    id: 'company-free',
    subdomain: 'free-co',
    isActive: true,
    status: 'active',
    plan: 'free',
    subscriptionEndDate: null,
    trialEndsAt: null,
};

describe('resolveTenant with a permanent Free tenant', () => {
    beforeEach(() => vi.clearAllMocks());

    it('lets an active free tenant through and binds the tenant', async () => {
        mockPrisma.company.findUnique.mockResolvedValue(freeTenant);
        const req = createMockReq({ hostname: 'free-co.example.com' });
        const res = createMockRes();
        const { next } = createMockNext();

        await resolveTenant(req, res as never, next);

        expect(next).toHaveBeenCalledWith();
        expect(res.statusCode).toBe(200);
        expect(req.tenantId).toBe('company-free');
    });

    it('stays reachable years later because it carries no end date', async () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(new Date('2046-11-14T00:00:00.000Z'));
            mockPrisma.company.findUnique.mockResolvedValue(freeTenant);
            const req = createMockReq({ hostname: 'free-co.example.com' });
            const res = createMockRes();
            const { next } = createMockNext();

            await resolveTenant(req, res as never, next);

            expect(next).toHaveBeenCalledWith();
            expect(res.statusCode).toBe(200);
        } finally {
            vi.useRealTimers();
        }
    });

    it('still blocks a pending (unverified) free sign-up', async () => {
        mockPrisma.company.findUnique.mockResolvedValue({ ...freeTenant, status: 'pending', isActive: false });
        const req = createMockReq({ hostname: 'free-co.example.com' });
        const res = createMockRes();
        const { next } = createMockNext();

        await resolveTenant(req, res as never, next);

        expect(res.statusCode).toBe(403);
        expect(next).not.toHaveBeenCalled();
    });
});
