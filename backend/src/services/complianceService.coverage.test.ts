import { beforeEach, describe, expect, it, vi } from 'vitest';

const { findFrameworks, findSections } = vi.hoisted(() => ({
  findFrameworks: vi.fn(),
  findSections: vi.fn(),
}));

vi.mock('../config/tenantPrisma', () => ({
  getTenantPrisma: vi.fn(() => ({
    complianceFramework: { findMany: findFrameworks },
    complianceSection: { findMany: findSections },
  })),
}));

vi.mock('../config/logger', () => ({
  default: { error: vi.fn(), info: vi.fn() },
}));

import { getFrameworkSections, listFrameworks } from './complianceService';

function trustedEvidence(id: string) {
  return {
    id,
    facilityId: 'facility-1',
    systemId: null,
    partId: null,
    maintenanceRecordId: null,
    workOrderId: null,
    malwareScanStatus: 'CLEAN',
    malwareScanErrorCode: null,
    contentSha256: 'a'.repeat(64),
    scannedSha256: 'a'.repeat(64),
    scanFacilityId: 'facility-1',
    malwareScannedAt: new Date('2026-08-14T06:00:00.000Z'),
    malwareScannerEngine: 'ClamAV',
    malwareScannerVersion: '1.4.5',
    malwareSignatureVersion: '28081',
    malwareScanFindingName: null,
  };
}

describe('compliance framework evidence projections', () => {
  beforeEach(() => {
    findFrameworks.mockReset();
    findSections.mockReset();
  });

  it('counts only clean compliant evidence while preserving not-applicable checks', async () => {
    const createdAt = new Date('2026-08-01T00:00:00.000Z');
    const updatedAt = new Date('2026-08-02T00:00:00.000Z');
    findFrameworks.mockResolvedValue([{
      id: 'framework-1',
      code: 'ISM',
      version: '2026',
      description: 'Safety management',
      isActive: true,
      createdAt,
      updatedAt,
      sections: [{
        _count: { checks: 4, children: 0 },
        checks: [
          { status: 'compliant', evidenceDocumentId: 'clean', evidenceDocument: trustedEvidence('clean') },
          { status: 'compliant', evidenceDocumentId: 'dirty', evidenceDocument: { malwareScanStatus: 'CLEAN' } },
          { status: 'compliant', evidenceDocumentId: null, evidenceDocument: null },
          { status: 'not_applicable', evidenceDocumentId: null, evidenceDocument: null },
        ],
      }],
    }]);

    await expect(listFrameworks('company-1', 'facility-1')).resolves.toEqual([{
      id: 'framework-1',
      code: 'ISM',
      version: '2026',
      description: 'Safety management',
      isActive: true,
      totalSections: 1,
      totalChecks: 4,
      compliantChecks: 2,
      compliancePercentage: 50,
      createdAt,
      updatedAt,
    }]);
    expect(findFrameworks).toHaveBeenCalledWith(expect.objectContaining({
      include: expect.objectContaining({ sections: expect.objectContaining({
        include: expect.objectContaining({ checks: expect.objectContaining({
          where: { facilityId: 'facility-1' },
        }) }),
      }) }),
    }));
  });

  it('builds a hierarchy and drops malformed database rows from the public check shape', async () => {
    const assessedDate = new Date('2026-08-03T00:00:00.000Z');
    findSections.mockResolvedValue([
      {
        id: 'root', sectionNo: '1', title: 'Root', description: null,
        sortOrder: 1, parentId: null, _count: { checks: 2, children: 1 },
        checks: [{
          id: 'check-1', requirement: 'Keep records', evidence: 'Signed log',
          status: 'compliant', assessedDate, assessedBy: 'user-1', nextReviewDate: assessedDate,
          documentUrl: '/documents/1', evidenceDocumentId: 'document-1', notes: 'Verified',
          priority: 'high', facilityId: 'facility-1', sectionId: 'root',
        }, { id: 7, requirement: 'Malformed row' }],
      },
      {
        id: 'child', sectionNo: '1.1', title: 'Child', description: 'Detail',
        sortOrder: 2, parentId: 'root', _count: { checks: 0, children: 0 }, checks: [],
      },
      {
        id: 'orphan', sectionNo: '2.1', title: 'Orphan', description: null,
        sortOrder: 3, parentId: 'missing', _count: { checks: 0, children: 0 }, checks: [],
      },
    ]);

    const sections = await getFrameworkSections('framework-1', 'company-1', 'facility-1');
    expect(sections).toHaveLength(1);
    expect(sections[0]).toMatchObject({
      id: 'root',
      checks: [{
        id: 'check-1', status: 'compliant', evidenceDocumentId: 'document-1',
        assessedDate, nextReviewDate: assessedDate,
      }],
      children: [{ id: 'child', checks: [] }],
    });
    expect(findSections).toHaveBeenCalledWith(expect.objectContaining({
      where: { frameworkId: 'framework-1', framework: { companyId: 'company-1' } },
    }));
  });
});
