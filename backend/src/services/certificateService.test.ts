import { describe, expect, it, vi } from 'vitest';
import { CertificateStatus } from '@prisma/client';

vi.mock('../config/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { checkExpiryStatus } from './certificateService';

describe('checkExpiryStatus', () => {
    it('never re-derives manually set RENEWED or SUSPENDED statuses from the expiry date', async () => {
        const expired = new Date(Date.now() - 24 * 60 * 60 * 1000);
        const prisma = {
            certificate: {
                findMany: vi.fn().mockResolvedValue([{ id: 'cert-active', status: CertificateStatus.ACTIVE, expiryDate: expired }]),
                update: vi.fn().mockResolvedValue({}),
            },
        };

        const updated = await checkExpiryStatus(prisma as unknown as Parameters<typeof checkExpiryStatus>[0], 'company-1');

        expect(prisma.certificate.findMany).toHaveBeenCalledWith({
            where: { companyId: 'company-1', status: { notIn: [CertificateStatus.RENEWED, CertificateStatus.SUSPENDED] } },
        });
        expect(prisma.certificate.update).toHaveBeenCalledWith({ where: { id: 'cert-active' }, data: { status: CertificateStatus.EXPIRED } });
        expect(updated).toBe(1);
    });
});
