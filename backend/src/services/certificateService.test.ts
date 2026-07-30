import { CertificateStatus, ClassSociety } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { logger } = vi.hoisted(() => ({
  logger: { info: vi.fn() },
}));
vi.mock('../config/logger', () => ({ default: logger }));

import {
  BusinessRuleError,
  CertificateNotFoundError,
  calculateCertificateStatus,
  checkExpiryStatus,
  createCertificate,
  deleteCertificate,
  getCertificateById,
  getCertificateStats,
  getDaysUntilExpiry,
  getExpiringCertificates,
  listCertificates,
  updateCertificate,
} from './certificateService';

function createDb() {
  return {
    certificate: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      count: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      groupBy: vi.fn(),
    },
    facility: { findFirst: vi.fn() },
  } as any;
}

const companyId = 'company-1';
const now = new Date('2026-07-30T00:00:00.000Z');
const baseCertificate = {
  id: 'cert-1',
  companyId,
  facilityId: 'facility-1',
  name: 'Safety',
  issuedBy: 'Class',
  issuedDate: new Date('2026-01-01T00:00:00.000Z'),
  expiryDate: new Date('2027-01-01T00:00:00.000Z'),
  status: CertificateStatus.ACTIVE,
};

describe('certificateService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(now);
  });

  it('classifies expired, expiring, and active dates at boundaries', () => {
    expect(calculateCertificateStatus(new Date('2026-07-29T00:00:00.000Z')))
      .toBe(CertificateStatus.EXPIRED);
    expect(calculateCertificateStatus(new Date('2026-07-30T00:00:00.000Z')))
      .toBe(CertificateStatus.EXPIRING_SOON);
    expect(calculateCertificateStatus(new Date('2026-08-29T00:00:00.000Z')))
      .toBe(CertificateStatus.EXPIRING_SOON);
    expect(calculateCertificateStatus(new Date('2026-08-30T00:00:00.000Z')))
      .toBe(CertificateStatus.ACTIVE);
    expect(getDaysUntilExpiry(new Date('2026-07-31T00:00:00.000Z'))).toBe(1);
  });

  it('exposes typed business errors', () => {
    expect(new CertificateNotFoundError('secret-id')).toMatchObject({
      name: 'CertificateNotFoundError',
      message: 'Certificate with ID secret-id not found',
    });
    expect(new BusinessRuleError('invalid')).toMatchObject({
      name: 'BusinessRuleError',
      message: 'invalid',
    });
  });

  it('lists certificates with every tenant/facility filter and calculated status', async () => {
    const db = createDb();
    db.certificate.findMany.mockResolvedValue([
      { ...baseCertificate, expiryDate: new Date('2026-08-01'), status: CertificateStatus.ACTIVE },
    ]);
    db.certificate.count.mockResolvedValue(21);

    const result = await listCertificates(db, companyId, {
      classSociety: ClassSociety.DNV,
      status: CertificateStatus.ACTIVE,
      facilityId: ['facility-1', 'facility-2'],
      search: 'safety',
      page: 2,
      limit: 10,
    });

    expect(result.pagination).toEqual({ page: 2, limit: 10, total: 21, pages: 3 });
    expect(result.certificates[0]).toMatchObject({
      calculatedStatus: CertificateStatus.EXPIRING_SOON,
      needsUpdate: true,
    });
    expect(db.certificate.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        companyId,
        facilityId: { in: ['facility-1', 'facility-2'] },
        OR: expect.any(Array),
      }),
      skip: 10,
      take: 10,
    }));
  });

  it('uses safe list defaults and supports one facility', async () => {
    const db = createDb();
    db.certificate.findMany.mockResolvedValue([]);
    db.certificate.count.mockResolvedValue(0);
    await listCertificates(db, companyId, { facilityId: 'facility-1' });
    expect(db.certificate.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { companyId, facilityId: 'facility-1' },
      skip: 0,
      take: 20,
    }));
  });

  it('returns a certificate with calculated status and rejects cross-tenant misses', async () => {
    const db = createDb();
    db.certificate.findFirst
      .mockResolvedValueOnce(baseCertificate)
      .mockResolvedValueOnce(null);

    await expect(getCertificateById(db, 'cert-1', companyId)).resolves.toMatchObject({
      calculatedStatus: CertificateStatus.ACTIVE,
      daysUntilExpiry: 155,
      needsUpdate: false,
    });
    await expect(getCertificateById(db, 'other', companyId))
      .rejects.toBeInstanceOf(CertificateNotFoundError);
  });

  it('rejects invalid dates and facilities when creating', async () => {
    const data = {
      name: 'Safety',
      issuedBy: 'Class',
      issuedDate: new Date('2026-08-01'),
      expiryDate: new Date('2026-08-01'),
      facilityId: 'facility-1',
    };
    const db = createDb();
    await expect(createCertificate(db, companyId, data)).rejects.toThrow('Expiry date');
    db.facility.findFirst.mockResolvedValue(null);
    await expect(createCertificate(db, companyId, {
      ...data,
      expiryDate: new Date('2027-08-01'),
    })).rejects.toThrow('Facility not found');
  });

  it('creates a tenant-scoped certificate with defaults and optional data', async () => {
    const db = createDb();
    db.facility.findFirst.mockResolvedValue({ id: 'facility-1' });
    db.certificate.create.mockImplementation(async ({ data }: any) => ({ id: 'cert-1', ...data }));
    const data = {
      name: 'Safety',
      certificateNo: 'C-1',
      issuedBy: 'Class',
      classSociety: ClassSociety.DNV,
      issuedDate: new Date('2026-01-01'),
      expiryDate: new Date('2027-01-01'),
      facilityId: 'facility-1',
    };

    await expect(createCertificate(db, companyId, data)).resolves.toMatchObject({
      category: 'statutory',
      metadata: {},
      companyId,
      status: CertificateStatus.ACTIVE,
    });
  });

  it('rejects missing, invalid-date, and cross-tenant facility updates', async () => {
    const db = createDb();
    db.certificate.findFirst.mockResolvedValueOnce(null);
    await expect(updateCertificate(db, 'cert-1', companyId, {}))
      .rejects.toBeInstanceOf(CertificateNotFoundError);

    db.certificate.findFirst.mockResolvedValueOnce(baseCertificate);
    await expect(updateCertificate(db, 'cert-1', companyId, {
      expiryDate: new Date('2025-01-01'),
    })).rejects.toThrow('Expiry date');

    db.certificate.findFirst.mockResolvedValueOnce(baseCertificate);
    db.facility.findFirst.mockResolvedValue(null);
    await expect(updateCertificate(db, 'cert-1', companyId, {
      facilityId: 'other-facility',
    })).rejects.toThrow('Facility not found');
  });

  it('updates every supported field and recalculates status', async () => {
    const db = createDb();
    db.certificate.findFirst.mockResolvedValue(baseCertificate);
    db.facility.findFirst.mockResolvedValue({ id: 'facility-2' });
    db.certificate.update.mockImplementation(async ({ data }: any) => ({ ...baseCertificate, ...data }));
    const issuedDate = new Date('2026-01-02');
    const expiryDate = new Date('2026-08-01');

    const result = await updateCertificate(db, 'cert-1', companyId, {
      name: 'Updated',
      certificateNo: '',
      category: 'class',
      issuedBy: 'DNV',
      classSociety: null,
      issuedDate,
      expiryDate,
      lastEndorsement: null,
      nextEndorsement: null,
      notes: '',
      documentUrl: null,
      metadata: { source: 'manual' },
      facilityId: 'facility-2',
    });

    expect(result).toMatchObject({
      name: 'Updated',
      certificateNo: '',
      classSociety: null,
      status: CertificateStatus.EXPIRING_SOON,
      facilityId: 'facility-2',
    });
  });

  it('keeps status and skips facility lookup for sparse/same-facility updates', async () => {
    const db = createDb();
    db.certificate.findFirst.mockResolvedValue(baseCertificate);
    db.certificate.update.mockImplementation(async ({ data }: any) => ({ ...baseCertificate, ...data }));
    await updateCertificate(db, 'cert-1', companyId, { facilityId: 'facility-1' });
    expect(db.facility.findFirst).not.toHaveBeenCalled();
    expect(db.certificate.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: CertificateStatus.ACTIVE }),
    }));
  });

  it('deletes only an existing tenant-scoped certificate', async () => {
    const db = createDb();
    db.certificate.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(baseCertificate);
    await expect(deleteCertificate(db, 'missing', companyId))
      .rejects.toBeInstanceOf(CertificateNotFoundError);
    await expect(deleteCertificate(db, 'cert-1', companyId))
      .resolves.toEqual({ id: 'cert-1', deleted: true });
  });

  it('updates only stale expiry statuses', async () => {
    const db = createDb();
    db.certificate.findMany.mockResolvedValue([
      baseCertificate,
      { ...baseCertificate, id: 'cert-2', expiryDate: new Date('2026-07-01'), status: CertificateStatus.ACTIVE },
    ]);
    await expect(checkExpiryStatus(db, companyId)).resolves.toBe(1);
    expect(db.certificate.update).toHaveBeenCalledWith({
      where: { id: 'cert-2' },
      data: { status: CertificateStatus.EXPIRED },
    });
  });

  it.each([
    [undefined, { companyId }],
    ['facility-1', { companyId, facilityId: 'facility-1' }],
    [[], { companyId, facilityId: { in: [] } }],
  ])('returns scoped statistics for facility input %#', async (facilityId, expectedWhere) => {
    const db = createDb();
    db.certificate.count
      .mockResolvedValueOnce(4)
      .mockResolvedValueOnce(2)
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(1);
    db.certificate.groupBy.mockResolvedValue([
      { classSociety: ClassSociety.DNV, _count: { id: 2 } },
      { classSociety: null, _count: { id: 2 } },
    ]);

    await expect(getCertificateStats(db, companyId, facilityId as any)).resolves.toMatchObject({
      total: 4,
      byClassSociety: [
        { classSociety: ClassSociety.DNV, count: 2 },
        { classSociety: 'OTHER', count: 2 },
      ],
    });
    expect(db.certificate.count).toHaveBeenNthCalledWith(1, { where: expectedWhere });
  });

  it.each([undefined, 7])('gets expiring certificates with threshold %s', async (daysThreshold) => {
    const db = createDb();
    db.certificate.findMany.mockResolvedValue([
      { ...baseCertificate, expiryDate: new Date('2026-08-01') },
    ]);

    const result = await getExpiringCertificates(db, companyId, daysThreshold);
    expect(result[0].daysUntilExpiry).toBe(2);
    expect(db.certificate.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ companyId }),
      orderBy: { expiryDate: 'asc' },
    }));
  });
});
