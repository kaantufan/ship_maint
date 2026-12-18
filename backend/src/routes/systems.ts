import { Router, Request, Response } from 'express';
import { validationResult } from 'express-validator';
import { Prisma } from '@prisma/client';
import { getTenantPrisma } from '../config/tenantPrisma';
import {authenticate, requireRole, validateSystemCreate, validateSystemUpdate} from '../middleware';
import logger from '../config/logger';
import {
    FacilityScopeError,
    assertEntityFacilityAccess,
    getAccessibleFacilityIds,
} from '../services/facilityScopeService';
import { buildErrorResponse } from '../utils/errors';

const router = Router();

type SystemCreateTransaction = {
    $queryRaw<T = unknown>(query: Prisma.Sql): Promise<T>;
    system: {
        create(args: {
            data: {
                name: string;
                description: string | null;
                kind: string | null;
                facilityId: string;
                companyId: string;
            };
            include: { facility: true };
        }): Promise<Record<string, unknown>>;
    };
};

type SystemCreateDatabase = {
    $transaction<T>(callback: (tx: SystemCreateTransaction) => Promise<T>): Promise<T>;
};

type SystemCreateInput = {
    name: string;
    description: string | null;
    kind?: string | null;
    facilityId: string;
};

type SystemCreateResult =
    | { outcome: 'not_found' }
    | { outcome: 'created'; system: Record<string, unknown> };

/**
 * Serializes system creation with facility lifecycle changes.
 *
 * A facility UPDATE and this FOR UPDATE acquire the same row lock. The query
 * deliberately does not filter by isActive so a create that waited behind a
 * deactivation sees the new false value and fails closed before inserting.
 */
export async function createSystemInActiveFacility(
    db: SystemCreateDatabase,
    companyId: string,
    input: SystemCreateInput,
): Promise<SystemCreateResult> {
    return db.$transaction(async (tx) => {
        const facilities = await tx.$queryRaw<Array<{ id: string; isActive: boolean }>>(
            Prisma.sql`
                SELECT "id", "isActive"
                FROM "facilities"
                WHERE "id" = ${input.facilityId}
                  AND "companyId" = ${companyId}
                  AND "deletedAt" IS NULL
                FOR UPDATE
            `,
        );
        const facility = facilities[0];
        if (!facility || facility.isActive !== true) {
            return { outcome: 'not_found' } as const;
        }

        const system = await tx.system.create({
            data: {
                name: input.name,
                description: input.description,
                kind: input.kind ?? null,
                facilityId: input.facilityId,
                companyId,
            },
            include: { facility: true },
        });
        return { outcome: 'created', system } as const;
    });
}

// List systems (company-scoped via extension)
router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);
        const { facilityId } = req.query;
        const accessibleFacilityIds = await getAccessibleFacilityIds(db, user);

        const whereClause: any = {
            deletedAt: null,
            facility: { deletedAt: null, isActive: true },
        };

        if (facilityId) {
            await assertEntityFacilityAccess(db, user, facilityId as string, accessibleFacilityIds);
            whereClause.facilityId = facilityId as string;
        } else if (accessibleFacilityIds !== null) {
            whereClause.facilityId = { in: accessibleFacilityIds };
        }

        const systems = await db.system.findMany({
            where: whereClause,
            include: {
                facility: {
                    select: { id: true, name: true }
                },
                parts: {
                    where: { deletedAt: null },
                    select: { id: true, name: true }
                }
            },
            orderBy: { name: 'asc' }
        });

        res.json({ success: true, data: systems });
    } catch (error) {
        if (error instanceof FacilityScopeError) {
            res.status(error.status).json({ error: { code: error.code, message: error.message } });
            return;
        }
        logger.error('Error fetching systems', { error });
        res.status(500).json({ error: { code: 'SYSTEM_LIST_FAILED', message: 'Failed to fetch systems' } });
    }
});

// Get single system (company-scoped)
router.get('/:id', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);
        const accessibleFacilityIds = await getAccessibleFacilityIds(db, user);

        const system = await db.system.findFirst({
            where: {
                id: req.params.id,
                deletedAt: null,
                facility: { deletedAt: null, isActive: true },
                ...(accessibleFacilityIds !== null
                    ? { facilityId: { in: accessibleFacilityIds } }
                    : {}),
            },
            include: {
                facility: true,
                parts: { where: { deletedAt: null } }
            }
        });

        if (!system) {
            res.status(404).json({ error: { code: 'SYSTEM_NOT_FOUND', message: 'System not found' } });
            return;
        }

        res.json({ success: true, data: system });
    } catch (error) {
        if (error instanceof FacilityScopeError) {
            res.status(error.status).json({ error: { code: error.code, message: error.message } });
            return;
        }
        res.status(500).json({ error: { code: 'SYSTEM_FETCH_FAILED', message: 'Failed to fetch system' } });
    }
});

// Create system (admin only, verify facility belongs to company)
router.post('/',
    authenticate,
    requireRole('ADMIN'),
    validateSystemCreate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json(buildErrorResponse(
                    'VALIDATION_ERROR',
                    'Validation failed',
                    errors.array(),
                ));
                return;
            }

            const companyId = req.user!.companyId;
            const db = getTenantPrisma(companyId);
            const { name, description: rawDesc, facilityId, kind } = req.body;
            const result = await createSystemInActiveFacility(db, companyId, {
                name,
                description: rawDesc?.trim() || null,
                kind: kind || null,
                facilityId,
            });
            if (result.outcome === 'not_found') {
                res.status(404).json(buildErrorResponse(
                    'FACILITY_NOT_FOUND',
                    'Facility not found',
                ));
                return;
            }

            res.status(201).json({ success: true, data: result.system });
        } catch (error) {
            logger.error('Error creating system', { error });
            res.status(500).json(buildErrorResponse(
                'SYSTEM_CREATE_FAILED',
                'Failed to create system',
            ));
        }
    }
);

// Update system (admin only, company-scoped)
router.put('/:id',
    authenticate,
    requireRole('ADMIN'),
    validateSystemUpdate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const db = getTenantPrisma(req.user!.companyId);

            const existing = await db.system.findFirst({
                where: { id: req.params.id, deletedAt: null }
            });
            if (!existing) {
                res.status(404).json({ success: false, error: { code: 'SYSTEM_NOT_FOUND', message: 'System not found' } });
                return;
            }

            const { name, description: rawDesc, kind: rawKind } = req.body;
            const description = rawDesc !== undefined ? (rawDesc?.trim() || null) : undefined;
            const kind = rawKind !== undefined ? (rawKind || null) : undefined;

            const system = await db.system.update({
                where: { id: req.params.id },
                data: { name, description, kind }
            });

            res.json({ success: true, data: system });
        } catch {
            res.status(500).json({ success: false, error: 'Failed to update system' });
        }
    }
);

// Delete system (admin only, company-scoped)
router.delete('/:id',
    authenticate,
    requireRole('ADMIN'),
    async (req: Request, res: Response) => {
        try {
            const db = getTenantPrisma(req.user!.companyId);

            const existing = await db.system.findFirst({
                where: { id: req.params.id, deletedAt: null }
            });
            if (!existing) {
                res.status(404).json({ success: false, error: { code: 'SYSTEM_NOT_FOUND', message: 'System not found' } });
                return;
            }

            await db.system.update({
                where: { id: req.params.id },
                data: { deletedAt: new Date() }
            });

            res.json({ success: true, message: 'System deleted successfully' });
        } catch {
            res.status(500).json({ success: false, error: 'Failed to delete system' });
        }
    }
);

export default router;
