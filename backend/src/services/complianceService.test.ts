import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getTenantPrisma, logger, db } = vi.hoisted(() => {
  const db = {
    complianceFramework: { findMany: vi.fn() },
    complianceSection: { findMany: vi.fn() },
    complianceCheck: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      create: vi.fn(),
    },
  };
  return {
    getTenantPrisma: vi.fn(() => db),
    logger: { info: vi.fn(), error: vi.fn() },
    db,
  };
});

vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma }));
vi.mock('../config/logger', () => ({ default: logger }));

import {
  calculateCompliancePercentage,
  getFrameworkSections,
  getSectionChecks,
  initializeFrameworkChecks,
  listFrameworks,
  updateCheckStatus,
} from './complianceService';

const companyId = 'company-1';
const facilityId = 'facility-1';

const baseCheck = {
  id: 'check-1',
  requirement: 'Inspect equipment',
  evidence: null,
  status: 'not_assessed',
  assessedDate: null,
  assessedBy: null,
  nextReviewDate: null,
  documentUrl: null,
  notes: null,
  priority: 'medium',
  facilityId,
  sectionId: 'section-1',
};

describe('complianceService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-30T10:00:00.000Z'));
  });

  it('lists facility-filtered frameworks with conservative status math', async () => {
    db.complianceFramework.findMany.mockResolvedValue([
      {
        id: 'fw-1',
        code: 'ISM',
        version: '1',
        description: 'Safety',
        isActive: true,
        createdAt: new Date('2026-01-01'),
        updatedAt: new Date('2026-01-02'),
        sections: [
          {
            _count: { checks: 99, children: 0 },
            checks: [
              { id: 'c1', status: 'compliant' },
              { id: 'c2', status: 'not_applicable' },
              { id: 'c3', status: 'non_compliant' },
            ],
          },
          { _count: { checks: 0, children: 0 }, checks: [] },
        ],
      },
    ]);

    await expect(listFrameworks(companyId, facilityId)).resolves.toMatchObject([
      {
        totalSections: 2,
        totalChecks: 3,
        compliantChecks: 2,
        compliancePercentage: 67,
      },
    ]);
    expect(db.complianceFramework.findMany).toHaveBeenCalledWith(expect.objectContaining({
      include: {
        sections: {
          include: {
            _count: { select: { checks: true, children: true } },
            checks: {
              where: { facilityId },
              select: { id: true, status: true },
            },
          },
        },
      },
    }));
  });

  it('lists unfiltered frameworks using counts and zero compliance', async () => {
    db.complianceFramework.findMany.mockResolvedValue([
      {
        id: 'fw-1',
        code: 'ISM',
        version: '1',
        description: 'Safety',
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        sections: [{ _count: { checks: 4, children: 0 } }],
      },
      {
        id: 'fw-2',
        code: 'EMPTY',
        version: '1',
        description: 'Empty',
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        sections: [],
      },
    ]);

    const result = await listFrameworks(companyId);
    expect(result[0]).toMatchObject({ totalChecks: 4, compliantChecks: 0, compliancePercentage: 0 });
    expect(result[1]).toMatchObject({ totalChecks: 0, compliancePercentage: 0 });
    expect(db.complianceFramework.findMany.mock.calls[0][0].include.sections.include.checks).toBe(false);
  });

  it('logs and rethrows framework query failures without swallowing them', async () => {
    const error = new Error('database unavailable');
    db.complianceFramework.findMany.mockRejectedValue(error);
    await expect(listFrameworks(companyId, facilityId)).rejects.toBe(error);
    expect(logger.error).toHaveBeenCalledWith(
      'Failed to list compliance frameworks',
      { error, companyId, facilityId },
    );
  });

  it('builds a hierarchy and ignores orphaned children', async () => {
    db.complianceSection.findMany.mockResolvedValue([
      {
        id: 'root',
        sectionNo: '1',
        title: 'Root',
        description: null,
        sortOrder: 1,
        parentId: null,
        _count: { checks: 1, children: 1 },
        checks: [baseCheck],
      },
      {
        id: 'child',
        sectionNo: '1.1',
        title: 'Child',
        description: 'Nested',
        sortOrder: 2,
        parentId: 'root',
        _count: { checks: 0, children: 0 },
        checks: [],
      },
      {
        id: 'orphan',
        sectionNo: '9',
        title: 'Orphan',
        description: null,
        sortOrder: 9,
        parentId: 'missing',
        _count: { checks: 0, children: 0 },
        checks: [],
      },
    ]);

    const result = await getFrameworkSections('fw-1', companyId, facilityId);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      id: 'root',
      checks: [baseCheck],
      children: [{ id: 'child', checks: [] }],
    });
  });

  it('returns roots without checks when no facility is selected', async () => {
    db.complianceSection.findMany.mockResolvedValue([{
      id: 'root',
      sectionNo: '1',
      title: 'Root',
      description: null,
      sortOrder: 1,
      parentId: null,
      _count: { checks: 1, children: 0 },
    }]);
    await expect(getFrameworkSections('fw-1', companyId)).resolves.toMatchObject([
      { id: 'root', checks: [] },
    ]);
    expect(db.complianceSection.findMany.mock.calls[0][0].include.checks).toBe(false);
  });

  it('logs and rethrows section hierarchy failures', async () => {
    const error = new Error('section query failed');
    db.complianceSection.findMany.mockRejectedValue(error);
    await expect(getFrameworkSections('fw-1', companyId, facilityId)).rejects.toBe(error);
    expect(logger.error).toHaveBeenCalled();
  });

  it('maps section checks from tenant/facility scope', async () => {
    db.complianceCheck.findMany.mockResolvedValue([baseCheck]);
    await expect(getSectionChecks('section-1', facilityId, companyId))
      .resolves.toEqual([baseCheck]);
    expect(db.complianceCheck.findMany).toHaveBeenCalledWith({
      where: { sectionId: 'section-1', facilityId },
      orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }],
    });
  });

  it('logs and rethrows check list failures', async () => {
    const error = new Error('checks failed');
    db.complianceCheck.findMany.mockRejectedValue(error);
    await expect(getSectionChecks('section-1', facilityId, companyId)).rejects.toBe(error);
  });

  it('rejects check updates that are not found in tenant scope', async () => {
    db.complianceCheck.findUnique.mockResolvedValue(null);
    await expect(updateCheckStatus(
      'missing',
      { status: 'compliant' },
      'user-1',
      companyId,
    )).rejects.toThrow('Compliance check not found');
    expect(db.complianceCheck.update).not.toHaveBeenCalled();
  });

  it('records assessor metadata and every optional field for assessed checks', async () => {
    db.complianceCheck.findUnique.mockResolvedValue(baseCheck);
    db.complianceCheck.update.mockImplementation(async ({ data }: any) => ({
      ...baseCheck,
      ...data,
    }));
    const nextReviewDate = new Date('2027-01-01');

    const result = await updateCheckStatus('check-1', {
      status: 'partially_compliant',
      notes: '',
      evidence: 'Photo',
      documentUrl: '',
      nextReviewDate,
    }, 'user-1', companyId);

    expect(result).toMatchObject({
      status: 'partially_compliant',
      assessedBy: 'user-1',
      assessedDate: new Date('2026-07-30T10:00:00.000Z'),
      notes: '',
      evidence: 'Photo',
      documentUrl: '',
      nextReviewDate,
    });
  });

  it('does not add assessor metadata or absent optional fields for not-assessed checks', async () => {
    db.complianceCheck.findUnique.mockResolvedValue(baseCheck);
    db.complianceCheck.update.mockImplementation(async ({ data }: any) => ({
      ...baseCheck,
      ...data,
    }));

    await updateCheckStatus('check-1', { status: 'not_assessed' }, 'user-1', companyId);
    const updateData = db.complianceCheck.update.mock.calls[0][0].data;
    expect(updateData).not.toHaveProperty('assessedBy');
    expect(updateData).not.toHaveProperty('notes');
  });

  it('calculates compliance with not-assessed checks excluded from the denominator', async () => {
    db.complianceSection.findMany.mockResolvedValue([{ id: 's1' }, { id: 's2' }]);
    db.complianceCheck.findMany.mockResolvedValue([
      { status: 'compliant' },
      { status: 'non_compliant' },
      { status: 'partially_compliant' },
      { status: 'not_assessed' },
      { status: 'not_applicable' },
    ]);

    await expect(calculateCompliancePercentage('fw-1', facilityId, companyId)).resolves.toEqual({
      frameworkId: 'fw-1',
      facilityId,
      totalChecks: 5,
      compliantChecks: 1,
      nonCompliantChecks: 1,
      partiallyCompliantChecks: 1,
      notAssessedChecks: 1,
      notApplicableChecks: 1,
      compliancePercentage: 50,
    });
  });

  it('returns zero percentage when every check is unassessed', async () => {
    db.complianceSection.findMany.mockResolvedValue([]);
    db.complianceCheck.findMany.mockResolvedValue([{ status: 'not_assessed' }]);
    await expect(calculateCompliancePercentage('fw-1', facilityId, companyId))
      .resolves.toMatchObject({ totalChecks: 1, compliancePercentage: 0 });
  });

  it('logs and rethrows compliance calculation failures', async () => {
    const error = new Error('calculation failed');
    db.complianceSection.findMany.mockRejectedValue(error);
    await expect(calculateCompliancePercentage('fw-1', facilityId, companyId))
      .rejects.toBe(error);
  });

  it('initializes one check per missing section and counts existing checks as skipped', async () => {
    db.complianceSection.findMany.mockResolvedValue([
      { id: 's1', title: 'Existing', checks: [{ id: 'c1' }, { id: 'c2' }] },
      { id: 's2', title: 'Create me', checks: [] },
    ]);
    db.complianceCheck.create.mockResolvedValue({});

    await expect(initializeFrameworkChecks('fw-1', facilityId, companyId))
      .resolves.toEqual({ created: 1, skipped: 2 });
    expect(db.complianceCheck.create).toHaveBeenCalledWith({
      data: {
        requirement: 'Create me',
        evidence: null,
        status: 'not_assessed',
        priority: 'medium',
        sectionId: 's2',
        facilityId,
        companyId,
      },
    });
  });

  it('logs and rethrows initialization failures', async () => {
    const error = new Error('create failed');
    db.complianceSection.findMany.mockResolvedValue([{ id: 's1', title: 'Create', checks: [] }]);
    db.complianceCheck.create.mockRejectedValue(error);
    await expect(initializeFrameworkChecks('fw-1', facilityId, companyId)).rejects.toBe(error);
    expect(logger.error).toHaveBeenCalled();
  });
});
