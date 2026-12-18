import { describe, expect, it, vi } from 'vitest';
import { CertificateStatus } from '@prisma/client';

vi.mock('../config/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import {
    calculateCertificateStatus,
    certificateStatusWhere,
    checkExpiryStatus,
    getCertificateById,
    getCertificateStats,
    listCertificates,
} from './certificateService';

const DAY = 24 * 60 * 60 * 1000;
const now = new Date('2026-11-29T10:00:00.000Z');

function matches(where: ReturnType<typeof certificateStatusWhere>, expiryDate: Date): boolean {
    const range = where.expiryDate as { lte?: Date; gt?: Date };
    return (range.lte === undefined || expiryDate <= range.lte) && (range.gt === undefined || expiryDate > range.gt);
}

describe('certificateStatusWhere', () => {
    it('selects exactly the certificates calculateCertificateStatus gives that status', () => {
        vi.useFakeTimers();
        vi.setSystemTime(now);
        try {
            const offsets = [-400, -1.0001, -1, -0.9999, -0.5, 0, 0.5, 29.9999, 30, 30.0001, 61, 400];
            for (const offset of offsets) {
                const expiryDate = new Date(now.getTime() + offset * DAY);
                const expected = calculateCertificateStatus(expiryDate);
                const selected = [CertificateStatus.ACTIVE, CertificateStatus.EXPIRING_SOON, CertificateStatus.EXPIRED]
                    .filter((status) => matches(certificateStatusWhere(status, now), expiryDate));
                expect(selected, `offset ${offset} days`).toEqual([expected]);
            }
        } finally {
            vi.useRealTimers();
        }
    });

    it('never treats RENEWED or SUSPENDED as date-derived', () => {
        expect(certificateStatusWhere(CertificateStatus.RENEWED, now)).toEqual({ status: CertificateStatus.RENEWED });
        expect(certificateStatusWhere(CertificateStatus.EXPIRED, now).status).toEqual({
            in: [CertificateStatus.ACTIVE, CertificateStatus.EXPIRING_SOON, CertificateStatus.EXPIRED],
        });
    });
});

describe('checkExpiryStatus', () => {
    it('moves only date-derived certificates, set-based and tenant-scoped', async () => {
        const prisma = {
            certificate: {
                updateMany: vi.fn()
                    .mockResolvedValueOnce({ count: 1 })
                    .mockResolvedValueOnce({ count: 2 })
                    .mockResolvedValueOnce({ count: 3 }),
            },
        };

        const updated = await checkExpiryStatus(prisma as unknown as Parameters<typeof checkExpiryStatus>[0], 'company-1', now);

        expect(updated).toBe(6);
        expect(prisma.certificate.updateMany).toHaveBeenCalledTimes(3);
        const toExpired = prisma.certificate.updateMany.mock.calls
            .map(([args]) => args)
            .find((args) => args.data.status === CertificateStatus.EXPIRED);
        expect(toExpired).toEqual({
            where: {
                companyId: 'company-1',
                expiryDate: { lte: new Date(now.getTime() - DAY) },
                status: { in: [CertificateStatus.ACTIVE, CertificateStatus.EXPIRING_SOON] },
            },
            data: { status: CertificateStatus.EXPIRED },
        });
        for (const [args] of prisma.certificate.updateMany.mock.calls) {
            expect(args.where.companyId).toBe('company-1');
            expect(args.where.status.in).not.toContain(CertificateStatus.RENEWED);
            expect(args.where.status.in).not.toContain(CertificateStatus.SUSPENDED);
            expect(args.where.status.in).not.toContain(args.data.status);
        }
    });
});

describe('certificate counts and filters follow the expiry date', () => {
    it('counts the statistic cards from dates within the tenant and facility scope', async () => {
        const prisma = {
            certificate: {
                count: vi.fn().mockResolvedValueOnce(9).mockResolvedValueOnce(5).mockResolvedValueOnce(3).mockResolvedValueOnce(1),
                groupBy: vi.fn().mockResolvedValue([{ classSociety: null, _count: { id: 9 } }]),
            },
        };

        const stats = await getCertificateStats(prisma as never, 'company-1', ['facility-1']);

        expect(stats).toMatchObject({ total: 9, active: 5, expiringSoon: 3, expired: 1, byClassSociety: [{ classSociety: 'OTHER', count: 9 }] });
        const [, active, soon, expired] = prisma.certificate.count.mock.calls.map(([args]) => args.where);
        for (const where of [active, soon, expired]) {
            expect(where).toMatchObject({ companyId: 'company-1', facilityId: { in: ['facility-1'] } });
            expect(where.status).toEqual({ in: [CertificateStatus.ACTIVE, CertificateStatus.EXPIRING_SOON, CertificateStatus.EXPIRED] });
        }
        expect(Object.keys(active.expiryDate)).toEqual(['gt']);
        expect(Object.keys(soon.expiryDate)).toEqual(['gt', 'lte']);
        expect(Object.keys(expired.expiryDate)).toEqual(['lte']);
    });

    it('filters the list by the same date rule, and by stored status for RENEWED', async () => {
        const prisma = { certificate: { findMany: vi.fn().mockResolvedValue([]), count: vi.fn().mockResolvedValue(0) } };

        await listCertificates(prisma as never, 'company-1', { status: CertificateStatus.EXPIRED });
        expect(prisma.certificate.findMany.mock.calls[0][0].where).toMatchObject({
            companyId: 'company-1',
            status: { in: [CertificateStatus.ACTIVE, CertificateStatus.EXPIRING_SOON, CertificateStatus.EXPIRED] },
            expiryDate: { lte: expect.any(Date) },
        });

        await listCertificates(prisma as never, 'company-1', { status: CertificateStatus.RENEWED });
        expect(prisma.certificate.findMany.mock.calls[1][0].where).toEqual({ companyId: 'company-1', status: CertificateStatus.RENEWED });
    });
});

describe('certificate reads show the date-derived status', () => {
    it('shows a stale ACTIVE certificate as EXPIRED and keeps RENEWED from storage', async () => {
        const expired = new Date(Date.now() - 3 * DAY);
        const prisma = {
            certificate: {
                findMany: vi.fn().mockResolvedValue([
                    { id: 'c-1', status: CertificateStatus.ACTIVE, expiryDate: expired },
                    { id: 'c-2', status: CertificateStatus.RENEWED, expiryDate: expired },
                ]),
                count: vi.fn().mockResolvedValue(2),
                findFirst: vi.fn().mockResolvedValue({ id: 'c-2', status: CertificateStatus.RENEWED, expiryDate: expired }),
            },
        };

        const { certificates } = await listCertificates(prisma as never, 'company-1', {});
        expect(certificates.map(({ status, needsUpdate }) => ({ status, needsUpdate }))).toEqual([
            { status: CertificateStatus.EXPIRED, needsUpdate: true },
            { status: CertificateStatus.RENEWED, needsUpdate: false },
        ]);
        // A renewed certificate no longer reports a status mismatch.
        await expect(getCertificateById(prisma as never, 'c-2', 'company-1'))
            .resolves.toMatchObject({ status: CertificateStatus.RENEWED, needsUpdate: false });
    });
});
