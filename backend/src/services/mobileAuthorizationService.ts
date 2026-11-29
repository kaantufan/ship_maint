import crypto from 'crypto';
import { LogAction, Prisma, Sector, UserRole } from '@prisma/client';
import {
    FacilityCapabilityManifestSchema,
    MobileBootstrapResponseSchema,
    MobileBootstrapV2ResponseSchema,
    MobileLeaseResponseSchema,
    MobileLeaseV2ResponseSchema,
    MobileMeResponseSchema,
    MobileMeV2ResponseSchema,
    MobilePrincipalSnapshotSchema,
    OfflineAuthorizationLeaseSchema,
    type MobileAccountAccess,
} from '@neryth/shared/mobile';
import { getTenantPrisma, type TenantPrismaClient } from '../config/tenantPrisma';
import { getFacilityCapabilities, CAPABILITY_KEYS, type CapabilityActor, type CapabilityMap } from './capabilityService';
import { getAccessibleFacilityIds } from './facilityScopeService';
import { getSectorTerminology } from '../config/sectorPresets';
import { MobileApiError, type MobileAuthContext, mobileAuthService } from './mobileAuthService';
import { toMobileWireAuthzVersion } from './mobileTokenService';
import {
    assertMobileDomainMutationAllowed,
    type MobileAccountAuthority,
    type MobileAccountAuthorityPrincipal,
    type MobileAccountAuthorityTransactionDb,
} from './mobileAccountAuthorityService';
import { buildUserAuthorizationVersion, type UserAuthorizationState } from '../utils/userAuthorizationVersion';
import {
    MOBILE_CURRENT_PROTOCOL_VERSION,
    MOBILE_MINIMUM_PROTOCOL_VERSION,
    MOBILE_SCHEMA_VERSION as MOBILE_SYNC_SCHEMA_VERSION,
    assertCurrentMobileProtocol,
    assertSupportedMobileProtocol,
    mobileProtocolPolicy,
} from './mobileSyncProtocol';

export const MOBILE_PROTOCOL_VERSION = MOBILE_CURRENT_PROTOCOL_VERSION;
export const MOBILE_SCHEMA_VERSION = MOBILE_SYNC_SCHEMA_VERSION;
export const MOBILE_DEFAULT_OFFLINE_LEASE_DAYS = 7;
export const MOBILE_MAX_OFFLINE_LEASE_DAYS = 30;

type RequestContext = { ipAddress: string; requestId?: string };
type FacilitySnapshot = { id: string; name: string; sector: Sector; slaEnabled: boolean };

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
    return Object.fromEntries(Object.entries(capabilities).map(([key, enabled]) => [
        key, MOBILE_FIELD_CAPABILITIES.has(key as never) && enabled,
    ])) as CapabilityMap;
}

function featureRecord(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function configuredLeaseDays(features: Record<string, unknown>): number {
    const mobile = featureRecord(features.mobile);
    const candidate = mobile.offlineLeaseDays ?? features.mobileOfflineLeaseDays;
    if (typeof candidate !== 'number' || !Number.isInteger(candidate)) return MOBILE_DEFAULT_OFFLINE_LEASE_DAYS;
    return Math.min(MOBILE_MAX_OFFLINE_LEASE_DAYS, Math.max(1, candidate));
}

function safeEqual(left: string, right: string): boolean {
    const leftBuffer = Buffer.from(left);
    const rightBuffer = Buffer.from(right);
    return leftBuffer.length === rightBuffer.length && crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function sameAccountAccess(left: MobileAccountAccess, right: MobileAccountAccess): boolean {
    return left.state === right.state
        && left.mode === right.mode
        && left.checkoutEnabled === right.checkoutEnabled
        && left.dates.trialStartedAt === right.dates.trialStartedAt
        && left.dates.trialEndsAt === right.dates.trialEndsAt
        && left.dates.readOnlyEndsAt === right.dates.readOnlyEndsAt
        && left.support.email === right.support.email
        && left.support.url === right.support.url;
}

function assertMatchingMobileContract(auth: MobileAuthContext, contractVersion: 1 | 2): void {
    if (auth.contractVersion !== contractVersion) {
        throw new MobileApiError(
            426,
            'MOBILE_CONTRACT_UNSUPPORTED',
            'Mobile contract does not match the authenticated session',
        );
    }
}

function validDate(value: unknown): value is Date {
    return value instanceof Date && Number.isFinite(value.getTime());
}

/** The next scheduled instant at which currently FULL account access can end. */
function fullAccessBoundary(authority: MobileAccountAuthority): Date | null {
    const subscription = authority.principal?.company?.subscription;
    if (authority.accountAccess.state === 'TRIAL') {
        return validDate(subscription?.trialEndsAt) ? subscription.trialEndsAt : denyRestrictedAuthority();
    }
    if (authority.accountAccess.state === 'ACTIVE') {
        if (subscription?.currentPeriodEnd === null) return null;
        return validDate(subscription?.currentPeriodEnd)
            ? subscription.currentPeriodEnd
            : denyRestrictedAuthority();
    }
    return denyRestrictedAuthority();
}

function denyRestrictedAuthority(): never {
    throw new MobileApiError(
        403,
        'MOBILE_ACCOUNT_ACCESS_RESTRICTED',
        'Mobile account access is restricted',
    );
}

function bindLiveLeasePrincipal(
    auth: MobileAuthContext,
    authority: MobileAccountAuthority,
): {
    principal: MobileAccountAuthorityPrincipal;
    authzFingerprint: string;
    actor: CapabilityActor;
    features: Record<string, unknown>;
} {
    const principal = authority.principal;
    if (authority.graphStatus !== 'SCOPED'
        || authority.accountAccess.mode !== 'FULL'
        || !principal
        || principal.id !== auth.user.id
        || principal.companyId !== auth.user.companyId
        || principal.company?.id !== auth.user.companyId
        || !(Object.values(UserRole) as string[]).includes(principal.role)
        || !(authority.databaseNow instanceof Date)
        || !Number.isFinite(authority.databaseNow.getTime())
        || !/^[a-f0-9]{64}$/.test(authority.accountAccessRevision)) {
        return denyRestrictedAuthority();
    }

    let authzFingerprint: string;
    try {
        authzFingerprint = buildUserAuthorizationVersion(principal as unknown as UserAuthorizationState);
    } catch {
        return denyRestrictedAuthority();
    }
    if (!safeEqual(auth.authzFingerprint, authzFingerprint)
        || !safeEqual(auth.claims.authzVersion, authzFingerprint)) {
        throw new MobileApiError(
            401,
            'MOBILE_AUTHORIZATION_CHANGED',
            'Authorization changed; sign in again',
        );
    }
    if (auth.contractVersion === 2
        && (!safeEqual(auth.accountAccessRevision, authority.accountAccessRevision)
            || !sameAccountAccess(auth.accountAccess, authority.accountAccess))) {
        throw new MobileApiError(
            401,
            'MOBILE_AUTHORIZATION_CHANGED',
            'Authorization changed; sign in again',
        );
    }

    return {
        principal,
        authzFingerprint,
        actor: { role: principal.role, rank: principal.rank },
        features: featureRecord(principal.company.features),
    };
}

async function lockCurrentLeaseDevice(
    tx: TenantPrismaClient,
    auth: MobileAuthContext,
    principal: MobileAccountAuthorityPrincipal,
    authzFingerprint: string,
    databaseNow: Date,
): Promise<void> {
    const device = await tx.mobileDevice.findFirst({
        where: {
            id: auth.device.id,
            companyId: principal.companyId,
            userId: principal.id,
            sessionId: auth.device.sessionId,
            isActive: true,
            revokedAt: null,
            refreshExpiresAt: { gt: databaseNow },
            authzFingerprint,
        },
        select: { id: true },
    });
    if (!device) {
        throw new MobileApiError(
            401,
            'MOBILE_DEVICE_NOT_AUTHORIZED',
            'Mobile device session is not authorized',
        );
    }

    const locked = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT "id"
        FROM "mobile_devices"
        WHERE "id" = ${auth.device.id}
          AND "companyId" = ${principal.companyId}
          AND "userId" = ${principal.id}
          AND "sessionId" = ${auth.device.sessionId}
          AND "isActive" = TRUE
          AND "revokedAt" IS NULL
          AND "refreshExpiresAt" > ${databaseNow}
          AND "authzFingerprint" = ${authzFingerprint}
        FOR UPDATE
    `);
    if (!Array.isArray(locked) || locked.length !== 1 || locked[0]?.id !== device.id) {
        throw new MobileApiError(
            401,
            'MOBILE_DEVICE_NOT_AUTHORIZED',
            'Mobile device session is not authorized',
        );
    }
}

async function lockCurrentLeaseFacility(
    tx: TenantPrismaClient,
    principal: MobileAccountAuthorityPrincipal,
    facilityId: string,
): Promise<FacilitySnapshot> {
    if (principal.role !== UserRole.ADMIN && principal.role !== UserRole.SUPER_ADMIN) {
        const assignments = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
            SELECT "id"
            FROM "facility_assignments"
            WHERE "companyId" = ${principal.companyId}
              AND "userId" = ${principal.id}
              AND "facilityId" = ${facilityId}
            FOR SHARE
        `);
        if (!Array.isArray(assignments) || assignments.length !== 1 || typeof assignments[0]?.id !== 'string') {
            throw new MobileApiError(404, 'MOBILE_FACILITY_NOT_FOUND', 'Facility not found');
        }
    }

    const lockedFacilities = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT "id"
        FROM "facilities"
        WHERE "id" = ${facilityId}
          AND "companyId" = ${principal.companyId}
          AND "isActive" = TRUE
          AND "deletedAt" IS NULL
        FOR SHARE
    `);
    if (!Array.isArray(lockedFacilities)
        || lockedFacilities.length !== 1
        || lockedFacilities[0]?.id !== facilityId) {
        throw new MobileApiError(404, 'MOBILE_FACILITY_NOT_FOUND', 'Facility not found');
    }

    const facility = await tx.facility.findFirst({
        where: { id: facilityId, isActive: true, deletedAt: null },
        select: { id: true, name: true, sector: true, slaEnabled: true },
    });
    if (!facility) throw new MobileApiError(404, 'MOBILE_FACILITY_NOT_FOUND', 'Facility not found');
    return facility;
}

export function mobileAllowedOperationTypes(role: UserRole, capabilities: CapabilityMap): string[] {
    if (role === UserRole.VIEWER) return [];
    // Requests are online-only until their durable server command exists.
    if (role === UserRole.REQUESTER) return [];
    const operations: string[] = [];
    if (capabilities[CAPABILITY_KEYS.WORK_ORDERS_WRITE]) operations.push('WORK_ORDER_START', 'WORK_ORDER_PAUSE', 'WORK_ORDER_COMPLETION_SUBMIT', 'CHECKLIST_ITEM_CAS');
    if (capabilities[CAPABILITY_KEYS.MAINTENANCE_WRITE]) operations.push('MEASUREMENT_APPEND', 'COMMENT_APPEND', 'TIME_ENTRY_APPEND', 'EVIDENCE_DESCRIPTOR_APPEND');
    if (capabilities[CAPABILITY_KEYS.INVENTORY_WRITE]) operations.push('INVENTORY_CONSUMPTION_APPEND');
    return [...new Set(operations)];
}

export function createMobileAuthorizationService(dependencies: { tenantDb: (companyId: string) => TenantPrismaClient; now?: () => Date }) {
    const now = dependencies.now ?? (() => new Date());

    async function resolveState(auth: MobileAuthContext, protocolVersion: number) {
        assertSupportedMobileProtocol(protocolVersion);
        const db = dependencies.tenantDb(auth.user.companyId);
        const company = await db.company.findFirst({ where: { id: auth.user.companyId }, select: { id: true, features: true } });
        if (!company) throw new MobileApiError(401, 'MOBILE_AUTH_FAILED', 'Mobile authorization is unavailable');
        const accessibleIds = await getAccessibleFacilityIds(db, auth.user);
        const facilities: FacilitySnapshot[] = await db.facility.findMany({
            where: accessibleIds === null
                ? { isActive: true, deletedAt: null }
                : { id: { in: accessibleIds }, isActive: true, deletedAt: null },
            select: { id: true, name: true, sector: true, slaEnabled: true }, orderBy: { name: 'asc' },
        });
        if (facilities.length === 0) throw new MobileApiError(403, 'MOBILE_NO_FACILITY_ACCESS', 'No active facility is assigned to this principal');
        const issuedAt = now().toISOString();
        const authzVersion = toMobileWireAuthzVersion(auth.authzFingerprint);
        const principal = MobilePrincipalSnapshotSchema.parse({
            protocolVersion, schemaVersion: MOBILE_SCHEMA_VERSION, companyId: auth.user.companyId,
            principalId: auth.user.id, email: auth.user.email, displayName: auth.user.name, role: auth.user.role,
            assignedFacilityIds: facilities.map((facility) => facility.id), authzVersion, issuedAt,
        });
        const facilitySnapshots = facilities.map((facility) => {
            const actor: CapabilityActor = { role: auth.user.role, rank: auth.user.rank };
            const capabilities = mobileFieldCapabilities(getFacilityCapabilities(actor, facility));
            const manifest = FacilityCapabilityManifestSchema.parse({
                protocolVersion, schemaVersion: MOBILE_SCHEMA_VERSION, companyId: auth.user.companyId,
                facilityId: facility.id, sector: facility.sector, capabilities, terminology: getSectorTerminology(facility.sector), authzVersion, issuedAt,
            });
            return { id: facility.id, name: facility.name, manifest, capabilities };
        });
        const features = featureRecord(company.features);
        return { db, principal, facilitySnapshots, features, leaseDays: configuredLeaseDays(features) };
    }

    async function getSnapshot(
        auth: MobileAuthContext,
        protocolVersion = MOBILE_PROTOCOL_VERSION,
        contractVersion: 1 | 2 = auth.contractVersion,
    ) {
        assertMatchingMobileContract(auth, contractVersion);
        const state = await resolveState(auth, protocolVersion);
        const snapshot = {
            principal: state.principal,
            facilities: state.facilitySnapshots.map(({ id, name, manifest }) => ({ id, name, manifest })),
            authorizationRevision: auth.authzFingerprint,
            protocolSupport: { current: MOBILE_PROTOCOL_VERSION, minimum: MOBILE_MINIMUM_PROTOCOL_VERSION, supported: [MOBILE_MINIMUM_PROTOCOL_VERSION, MOBILE_PROTOCOL_VERSION] },
            killSwitches: {
                mobileAccessDisabled: state.features.mobileAccessDisabled === true,
                offlineWritesDisabled: state.features.mobileOfflineWritesDisabled === true,
                pushRegistrationDisabled: state.features.mobilePushRegistrationDisabled === true,
                pushDeliveryDisabled: state.features.mobilePushDeliveryDisabled === true,
                fieldOperationsDisabled: state.features.mobileFieldOperationsDisabled === true,
                realtimeDisabled: state.features.mobileRealtimeDisabled === true,
            },
            deliveryReadiness: { pushProviderVerified: false, integrityProviderVerified: false },
            offlineLeasePolicy: { defaultDays: state.leaseDays, maximumDays: MOBILE_MAX_OFFLINE_LEASE_DAYS, requiresCurrentAuthorization: true },
        };
        if (contractVersion === 2) {
            return MobileMeV2ResponseSchema.parse({
                ...snapshot,
                accountAccess: auth.accountAccess,
                accountAccessRevision: auth.accountAccessRevision,
            });
        }
        return MobileMeResponseSchema.parse(snapshot);
    }

    async function issueLeaseInTransaction(
        tx: TenantPrismaClient,
        auth: MobileAuthContext,
        authority: MobileAccountAuthority,
        facilityId: string,
        requestedDays: number | undefined,
        context: RequestContext,
        protocolVersion: number,
        contractVersion: 1 | 2,
    ) {
        const live = bindLiveLeasePrincipal(auth, authority);
        if (live.features.mobileAccessDisabled === true) {
            throw new MobileApiError(403, 'MOBILE_ACCESS_DISABLED', 'Mobile access is disabled');
        }
        if (live.features.mobileOfflineWritesDisabled === true) {
            throw new MobileApiError(403, 'MOBILE_OFFLINE_DISABLED', 'Offline authorization is disabled');
        }
        if (live.features.mobileFieldOperationsDisabled === true) {
            throw new MobileApiError(503, 'MOBILE_FIELD_OPERATIONS_DISABLED', 'Mobile field operations are temporarily disabled');
        }
        await lockCurrentLeaseDevice(
            tx,
            auth,
            live.principal,
            live.authzFingerprint,
            authority.databaseNow,
        );
        const facility = await lockCurrentLeaseFacility(tx, live.principal, facilityId);
        const capabilities = mobileFieldCapabilities(getFacilityCapabilities(live.actor, facility));
        const allowedOperationTypes = mobileAllowedOperationTypes(live.principal.role, capabilities);
        if (allowedOperationTypes.length === 0) throw new MobileApiError(403, 'MOBILE_OFFLINE_WRITE_FORBIDDEN', 'This role cannot perform offline writes');
        const leaseDays = configuredLeaseDays(live.features);
        const days = requestedDays ?? leaseDays;
        if (!Number.isInteger(days) || days < 1 || days > leaseDays || days > MOBILE_MAX_OFFLINE_LEASE_DAYS) throw new MobileApiError(400, 'MOBILE_LEASE_DURATION_INVALID', 'Requested lease duration exceeds tenant policy');
        const issuedAt = authority.databaseNow;
        const requestedExpiresAt = new Date(issuedAt.getTime() + days * 24 * 60 * 60 * 1000);
        const lifecycleBoundary = fullAccessBoundary(authority);
        if (lifecycleBoundary && lifecycleBoundary.getTime() <= issuedAt.getTime()) {
            throw new MobileApiError(
                403,
                'MOBILE_OFFLINE_LEASE_UNAVAILABLE',
                'No positive offline authorization window is available',
            );
        }
        const expiresAt = lifecycleBoundary && lifecycleBoundary.getTime() < requestedExpiresAt.getTime()
            ? lifecycleBoundary
            : requestedExpiresAt;
        const issuedAtSeconds = Math.floor(issuedAt.getTime() / 1_000);
        const expiresAtSeconds = Math.floor(expiresAt.getTime() / 1_000);
        if (expiresAtSeconds <= issuedAtSeconds) {
            throw new MobileApiError(
                403,
                'MOBILE_OFFLINE_LEASE_UNAVAILABLE',
                'No positive offline authorization window is available',
            );
        }
        const leaseId = crypto.randomUUID();
        const lease = OfflineAuthorizationLeaseSchema.parse({
            protocolVersion, schemaVersion: MOBILE_SCHEMA_VERSION, leaseId, companyId: live.principal.companyId,
            principalId: live.principal.id, facilityId, deviceId: auth.device.id, authzVersion: toMobileWireAuthzVersion(live.authzFingerprint),
            issuedAt: issuedAt.toISOString(), expiresAt: expiresAt.toISOString(), allowedOperationTypes,
        });
        const leaseToken = mobileAuthService.tokenService.issueLeaseToken({
            companyId: live.principal.companyId, userId: live.principal.id, facilityId, deviceId: auth.device.id, deviceSessionId: auth.device.sessionId,
            leaseId, authzVersion: live.authzFingerprint, accountAccessRevision: authority.accountAccessRevision,
            protocolVersion, expiresAtSeconds,
        }, issuedAtSeconds);
        await tx.activityLog.create({
            data: {
                userId: live.principal.id, userNameSnapshot: live.principal.name, action: LogAction.CREATE, entityType: 'MobileOfflineLease', entityId: leaseId,
                description: 'MOBILE_OFFLINE_LEASE_ISSUED', eventCode: 'MOBILE_OFFLINE_LEASE_ISSUED', category: 'USER_SESSION', companyId: live.principal.companyId,
                facilityId, requestId: context.requestId, ipAddress: context.ipAddress, outcome: 'SUCCESS', metadata: { days, protocolVersion },
            },
        });
        const response = { lease, leaseToken, authorizationRevision: live.authzFingerprint };
        if (contractVersion === 2) {
            return MobileLeaseV2ResponseSchema.parse({
                ...response,
                accountAccess: authority.accountAccess,
                accountAccessRevision: authority.accountAccessRevision,
            });
        }
        return MobileLeaseResponseSchema.parse(response);
    }

    async function issueLease(
        auth: MobileAuthContext,
        facilityId: string,
        requestedDays: number | undefined,
        context: RequestContext,
        protocolVersion = MOBILE_PROTOCOL_VERSION,
        contractVersion: 1 | 2 = auth.contractVersion,
    ) {
        assertMatchingMobileContract(auth, contractVersion);
        assertCurrentMobileProtocol(protocolVersion);
        const db = dependencies.tenantDb(auth.user.companyId);
        return db.$transaction(async (transaction) => {
            const tx = transaction as unknown as TenantPrismaClient;
            const authority = await assertMobileDomainMutationAllowed(
                tx as unknown as MobileAccountAuthorityTransactionDb,
                { companyId: auth.user.companyId, principalId: auth.user.id },
            );
            return issueLeaseInTransaction(
                tx,
                auth,
                authority,
                facilityId,
                requestedDays,
                context,
                protocolVersion,
                contractVersion,
            );
        });
    }

    async function bootstrap(
        auth: MobileAuthContext,
        context: RequestContext,
        protocolVersion = MOBILE_PROTOCOL_VERSION,
        contractVersion: 1 | 2 = auth.contractVersion,
    ) {
        assertMatchingMobileContract(auth, contractVersion);
        const snapshot = await getSnapshot(auth, protocolVersion, contractVersion);
        const leases = [];
        if (mobileProtocolPolicy(protocolVersion) === 'CURRENT'
            && !snapshot.killSwitches.offlineWritesDisabled
            && (contractVersion === 1 || auth.accountAccess.mode === 'FULL')
            && auth.user.role !== UserRole.VIEWER) {
            for (const facility of snapshot.facilities) {
                try {
                    leases.push(await issueLease(
                        auth,
                        facility.id,
                        undefined,
                        context,
                        protocolVersion,
                        contractVersion,
                    ));
                }
                catch (error) {
                    if (!(error instanceof MobileApiError)
                        || !['MOBILE_OFFLINE_WRITE_FORBIDDEN', 'MOBILE_ACCOUNT_READ_ONLY'].includes(error.code)) throw error;
                    if (error.code === 'MOBILE_ACCOUNT_READ_ONLY') {
                        throw new MobileApiError(
                            401,
                            'MOBILE_AUTHORIZATION_CHANGED',
                            'Authorization changed; sign in again',
                        );
                    }
                }
            }
        }
        return contractVersion === 2
            ? MobileBootstrapV2ResponseSchema.parse({ ...snapshot, leases })
            : MobileBootstrapResponseSchema.parse({ ...snapshot, leases });
    }

    return { getSnapshot, issueLease, bootstrap };
}

export const mobileAuthorizationService = createMobileAuthorizationService({ tenantDb: getTenantPrisma });
