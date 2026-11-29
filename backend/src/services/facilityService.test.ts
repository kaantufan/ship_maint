import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Sector } from '@prisma/client';

const { db } = vi.hoisted(() => ({
    db: {
        facilityType: { upsert: vi.fn() },
        maintenanceType: { upsert: vi.fn() },
        rank: { upsert: vi.fn() },
    },
}));

vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: () => db }));
vi.mock('../config/logger', () => ({ default: { info: vi.fn(), error: vi.fn(), warn: vi.fn() } }));

import { seedFacilityDefaults } from './facilityService';

function seededRanks() {
    return Object.fromEntries(db.rank.upsert.mock.calls.map(([args]) => [args.create.name, args]));
}

describe('seedFacilityDefaults ranks', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        db.facilityType.upsert.mockResolvedValue({});
        db.maintenanceType.upsert.mockResolvedValue({});
        db.rank.upsert.mockResolvedValue({});
    });

    it.each([
        [Sector.MARITIME, 'Chief Engineer', '2nd Engineer'],
        [Sector.AVIATION, 'Lead Mechanic', 'A&P Mechanic'],
        [Sector.ENERGY, 'Maintenance Manager', 'Senior Technician'],
    ])('lets the senior %s rank create and update certificates, never delete', async (sector, senior, junior) => {
        await seedFacilityDefaults('company-1', sector);
        const ranks = seededRanks();

        expect(ranks[senior].create.permissions).toEqual(expect.arrayContaining(['CERTIFICATE_CREATE', 'CERTIFICATE_UPDATE']));
        expect(ranks[senior].create.permissions).not.toContain('CERTIFICATE_DELETE');
        expect(ranks[junior].create.permissions.some((permission: string) => permission.startsWith('CERTIFICATE_'))).toBe(false);
    });

    it('grants no certificate permission in a sector without certificates', async () => {
        await seedFacilityDefaults('company-1', Sector.MANUFACTURING);

        for (const [args] of db.rank.upsert.mock.calls) {
            expect(args.create.permissions.some((permission: string) => permission.startsWith('CERTIFICATE_'))).toBe(false);
        }
    });

    it('never changes a rank that already exists', async () => {
        await seedFacilityDefaults('company-1', Sector.MARITIME);

        for (const [args] of db.rank.upsert.mock.calls) {
            expect(args.update).toEqual({});
            expect(args.where).toEqual({ name_companyId: { name: args.create.name, companyId: 'company-1' } });
        }
    });
});
