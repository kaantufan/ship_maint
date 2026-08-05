import crypto from 'crypto';
import { LogAction, Sector, UserRole } from '@prisma/client';
import {
    FacilityCapabilityManifestSchema,
    MobilePrincipalSnapshotSchema,
    OfflineAuthorizationLeaseSchema,
} from '@neryth/shared/mobile';
import { getTenantPrisma } from '../config/tenantPrisma';
import { getFacilityCapabilities, CAPABILITY_KEYS, type CapabilityMap } from './capabilityService';
import { getAccessibleFacilityIds } from './facilityScopeService';
import { getSectorTerminology } from '../config/sectorPresets';
import { MobileApiError, type MobileAuthContext } from './mobileAuthService';
import { mobileAuthService } from './mobileAuthService';
import { toMobileWireAuthzVersion } from './mobileTokenService';
import {
    MOBILE_CURRENT_PROTOCOL_VERSION,
    MOBILE_MINIMUM_PROTOCOL_VERSION,
    MOBILE_SCHEMA_VERSION as MOBILE_SYNC_SCHEMA_VERSION,
    assertSupportedMobileProtocol,
} from './mobileSyncProtocol';

export const MOBILE_PROTOCOL_VERSION = MOBILE_CURRENT_PROTOCOL_VERSION;
export const MOBILE_SCHEMA_VERSION = MOBILE_SYNC_SCHEMA_VERSION;
export const MOBILE_DEFAULT_OFFLINE_LEASE_DAYS = 7;
export const MOBILE_MAX_OFFLINE_LEASE_DAYS = 30;

type RequestContext = { ipAddress: string; requestId?: string };

type FacilitySnapshot = {
    id: string;
    name: string;
    sector: Sector;
    slaEnabled: boolean;
};

const MOBILE_FIELD_CAPABILITIES = new Set([
    CAPABILITY_KEYS.FACILITIES_READ,
    CAPABILITY_KEYS.MANUALS_READ,
    CAPABILITY_KEYS.CHECKLISTS_READ,
    CAPABILITY_KEYS.MAINTENANCE_READ,
    CAPABILITY_KEYS.MAINTENANCE_WRITE,
    CAPABILITY_KEYS.WORK_ORDERS_READ,
    CAPABILITY_KEYS.WORK_ORDERS_WRITE,
    CAPABILITY_KEYS.INVENTORY_READ,
    CAPABILITY_KEYS.INVENTORY_WRITE,
    CAPABILITY_KEYS.MATERIAL_REQUESTS_READ,
    CAPABILITY_KEYS.MATERIAL_REQUESTS_CREATE,
    CAPABILITY_KEYS.FLEET_READ,
]);

function mobileFieldCapabilities(capabilities: CapabilityMap): CapabilityMap {
    return Object.fromEntries(
        Object.entries(capabilities).map(([key, enabled]) => [
            key,
            MOBILE_FIELD_CAPABILITIES.has(key as any) && enabled,
        ]),
    ) as CapabilityMap;
}

function featureRecord(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : {};
}

function configuredLeaseDays(features: Record<string, unknown>): number {
    const mobile = featureRecord(features.mobile);
    const candidate = mobile.offlineLeaseDays ?? features.mobileOfflineLeaseDays;
    if (typeof candidate !== 'number' || !Number.isInteger(candidate)) return MOBILE_DEFAULT_OFFLINE_LEASE_DAYS;
    return Math.min(MOBILE_MAX_OFFLINE_LEASE_DAYS, Math.max(1, candidate));
}

export function mobileAllowedOperationTypes(role: UserRole, capabilities: CapabilityMap): string[] {
    if (role === UserRole.VIEWER) return [];
    // Request creation is deliberately online-only in protocol v1/v2. Do not
    // advertise an offline operation that the sync processor cannot apply.
    if (role === UserRole.REQUESTER) return [];
    const operations: string[] = [];
    if (capabilities[CAPABILITY_KEYS.WORK_ORDERS_WRITE]) {
        operations.push('WORK_ORDER_START', 'WORK_ORDER_PAUSE', 'WORK_ORDER_COMPLETION_SUBMIT', 'CHECKLIST_ITEM_CAS');
    }
    if (capabilities[CAPABILITY_KEYS.MAINTENANCE_WRITE]) {
        operations.push('MEASUREMENT_APPEND', 'COMMENT_APPEND', 'TIME_ENTRY_APPEND', 'EVIDENCE_DESCRIPTOR_APPEND');
    }
    if (capabilities[CAPABILITY_KEYS.INVENTORY_WRITE]) operations.push('INVENTORY_CONSUMPTION_APPEND');
    return [...new Set(operations)];
}

export function createMobileAuthorizationService(dependencies: {
    tenantDb: (companyId: string) => any;
    now?: () => Date;
}) {
    const now = dependencies.now ?? (() => new Date());

    async function resolveState(auth: MobileAuthContext, protocolVersion: number) {
        assertSupportedMobileProtocol(protocolVersion);
        const db = dependencies.tenantDb(auth.user.companyId);
        const company = await db.company.findFirst({
            where: { id: auth.user.companyId },
            select: { id: true, features: true },
        });
        if (!company) throw new MobileApiError(401, 'MOBILE_AUTH_FAILED', 'Mobile authorization is unavailable');
        const accessibleIds = await getAccessibleFacilityIds(db, auth.user);
        const facilities: FacilitySnapshot[] = await db.facility.findMany({
            where: accessibleIds === null
                ? { isActive: true, deletedAt: null }
                : { id: { in: accessibleIds }, isActive: true, deletedAt: null },
            select: { id: true, name: true, sector: true, slaEnabled: true },
            orderBy: { name: 'asc' },
        });
        if (facilities.length === 0) {
            throw new MobileApiError(403, 'MOBILE_NO_FACILITY_ACCESS', 'No active facility is assigned to this principal');
        }
        const issuedAt = now().toISOString();
        const authzVersion = toMobileWireAuthzVersion(auth.authzFingerprint);
        const assignedFacilityIds = facilities.map(({ id }) => id);
        const principal = MobilePrincipalSnapshotSchema.parse({
            protocolVersion,
            schemaVersion: MOBILE_SCHEMA_VERSION,
            companyId: auth.user.companyId,
            principalId: auth.user.id,
            email: auth.user.email,
            displayName: auth.user.name,
            role: auth.user.role,
            assignedFacilityIds,
            authzVersion,
            issuedAt,
        });
        const facilitySnapshots = facilities.map((facility) => {
            // Mobile SUPER_ADMIN is still a tenant field principal. Platform,
            // tenant-settings, personnel, billing, report, and purchasing
            // capabilities are intentionally stripped for every mobile role.
            const capabilities = mobileFieldCapabilities(getFacilityCapabilities(auth.user as any, facility));
            const manifest = FacilityCapabilityManifestSchema.parse({
                protocolVersion,
                schemaVersion: MOBILE_SCHEMA_VERSION,
                companyId: auth.user.companyId,
                facilityId: facility.id,
                sector: facility.sector,
                capabilities,
                terminology: getSectorTerminology(facility.sector),
                authzVersion,
                issuedAt,
            });
            return { id: facility.id, name: facility.name, manifest, capabilities };
        });
        const features = featureRecord(company.features);
        return {
            db,
            principal,
            facilitySnapshots,
            features,
            leaseDays: configuredLeaseDays(features),
        };
    }

    async function getSnapshot(auth: MobileAuthContext, protocolVersion = MOBILE_PROTOCOL_VERSION) {
        const state = await resolveState(auth, protocolVersion);
        return {
            principal: state.principal,
            facilities: state.facilitySnapshots.map(({ id, name, manifest }) => ({ id, name, manifest })),
            authorizationRevision: auth.authzFingerprint,
            protocolSupport: {
                current: MOBILE_PROTOCOL_VERSION,
                minimum: MOBILE_MINIMUM_PROTOCOL_VERSION,
                supported: [MOBILE_MINIMUM_PROTOCOL_VERSION, MOBILE_PROTOCOL_VERSION],
            },
            killSwitches: {
                mobileAccessDisabled: state.features.mobileAccessDisabled === true,
                offlineWritesDisabled: state.features.mobileOfflineWritesDisabled === true,
                pushRegistrationDisabled: state.features.mobilePushRegistrationDisabled === true,
                pushDeliveryDisabled: state.features.mobilePushDeliveryDisabled === true,
                fieldOperationsDisabled: state.features.mobileFieldOperationsDisabled === true,
                realtimeDisabled: state.features.mobileRealtimeDisabled === true,
            },
            deliveryReadiness: {
                pushProviderVerified: false,
                integrityProviderVerified: false,
            },
            offlineLeasePolicy: {
                defaultDays: state.leaseDays,
                maximumDays: MOBILE_MAX_OFFLINE_LEASE_DAYS,
                requiresCurrentAuthorization: true,
            },
        };
    }

    async function issueLease(
        auth: MobileAuthContext,
        facilityId: string,
        requestedDays: number | undefined,
        context: RequestContext,
        protocolVersion = MOBILE_PROTOCOL_VERSION,
    ) {
        const state = await resolveState(auth, protocolVersion);
        if (state.features.mobileOfflineWritesDisabled === true) {
            throw new MobileApiError(403, 'MOBILE_OFFLINE_DISABLED', 'Offline authorization is disabled');
        }
        const facility = state.facilitySnapshots.find((entry) => entry.id === facilityId);
        if (!facility) throw new MobileApiError(404, 'MOBILE_FACILITY_NOT_FOUND', 'Facility not found');
        const allowedOperationTypes = mobileAllowedOperationTypes(auth.user.role, facility.capabilities);
        if (allowedOperationTypes.length === 0) {
            throw new MobileApiError(403, 'MOBILE_OFFLINE_WRITE_FORBIDDEN', 'This role cannot perform offline writes');
        }
        const days = requestedDays ?? state.leaseDays;
        if (!Number.isInteger(days) || days < 1 || days > state.leaseDays || days > MOBILE_MAX_OFFLINE_LEASE_DAYS) {
            throw new MobileApiError(400, 'MOBILE_LEASE_DURATION_INVALID', 'Requested lease duration exceeds tenant policy');
        }
        const issuedAt = now();
        const expiresAt = new Date(issuedAt.getTime() + days * 24 * 60 * 60 * 1000);
        const leaseId = crypto.randomUUID();
        const lease = OfflineAuthorizationLeaseSchema.parse({
            protocolVersion,
            schemaVersion: MOBILE_SCHEMA_VERSION,
            leaseId,
            companyId: auth.user.companyId,
            principalId: auth.user.id,
            facilityId,
            deviceId: auth.device.id,
            authzVersion: toMobileWireAuthzVersion(auth.authzFingerprint),
            issuedAt: issuedAt.toISOString(),
            expiresAt: expiresAt.toISOString(),
            allowedOperationTypes,
        });
        const leaseToken = mobileAuthService.tokenService.issueLeaseToken({
            companyId: auth.user.companyId,
            userId: auth.user.id,
            facilityId,
            deviceId: auth.device.id,
            deviceSessionId: auth.device.sessionId,
            leaseId,
            authzVersion: auth.authzFingerprint,
            protocolVersion,
            expiresAtSeconds: Math.floor(expiresAt.getTime() / 1_000),
        }, Math.floor(issuedAt.getTime() / 1_000));
        await state.db.activityLog.create({
            data: {
                userId: auth.user.id,
                userNameSnapshot: auth.user.name,
                action: LogAction.CREATE,
                entityType: 'MobileOfflineLease',
                entityId: leaseId,
                description: 'MOBILE_OFFLINE_LEASE_ISSUED',
                eventCode: 'MOBILE_OFFLINE_LEASE_ISSUED',
                category: 'USER_SESSION',
                companyId: auth.user.companyId,
                facilityId,
                requestId: context.requestId,
                ipAddress: context.ipAddress,
                outcome: 'SUCCESS',
                metadata: { days, protocolVersion },
            },
        });
        return { lease, leaseToken, authorizationRevision: auth.authzFingerprint };
    }

    async function bootstrap(
        auth: MobileAuthContext,
        context: RequestContext,
        protocolVersion = MOBILE_PROTOCOL_VERSION,
    ) {
        const snapshot = await getSnapshot(auth, protocolVersion);
        const leases = [];
        if (!snapshot.killSwitches.offlineWritesDisabled && auth.user.role !== UserRole.VIEWER) {
            for (const facility of snapshot.facilities) {
                try {
                    leases.push(await issueLease(auth, facility.id, undefined, context, protocolVersion));
                } catch (error) {
                    if (!(error instanceof MobileApiError) || error.code !== 'MOBILE_OFFLINE_WRITE_FORBIDDEN') throw error;
                }
            }
        }
        return { ...snapshot, leases };
    }

    return { getSnapshot, issueLease, bootstrap };
}

export const mobileAuthorizationService = createMobileAuthorizationService({ tenantDb: getTenantPrisma });
