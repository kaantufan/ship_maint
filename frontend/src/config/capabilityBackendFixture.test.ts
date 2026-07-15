import { describe, expect, it } from 'vitest';
import { CAPABILITY_KEYS } from './capabilityRegistry';
import {
    backendActorCapabilities,
    backendFacilityCapabilities,
} from './capabilityBackendFixture';

const roles = ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'TECHNICIAN', 'VIEWER', 'REQUESTER'] as const;

describe('backend-authoritative capability fixture', () => {
    it.each(roles)('%s returns every server capability key', (role) => {
        const capabilities = backendActorCapabilities(role);
        for (const key of Object.values(CAPABILITY_KEYS)) {
            expect(typeof capabilities[key]).toBe('boolean');
        }
    });

    it('preserves exact read/write/approval/configuration role boundaries', () => {
        const technician = backendActorCapabilities('TECHNICIAN');
        for (const key of [
            CAPABILITY_KEYS.REPORTS_READ,
            CAPABILITY_KEYS.PROCUREMENT_READ,
            CAPABILITY_KEYS.SLA_READ,
            CAPABILITY_KEYS.CERTIFICATES_READ,
            CAPABILITY_KEYS.SURVEYS_READ,
            CAPABILITY_KEYS.COMPLIANCE_READ,
            CAPABILITY_KEYS.PROCUREMENT_CREATE,
        ]) expect(technician[key]).toBe(true);
        expect(technician[CAPABILITY_KEYS.PROCUREMENT_APPROVE]).toBe(false);
        expect(technician[CAPABILITY_KEYS.SLA_CONFIGURE]).toBe(false);
        expect(technician[CAPABILITY_KEYS.CHECKLISTS_READ]).toBe(false);

        const manager = backendActorCapabilities('MANAGER');
        expect(manager[CAPABILITY_KEYS.PROCUREMENT_APPROVE]).toBe(true);
        expect(manager[CAPABILITY_KEYS.PROCUREMENT_CREATE]).toBe(true);
        expect(manager[CAPABILITY_KEYS.TENANT_ACCESS_MANAGE]).toBe(false);

        const admin = backendActorCapabilities('ADMIN');
        expect(admin[CAPABILITY_KEYS.CHECKLISTS_READ]).toBe(true);
        expect(admin[CAPABILITY_KEYS.SLA_CONFIGURE]).toBe(true);
        expect(admin[CAPABILITY_KEYS.TENANT_ACCESS_MANAGE]).toBe(true);

        const superAdmin = backendActorCapabilities('SUPER_ADMIN');
        expect(superAdmin[CAPABILITY_KEYS.CHECKLISTS_READ]).toBe(true);
        expect(superAdmin[CAPABILITY_KEYS.SLA_CONFIGURE]).toBe(false);
        expect(superAdmin[CAPABILITY_KEYS.TENANT_ACCESS_MANAGE]).toBe(false);
    });

    it('narrows only facility/sector modules while retaining role policy', () => {
        const defaultManager = backendFacilityCapabilities('MANAGER', 'DEFAULT', true);
        const maritimeManager = backendFacilityCapabilities('MANAGER', 'MARITIME', true);
        expect(defaultManager[CAPABILITY_KEYS.FLEET_READ]).toBe(false);
        expect(defaultManager[CAPABILITY_KEYS.CERTIFICATES_READ]).toBe(false);
        expect(defaultManager[CAPABILITY_KEYS.PROCUREMENT_APPROVE]).toBe(true);
        expect(maritimeManager[CAPABILITY_KEYS.FLEET_READ]).toBe(true);
        expect(maritimeManager[CAPABILITY_KEYS.CERTIFICATES_READ]).toBe(true);
        expect(maritimeManager[CAPABILITY_KEYS.SURVEYS_READ]).toBe(true);
        expect(maritimeManager[CAPABILITY_KEYS.COMPLIANCE_READ]).toBe(true);
        expect(maritimeManager[CAPABILITY_KEYS.SLA_READ]).toBe(true);
    });
});
