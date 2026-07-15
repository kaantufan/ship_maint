import { describe, expect, it } from 'vitest';
import { Sector, UserRole } from '@prisma/client';
import { CAPABILITY_KEYS, getActorCapabilities, getFacilityCapabilities } from './capabilityService';

describe('capabilityService', () => {
    it('keeps tenant access exact-ADMIN only', () => {
        expect(getActorCapabilities({ role: UserRole.ADMIN })[CAPABILITY_KEYS.TENANT_ACCESS_MANAGE]).toBe(true);
        expect(getActorCapabilities({ role: UserRole.SUPER_ADMIN })[CAPABILITY_KEYS.TENANT_ACCESS_MANAGE]).toBe(false);
        expect(getActorCapabilities({ role: UserRole.MANAGER })[CAPABILITY_KEYS.TENANT_ACCESS_MANAGE]).toBe(false);
    });

    it('separates operational personnel management from tenant security', () => {
        expect(getActorCapabilities({
            role: UserRole.MANAGER,
            rank: { canManagePersonnel: true },
        })[CAPABILITY_KEYS.PERSONNEL_OPERATIONAL_MANAGE]).toBe(true);
        expect(getActorCapabilities({
            role: UserRole.MANAGER,
            rank: { canManagePersonnel: true },
        })[CAPABILITY_KEYS.TENANT_ACCESS_MANAGE]).toBe(false);
    });

    it.each([
        [UserRole.REQUESTER, false],
        [UserRole.VIEWER, false],
        [UserRole.TECHNICIAN, false],
        [UserRole.MANAGER, true],
        [UserRole.ADMIN, true],
    ] as const)('gates procurement approval by role', (role, expected) => {
        expect(getActorCapabilities({ role })[CAPABILITY_KEYS.PROCUREMENT_APPROVE]).toBe(expected);
    });

    it('keeps SLA configuration exact-ADMIN while exposing status read to managers', () => {
        const facility = { sector: Sector.MARITIME, slaEnabled: true } as const;
        const manager = getFacilityCapabilities({ role: UserRole.MANAGER }, facility);
        const superAdmin = getFacilityCapabilities({ role: UserRole.SUPER_ADMIN }, facility);
        const admin = getFacilityCapabilities({ role: UserRole.ADMIN }, facility);

        expect(manager[CAPABILITY_KEYS.SLA_READ]).toBe(true);
        expect(manager[CAPABILITY_KEYS.SLA_CONFIGURE]).toBe(false);
        expect(superAdmin[CAPABILITY_KEYS.SLA_READ]).toBe(true);
        expect(superAdmin[CAPABILITY_KEYS.SLA_CONFIGURE]).toBe(false);
        expect(admin[CAPABILITY_KEYS.SLA_READ]).toBe(true);
        expect(admin[CAPABILITY_KEYS.SLA_CONFIGURE]).toBe(true);
    });

    it('narrows sector capabilities and SLA to the selected facility', () => {
        const actor = { role: UserRole.ADMIN };
        const defaultFacility = getFacilityCapabilities(actor, {
            sector: Sector.DEFAULT,
            slaEnabled: false,
        });
        const maritimeFacility = getFacilityCapabilities(actor, {
            sector: Sector.MARITIME,
            slaEnabled: true,
        });

        expect(defaultFacility[CAPABILITY_KEYS.FLEET_READ]).toBe(false);
        expect(defaultFacility[CAPABILITY_KEYS.CERTIFICATES_READ]).toBe(false);
        expect(defaultFacility[CAPABILITY_KEYS.SLA_READ]).toBe(false);
        expect(maritimeFacility[CAPABILITY_KEYS.FLEET_READ]).toBe(true);
        expect(maritimeFacility[CAPABILITY_KEYS.CERTIFICATES_READ]).toBe(true);
        expect(maritimeFacility[CAPABILITY_KEYS.SLA_READ]).toBe(true);
    });
});
