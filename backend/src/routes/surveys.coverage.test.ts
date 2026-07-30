import { ClassSociety, SurveyStatus, SurveyType } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockReq, createMockRes, createMockUser } from '../__tests__/helpers';

const mocks = vi.hoisted(() => ({
  db: {
    facilityAssignment: { findFirst: vi.fn() },
  },
  getTenantPrisma: vi.fn(),
  assertFacilityAccess: vi.fn(),
  logger: { error: vi.fn() },
  listSurveys: vi.fn(),
  getSurveyById: vi.fn(),
  createSurvey: vi.fn(),
  updateSurvey: vi.fn(),
  deleteSurvey: vi.fn(),
  updateSurveyStatus: vi.fn(),
  getSurveyStats: vi.fn(),
  getUpcomingSurveys: vi.fn(),
}));

vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: mocks.getTenantPrisma }));
vi.mock('../config/logger', () => ({ default: mocks.logger }));
vi.mock('../middleware', () => ({
  authenticate: (_req: unknown, _res: unknown, next: () => void) => next(),
  requireRole: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../middleware/facilityAccess', () => ({
  assertFacilityAccess: mocks.assertFacilityAccess,
}));
vi.mock('../config/rbac', () => ({
  isAdminRole: (role: string) => role === 'ADMIN' || role === 'SUPER_ADMIN',
}));
vi.mock('../services/surveyService', () => ({
  listSurveys: mocks.listSurveys,
  getSurveyById: mocks.getSurveyById,
  createSurvey: mocks.createSurvey,
  updateSurvey: mocks.updateSurvey,
  deleteSurvey: mocks.deleteSurvey,
  updateSurveyStatus: mocks.updateSurveyStatus,
  getSurveyStats: mocks.getSurveyStats,
  getUpcomingSurveys: mocks.getUpcomingSurveys,
}));

import router from './surveys';

function handler(method: string, path: string) {
  const layer = (router as any).stack.find(
    (candidate: any) => candidate.route?.path === path && candidate.route.methods[method],
  );
  if (!layer) throw new Error(`Missing route ${method} ${path}`);
  return layer.route.stack.at(-1).handle;
}

function req(overrides: Record<string, unknown> = {}) {
  return createMockReq({
    user: createMockUser({ role: 'TECHNICIAN' as any }),
    params: {},
    query: {},
    body: {},
    ...overrides,
  } as any);
}

const list = handler('get', '/');
const stats = handler('get', '/stats');
const upcoming = handler('get', '/upcoming');
const getOne = handler('get', '/:id');
const create = handler('post', '/');
const update = handler('put', '/:id');
const updateStatus = handler('patch', '/:id/status');
const remove = handler('delete', '/:id');

const survey = {
  id: 'survey-1',
  facilityId: 'facility-1',
  findings: '[{"id":"finding-1"}]',
};

describe('survey routes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getTenantPrisma.mockReturnValue(mocks.db);
    mocks.db.facilityAssignment.findFirst.mockResolvedValue({ id: 'assignment-1' });
    mocks.assertFacilityAccess.mockResolvedValue(true);
  });

  it('blocks non-admin list access to an unassigned facility', async () => {
    mocks.db.facilityAssignment.findFirst.mockResolvedValue(null);
    const res = createMockRes();
    await list(req({ query: { facilityId: 'facility-2' } }), res);
    expect(res.statusCode).toBe(403);
    expect(mocks.listSurveys).not.toHaveBeenCalled();
  });

  it('allows admins to list with all parsed filters without assignment lookup', async () => {
    mocks.listSurveys.mockResolvedValue({ surveys: [survey], total: 1 });
    const res = createMockRes();
    await list(req({
      user: createMockUser({ role: 'ADMIN' as any }),
      query: {
        facilityId: 'facility-1',
        status: SurveyStatus.SCHEDULED,
        surveyType: SurveyType.ANNUAL,
        classSociety: ClassSociety.DNV,
        search: 'annual',
        dueDateFrom: '2026-08-01T00:00:00.000Z',
        dueDateTo: '2026-08-31T00:00:00.000Z',
      },
    }), res);
    expect(res.body).toEqual({ success: true, data: [survey], meta: { total: 1 } });
    expect(mocks.db.facilityAssignment.findFirst).not.toHaveBeenCalled();
    expect(mocks.listSurveys).toHaveBeenCalledWith('company-1', expect.objectContaining({
      dueDateFrom: new Date('2026-08-01T00:00:00.000Z'),
      dueDateTo: new Date('2026-08-31T00:00:00.000Z'),
    }));
  });

  it('lists without optional filters and maps service errors', async () => {
    mocks.listSurveys
      .mockResolvedValueOnce({ surveys: [], total: 0 })
      .mockRejectedValueOnce(new Error('failed'));
    const ok = createMockRes();
    await list(req(), ok);
    expect(mocks.listSurveys).toHaveBeenNthCalledWith(1, 'company-1', {
      facilityId: undefined,
      status: undefined,
      surveyType: undefined,
      classSociety: undefined,
      search: undefined,
      dueDateFrom: undefined,
      dueDateTo: undefined,
    });
    const failed = createMockRes();
    await list(req(), failed);
    expect(failed.statusCode).toBe(500);
  });

  it('blocks inaccessible stats/upcoming facility requests', async () => {
    mocks.assertFacilityAccess.mockResolvedValue(false);
    const statsRes = createMockRes();
    await stats(req({ query: { facilityId: 'facility-2' } }), statsRes);
    expect(statsRes.statusCode).toBe(403);
    const upcomingRes = createMockRes();
    await upcoming(req({ query: { facilityId: 'facility-2' } }), upcomingRes);
    expect(upcomingRes.statusCode).toBe(403);
  });

  it('returns stats with/without a facility and maps failures', async () => {
    mocks.getSurveyStats
      .mockResolvedValueOnce({ total: 1 })
      .mockResolvedValueOnce({ total: 2 })
      .mockRejectedValueOnce(new Error('failed'));
    for (const query of [{ facilityId: 'facility-1' }, {}]) {
      const res = createMockRes();
      await stats(req({ query }), res);
      expect(res.statusCode).toBe(200);
    }
    const failed = createMockRes();
    await stats(req(), failed);
    expect(failed.statusCode).toBe(500);
  });

  it('returns upcoming surveys with custom/default days and maps failures', async () => {
    mocks.getUpcomingSurveys
      .mockResolvedValueOnce([survey])
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('failed'));
    const custom = createMockRes();
    await upcoming(req({ query: { facilityId: 'facility-1', days: '7' } }), custom);
    expect(mocks.getUpcomingSurveys).toHaveBeenNthCalledWith(1, 'company-1', 'facility-1', 7);
    const defaults = createMockRes();
    await upcoming(req(), defaults);
    expect(mocks.getUpcomingSurveys).toHaveBeenNthCalledWith(2, 'company-1', undefined, 90);
    const failed = createMockRes();
    await upcoming(req(), failed);
    expect(failed.statusCode).toBe(500);
  });

  it('returns 404/403 for missing or inaccessible survey', async () => {
    mocks.getSurveyById
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(survey);
    const missing = createMockRes();
    await getOne(req({ params: { id: 'survey-1' } }), missing);
    expect(missing.statusCode).toBe(404);
    mocks.db.facilityAssignment.findFirst.mockResolvedValue(null);
    const forbidden = createMockRes();
    await getOne(req({ params: { id: 'survey-1' } }), forbidden);
    expect(forbidden.statusCode).toBe(403);
  });

  it.each([
    ['[{"id":"finding-1"}]', [{ id: 'finding-1' }]],
    ['not-json', null],
    [[{ id: 'finding-1' }], [{ id: 'finding-1' }]],
  ])('normalizes stored findings %#', async (findings, expected) => {
    mocks.getSurveyById.mockResolvedValue({ ...survey, findings });
    const res = createMockRes();
    await getOne(req({
      user: createMockUser({ role: 'ADMIN' as any }),
      params: { id: 'survey-1' },
    }), res);
    expect(res.body.data.findings).toEqual(expected);
  });

  it('maps single survey lookup failures', async () => {
    mocks.getSurveyById.mockRejectedValue(new Error('failed'));
    const res = createMockRes();
    await getOne(req({ params: { id: 'survey-1' } }), res);
    expect(res.statusCode).toBe(500);
  });

  it('blocks create in an unassigned facility', async () => {
    mocks.db.facilityAssignment.findFirst.mockResolvedValue(null);
    const res = createMockRes();
    await create(req({
      body: {
        facilityId: 'facility-2',
        surveyType: SurveyType.ANNUAL,
        classSociety: ClassSociety.DNV,
        dueDate: '2026-08-30',
      },
    }), res);
    expect(res.statusCode).toBe(403);
  });

  it.each([
    [{}, undefined],
    [{ windowStart: '2026-08-01', windowEnd: '2026-08-31' }, 'dates'],
  ])('creates survey with optional window path %#', async (windows, expected) => {
    mocks.createSurvey.mockResolvedValue(survey);
    const res = createMockRes();
    await create(req({
      user: createMockUser({ role: 'ADMIN' as any }),
      body: {
        facilityId: 'facility-1',
        surveyType: SurveyType.ANNUAL,
        classSociety: ClassSociety.DNV,
        dueDate: '2026-08-30',
        ...windows,
      },
    }), res);
    expect(res.statusCode).toBe(201);
    const data = mocks.createSurvey.mock.calls.at(-1)?.[1];
    expect(data.dueDate).toEqual(new Date('2026-08-30'));
    if (expected === 'dates') {
      expect(data.windowStart).toEqual(new Date('2026-08-01'));
      expect(data.windowEnd).toEqual(new Date('2026-08-31'));
    } else {
      expect(data.windowStart).toBeUndefined();
    }
  });

  it.each([
    [new Error('Facility not found'), 400, 'INVALID_FACILITY'],
    [new Error('database unavailable'), 500, 'INTERNAL_ERROR'],
  ])('maps survey create failure %#', async (error, status, code) => {
    mocks.createSurvey.mockRejectedValue(error);
    const res = createMockRes();
    await create(req({
      user: createMockUser({ role: 'ADMIN' as any }),
      body: {
        facilityId: 'facility-1',
        surveyType: SurveyType.ANNUAL,
        classSociety: ClassSociety.DNV,
        dueDate: '2026-08-30',
      },
    }), res);
    expect(res.statusCode).toBe(status);
    expect(res.body.error.code).toBe(code);
  });

  it('rejects missing/inaccessible update targets', async () => {
    mocks.getSurveyById.mockResolvedValueOnce(null).mockResolvedValueOnce(survey);
    const missing = createMockRes();
    await update(req({ params: { id: 'survey-1' } }), missing);
    expect(missing.statusCode).toBe(404);
    mocks.db.facilityAssignment.findFirst.mockResolvedValue(null);
    const forbidden = createMockRes();
    await update(req({ params: { id: 'survey-1' } }), forbidden);
    expect(forbidden.statusCode).toBe(403);
  });

  it('updates and parses every date field', async () => {
    mocks.getSurveyById.mockResolvedValue(survey);
    mocks.updateSurvey.mockResolvedValue({ ...survey, status: SurveyStatus.COMPLETED });
    const res = createMockRes();
    await update(req({
      user: createMockUser({ role: 'ADMIN' as any }),
      params: { id: 'survey-1' },
      body: {
        dueDate: '2026-08-30',
        windowStart: '2026-08-01',
        windowEnd: '2026-08-31',
        completedDate: '2026-08-15',
      },
    }), res);
    expect(mocks.updateSurvey).toHaveBeenCalledWith('survey-1', 'company-1', {
      dueDate: new Date('2026-08-30'),
      windowStart: new Date('2026-08-01'),
      windowEnd: new Date('2026-08-31'),
      completedDate: new Date('2026-08-15'),
    });
  });

  it('updates without dates and maps update failures', async () => {
    mocks.getSurveyById.mockResolvedValue(survey);
    mocks.updateSurvey
      .mockResolvedValueOnce(survey)
      .mockRejectedValueOnce(new Error('failed'));
    const ok = createMockRes();
    await update(req({
      user: createMockUser({ role: 'ADMIN' as any }),
      params: { id: 'survey-1' },
      body: { notes: 'ok' },
    }), ok);
    const failed = createMockRes();
    await update(req({
      user: createMockUser({ role: 'ADMIN' as any }),
      params: { id: 'survey-1' },
    }), failed);
    expect(failed.statusCode).toBe(500);
  });

  it('rejects missing/inaccessible status targets and updates allowed status', async () => {
    mocks.getSurveyById
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(survey)
      .mockResolvedValueOnce(survey);
    const missing = createMockRes();
    await updateStatus(req({ params: { id: 'survey-1' } }), missing);
    expect(missing.statusCode).toBe(404);
    mocks.db.facilityAssignment.findFirst.mockResolvedValueOnce(null);
    const forbidden = createMockRes();
    await updateStatus(req({ params: { id: 'survey-1' } }), forbidden);
    expect(forbidden.statusCode).toBe(403);
    mocks.updateSurveyStatus.mockResolvedValue(survey);
    const ok = createMockRes();
    await updateStatus(req({
      params: { id: 'survey-1' },
      body: { status: SurveyStatus.COMPLETED },
    }), ok);
    expect(ok.statusCode).toBe(200);
  });

  it('maps status update failures', async () => {
    mocks.getSurveyById.mockResolvedValue(survey);
    mocks.updateSurveyStatus.mockRejectedValue(new Error('failed'));
    const res = createMockRes();
    await updateStatus(req({
      user: createMockUser({ role: 'ADMIN' as any }),
      params: { id: 'survey-1' },
      body: { status: SurveyStatus.COMPLETED },
    }), res);
    expect(res.statusCode).toBe(500);
  });

  it('rejects missing/inaccessible delete targets and deletes an allowed survey', async () => {
    mocks.getSurveyById
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(survey)
      .mockResolvedValueOnce(survey);
    const missing = createMockRes();
    await remove(req({ params: { id: 'survey-1' } }), missing);
    expect(missing.statusCode).toBe(404);
    mocks.db.facilityAssignment.findFirst.mockResolvedValueOnce(null);
    const forbidden = createMockRes();
    await remove(req({ params: { id: 'survey-1' } }), forbidden);
    expect(forbidden.statusCode).toBe(403);
    mocks.deleteSurvey.mockResolvedValue(undefined);
    const ok = createMockRes();
    await remove(req({
      user: createMockUser({ role: 'ADMIN' as any }),
      params: { id: 'survey-1' },
    }), ok);
    expect(ok.body.message).toContain('deleted');
  });

  it('maps delete failures', async () => {
    mocks.getSurveyById.mockResolvedValue(survey);
    mocks.deleteSurvey.mockRejectedValue(new Error('failed'));
    const res = createMockRes();
    await remove(req({
      user: createMockUser({ role: 'ADMIN' as any }),
      params: { id: 'survey-1' },
    }), res);
    expect(res.statusCode).toBe(500);
  });
});
