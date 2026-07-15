import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const backendRoot = path.resolve(__dirname, '../..');
const schema = readFileSync(path.join(backendRoot, 'prisma/schema.prisma'), 'utf8');
const tenantPrisma = readFileSync(path.join(backendRoot, 'src/config/tenantPrisma.ts'), 'utf8');
const inventoryService = readFileSync(path.join(backendRoot, 'src/services/inventoryService.ts'), 'utf8');
const seedInventoryLedger = readFileSync(path.join(backendRoot, 'src/services/seedInventoryLedger.ts'), 'utf8');

function model(name: string): string {
    const match = schema.match(new RegExp(`model ${name} \\{([\\s\\S]*?)\\n\\}`, 'm'));
    expect(match, `model ${name} must exist`).not.toBeNull();
    return match![1];
}

describe('CP2 inventory Prisma schema contract', () => {
    it('uses same-tenant reference keys and nullable facility quarantine fields', () => {
        expect(model('Facility')).toContain('@@unique([id, companyId])');
        expect(model('InventoryItem')).toMatch(/facilityId\s+String\?/);
        expect(model('InventoryItem')).toContain('@@unique([id, companyId])');
        expect(model('InventoryItem')).toContain('@@index([companyId, facilityId, deletedAt])');
        expect(model('StockMovement')).toMatch(/facilityId\s+String\?/);
        expect(model('StockMovement')).toContain('@@index([companyId, facilityId, createdAt])');
    });

    it('keeps inventory history through restrictive composite relations', () => {
        const item = model('InventoryItem');
        const movement = model('StockMovement');
        expect(item).toMatch(/facility\s+Facility\?\s+@relation\(fields: \[facilityId, companyId\], references: \[id, companyId\], onDelete: Restrict, onUpdate: NoAction\)/);
        expect(movement).toMatch(/inventoryItem\s+InventoryItem\s+@relation\(fields: \[inventoryItemId, companyId\], references: \[id, companyId\], onDelete: Restrict, onUpdate: NoAction\)/);
        expect(movement).toMatch(/facility\s+Facility\?\s+@relation\(fields: \[facilityId, companyId\], references: \[id, companyId\], onDelete: Restrict, onUpdate: NoAction\)/);
        expect(movement).toMatch(/maintenanceRecord\s+MaintenanceRecord\?\s+@relation\(fields: \[maintenanceRecordId\], references: \[id\], onDelete: Restrict, onUpdate: NoAction\)/);
        expect(movement).toMatch(/workOrder\s+WorkOrder\?\s+@relation\("WorkOrderMovements", fields: \[workOrderId, companyId\], references: \[id, companyId\], onDelete: Restrict, onUpdate: NoAction\)/);
        expect(movement).toMatch(/performedBy\s+User\?\s+@relation\(fields: \[performedById\], references: \[id\], onDelete: SetNull, onUpdate: NoAction\)/);
        expect(movement).not.toMatch(/inventoryItem[^\n]*onDelete: Cascade/);
        expect(movement).not.toMatch(/facility[^\n]*onDelete: Cascade/);
        expect(movement).toMatch(/company\s+Company\s+@relation\([^\n]*onDelete: Restrict, onUpdate: NoAction\)/);
        expect(model('BillOfMaterial')).not.toMatch(/(?:part|inventoryItem|company)[^\n]*onDelete: Cascade/);
    });

    it('defines a tenant-owned idempotency command with immutable actor snapshot and result', () => {
        const command = model('InventoryCommand');
        expect(command).toMatch(/kind\s+InventoryCommandKind/);
        expect(command).toMatch(/payloadHash\s+String/);
        expect(command).toMatch(/status\s+InventoryCommandStatus\s+@default\(PENDING\)/);
        expect(command).toMatch(/result\s+Json\?/);
        expect(command).toMatch(/actorId\s+String\?/);
        expect(command).toMatch(/actorNameSnapshot\s+String/);
        expect(command).toMatch(/createdAt\s+DateTime\s+@default\(now\(\)\)/);
        expect(command).toMatch(/completedAt\s+DateTime\?/);
        expect(command).toContain('@@unique([companyId, idempotencyKey])');
        expect(command).toContain('@@unique([id, companyId])');
        expect(command).toContain('@@index([companyId, createdAt])');
        expect(command).toMatch(/mappingItemId\s+String\?/);
        expect(command).toMatch(/mappingFacilityId\s+String\?/);
        expect(command).toMatch(/mappingItem\s+InventoryItem\?\s+@relation\("InventoryCommandMappingItem", fields: \[mappingItemId, companyId\], references: \[id, companyId\], onDelete: Restrict, onUpdate: NoAction\)/);
        expect(command).toMatch(/mappingFacility\s+Facility\?\s+@relation\("InventoryCommandMappingFacility", fields: \[mappingFacilityId, companyId\], references: \[id, companyId\], onDelete: Restrict, onUpdate: NoAction\)/);
        expect(command).toContain('@@index([companyId, mappingItemId])');
        expect(command).toContain('@@index([companyId, mappingFacilityId])');
        expect(schema).toMatch(/enum InventoryCommandKind\s*{[\s\S]*ASSIGN_FACILITY/);
    });

    it('models one command to many movements through an explicit nullable foreign key', () => {
        expect(model('InventoryCommand')).toMatch(/movements\s+StockMovement\[\]/);
        const movement = model('StockMovement');
        expect(movement).toMatch(/inventoryCommandId\s+String\?/);
        expect(movement).toMatch(/inventoryCommand\s+InventoryCommand\?\s+@relation\(fields: \[inventoryCommandId, companyId\], references: \[id, companyId\], onDelete: Restrict, onUpdate: NoAction\)/);
        expect(movement).toContain('@@index([inventoryCommandId])');
        expect(model('InventoryCommand')).not.toMatch(/movement\s+StockMovement\?/);
    });

    it('requires an explicit source on every production stock-movement writer', () => {
        const movement = model('StockMovement');
        expect(movement).toMatch(/source\s+StockMovementSource/);
        expect(schema).toMatch(/enum StockMovementSource\s*\{[\s\S]*WORK_ORDER_USE[\s\S]*WORK_ORDER_RETURN[\s\S]*PURCHASE_RECEIPT/);
        expect(inventoryService).toContain('source: StockMovementSource.');
        expect(seedInventoryLedger).toContain('source: StockMovementSource.ADJUSTMENT');
    });

    it('preserves actor history with SetNull only where a name snapshot exists', () => {
        const command = model('InventoryCommand');
        expect(command).toMatch(/actor\s+User\?\s+@relation\([^\n]*onDelete: SetNull/);
        expect(command).toMatch(/actor\s+User\?\s+@relation\([^\n]*onDelete: SetNull, onUpdate: NoAction\)/);
        expect(command).toContain('actorNameSnapshot');
        expect(command).not.toMatch(/company[^\n]*onDelete: Cascade/);
        expect(command).not.toMatch(/movements[^\n]*@relation/);
        expect(command).not.toMatch(/fields: \[actorId, companyId\]/);
    });

    it('declares Prisma-valid reverse relations for each new ownership edge', () => {
        expect(model('Company')).toMatch(/inventoryCommands\s+InventoryCommand\[\]/);
        expect(model('User')).toMatch(/inventoryCommands\s+InventoryCommand\[\]\s+@relation\("InventoryCommandActor"\)/);
        expect(model('Facility')).toMatch(/inventoryItems\s+InventoryItem\[\]/);
        expect(model('Facility')).toMatch(/stockMovements\s+StockMovement\[\]/);
    });

    it('registers every inventory tenant model in the tenant Prisma allowlist', () => {
        for (const delegate of ['inventoryItem', 'stockMovement', 'inventoryCommand']) {
            expect(tenantPrisma).toMatch(new RegExp(`["']${delegate}["']`));
        }
    });
});
