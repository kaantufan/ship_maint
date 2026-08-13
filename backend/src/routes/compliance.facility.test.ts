import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UserRole } from '@prisma/client';
import { createMockReq, createMockRes, createMockUser } from '../__tests__/helpers';

const { database, assertFacilityAccessMock } = vi.hoisted(() => ({
  database: {
    complianceCheck: { findFirst: vi.fn(), findUnique: vi.fn(), count: vi.fn() },
    complianceFramework: { findUnique: vi.fn() },
    complianceSection: { findUnique: vi.fn() },
    facility: { findUnique: vi.fn() },
  },
  assertFacilityAccessMock: vi.fn(),
}));

vi.mock('../middleware', () => ({
  authenticate: (_req: unknown, _res: unknown, next: () => void) => next(),
  requireRole: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../middleware/facilityAccess', () => ({ assertFacilityAccess: assertFacilityAccessMock }));
vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: vi.fn(() => database) }));
vi.mock('../config/logger', () => ({
  default: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));
vi.mock('../services/complianceService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/complianceService')>();
  return {
    ...actual,
    listFrameworks: vi.fn(),
    getFrameworkSections: vi.fn(),
    getSectionChecks: vi.fn(),
    updateCheckStatus: vi.fn(),
    calculateCompliancePercentage: vi.fn(),
  };
});

import router from './compliance';
import { updateCheckStatus } from '../services/complianceService';

type RouteLayer = {
  route?: {
    path: string;
    methods: Record<string, boolean>;
    stack: Array<{ handle: (...args: unknown[]) => unknown }>;
  };
};

function handler(method: string, path: string) {
  const layer = (router as unknown as { stack: RouteLayer[] }).stack.find((entry) =>
    entry.route?.path === path && entry.route.methods[method]
  );
  if (!layer) throw new Error(`Missing route ${method} ${path}`);
  return layer.route!.stack.at(-1)!.handle;
}

function req(overrides: Record<string, unknown>) {
  return createMockReq({
    user: createMockUser({ role: UserRole.MANAGER }),
    ...overrides,
  });
}

describe('compliance route facility isolation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    assertFacilityAccessMock.mockResolvedValue(true);
  });

  it('updates a check only after resolving its facility and actor access', async () => {
    database.complianceCheck.findFirst.mockResolvedValue({ facilityId: 'facility-1' });
    vi.mocked(updateCheckStatus).mockResolvedValue({ id: 'check-1', status: 'compliant' } as never);
    const request = req({
      params: { id: 'check-1' },
      body: {
        status: 'compliant', notes: 'Verified', evidence: 'Signed',
        evidenceDocumentId: 'document-1', nextReviewDate: new Date('2027-01-01'),
      },
    });
    const res = createMockRes();

    await handler('put', '/checks/:id')(request, res);

    expect(res.body).toEqual({ success: true, data: { id: 'check-1', status: 'compliant' } });
    expect(assertFacilityAccessMock).toHaveBeenCalledWith(request.user, 'facility-1');
    expect(updateCheckStatus).toHaveBeenCalledWith(
      'check-1', expect.objectContaining({ evidenceDocumentId: 'document-1' }),
      'user-1', 'company-1',
    );
  });

  it.each([
    ['/frameworks', { query: { facilityId: 'facility-1' } }],
    ['/frameworks/:id/sections', { params: { id: 'framework-1' }, query: { facilityId: 'facility-1' } }],
    ['/frameworks/:id/stats', { params: { id: 'framework-1' }, query: { facilityId: 'facility-1' } }],
    ['/facility/:facilityId/overview', { params: { facilityId: 'facility-1' } }],
  ])('denies GET %s before any tenant data read', async (path, overrides) => {
    assertFacilityAccessMock.mockResolvedValue(false);
    const request = req(overrides);
    const res = createMockRes();

    await handler('get', path)(request, res);

    expect(res.statusCode).toBe(403);
    expect(res.body.error.code).toBe('FACILITY_FORBIDDEN');
  });

  it('denies a single check outside the actor facility scope', async () => {
    database.complianceCheck.findUnique.mockResolvedValue({ id: 'check-1', facilityId: 'facility-2' });
    assertFacilityAccessMock.mockResolvedValue(false);
    const request = req({ params: { id: 'check-1' } });
    const res = createMockRes();

    await handler('get', '/checks/:id')(request, res);

    expect(res.statusCode).toBe(403);
    expect(res.body.error.code).toBe('FACILITY_FORBIDDEN');
  });
});
