import { describe, expect, it, vi } from 'vitest';
import { UserRole } from '@prisma/client';

import { assertEntityFacilityAccess } from './facilityScopeService';

describe('assertEntityFacilityAccess input type', () => {
    it('refuses an object facility filter even on the company-wide admin path', async () => {
        const db = { facility: { findFirst: vi.fn().mockResolvedValue({ id: 'facility-1' }) } };
        const admin = { id: 'admin-1', role: UserRole.ADMIN, companyId: 'company-1' };
        for (const operator of [{ not: 'facility-x' }, { in: ['facility-x'] }, ['facility-x']]) {
            await expect(assertEntityFacilityAccess(db as never, admin as never, operator as never, null))
                .rejects.toMatchObject({ code: 'FACILITY_ACCESS_DENIED' });
        }
        expect(db.facility.findFirst).not.toHaveBeenCalled();
        await expect(assertEntityFacilityAccess(db as never, admin as never, 'facility-1', null)).resolves.toBeUndefined();
    });
});
