import { Router, Request, Response } from 'express';
import { validationResult } from 'express-validator';
import { getTenantPrisma } from '../config/tenantPrisma';
import {authenticate, requireRole, validateFacilityCreate, validateFacilityUpdate, checkFacilityLimit} from '../middleware';
import { Prisma, Sector, UserRole } from '@prisma/client';
import { isAdminRole } from '../config/rbac';
import { getSectorFeatures, sectorPresets, UNIVERSAL_FEATURES } from '../config/sectorPresets';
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

// List all facilities (company-scoped)
router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);

        const whereClause: any = { deletedAt: null };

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
                    select: { id: true, name: true }
                },
                _count: {
                    select: {
                        systems: true,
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
            where: { id: req.params.id, deletedAt: null },
            select: { id: true, sector: true, name: true }});

        if (!facility) {
            res.status(404).json({ success: false, error: 'Facility not found' });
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
                res.status(403).json({ success: false, error: 'No access to this facility' });
                return;
            }
        }

        const features = getSectorFeatures(facility.sector);
        const preset = sectorPresets[facility.sector];

        res.json({
            success: true,
            data: {
                facilityId: facility.id,
                sector: facility.sector,
                sectorName: preset.name,
                sectorIcon: preset.icon,
                features,
                terminology: preset.terminology}});
    } catch {
        res.status(500).json({ success: false, error: 'Failed to fetch facility features' });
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
            where: { id: req.params.id, deletedAt: null },
            include: {
                facilityType: true,
                systems: {
                    where: { deletedAt: null },
                    include: {
                        parts: {
                            where: { deletedAt: null },
                            select: {
                                id: true,
                                name: true,
                                criticality: true,
                                nextMaintenanceDate: true,
                                warningDaysBefore: true,
                                maintenanceIntervalDays: true,
                                partNumber: true
                            }
                        }
                    }
                }
            }
        });

        if (!facility) {
            res.status(404).json({ success: false, error: 'Facility not found' });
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
                res.status(403).json({ success: false, error: 'No access to this facility' });
                return;
            }
        }

        res.json({ success: true, data: facility });
    } catch {
        res.status(500).json({ success: false, error: 'Failed to fetch facility' });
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
                await tx.$queryRaw(Prisma.sql`
                    SELECT "id"
                    FROM "users"
                    WHERE "companyId" = ${req.user!.companyId}
                      AND "id" = ${req.user!.id}
                    FOR UPDATE
                `);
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
                res.status(400).json({ success: false, error: 'Identifier already exists' });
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

            const existing = await db.facility.findFirst({
                where: { id: req.params.id, deletedAt: null }
            });
            if (!existing) {
                res.status(404).json({ success: false, error: 'Facility not found' });
                return;
            }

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

            const facility = await db.facility.update({
                where: { id: req.params.id },
                data: updateData,
                include: { facilityType: true }
            });

            res.json({ success: true, data: facility });
        } catch (error: any) {
            if (error.code === 'P2002') {
                res.status(400).json({ success: false, error: 'Identifier already exists' });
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
                res.status(404).json({ success: false, error: 'Facility not found' });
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
