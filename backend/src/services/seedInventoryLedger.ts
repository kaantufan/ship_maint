import { createHash } from 'node:crypto';
import { Prisma, StockMovementSource } from '@prisma/client';
import type { PrismaClient } from '@prisma/client';

type SeedInventoryClient = Pick<PrismaClient, '$transaction'>;

export type SeedInventoryItemInput = {
    companyId: string;
    facilityId: string;
    actorId: string;
    actorName?: string;
    name: string;
    partNumber: string;
    description?: string | null;
    unit: string;
    openingStock: number;
    minimumStock: number;
    location?: string | null;
    supplierId?: string | null;
};

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

function deterministicUuid(value: string): string {
    const bytes = Buffer.from(sha256(value).slice(0, 32), 'hex');
    bytes[6] = (bytes[6] & 0x0f) | 0x50;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = bytes.toString('hex');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function validateInput(input: SeedInventoryItemInput): void {
    if (!input.companyId || !input.facilityId || !input.actorId) {
        throw new Error('Seed inventory tenant, facility, and actor are required');
    }
    if (!input.partNumber.trim() || !input.name.trim()) {
        throw new Error('Seed inventory name and part number are required');
    }
    if (!Number.isSafeInteger(input.openingStock) || input.openingStock < 0) {
        throw new Error('Seed inventory opening stock must be a non-negative integer');
    }
    if (!Number.isSafeInteger(input.minimumStock) || input.minimumStock < 0) {
        throw new Error('Seed inventory minimum stock must be a non-negative integer');
    }
}

const EVIDENCE_CONFLICT = 'Stored seed inventory evidence conflict';
const SUPPLIER_UNAVAILABLE = 'Seed inventory supplier must be active in the same tenant';

async function lockActiveSeedSupplier(
    tx: any,
    supplierId: string,
    companyId: string,
): Promise<{ id: string; name: string } | null> {
    const rows = await tx.$queryRaw(Prisma.sql`
        SELECT "id", "name"
        FROM "suppliers"
        WHERE "id" = ${supplierId}
          AND "companyId" = ${companyId}
          AND "deletedAt" IS NULL
        FOR KEY SHARE
    `) as Array<{ id: string; name: string }>;
    return rows[0] ?? null;
}

function exactCompletedResult(
    command: any,
    item: any,
    payloadHash: string,
    idempotencyKey: string,
    companyId: string,
    openingStock: number,
): boolean {
    const result = command?.result;
    const keys = [
        'kind', 'commandId', 'movementId', 'itemId', 'facilityId',
        'previousStock', 'newStock', 'version', 'replayed',
    ];
    return command.companyId === companyId
        && command.idempotencyKey === idempotencyKey
        && command.kind === 'RESTOCK'
        && command.status === 'COMPLETED'
        && command.payloadHash === payloadHash
        && command.completedAt !== null
        && command.completedAt !== undefined
        && command.mappingItemId === null
        && command.mappingFacilityId === null
        && result !== null
        && typeof result === 'object'
        && !Array.isArray(result)
        && Object.keys(result).length === keys.length
        && keys.every(key => Object.prototype.hasOwnProperty.call(result, key))
        && result.kind === 'ADJUSTMENT'
        && result.commandId === command.id
        && typeof result.movementId === 'string'
        && result.itemId === item.id
        && result.facilityId === item.facilityId
        && result.previousStock === 0
        && result.newStock === openingStock
        && result.version === 2
        && result.replayed === false;
}

function exactItemEvidence(item: any, companyId: string, facilityId: string, stock: number, version: number): boolean {
    return item?.companyId === companyId
        && item.facilityId === facilityId
        && new Prisma.Decimal(item.currentStock ?? 0).equals(new Prisma.Decimal(stock))
        && item.version === version;
}

function decimalEquals(value: unknown, expected: number): boolean {
    try {
        return new Prisma.Decimal(value as Prisma.Decimal.Value).equals(new Prisma.Decimal(expected));
    } catch {
        return false;
    }
}

function exactOpeningMovement(movement: any, command: any, item: any, actor: any, openingStock: number): boolean {
    return movement?.type === 'IN'
        && movement.source === StockMovementSource.ADJUSTMENT
        && decimalEquals(movement.quantity, openingStock)
        && decimalEquals(movement.previousStock, 0)
        && decimalEquals(movement.newStock, openingStock)
        && movement.reason === 'Seed opening balance'
        && movement.inventoryItemId === item.id
        && movement.facilityId === item.facilityId
        && movement.inventoryCommandId === command.id
        && movement.maintenanceRecordId === null
        && movement.workOrderId === null
        && movement.id === command.result.movementId
        && movement.performedById === actor.id
        && movement.performedByNameSnapshot === actor.name
        && movement.companyId === command.companyId;
}

/**
 * Seed one facility-owned catalog row and, when needed, its atomic opening ledger.
 * Call this with a top-level Prisma client; the helper owns its transaction.
 */
export async function seedInventoryItemWithOpeningBalance(
    db: SeedInventoryClient,
    input: SeedInventoryItemInput,
): Promise<any> {
    validateInput(input);
    const partNumber = input.partNumber.trim();
    const identity = `neryth-seed-opening-v1:${input.companyId}:${input.facilityId}:${partNumber.toLowerCase()}`;
    const idempotencyKey = deterministicUuid(identity);
    const payloadHash = sha256(JSON.stringify({
        kind: 'RESTOCK',
        companyId: input.companyId,
        facilityId: input.facilityId,
        actorId: input.actorId,
        partNumber: partNumber.toLowerCase(),
        openingStock: input.openingStock,
    }));

    return db.$transaction(async (tx: any) => {
        const [facility, actor] = await Promise.all([
            tx.facility.findFirst({
                where: {
                    id: input.facilityId,
                    companyId: input.companyId,
                    deletedAt: null,
                    isActive: true,
                },
                select: { id: true },
            }),
            tx.user.findFirst({
                where: {
                    id: input.actorId,
                    companyId: input.companyId,
                    deletedAt: null,
                    isActive: true,
                    status: 'APPROVED',
                    role: { in: ['ADMIN', 'SUPER_ADMIN'] },
                },
                select: { id: true, name: true, role: true },
            }),
        ]);
        if (!facility) throw new Error('Seed inventory facility must be active in the same tenant');
        if (!actor) throw new Error('Seed inventory actor must be an active approved administrator');
        if (input.actorName !== undefined && input.actorName.trim() !== actor.name) {
            throw new Error('Seed inventory actor snapshot does not match the current actor');
        }

        const existingCommand = await tx.inventoryCommand.findFirst({
            where: { companyId: input.companyId, idempotencyKey },
        });

        let item = await tx.inventoryItem.findFirst({
            where: {
                companyId: input.companyId,
                facilityId: input.facilityId,
                partNumber: { equals: partNumber, mode: 'insensitive' },
                deletedAt: null,
            },
        });

        if (!item && existingCommand) {
            throw new Error(EVIDENCE_CONFLICT);
        }

        if (!item) {
            const requestedSupplierId = input.supplierId;
            const hasSupplier = requestedSupplierId !== undefined && requestedSupplierId !== null;
            const supplier = hasSupplier
                ? await lockActiveSeedSupplier(tx, requestedSupplierId, input.companyId)
                : null;
            if (hasSupplier && !supplier) {
                throw new Error(SUPPLIER_UNAVAILABLE);
            }
            item = await tx.inventoryItem.create({
                data: {
                    name: input.name.trim(),
                    partNumber,
                    description: input.description ?? null,
                    unit: input.unit.trim() || 'adet',
                    currentStock: 0,
                    minimumStock: input.minimumStock,
                    location: input.location ?? null,
                    facilityId: input.facilityId,
                    companyId: input.companyId,
                    supplierId: supplier?.id ?? null,
                    supplierNameSnapshot: supplier?.name ?? null,
                },
            });
        }

        if (input.openingStock === 0) {
            const movements = await tx.stockMovement.findMany({
                where: {
                    companyId: input.companyId,
                    inventoryItemId: item.id,
                    facilityId: input.facilityId,
                },
                take: 1,
            });
            if (
                existingCommand
                || !exactItemEvidence(item, input.companyId, input.facilityId, 0, 1)
                || movements.length !== 0
            ) {
                throw new Error(EVIDENCE_CONFLICT);
            }
            return item;
        }

        if (existingCommand) {
            const movements = await tx.stockMovement.findMany({
                where: {
                    companyId: input.companyId,
                    inventoryCommandId: existingCommand.id,
                },
                take: 2,
            });
            if (
                existingCommand.actorId !== actor.id
                || existingCommand.actorNameSnapshot !== actor.name
                || !exactItemEvidence(item, input.companyId, input.facilityId, input.openingStock, 2)
                || !exactCompletedResult(
                    existingCommand,
                    item,
                    payloadHash,
                    idempotencyKey,
                    input.companyId,
                    input.openingStock,
                )
                || movements.length !== 1
                || !exactOpeningMovement(movements[0], existingCommand, item, actor, input.openingStock)
            ) {
                throw new Error(EVIDENCE_CONFLICT);
            }
            return item;
        }

        if (!decimalEquals(item.currentStock, 0) || item.version !== 1) {
            throw new Error(EVIDENCE_CONFLICT);
        }

        const command = await tx.inventoryCommand.create({
            data: {
                idempotencyKey,
                kind: 'RESTOCK',
                payloadHash,
                status: 'PENDING',
                actorId: actor.id,
                actorNameSnapshot: actor.name,
                companyId: input.companyId,
            },
        });

        const updated = await tx.inventoryItem.updateMany({
            where: {
                id: item.id,
                companyId: input.companyId,
                facilityId: input.facilityId,
                deletedAt: null,
                currentStock: 0,
                version: 1,
            },
            data: {
                currentStock: input.openingStock,
                version: { increment: 1 },
            },
        });
        if (updated.count !== 1) {
            throw new Error('Seed inventory opening balance version conflict');
        }

        const movement = await tx.stockMovement.create({
            data: {
                type: 'IN',
                source: StockMovementSource.ADJUSTMENT,
                quantity: input.openingStock,
                previousStock: 0,
                newStock: input.openingStock,
                reason: 'Seed opening balance',
                inventoryItemId: item.id,
                facilityId: input.facilityId,
                inventoryCommandId: command.id,
                performedById: actor.id,
                performedByNameSnapshot: actor.name,
                companyId: input.companyId,
            },
        });

        const result = {
            kind: 'ADJUSTMENT',
            commandId: command.id,
            movementId: movement.id,
            itemId: item.id,
            facilityId: input.facilityId,
            previousStock: 0,
            newStock: input.openingStock,
            version: 2,
            replayed: false,
        };
        await tx.inventoryCommand.update({
            where: { id: command.id },
            data: { status: 'COMPLETED', result, completedAt: new Date() },
        });

        return { ...item, currentStock: input.openingStock, version: 2 };
    });
}
