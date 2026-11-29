import { NextFunction, Router, Request, Response } from 'express';
import { validationResult } from 'express-validator';
import { getTenantPrisma, type TenantPrismaClient } from '../config/tenantPrisma';
import {authenticate, requireRole, validateFacilityCreate, validateFacilityUpdate, checkFacilityLimit} from '../middleware';
import { Prisma, Sector, UserRole } from '@prisma/client';
import { isAdminRole } from '../config/rbac';
import { getSectorFeatures, sectorPresets, UNIVERSAL_FEATURES } from '../config/sectorPresets';
import {
    CAPABILITY_KEYS,
    getActorCapabilities,
    getFacilityCapabilities,
} from '../services/capabilityService';
import { seedFacilityDefaults } from '../services/facilityService';
import logger from '../config/logger';
import {
    COMPANY_AUTHENTICATION_STATE_SELECT,
    isCompanyAuthenticationEligible,
    isUserAuthenticationEligible,
    nextAuthorizationUpdatedAt,
    USER_AUTHORIZATION_STATE_SELECT,
} from '../utils/userAuthorizationVersion';
import { invalidateUserCache } from '../middleware/auth';
import { disconnectPersonnelSockets } from '../socket/socketServer';
import { lockAndCheckTenantQuota } from '../services/tenantQuotaService';

const router = Router();

/**
 * SLA module configuration is intentionally an exact capability, not a
 * hierarchy check.  `requireRole('ADMIN')` would also allow SUPER_ADMIN,
 * while the tenant capability contract reserves this tenant-level switch for
 * the ADMIN role only.  Keep the guard local to this route so the same
 * server-authoritative decision protects both direct API calls and the UI
 * affordance.
 */
function requireSlaConfigureCapability(req: Request, res: Response, next: NextFunction): void {
    if (!req.user) {
        res.status(401).json({ error: { code: 'NOT_AUTHENTICATED', message: 'Authentication required' } });
        return;
    }

    const capabilities = getActorCapabilities({ role: req.user.role, rank: req.user.rank });
    if (capabilities[CAPABILITY_KEYS.SLA_CONFIGURE] !== true) {
        res.status(403).json({
            error: {
                code: 'INSUFFICIENT_CAPABILITY',
                message: 'SLA configuration capability is not available for this user',
            },
        });
        return;
    }

    next();
}

/**
 * TEN-01: facility_types.id is a single-column FK, so the database does not stop a
 * facility from pointing at another tenant's type. The tenant client scopes this lookup.
 */
async function assertFacilityTypeInTenant(tx: Pick<TenantPrismaClient, 'facilityType'>, facilityTypeId: unknown): Promise<void> {
    if (!facilityTypeId) return;
    const type = typeof facilityTypeId === 'string'
        ? await tx.facilityType.findFirst({ where: { id: facilityTypeId }, select: { id: true } })
        : null;
    if (!type) {
        throw Object.assign(new Error('Invalid facility type'), { code: 'INVALID_FACILITY_TYPE' });
    }
}

function sendInvalidFacilityType(res: Response): void {
    res.status(400).json({ error: { code: 'INVALID_FACILITY_TYPE', message: 'Facility type not found' } });
}

// List all facilities (company-scoped)
router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);

        const whereClause: any = { deletedAt: null, isActive: true };

        // Non-admin users only see assigned facilities
        if (!isAdminRole(user.role)) {
            whereClause.assignments = {
                some: { userId: user.id }
            };
        }

        const facilities = await db.facility.findMany({
            where: whereClause,
            include: {
                facilityType: {
                    select: { id: true, name: true }
                },
                systems: {
                    where: { deletedAt: null },
                    // Parts hang off systems, so the card's part total is the sum of these per-system counts.
                    select: { id: true, name: true, _count: { select: { parts: { where: { deletedAt: null } } } } }
                },
                _count: {
                    select: {
                        systems: { where: { deletedAt: null } },
                        assignments: true,
                        workOrders: true}
                }
            },
            orderBy: { name: 'asc' }
        });

        res.json({ success: true, data: facilities });
    } catch (error) {
        logger.error('Error fetching facilities', { error });
        res.status(500).json({ success: false, error: 'Failed to fetch facilities' });
    }
});

// Get facility features based on sector
router.get('/:id/features', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);

        const facility = await db.facility.findFirst({
            // Capability discovery is a security boundary.  An inactive
            // facility must be indistinguishable from a deleted one here;
            // otherwise a stale client can retain its SLA/module navigation
            // and continue probing facility-scoped endpoints.
            where: { id: req.params.id, deletedAt: null, isActive: true },
            select: { id: true, sector: true, name: true, isActive: true, slaEnabled: true }});

        if (!facility) {
            // Feature discovery is consumed by capability-aware clients. Keep this
            // endpoint on the canonical API error envelope instead of the legacy
            // `{ success: false, ... }` compatibility shape used by older routes.
            res.status(404).json({
                error: { code: 'FACILITY_NOT_FOUND', message: 'Facility not found' },
            });
            return;
        }

        // run-2 #17/#20 — facility isolation: non-admins may only read features for a
        // facility they are assigned to (mirrors the list-endpoint scoping).
        if (!isAdminRole(user.role)) {
            const hasAccess = await db.facilityAssignment.findFirst({
                where: { facilityId: req.params.id, userId: user.id },
                select: { id: true }
            });
            if (!hasAccess) {
                res.status(403).json({
                    error: { code: 'FACILITY_ACCESS_DENIED', message: 'No access to this facility' },
                });
                return;
            }
        }

        const features = [
            ...getSectorFeatures(facility.sector),
            ...(facility.slaEnabled ? ['SLA' as const] : []),
        ];
        const preset = sectorPresets[facility.sector];

        res.json({
            success: true,
            data: {
                facilityId: facility.id,
                sector: facility.sector,
                sectorName: preset.name,
                sectorIcon: preset.icon,
                // Echo the active-row invariant so clients can reject a
                // stale persisted facility snapshot before exposing module
                // affordances. The value is selected from the same
                // non-deleted/isActive row above, never from local state.
                isActive: facility.isActive,
                slaEnabled: facility.slaEnabled,
                features,
                capabilities: getFacilityCapabilities(
                    { role: user.role, rank: user.rank },
                    { sector: facility.sector, slaEnabled: facility.slaEnabled },
                ),
                // `authzVersion` is recalculated by authentication middleware
                // whenever role/rank/status/tenant scope changes. Consumers
                // must include it in their cache key and never reuse a prior
                // actor's facility decision.
                authzEpoch: user.authzVersion ?? 'unknown',
                terminology: preset.terminology}});
    } catch {
        res.status(500).json({
            error: {
                code: 'FACILITY_FEATURES_FETCH_FAILED',
                message: 'Failed to fetch facility features',
            },
        });
    }
});

// SLA is an explicit per-facility advanced module and is disabled by default.
router.patch('/:id/modules/sla', authenticate, requireSlaConfigureCapability, async (req: Request, res: Response) => {
    try {
        if (typeof req.body?.enabled !== 'boolean') {
            return res.status(400).json({
                error: { code: 'VALIDATION_ERROR', message: 'enabled must be a boolean' },
            });
        }
        const db = getTenantPrisma(req.user!.companyId);
        const facility = await db.facility.findFirst({
            where: {
                id: req.params.id,
                companyId: req.user!.companyId,
                deletedAt: null,
                isActive: true,
            },
            select: { id: true },
        });
        if (!facility) {
            return res.status(404).json({
                error: { code: 'FACILITY_NOT_FOUND', message: 'Facility not found' },
            });
        }
        const result = await db.facility.updateMany({
            where: {
                id: facility.id,
                companyId: req.user!.companyId,
                deletedAt: null,
                isActive: true,
            },
            data: { slaEnabled: req.body.enabled },
        });
        if (result.count !== 1) {
            return res.status(404).json({
                error: { code: 'FACILITY_NOT_FOUND', message: 'Facility not found' },
            });
        }
        res.json({ success: true, data: { id: facility.id, slaEnabled: req.body.enabled } });
    } catch {
        res.status(500).json({
            error: { code: 'SLA_MODULE_UPDATE_FAILED', message: 'Failed to update SLA module' },
        });
    }
});

// Get all sector presets (for sector picker UI)
router.get('/meta/sectors', authenticate, async (_req: Request, res: Response) => {
    try {
        const sectors = Object.values(sectorPresets).map((p) => ({
            code: p.code,
            name: p.name,
            icon: p.icon,
            description: p.description,
            featureCount: p.features.length,
            universalFeatures: p.features.filter((f) => (UNIVERSAL_FEATURES as string[]).includes(f)),
            sectorFeatures: p.features.filter((f) => !(UNIVERSAL_FEATURES as string[]).includes(f)),
            terminology: p.terminology,
            defaultFacilityTypes: p.defaultFacilityTypes}));
        res.json({ success: true, data: sectors });
    } catch {
        res.status(500).json({ success: false, error: 'Failed to fetch sectors' });
    }
});

// Get single facility detail (company-scoped)
router.get('/:id', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);

        const facility = await db.facility.findFirst({
            where: {
                id: req.params.id,
                companyId: user.companyId,
                deletedAt: null,
            },
            include: {
                facilityType: true,
                systems: {
                    where: {
                        companyId: user.companyId,
                        facilityId: req.params.id,
                        deletedAt: null,
                    },
                    include: {
                        parts: {
                            where: {
                                companyId: user.companyId,
                                deletedAt: null,
                            },
                            select: {
                                id: true,
                                name: true,
                                version: true,
                                criticality: true,
                                nextMaintenanceDate: true,
                                warningDaysBefore: true,
                                maintenanceIntervalDays: true,
                                partNumber: true,
                                companyId: true,
                                systemId: true,
                                // The part edit form round-trips these; without them it reset them on save.
                                description: true,
                                lastMaintenanceDate: true,
                                runningHoursEnabled: true,
                                currentRunningHours: true,
                                maintenanceIntervalHours: true,
                                warningHoursBefore: true,
                                lastMaintenanceHours: true,
                                nextMaintenanceHours: true,
                                substitutePartNumber: true,
                                substitutePartNote: true,
                                // Presence only: once a part has an approved record, its last maintenance is read-only.
                                maintenanceRecords: {
                                    where: { companyId: user.companyId, status: 'APPROVED' },
                                    select: { id: true },
                                    take: 1,
                                },
                            }
                        }
                    }
                }
            }
        });

        if (!facility) {
            res.status(404).json({
                error: { code: 'FACILITY_NOT_FOUND', message: 'Facility not found' },
            });
            return;
        }

        // Non-admin must be assigned to this facility
        if (!isAdminRole(user.role)) {
            const hasAccess = await db.facilityAssignment.findFirst({
                where: {
                    userId: user.id,
                    facilityId: facility.id
                }
            });
            if (!hasAccess) {
                res.status(403).json({
                    error: {
                        code: 'FACILITY_ACCESS_DENIED',
                        message: 'No access to this facility',
                    },
                });
                return;
            }
        }

        res.json({ success: true, data: facility });
    } catch (error) {
        logger.error('Failed to fetch facility detail', {
            facilityId: req.params.id,
            companyId: req.user?.companyId,
            error,
        });
        res.status(500).json({
            error: {
                code: 'FACILITY_DETAIL_FETCH_FAILED',
                message: 'Failed to fetch facility',
            },
        });
    }
});

// Create facility (admin only) — V6: includes sector + auto-seeds defaults
router.post('/',
    authenticate,
    requireRole('ADMIN'),
    checkFacilityLimit,
    validateFacilityCreate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const db = getTenantPrisma(req.user!.companyId);
            const { name, identifier, flag, facilityTypeId, sector } = req.body;

            // Validate sector
            const sectorValue = sector && Object.values(Sector).includes(sector)
                ? sector as Sector
                : Sector.DEFAULT;

            const facility = await db.$transaction(async (tx: any) => {
                const quota = await lockAndCheckTenantQuota(
                    tx,
                    req.user!.companyId,
                    'facility',
                );
                if (!quota.allowed) {
                    throw Object.assign(new Error('Facility limit reached'), {
                        statusCode: 403,
                        code: 'FACILITY_LIMIT_REACHED',
                        max: quota.max,
                    });
                }
                await tx.$queryRaw(Prisma.sql`
                    SELECT "id"
                    FROM "users"
                    WHERE "companyId" = ${req.user!.companyId}
                      AND "id" = ${req.user!.id}
                    FOR UPDATE
                `);
                const creator = await tx.user.findFirst({
                    where: { id: req.user!.id, _includeDeleted: true },
                    select: {
                        ...USER_AUTHORIZATION_STATE_SELECT,
                        company: { select: COMPANY_AUTHENTICATION_STATE_SELECT },
                    },
                });
                if (
                    !creator
                    || creator.companyId !== req.user!.companyId
                    || creator.deletedAt !== null
                    || !creator.isActive
                    || (creator.role !== UserRole.ADMIN && creator.role !== UserRole.SUPER_ADMIN)
                    || !isUserAuthenticationEligible(creator)
                    || !creator.company
                    || !isCompanyAuthenticationEligible(creator.company)
                ) {
                    throw Object.assign(
                        new Error('Facility creator authorization changed'),
                        { statusCode: 403 },
                    );
                }

                await assertFacilityTypeInTenant(tx, facilityTypeId);
                const created = await tx.facility.create({
                    data: {
                        name,
                        identifier: identifier?.trim() || null,
                        flag: flag?.trim() || null,
                        facilityTypeId: facilityTypeId || null,
                        sector: sectorValue,
                        companyId: req.user!.companyId,
                    },
                    include: { facilityType: true },
                });

                await tx.facilityAssignment.create({
                    data: {
                        userId: req.user!.id,
                        facilityId: created.id,
                        companyId: req.user!.companyId,
                    },
                });
                const touched = await tx.user.updateMany({
                    where: {
                        id: req.user!.id,
                        updatedAt: creator.updatedAt,
                        isActive: true,
                        deletedAt: null,
                    },
                    data: {
                        updatedAt: nextAuthorizationUpdatedAt(creator.updatedAt),
                    },
                });
                if (touched.count !== 1) {
                    throw new Error('Facility creator authorization changed');
                }

                return created;
            });
            invalidateUserCache(req.user!.id);
            disconnectPersonnelSockets(
                req.user!.companyId,
                [req.user!.id],
                'facility-assignment-changed',
            );

            // Seed sector defaults (non-blocking)
            try {
                await seedFacilityDefaults(req.user!.companyId, sectorValue);
            } catch (seedError) {
                logger.warn('Facility defaults seeding failed (non-critical)', {
                    facilityId: facility.id,
                    error: seedError});
            }

            const preset = sectorPresets[sectorValue];

            res.status(201).json({
                success: true,
                data: {
                    ...facility,
                    sectorName: preset.name,
                    defaults: {
                        facilityTypes: preset.defaultFacilityTypes,
                        maintenanceTypes: preset.defaultMaintenanceTypes,
                        terminology: preset.terminology}}});
        } catch (error: any) {
            if (error.code === 'INVALID_FACILITY_TYPE') {
                sendInvalidFacilityType(res);
                return;
            }
            if (error.code === 'FACILITY_LIMIT_REACHED') {
                res.status(403).json({
                    error: {
                        code: error.code,
                        message: `Facility limit reached (${error.max}). Please upgrade your plan.`,
                    },
                });
                return;
            }
            if (error.statusCode === 403) {
                res.status(403).json({
                    error: {
                        code: 'FACILITY_ACTOR_STATE_CHANGED',
                        message: 'Facility creator authorization changed',
                    },
                });
                return;
            }
            if (error.code === 'P2002') {
                res.status(400).json({ success: false, error: { code: 'FACILITY_IDENTIFIER_EXISTS', message: 'Identifier already exists' } });
                return;
            }
            logger.error('Error creating facility', { error });
            res.status(500).json({ success: false, error: 'Failed to create facility' });
        }
    }
);

// Update facility (admin only, company-scoped) — V6: sector can be changed
router.put('/:id',
    authenticate,
    requireRole('ADMIN'),
    validateFacilityUpdate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const db = getTenantPrisma(req.user!.companyId);

            const { name, identifier, flag, facilityTypeId, isActive, sector } = req.body;

            const updateData: any = {
                name,
                identifier: identifier !== undefined ? (identifier?.trim() || null) : undefined,
                flag: flag !== undefined ? (flag?.trim() || null) : undefined,
                facilityTypeId: facilityTypeId !== undefined ? (facilityTypeId || null) : undefined,
                isActive};

            // Allow sector update
            if (sector && Object.values(Sector).includes(sector)) {
                updateData.sector = sector;
            }

            let previousSector: Sector | undefined;
            const facility = await db.$transaction(async (tx) => {
                const quota = isActive === true
                    ? await lockAndCheckTenantQuota(tx, req.user!.companyId, 'facility')
                    : null;
                const existing = await tx.facility.findFirst({
                    where: { id: req.params.id, deletedAt: null },
                });
                if (!existing) return null;
                previousSector = existing.sector;
                await assertFacilityTypeInTenant(tx, facilityTypeId);
                if (isActive === true && existing.isActive === false && quota && !quota.allowed) {
                    const limitError = new Error('FACILITY_LIMIT_REACHED') as Error & {
                        code: string;
                        max: number;
                    };
                    limitError.code = 'FACILITY_LIMIT_REACHED';
                    limitError.max = quota.max;
                    throw limitError;
                }
                return tx.facility.update({
                    where: { id: req.params.id },
                    data: updateData,
                    include: { facilityType: true },
                });
            });

            if (!facility) {
                res.status(404).json({ success: false, error: { code: 'FACILITY_NOT_FOUND', message: 'Facility not found' } });
                return;
            }

            // Same company-level, add-only seeding as create; nothing existing is removed.
            if (updateData.sector && updateData.sector !== previousSector) {
                try {
                    await seedFacilityDefaults(req.user!.companyId, updateData.sector);
                } catch (seedError) {
                    logger.warn('Facility defaults seeding failed after sector change (non-critical)', {
                        facilityId: facility.id,
                        error: seedError});
                }
            }

            res.json({ success: true, data: facility });
        } catch (error: any) {
            if (error.code === 'INVALID_FACILITY_TYPE') {
                sendInvalidFacilityType(res);
                return;
            }
            if (error.code === 'FACILITY_LIMIT_REACHED') {
                res.status(403).json({
                    error: {
                        code: error.code,
                        message: `Facility limit reached (${error.max}). Please upgrade your plan.`,
                    },
                });
                return;
            }
            if (error.code === 'P2002') {
                res.status(400).json({ success: false, error: { code: 'FACILITY_IDENTIFIER_EXISTS', message: 'Identifier already exists' } });
                return;
            }
            res.status(500).json({ success: false, error: 'Failed to update facility' });
        }
    }
);

// Delete facility (admin only, company-scoped) — soft delete
router.delete('/:id',
    authenticate,
    requireRole('ADMIN'),
    async (req: Request, res: Response) => {
        try {
            const db = getTenantPrisma(req.user!.companyId);

            const existing = await db.facility.findFirst({
                where: { id: req.params.id, deletedAt: null },
                include: {
                    _count: { select: { systems: true } }
                }
            });
            if (!existing) {
                res.status(404).json({ success: false, error: { code: 'FACILITY_NOT_FOUND', message: 'Facility not found' } });
                return;
            }

            if (existing._count.systems > 0) {
                const systemCount = existing._count.systems;
                logger.warn(`Soft-deleting facility ${existing.id} with ${systemCount} systems`);
            }

            await db.facility.update({
                where: { id: req.params.id },
                data: { deletedAt: new Date() }
            });

            res.json({ success: true, message: 'Facility deleted successfully' });
        } catch (error) {
            logger.error('Error deleting facility', { error });
            res.status(500).json({ success: false, error: 'Failed to delete facility' });
        }
    }
);

export default router;
