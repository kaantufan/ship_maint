import { ClassSociety, SurveyStatus, SurveyType } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getTenantPrisma, db } = vi.hoisted(() => {
  const db = {
    survey: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      count: vi.fn(),
      groupBy: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    facility: { findFirst: vi.fn() },
  };
  return { getTenantPrisma: vi.fn(() => db), db };
});

vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma }));

import {
  createSurvey,
  deleteSurvey,
  getSurveyById,
  getSurveyStats,
  getUpcomingSurveys,
  listSurveys,
  updateSurvey,
  updateSurveyStatus,
} from './surveyService';

const companyId = 'company-1';
const baseSurvey = {
  id: 'survey-1',
  companyId,
  facilityId: 'facility-1',
  surveyType: SurveyType.ANNUAL,
  classSociety: ClassSociety.DNV,
  status: SurveyStatus.SCHEDULED,
  dueDate: new Date('2026-08-30'),
  completedDate: null,
};

describe('surveyService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-30T00:00:00.000Z'));
  });

  it('lists tenant surveys with all filters and date bounds', async () => {
    db.survey.findMany.mockResolvedValue([baseSurvey]);
    db.survey.count.mockResolvedValue(1);
    const dueDateFrom = new Date('2026-08-01');
    const dueDateTo = new Date('2026-08-31');

    await expect(listSurveys(companyId, {
      facilityId: 'facility-1',
      status: SurveyStatus.SCHEDULED,
      surveyType: SurveyType.ANNUAL,
      classSociety: ClassSociety.DNV,
      dueDateFrom,
      dueDateTo,
      search: 'annual',
    })).resolves.toEqual({ surveys: [baseSurvey], total: 1 });
    expect(db.survey.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        companyId,
        facilityId: 'facility-1',
        status: SurveyStatus.SCHEDULED,
        surveyType: SurveyType.ANNUAL,
        classSociety: ClassSociety.DNV,
        dueDate: { gte: dueDateFrom, lte: dueDateTo },
        OR: expect.any(Array),
      },
    }));
  });

  it.each([
    [{}, undefined],
    [{ dueDateFrom: new Date('2026-08-01') }, { gte: new Date('2026-08-01') }],
    [{ dueDateTo: new Date('2026-08-31') }, { lte: new Date('2026-08-31') }],
  ])('supports sparse list filters %#', async (filters, dueDate) => {
    db.survey.findMany.mockResolvedValue([]);
    db.survey.count.mockResolvedValue(0);
    await listSurveys(companyId, filters as any);
    expect(db.survey.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: dueDate ? { companyId, dueDate } : { companyId },
    }));
  });

  it('gets one survey in tenant scope', async () => {
    db.survey.findFirst.mockResolvedValue(baseSurvey);
    await expect(getSurveyById('survey-1', companyId)).resolves.toEqual(baseSurvey);
    expect(db.survey.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'survey-1', companyId },
    }));
  });

  it('rejects create when the facility is outside tenant scope', async () => {
    db.facility.findFirst.mockResolvedValue(null);
    await expect(createSurvey(companyId, {
      surveyType: SurveyType.ANNUAL,
      classSociety: ClassSociety.DNV,
      dueDate: new Date('2026-08-30'),
      facilityId: 'other-facility',
    })).rejects.toThrow('Facility not found');
  });

  it.each([
    [undefined, undefined, null],
    [[], 0, null],
    [[{
      id: 'finding-1',
      description: 'Corrosion',
      severity: 'major',
      status: 'open',
    }], 100.5, 'json'],
  ])('creates scoped survey with findings/cost combination %#', async (findings, estimatedCost, expectedFindings) => {
    db.facility.findFirst.mockResolvedValue({ id: 'facility-1' });
    db.survey.create.mockImplementation(async ({ data }: any) => ({ id: 'survey-1', ...data }));

    const result = await createSurvey(companyId, {
      surveyType: SurveyType.ANNUAL,
      classSociety: ClassSociety.DNV,
      dueDate: new Date('2026-08-30'),
      facilityId: 'facility-1',
      findings: findings as any,
      estimatedCost,
    });
    expect(result.companyId).toBe(companyId);
    expect(result.estimatedCost?.toString() ?? null).toBe(estimatedCost === undefined ? null : String(estimatedCost));
    if (expectedFindings === 'json') {
      expect(result.findings).toBe(JSON.stringify(findings));
    } else {
      expect(result.findings).toBeUndefined();
    }
  });

  it('rejects update outside tenant scope', async () => {
    db.survey.findFirst.mockResolvedValue(null);
    await expect(updateSurvey('survey-1', companyId, {})).rejects.toThrow('Survey not found');
  });

  it('updates costs, findings, completion status and removes undefined keys', async () => {
    db.survey.findFirst.mockResolvedValue(baseSurvey);
    db.survey.update.mockImplementation(async ({ data }: any) => ({ ...baseSurvey, ...data }));
    const completedDate = new Date('2026-07-30');
    const findings = [{
      id: 'finding-1',
      description: 'Resolved',
      severity: 'minor' as const,
      status: 'resolved' as const,
    }];

    const result = await updateSurvey('survey-1', companyId, {
      actualCost: 150.25,
      estimatedCost: 100,
      findings,
      completedDate,
      notes: '',
    });
    expect(result.status).toBe(SurveyStatus.COMPLETED);
    expect(result.findings).toBe(JSON.stringify(findings));
    expect(result.actualCost.toString()).toBe('150.25');
    expect(db.survey.update.mock.calls[0][0].data).not.toHaveProperty('description');
  });

  it.each([
    [[], null],
    [undefined, undefined],
  ])('handles findings update %#', async (findings, expected) => {
    db.survey.findFirst.mockResolvedValue(baseSurvey);
    db.survey.update.mockImplementation(async ({ data }: any) => ({ ...baseSurvey, ...data }));
    const result = await updateSurvey('survey-1', companyId, { findings } as any);
    expect(result.findings).toBe(expected);
    expect(result.status).toBe(SurveyStatus.SCHEDULED);
  });

  it('rejects status updates outside tenant scope', async () => {
    db.survey.findFirst.mockResolvedValue(null);
    await expect(updateSurveyStatus('survey-1', companyId, SurveyStatus.COMPLETED))
      .rejects.toThrow('Survey not found');
  });

  it.each([
    [SurveyStatus.COMPLETED, null, true],
    [SurveyStatus.COMPLETED, new Date('2026-07-29'), false],
    [SurveyStatus.SCHEDULED, null, false],
  ])('updates status %s with completedDate=%s', async (status, completedDate, setsDate) => {
    db.survey.findFirst.mockResolvedValue({ ...baseSurvey, completedDate });
    db.survey.update.mockImplementation(async ({ data }: any) => ({ ...baseSurvey, ...data }));
    await updateSurveyStatus('survey-1', companyId, status);
    expect(Boolean(db.survey.update.mock.calls[0][0].data.completedDate)).toBe(setsDate);
  });

  it('deletes only an existing tenant survey', async () => {
    db.survey.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(baseSurvey);
    await expect(deleteSurvey('missing', companyId)).rejects.toThrow('Survey not found');
    await expect(deleteSurvey('survey-1', companyId)).resolves.toBeUndefined();
    expect(db.survey.delete).toHaveBeenCalledWith({ where: { id: 'survey-1' } });
  });

  it.each([undefined, 'facility-1'])('returns survey statistics scoped to facility %s', async (facilityId) => {
    db.survey.count
      .mockResolvedValueOnce(5)
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(2);
    db.survey.groupBy
      .mockResolvedValueOnce([
        { status: SurveyStatus.SCHEDULED, _count: { status: 3 } },
        { status: SurveyStatus.COMPLETED, _count: { status: 2 } },
      ])
      .mockResolvedValueOnce([
        { surveyType: SurveyType.ANNUAL, _count: { surveyType: 5 } },
      ]);

    await expect(getSurveyStats(companyId, facilityId)).resolves.toEqual({
      total: 5,
      byStatus: { SCHEDULED: 3, COMPLETED: 2 },
      byType: { ANNUAL: 5 },
      overdue: 1,
      dueSoon: 2,
    });
  });

  it.each([
    [undefined, undefined, 90],
    ['facility-1', 7, 7],
  ])('gets upcoming non-completed surveys for facility=%s days=%s', async (facilityId, days, expectedDays) => {
    db.survey.findMany.mockResolvedValue([baseSurvey]);
    await expect(getUpcomingSurveys(companyId, facilityId, days)).resolves.toEqual([baseSurvey]);
    const where = db.survey.findMany.mock.calls[0][0].where;
    expect(where.companyId).toBe(companyId);
    expect(where.facilityId).toBe(facilityId);
    expect(where.dueDate.lte).toEqual(new Date(nowPlusDays(expectedDays)));
  });
});

function nowPlusDays(days: number): number {
  return new Date('2026-07-30T00:00:00.000Z').getTime() + days * 24 * 60 * 60 * 1000;
}
