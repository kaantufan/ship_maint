import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CertificateStatus,
  SurveyFindingSeverity,
  SurveyFindingStatus,
  UserRole,
  WorkOrderStatus,
} from '@prisma/client';
import type { TenantPrismaClient } from '../config/tenantPrisma';

const { tenantDbMock, accessibleFacilityIdsMock, resolveWorkOrderParentMock } = vi.hoisted(() => ({
  tenantDbMock: { survey: { findFirst: vi.fn() } },
  accessibleFacilityIdsMock: vi.fn(),
  resolveWorkOrderParentMock: vi.fn(),
}));

vi.mock('../config/tenantPrisma', () => ({
  getTenantPrisma: vi.fn(() => tenantDbMock),
}));
vi.mock('../config/logger', () => ({
  default: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));
vi.mock('./facilityScopeService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./facilityScopeService')>()),
  getAccessibleFacilityIds: accessibleFacilityIdsMock,
  resolveWorkOrderParent: resolveWorkOrderParentMock,
}));

import {
  BusinessRuleError,
  CertificateNotFoundError,
  getCertificateById,
  renewCertificate,
} from './certificateService';
import {
  calculateCompliancePercentage,
  updateCheckStatus,
} from './complianceService';
import {
  closeSurveyFinding,
  createSurveyFinding,
  getSurveyById,
} from './surveyService';
import {
  getActiveTimer,
  getTimeEntriesByDateRange,
  startTimer,
  TimeEntryAccessError,
} from './timeEntryService';

function transactionalDb<T extends object>(tx: T): TenantPrismaClient {
  return {
    $transaction: vi.fn(async (callback: (client: T) => unknown) => callback(tx)),
  } as unknown as TenantPrismaClient;
}

function trustedEvidence(id = 'document-1', facilityId = 'facility-1') {
  return {
    id,
    facilityId,
    systemId: null,
    partId: null,
    maintenanceRecordId: null,
    workOrderId: null,
    malwareScanStatus: 'CLEAN',
    malwareScanErrorCode: null,
    contentSha256: 'a'.repeat(64),
    scannedSha256: 'a'.repeat(64),
    scanFacilityId: facilityId,
    malwareScannedAt: new Date('2026-08-14T06:00:00.000Z'),
    malwareScannerEngine: 'ClamAV',
    malwareScannerVersion: '1.4.5',
    malwareSignatureVersion: '28081',
    malwareScanFindingName: null,
  };
}

describe('certificate renewal lineage', () => {
  const existing = {
    id: 'certificate-1', name: 'Safety', category: 'statutory', issuedBy: 'Class',
    classSociety: null, facilityId: 'facility-1', status: CertificateStatus.ACTIVE,
    renewedCertificate: null,
  };

  it('locks the source, creates its successor, and marks history renewed', async () => {
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: existing.id }]),
      certificate: {
        findFirst: vi.fn().mockResolvedValue(existing),
        create: vi.fn().mockResolvedValue({ id: 'certificate-2' }),
        update: vi.fn().mockResolvedValue({}),
      },
    };
    const issuedDate = new Date('2026-02-01T00:00:00Z');
    const expiryDate = new Date('2028-02-01T00:00:00Z');

    await expect(renewCertificate(transactionalDb(tx), existing.id, 'company-1', {
      issuedDate, expiryDate, certificateNo: 'NEW-2', metadata: { source: 'class' },
    })).resolves.toEqual({ id: 'certificate-2' });

    expect(tx.certificate.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        companyId: 'company-1', facilityId: 'facility-1',
        previousCertificateId: existing.id, certificateNo: 'NEW-2',
      }),
    }));
    expect(tx.certificate.update).toHaveBeenCalledWith({
      where: { id: existing.id }, data: { status: CertificateStatus.RENEWED },
    });
  });

  it('rejects invalid dates and a missing locked source', async () => {
    const invalidDb = transactionalDb({});
    await expect(renewCertificate(invalidDb, existing.id, 'company-1', {
      issuedDate: new Date('2027-01-01'), expiryDate: new Date('2026-01-01'),
    })).rejects.toBeInstanceOf(BusinessRuleError);
    expect(invalidDb.$transaction).not.toHaveBeenCalled();

    await expect(renewCertificate(transactionalDb({
      $queryRaw: vi.fn().mockResolvedValue([]), certificate: {},
    }), existing.id, 'company-1', {
      issuedDate: new Date('2026-01-01'), expiryDate: new Date('2027-01-01'),
    })).rejects.toBeInstanceOf(CertificateNotFoundError);
  });

  it('returns a tenant-scoped certificate with renewal relations', async () => {
    const certificate = { ...existing, expiryDate: new Date('2028-01-01') };
    const database = {
      certificate: { findFirst: vi.fn().mockResolvedValue(certificate) },
    } as unknown as TenantPrismaClient;

    await expect(getCertificateById(database, existing.id, 'company-1')).resolves.toMatchObject({
      id: existing.id, calculatedStatus: CertificateStatus.ACTIVE,
    });
    expect(database.certificate.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: existing.id, companyId: 'company-1' },
      include: expect.objectContaining({ previousCertificate: expect.anything(), renewedCertificate: expect.anything() }),
    }));
  });
});

describe('compliance evidence truthfulness', () => {
  const updated = {
    id: 'check-1', requirement: 'Evidence', evidence: 'Signed inspection',
    status: 'compliant', assessedDate: new Date(), assessedBy: 'user-1',
    nextReviewDate: null, documentUrl: null, evidenceDocumentId: 'document-1',
    notes: null, priority: 'high', facilityId: 'facility-1', sectionId: 'section-1',
  };

  it('accepts compliant only with clean same-facility evidence', async () => {
    const database = {
      complianceCheck: {
        findUnique: vi.fn().mockResolvedValue(updated),
        update: vi.fn().mockResolvedValue(updated),
      },
      document: { findFirst: vi.fn().mockResolvedValue(trustedEvidence()) },
    } as unknown as TenantPrismaClient;

    await expect(updateCheckStatus('check-1', {
      status: 'compliant', evidence: 'Signed inspection', evidenceDocumentId: 'document-1',
    }, 'user-1', 'company-1', database)).resolves.toMatchObject(updated);
    expect(database.document.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ companyId: 'company-1', facilityId: 'facility-1' }),
      include: expect.any(Object),
    }));
  });

  it('rejects missing compliant evidence and unjustified not-applicable status', async () => {
    const database = {
      complianceCheck: { findUnique: vi.fn().mockResolvedValue(updated) },
    } as unknown as TenantPrismaClient;
    await expect(updateCheckStatus('check-1', { status: 'compliant' }, 'user-1', 'company-1', database))
      .rejects.toMatchObject({ code: 'COMPLIANCE_EVIDENCE_REQUIRED' });
    await expect(updateCheckStatus('check-1', { status: 'not_applicable' }, 'user-1', 'company-1', database))
      .rejects.toMatchObject({ code: 'NOT_APPLICABLE_JUSTIFICATION_REQUIRED' });
  });

  it('counts only clean evidence and excludes justified N/A from the denominator', async () => {
    const database = {
      complianceSection: { findMany: vi.fn().mockResolvedValue([{ id: 'section-1' }]) },
      complianceCheck: { findMany: vi.fn().mockResolvedValue([
        { status: 'compliant', evidenceDocumentId: 'clean', evidenceDocument: trustedEvidence('clean') },
        { status: 'compliant', evidenceDocumentId: 'dirty', evidenceDocument: { malwareScanStatus: 'CLEAN' } },
        { status: 'non_compliant', evidenceDocumentId: null, evidenceDocument: null },
        { status: 'partially_compliant', evidenceDocumentId: null, evidenceDocument: null },
        { status: 'not_assessed', evidenceDocumentId: null, evidenceDocument: null },
        { status: 'not_applicable', evidenceDocumentId: null, evidenceDocument: null },
      ]) },
    } as unknown as TenantPrismaClient;

    await expect(calculateCompliancePercentage('framework-1', 'facility-1', 'company-1', database))
      .resolves.toMatchObject({
        totalChecks: 6, compliantChecks: 1, nonCompliantChecks: 1,
        partiallyCompliantChecks: 1, notAssessedChecks: 1,
        notApplicableChecks: 1, unknownEvidenceChecks: 2, compliancePercentage: 20,
      });
  });
});

describe('survey finding lifecycle', () => {
  it('loads facility-scoped relations for the detail view', async () => {
    tenantDbMock.survey.findFirst.mockResolvedValue({ id: 'survey-1' });

    await expect(getSurveyById('survey-1', 'company-1')).resolves.toEqual({ id: 'survey-1' });
    expect(tenantDbMock.survey.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'survey-1', companyId: 'company-1' },
      include: expect.objectContaining({ facility: expect.anything(), findingRecords: expect.anything() }),
    }));
  });

  it('creates a finding only for assigned owner and same-facility corrective work', async () => {
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: 'survey-1', facilityId: 'facility-1' }]),
      user: { findFirst: vi.fn().mockResolvedValue({ id: 'owner-1', facilityAssignments: [{ id: 'assignment-1' }] }) },
      workOrder: { findFirst: vi.fn().mockResolvedValue({ id: 'wo-1' }) },
      surveyFinding: { create: vi.fn().mockResolvedValue({ id: 'finding-1' }) },
    };

    await expect(createSurveyFinding(transactionalDb(tx), 'company-1', 'survey-1', {
      description: '  Repair the valve  ', severity: SurveyFindingSeverity.MAJOR,
      dueDate: new Date('2026-09-01'), ownerId: 'owner-1', correctiveWorkOrderId: 'wo-1',
    })).resolves.toEqual({ id: 'finding-1' });
    expect(tx.surveyFinding.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ description: 'Repair the valve', companyId: 'company-1', facilityId: 'facility-1' }),
    }));
  });

  it('rejects an unassigned finding owner', async () => {
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: 'survey-1', facilityId: 'facility-1' }]),
      user: { findFirst: vi.fn().mockResolvedValue({ id: 'owner-1', facilityAssignments: [] }) },
      workOrder: { findFirst: vi.fn().mockResolvedValue({ id: 'wo-1' }) },
      surveyFinding: { create: vi.fn() },
    };
    await expect(createSurveyFinding(transactionalDb(tx), 'company-1', 'survey-1', {
      description: 'Mismatch', severity: SurveyFindingSeverity.MINOR,
      dueDate: new Date('2026-09-01'), ownerId: 'owner-1', correctiveWorkOrderId: 'wo-1',
    })).rejects.toMatchObject({ code: 'FINDING_OWNER_FACILITY_MISMATCH' });
  });

  it('closes a finding with completed corrective work and clean evidence', async () => {
    const finding = {
      id: 'finding-1', surveyId: 'survey-1', facilityId: 'facility-1',
      status: SurveyFindingStatus.OPEN, closedById: null, closureEvidenceDocumentId: null,
      correctiveWorkOrder: { status: WorkOrderStatus.COMPLETED },
    };
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: finding.id }]),
      surveyFinding: {
        findFirst: vi.fn().mockResolvedValue(finding),
        update: vi.fn().mockResolvedValue({ ...finding, status: SurveyFindingStatus.CLOSED }),
      },
      user: { findFirst: vi.fn().mockResolvedValue({ role: UserRole.MANAGER, facilityAssignments: [{ id: 'assignment-1' }] }) },
      document: { findFirst: vi.fn().mockResolvedValue(trustedEvidence('evidence-1')) },
    };

    await expect(closeSurveyFinding(transactionalDb(tx), 'company-1', finding.id, {
      actorId: 'manager-1', closureEvidenceDocumentId: 'evidence-1', surveyId: 'survey-1',
    })).resolves.toMatchObject({ status: SurveyFindingStatus.CLOSED });
    expect(tx.surveyFinding.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ closedById: 'manager-1', closureEvidenceDocumentId: 'evidence-1' }),
    }));
  });
});

describe('time entry tenant and facility scope', () => {
  beforeEach(() => {
    accessibleFacilityIdsMock.mockReset();
    resolveWorkOrderParentMock.mockReset().mockResolvedValue({ id: 'wo-1' });
  });

  it('starts a timer after locking the tenant actor, facility, and work order', async () => {
    const created = { id: 'entry-1', workOrderId: 'wo-1', userId: 'tech-1' };
    const rawResults = [undefined, undefined, undefined, [{
      id: 'tech-1', role: UserRole.TECHNICIAN, status: 'APPROVED', isActive: true, deletedAt: null,
    }], [{ id: 'assignment-1' }], undefined];
    const tx = {
      $queryRaw: vi.fn().mockImplementation(() => Promise.resolve(rawResults.shift())),
      workOrder: { findFirst: vi.fn().mockResolvedValue({ id: 'wo-1', status: 'OPEN', facilityId: 'facility-1' }) },
      facility: { findFirst: vi.fn().mockResolvedValue({ id: 'facility-1' }) },
      timeEntry: {
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue(created),
      },
    };

    await expect(startTimer(transactionalDb(tx), {
      workOrderId: 'wo-1', userId: 'tech-1', hourlyRate: 25, companyId: 'company-1',
    })).resolves.toEqual(created);
    expect(tx.timeEntry.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      workOrderId: 'wo-1', userId: 'tech-1', companyId: 'company-1', hourlyRate: 25,
    }) });
  });

  it('denies a timer when the live facility is inactive', async () => {
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue(undefined),
      workOrder: { findFirst: vi.fn().mockResolvedValue({ id: 'wo-1', status: 'OPEN', facilityId: 'facility-1' }) },
      facility: { findFirst: vi.fn().mockResolvedValue(null) },
    };

    await expect(startTimer(transactionalDb(tx), {
      workOrderId: 'wo-1', userId: 'tech-1', companyId: 'company-1',
    })).rejects.toBeInstanceOf(TimeEntryAccessError);
  });

  it('filters date-range reads to the actor accessible facilities', async () => {
    accessibleFacilityIdsMock.mockResolvedValue(['facility-1', 'facility-2']);
    const database = {
      timeEntry: { findMany: vi.fn().mockResolvedValue([{ id: 'entry-1' }]) },
    } as unknown as TenantPrismaClient;
    const actor = { id: 'manager-1', companyId: 'company-1', role: UserRole.MANAGER };

    await expect(getTimeEntriesByDateRange(
      database, 'tech-1', 'company-1', new Date('2026-08-01'), new Date('2026-08-02'), actor,
    )).resolves.toEqual([{ id: 'entry-1' }]);
    expect(database.timeEntry.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        companyId: 'company-1', userId: 'tech-1',
        workOrder: { deletedAt: null, facility: { id: { in: ['facility-1', 'facility-2'] }, isActive: true, deletedAt: null } },
      }),
    }));
  });

  it('authorizes an active timer through the work-order parent boundary', async () => {
    const activeTimer = { id: 'entry-1', workOrderId: 'wo-1' };
    const database = {
      timeEntry: { findFirst: vi.fn().mockResolvedValue(activeTimer) },
    } as unknown as TenantPrismaClient;
    const actor = { id: 'tech-1', companyId: 'company-1', role: UserRole.TECHNICIAN };

    await expect(getActiveTimer(database, 'tech-1', 'company-1', actor)).resolves.toEqual(activeTimer);
    expect(resolveWorkOrderParentMock).toHaveBeenCalledWith(database, actor, 'wo-1');
  });

  it('normalizes a parent-scope rejection to the time-entry access contract', async () => {
    const activeTimer = { id: 'entry-1', workOrderId: 'wo-other' };
    const database = {
      timeEntry: { findFirst: vi.fn().mockResolvedValue(activeTimer) },
    } as unknown as TenantPrismaClient;
    const actor = { id: 'tech-1', companyId: 'company-1', role: UserRole.TECHNICIAN };
    resolveWorkOrderParentMock.mockRejectedValue(new Error('hidden scope detail'));

    await expect(getActiveTimer(database, 'tech-1', 'company-1', actor))
      .rejects.toMatchObject({ code: 'FACILITY_ACCESS_DENIED', statusCode: 403 });
  });
});
