import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SurveyFindingSeverity, SurveyStatus } from '@prisma/client';
import { createMockReq, createMockRes, createMockUser } from '../__tests__/helpers';

const { db, assertFacilityAccessMock, assertFacilityReadAccessMock } = vi.hoisted(() => ({
  db: {},
  assertFacilityAccessMock: vi.fn(),
  assertFacilityReadAccessMock: vi.fn(),
}));

vi.mock('../middleware', () => ({
  authenticate: (_req: unknown, _res: unknown, next: () => void) => next(),
  requireRole: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../middleware/facilityAccess', () => ({
  assertFacilityAccess: assertFacilityAccessMock,
  assertFacilityReadAccess: assertFacilityReadAccessMock,
  getAssignedFacilityIds: vi.fn(),
}));
vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: vi.fn(() => db) }));
vi.mock('../config/logger', () => ({
  default: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));
vi.mock('../services/surveyService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/surveyService')>();
  return {
    ...actual,
    listSurveys: vi.fn(),
    getSurveyById: vi.fn(),
    createSurvey: vi.fn(),
    updateSurvey: vi.fn(),
    deleteSurvey: vi.fn(),
    updateSurveyStatus: vi.fn(),
    getSurveyStats: vi.fn(),
    getUpcomingSurveys: vi.fn(),
    createSurveyFinding: vi.fn(),
    closeSurveyFinding: vi.fn(),
  };
});

import router from './surveys';
import {
  closeSurveyFinding,
  createSurveyFinding,
  getSurveyById,
  SurveyFindingRuleError,
  updateSurveyStatus,
} from '../services/surveyService';

type RouteLayer = {
  route?: {
    path: string;
    methods: Record<string, boolean>;
    stack: Array<{ handle: (...args: unknown[]) => unknown }>;
  };
};

function handler(path: string) {
  const layer = (router as unknown as { stack: RouteLayer[] }).stack.find((entry) => entry.route?.path === path && entry.route.methods.post);
  if (!layer) throw new Error(`Missing POST ${path}`);
  return layer.route!.stack.at(-1)!.handle;
}

describe('survey finding routes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    assertFacilityAccessMock.mockResolvedValue(true);
    vi.mocked(getSurveyById).mockResolvedValue({ id: 'survey-1', facilityId: 'facility-1' } as never);
  });

  it('creates a finding with tenant and facility scoped arguments', async () => {
    vi.mocked(createSurveyFinding).mockResolvedValue({ id: 'finding-1' } as never);
    const req = createMockReq({
      user: createMockUser(),
      params: { id: 'survey-1' },
      body: {
        description: 'Repair valve', severity: SurveyFindingSeverity.MAJOR,
        dueDate: '2026-09-01T00:00:00.000Z', ownerId: 'owner-1', correctiveWorkOrderId: 'wo-1',
      },
    });
    const res = createMockRes();

    await handler('/:id/findings')(req, res);

    expect(res.statusCode).toBe(201);
    expect(res.body).toEqual({ success: true, data: { id: 'finding-1' } });
    expect(createSurveyFinding).toHaveBeenCalledWith(db, req.user!.companyId, 'survey-1', expect.objectContaining({
      description: 'Repair valve', ownerId: 'owner-1', correctiveWorkOrderId: 'wo-1',
      dueDate: new Date('2026-09-01T00:00:00.000Z'),
    }));
  });

  it('closes a finding with actor and evidence identity', async () => {
    vi.mocked(closeSurveyFinding).mockResolvedValue({ id: 'finding-1', status: 'CLOSED' } as never);
    const req = createMockReq({
      user: createMockUser({ id: 'manager-1' }),
      params: { surveyId: 'survey-1', findingId: 'finding-1' },
      body: { closureEvidenceDocumentId: 'evidence-1' },
    });
    const res = createMockRes();

    await handler('/:surveyId/findings/:findingId/close')(req, res);

    expect(res.body).toEqual({ success: true, data: { id: 'finding-1', status: 'CLOSED' } });
    expect(closeSurveyFinding).toHaveBeenCalledWith(db, req.user!.companyId, 'finding-1', {
      actorId: 'manager-1', closureEvidenceDocumentId: 'evidence-1', surveyId: 'survey-1',
    });
  });

  it.each([
    ['/:id/findings', { id: 'survey-1' }],
    ['/:surveyId/findings/:findingId/close', { surveyId: 'survey-1', findingId: 'finding-1' }],
  ])('denies %s before mutation when facility access fails', async (path, params) => {
    assertFacilityAccessMock.mockResolvedValue(false);
    const req = createMockReq({
      user: createMockUser(), params,
      body: { description: 'Repair', severity: SurveyFindingSeverity.MINOR, dueDate: '2026-09-01', ownerId: 'owner-1', correctiveWorkOrderId: 'wo-1', closureEvidenceDocumentId: 'evidence-1' },
    });
    const res = createMockRes();

    await handler(path)(req, res);

    expect(res.statusCode).toBe(403);
    expect(res.body.error.code).toBe('FACILITY_FORBIDDEN');
    expect(createSurveyFinding).not.toHaveBeenCalled();
    expect(closeSurveyFinding).not.toHaveBeenCalled();
  });

  it('maps the service finding rule contract without leaking internals', async () => {
    vi.mocked(createSurveyFinding).mockRejectedValue(
      new SurveyFindingRuleError('FINDING_OWNER_FACILITY_MISMATCH', 'Owner mismatch', 400),
    );
    const req = createMockReq({
      user: createMockUser(), params: { id: 'survey-1' },
      body: { description: 'Repair', severity: SurveyFindingSeverity.MINOR, dueDate: '2026-09-01', ownerId: 'owner-1', correctiveWorkOrderId: 'wo-1' },
    });
    const res = createMockRes();

    await handler('/:id/findings')(req, res);

    expect(res.statusCode).toBe(400);
    expect(res.body.error).toEqual({ code: 'FINDING_OWNER_FACILITY_MISMATCH', message: 'Owner mismatch' });
  });

  it.each([
    ['/:id/findings', createSurveyFinding, 'SURVEY_FINDING_CREATE_FAILED'],
    ['/:surveyId/findings/:findingId/close', closeSurveyFinding, 'SURVEY_FINDING_CLOSE_FAILED'],
  ])('maps an unexpected %s failure to a bounded error', async (path, operation, code) => {
    vi.mocked(operation).mockRejectedValue(new Error('private database detail') as never);
    const req = createMockReq({
      user: createMockUser({ id: 'manager-1' }),
      params: { id: 'survey-1', surveyId: 'survey-1', findingId: 'finding-1' },
      body: {
        description: 'Repair', severity: SurveyFindingSeverity.MINOR,
        dueDate: '2026-09-01', ownerId: 'owner-1', correctiveWorkOrderId: 'wo-1',
        closureEvidenceDocumentId: 'evidence-1',
      },
    });
    const res = createMockRes();

    await handler(path)(req, res);

    expect(res.statusCode).toBe(500);
    expect(res.body.error).toEqual(expect.objectContaining({ code }));
    expect(JSON.stringify(res.body)).not.toContain('private database detail');
  });

  it('reads survey history through the audit-history rule for GET /:id', async () => {
    const layer = (router as unknown as { stack: RouteLayer[] }).stack.find((entry) => entry.route?.path === '/:id' && entry.route.methods.get);
    const admin = createMockUser({ role: 'ADMIN' as never });

    // Denied read (non-admin, or a foreign facility) is a 403.
    assertFacilityReadAccessMock.mockResolvedValue(false);
    const denied = createMockRes();
    await layer!.route!.stack.at(-1)!.handle(createMockReq({ user: admin, params: { id: 'survey-1' } }), denied);
    expect(assertFacilityReadAccessMock).toHaveBeenCalledWith(expect.objectContaining({ role: 'ADMIN' }), 'facility-1');
    expect(denied.statusCode).toBe(403);

    // An admin read of a deactivated facility's survey is allowed.
    assertFacilityReadAccessMock.mockResolvedValue(true);
    const allowed = createMockRes();
    await layer!.route!.stack.at(-1)!.handle(createMockReq({ user: admin, params: { id: 'survey-1' } }), allowed);
    expect(allowed.statusCode).toBe(200);
  });

  it('refuses survey writes on an inactive facility even for admins', async () => {
    const layer = (router as unknown as { stack: RouteLayer[] }).stack.find((entry) => entry.route?.path === '/:id' && entry.route.methods.delete);
    assertFacilityAccessMock.mockResolvedValue(false);
    assertFacilityReadAccessMock.mockResolvedValue(true);
    vi.mocked(getSurveyById).mockResolvedValue({ id: 'survey-1', facilityId: 'facility-1' } as never);
    const res = createMockRes();
    await layer!.route!.stack.at(-1)!.handle(createMockReq({ user: createMockUser({ role: 'ADMIN' as never }), params: { id: 'survey-1' } }), res);
    expect(res.statusCode).toBe(403);
  });
});

describe('PATCH /surveys/:id/status', () => {
  const patch = async (body: Record<string, unknown>) => {
    const layer = (router as unknown as { stack: RouteLayer[] }).stack
      .find((entry) => entry.route?.path === '/:id/status' && entry.route.methods.patch);
    const res = createMockRes();
    await layer!.route!.stack.at(-1)!.handle(createMockReq({ user: createMockUser(), params: { id: 'survey-1' }, body }), res);
    return res;
  };
  const dueDate = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);

  beforeEach(() => {
    vi.clearAllMocks();
    assertFacilityAccessMock.mockResolvedValue(true);
    vi.mocked(updateSurveyStatus).mockResolvedValue({ id: 'survey-1' } as never);
    vi.mocked(getSurveyById).mockResolvedValue({ id: 'survey-1', facilityId: 'facility-1', status: SurveyStatus.POSTPONED, dueDate } as never);
  });

  it.each([SurveyStatus.SCHEDULED, SurveyStatus.DUE_SOON, SurveyStatus.OVERDUE])('refuses %s: the due date decides it', async (status) => {
    const res = await patch({ status });
    expect(res.statusCode).toBe(400);
    expect(res.body.error.code).toBe('SURVEY_STATUS_FOLLOWS_DUE_DATE');
    expect(updateSurveyStatus).not.toHaveBeenCalled();
  });

  it('needs exactly one of status and followDueDate: true', async () => {
    for (const body of [{}, { followDueDate: false }, { status: SurveyStatus.POSTPONED, followDueDate: true }]) {
      const res = await patch(body);
      expect(res.statusCode, JSON.stringify(body)).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
    expect(updateSurveyStatus).not.toHaveBeenCalled();
  });

  it('sets a person-set status as asked', async () => {
    const res = await patch({ status: SurveyStatus.IN_PROGRESS });
    expect(res.statusCode).toBe(200);
    expect(updateSurveyStatus).toHaveBeenCalledWith('survey-1', expect.any(String), SurveyStatus.IN_PROGRESS);
  });

  it('hands a postponed survey back to its due date, but never reopens a completed one', async () => {
    const res = await patch({ followDueDate: true });
    expect(res.statusCode).toBe(200);
    expect(updateSurveyStatus).toHaveBeenCalledWith('survey-1', expect.any(String), SurveyStatus.OVERDUE);

    vi.mocked(updateSurveyStatus).mockClear();
    vi.mocked(getSurveyById).mockResolvedValue({ id: 'survey-1', facilityId: 'facility-1', status: SurveyStatus.COMPLETED, dueDate } as never);
    const completed = await patch({ followDueDate: true });
    expect(completed.statusCode).toBe(409);
    expect(completed.body.error.code).toBe('SURVEY_COMPLETED');
    expect(updateSurveyStatus).not.toHaveBeenCalled();
  });
});
