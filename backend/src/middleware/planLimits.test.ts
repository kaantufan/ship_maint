import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMockReq, createMockRes, createMockNext, createMockUser } from '../__tests__/helpers';

// Use vi.hoisted so mock objects are available in vi.mock factories
const { mockPlanService } = vi.hoisted(() => ({
    mockPlanService: {
        canCreateUser: vi.fn(),
        canCreateFacility: vi.fn(),
        canUseFeature: vi.fn(),
    },
}));

vi.mock('../services/planService', () => ({
    planService: mockPlanService,
    PLAN_DEFINITIONS: {
        FREE: { maxUsers: 5, maxFacilities: 2, features: [] },
        STARTER: { maxUsers: 15, maxFacilities: 5, features: ['customDomain'] },
        PROFESSIONAL: { maxUsers: 50, maxFacilities: 20, features: ['customDomain', 'api'] },
    },
}));

import { checkUserLimit, checkFacilityLimit, checkFeature } from './planLimits';

describe('checkUserLimit middleware', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('returns 401 when no user on request', async () => {
        const req = createMockReq();
        const res = createMockRes();
        const { next } = createMockNext();

        await checkUserLimit(req, res as any, next);

        expect(res.statusCode).toBe(401);
    });

    it('calls next when user creation is allowed', async () => {
        const req = createMockReq({ user: createMockUser() });
        const res = createMockRes();
        const { next } = createMockNext();

        mockPlanService.canCreateUser.mockResolvedValue({ allowed: true });

        await checkUserLimit(req, res as any, next);

        expect(next).toHaveBeenCalled();
        expect(mockPlanService.canCreateUser).toHaveBeenCalledWith('company-1');
    });

    it('returns 403 when user limit reached', async () => {
        const req = createMockReq({ user: createMockUser() });
        const res = createMockRes();
        const { next } = createMockNext();

        mockPlanService.canCreateUser.mockResolvedValue({
            allowed: false,
            reason: 'Free plan allows maximum 5 users',
        });

        await checkUserLimit(req, res as any, next);

        expect(res.statusCode).toBe(403);
        expect(res.body.error).toEqual({ code: 'USER_LIMIT_REACHED', message: 'Free plan allows maximum 5 users' });
    });

    it('returns 500 when planService throws', async () => {
        const req = createMockReq({ user: createMockUser() });
        const res = createMockRes();
        const { next } = createMockNext();

        mockPlanService.canCreateUser.mockRejectedValue(new Error('DB error'));

        await checkUserLimit(req, res as any, next);

        expect(res.statusCode).toBe(500);
    });
});

describe('checkFacilityLimit middleware', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('calls next when facility creation is allowed', async () => {
        const req = createMockReq({ user: createMockUser() });
        const res = createMockRes();
        const { next } = createMockNext();

        mockPlanService.canCreateFacility.mockResolvedValue({ allowed: true });

        await checkFacilityLimit(req, res as any, next);

        expect(next).toHaveBeenCalled();
    });

    it('returns 403 when facility limit reached', async () => {
        const req = createMockReq({ user: createMockUser() });
        const res = createMockRes();
        const { next } = createMockNext();

        mockPlanService.canCreateFacility.mockResolvedValue({
            allowed: false,
            reason: 'Free plan allows maximum 2 facilities',
        });

        await checkFacilityLimit(req, res as any, next);

        expect(res.statusCode).toBe(403);
        expect(res.body.error).toEqual({ code: 'FACILITY_LIMIT_REACHED', message: 'Free plan allows maximum 2 facilities' });
    });
});

describe('checkFeature middleware', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('calls next when feature is available', async () => {
        const req = createMockReq({ user: createMockUser() });
        const res = createMockRes();
        const { next } = createMockNext();

        mockPlanService.canUseFeature.mockResolvedValue(true);

        await checkFeature('customDomain')(req, res as any, next);

        expect(next).toHaveBeenCalled();
        expect(mockPlanService.canUseFeature).toHaveBeenCalledWith('company-1', 'customDomain');
    });

    it('returns 403 when feature not available', async () => {
        const req = createMockReq({ user: createMockUser() });
        const res = createMockRes();
        const { next } = createMockNext();

        mockPlanService.canUseFeature.mockResolvedValue(false);

        await checkFeature('api')(req, res as any, next);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('FEATURE_NOT_AVAILABLE');
        expect(res.body.error.message).toContain('api');
    });

    it('returns 401 when no user on request', async () => {
        const req = createMockReq();
        const res = createMockRes();
        const { next } = createMockNext();

        await checkFeature('customDomain')(req, res as any, next);

        expect(res.statusCode).toBe(401);
    });
});
