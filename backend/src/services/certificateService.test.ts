import { describe, expect, it, vi } from 'vitest';
import { CertificateStatus } from '@prisma/client';

vi.mock('../config/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { calculateCertificateStatus, certificateStatusWhere, checkExpiryStatus } from './certificateService';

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
