import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';

export const INVENTORY_SCOPE_SCHEMA_VERSION = 'neryth.inventory-scope-preflight.v1';

type CompanyRelation = { id: string; companyId: string };
type FacilityRelation = CompanyRelation & {
    isActive?: boolean;
    deletedAt?: string | Date | null;
};

export interface InventoryScopeFacilitySnapshot extends FacilityRelation {
    isActive: boolean;
    deletedAt: string | Date | null;
}

export interface InventoryScopeSystemSnapshot extends CompanyRelation {
    facilityId: string;
    deletedAt: string | Date | null;
    facility: FacilityRelation | null;
}

export interface InventoryScopePartSnapshot extends CompanyRelation {
    systemId: string;
    deletedAt: string | Date | null;
    system: InventoryScopeSystemSnapshot | null;
}

export interface InventoryScopeItemSnapshot extends CompanyRelation {
    facilityId: string | null;
    supplierId: string | null;
    partNumber: string | null;
    /** PostgreSQL lower(btrim(partNumber)); supplied by the production loader. */
    normalizedPartNumber: string | null;
    currentStock: number;
    deletedAt: string | Date | null;
    supplier: CompanyRelation | null;
    facility: FacilityRelation | null;
}

export interface InventoryScopeBomSnapshot extends CompanyRelation {
    partId: string;
    inventoryItemId: string;
    part: InventoryScopePartSnapshot | null;
    inventoryItem: Pick<InventoryScopeItemSnapshot, 'id' | 'companyId' | 'facilityId'> | null;
}

export interface InventoryScopeWorkOrderSnapshot extends CompanyRelation {
    facilityId: string | null;
    systemId: string | null;
    partId: string | null;
    facility: FacilityRelation | null;
    system: InventoryScopeSystemSnapshot | null;
    part: InventoryScopePartSnapshot | null;
}

export interface InventoryScopeMaintenanceSnapshot extends CompanyRelation {
    partId: string | null;
    part: InventoryScopePartSnapshot | null;
}

export interface InventoryScopeMovementSnapshot extends CompanyRelation {
    inventoryItemId: string;
    facilityId: string | null;
    workOrderId: string | null;
    maintenanceRecordId: string | null;
    previousStock: number;
    newStock: number;
    inventoryItem: Pick<InventoryScopeItemSnapshot, 'id' | 'companyId' | 'facilityId'> | null;
    facility: FacilityRelation | null;
    workOrder: InventoryScopeWorkOrderSnapshot | null;
    maintenanceRecord: InventoryScopeMaintenanceSnapshot | null;
}

export interface InventoryScopeSnapshot {
    facilities: InventoryScopeFacilitySnapshot[];
    inventoryItems: InventoryScopeItemSnapshot[];
    billsOfMaterial: InventoryScopeBomSnapshot[];
    stockMovements: InventoryScopeMovementSnapshot[];
}

export type InventoryScopeBlockingCategory =
    | 'ROOT_COMPANY_SCOPE_VIOLATION'
    | 'INVENTORY_FACILITY_REFERENCE_INVALID'
    | 'SUPPLIER_REFERENCE_INVALID'
    | 'BOM_PART_REFERENCE_INVALID'
    | 'BOM_ITEM_REFERENCE_INVALID'
    | 'BOM_FACILITY_CONFLICT'
    | 'MOVEMENT_ITEM_REFERENCE_INVALID'
    | 'MOVEMENT_FACILITY_REFERENCE_INVALID'
    | 'MOVEMENT_PARENT_INVALID'
    | 'MOVEMENT_FACILITY_CONFLICT'
    | 'MAPPED_SKU_DUPLICATE';

export interface InventoryScopeBlockingFinding {
    category: InventoryScopeBlockingCategory;
    entityId: string;
    reason: string;
}

type ReferenceReason = 'MISSING_OR_FOREIGN' | 'CROSS_TENANT';

export interface InventoryScopeReport {
    schemaVersion: typeof INVENTORY_SCOPE_SCHEMA_VERSION;
    companyId: string;
    facilities: {
        totalCount: string;
        activeCount: string;
        deletedCount: string;
    };
    inventory: {
        rowCount: string;
        mappedItemCount: string;
        currentStockTotal: string;
    };
    movements: {
        rowCount: string;
        signedQuantityTotal: string;
    };
    candidates: Array<{
        itemId: string;
        facilityId: string;
        algorithm: 'single-active-facility' | 'unanimous-active-bom-parents';
        evidence:
            | { activeFacilityCount: string; activeFacilityId: string }
            | { partIds: string[]; facilityIds: string[] };
    }>;
    quarantine: {
        zeroEvidence: { count: string; itemIds: string[] };
        multiOrConflictingEvidence: { count: string; itemIds: string[] };
        prospectiveDuplicateNormalizedSku: { count: string; itemIds: string[] };
    };
    duplicateNormalizedSkus: Array<{
        facilityId: string;
        normalizedPartNumber: string;
        itemIds: string[];
    }>;
    relations: {
        rootCompanyScopeViolations: Array<{
            entityId: string;
            entityType: 'Facility' | 'InventoryItem' | 'BillOfMaterial' | 'StockMovement';
        }>;
        inventoryFacilityReferences: Array<{ itemId: string; facilityId: string; reason: ReferenceReason }>;
        supplierReferences: Array<{ itemId: string; supplierId: string; reason: ReferenceReason }>;
        bomPartReferences: Array<{ bomId: string; partId: string; reason: string }>;
        bomItemReferences: Array<{ bomId: string; itemId: string; reason: ReferenceReason }>;
        bomFacilityConflicts: Array<{
            bomId: string;
            itemFacilityId: string;
            partFacilityId: string;
        }>;
        movementItemReferences: Array<{ movementId: string; itemId: string; reason: ReferenceReason }>;
        movementFacilityReferences: Array<{ movementId: string; facilityId: string; reason: ReferenceReason }>;
        movementParentConflicts: Array<{ movementId: string; reason: string }>;
        movementFacilityConflicts: Array<{
            movementId: string;
            reason: 'ITEM_FACILITY_MISMATCH' | 'PARENT_FACILITY_MISMATCH';
        }>;
        nullMovementSnapshots: Array<{
            movementId: string;
            itemFacilityId: string | null;
            parentFacilityId: string | null;
            reason: 'MAPPABLE' | 'NO_FACILITY_EVIDENCE' | 'ITEM_PARENT_CONFLICT' | 'PARENT_INVALID';
        }>;
    };
    blockingFindings: InventoryScopeBlockingFinding[];
    fingerprint: string;
}

type CanonicalValue = null | boolean | number | string | CanonicalValue[] | { [key: string]: CanonicalValue };

function codeUnitCompare(left: string, right: string): number {
    return left < right ? -1 : left > right ? 1 : 0;
}

function canonicalize(value: unknown): CanonicalValue {
    if (value === null || typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string') {
        return value;
    }
    if (typeof value === 'bigint') return value.toString();
    if (Array.isArray(value)) {
        return value
            .map((entry) => canonicalize(entry))
            .sort((left, right) => codeUnitCompare(JSON.stringify(left), JSON.stringify(right)));
    }
    if (typeof value === 'object') {
        const object = value as Record<string, unknown>;
        const result: Record<string, CanonicalValue> = {};
        for (const key of Object.keys(object).sort()) {
            if (object[key] !== undefined) result[key] = canonicalize(object[key]);
        }
        return result;
    }
    throw new TypeError(`Unsupported canonical JSON value: ${typeof value}`);
}

export function canonicalJson(value: unknown): string {
    return JSON.stringify(canonicalize(value));
}

export function canonicalPrettyJson(value: unknown): string {
    return JSON.stringify(canonicalize(value), null, 2);
}

export type InventoryScopeCliOptions =
    | { help: true }
    | { help: false; companyId: string };

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const INVENTORY_SCOPE_HELP = `Usage:
  npx ts-node scripts/auditInventoryScope.ts --company-id <uuid>

Environment:
  AUDIT_COMPANY_ID may supply the tenant UUID when --company-id is absent.

The command is read-only and emits one deterministic JSON report.`;

export function parseInventoryScopeCliArgs(
    args: readonly string[],
    environmentCompanyId: string | undefined,
): InventoryScopeCliOptions {
    let cliCompanyId: string | undefined;
    let help = false;
    for (let index = 0; index < args.length; index += 1) {
        const argument = args[index];
        if (argument.toLowerCase().startsWith('--apply')) {
            throw new Error('Apply mode is forbidden; this audit is read-only.');
        }
        if (argument === '--help') {
            help = true;
            continue;
        }
        if (argument === '--company-id') {
            if (cliCompanyId !== undefined) throw new Error('--company-id may be provided only once.');
            const value = args[index + 1];
            if (!value || value.startsWith('--')) throw new Error('--company-id requires a value.');
            cliCompanyId = value;
            index += 1;
            continue;
        }
        if (argument.startsWith('--company-id=')) {
            if (cliCompanyId !== undefined) throw new Error('--company-id may be provided only once.');
            cliCompanyId = argument.slice('--company-id='.length);
            if (!cliCompanyId) throw new Error('--company-id requires a value.');
            continue;
        }
        throw new Error(`Unknown option: ${argument}`);
    }
    if (help) {
        if (args.length !== 1) throw new Error('--help cannot be combined with other options.');
        return { help: true };
    }
    const envCompanyId = environmentCompanyId?.trim() || undefined;
    if (cliCompanyId !== undefined && envCompanyId !== undefined) {
        throw new Error('Tenant UUID cannot be supplied by both --company-id and AUDIT_COMPANY_ID.');
    }
    const companyId = (cliCompanyId ?? envCompanyId)?.trim();
    if (!companyId) throw new Error('Exactly one tenant is required via --company-id or AUDIT_COMPANY_ID.');
    if (!UUID_PATTERN.test(companyId)) throw new Error('Tenant id must be a valid UUID.');
    return { help: false, companyId };
}

export function inventoryScopeExitCode(report: InventoryScopeReport): 0 | 2 {
    return report.blockingFindings.length === 0 ? 0 : 2;
}

export function sumDecimalIntegers(values: Iterable<string | number | bigint>): string {
    let total = 0n;
    for (const value of values) total += BigInt(value);
    return total.toString();
}

function sortedUnique(values: Iterable<string>): string[] {
    return [...new Set(values)].sort(codeUnitCompare);
}

function sortByCanonical<T>(values: T[]): T[] {
    return [...values].sort((left, right) => codeUnitCompare(canonicalJson(left), canonicalJson(right)));
}

function countString(values: readonly unknown[]): string {
    return BigInt(values.length).toString();
}

function isDeleted(value: { deletedAt?: string | Date | null }): boolean {
    return value.deletedAt !== null && value.deletedAt !== undefined;
}

function normalizedSku(item: InventoryScopeItemSnapshot): string | null {
    // Production never guesses database collation in JavaScript: the loader
    // supplies PostgreSQL lower(btrim(...)) verbatim. Pure tests inject this
    // field as part of their snapshot contract.
    return item.normalizedPartNumber && item.normalizedPartNumber.length > 0
        ? item.normalizedPartNumber
        : null;
}

interface FacilityResolution {
    valid: boolean;
    facilityId: string | null;
    reason: string | null;
}

function invalidResolution(reason: string): FacilityResolution {
    return { valid: false, facilityId: null, reason };
}

function resolveFacilityRelation(
    id: string,
    relation: FacilityRelation | null,
    companyId: string,
    missingReason: string,
    foreignReason: string,
): FacilityResolution {
    if (!relation || relation.id !== id) return invalidResolution(missingReason);
    if (relation.companyId !== companyId) return invalidResolution(foreignReason);
    return { valid: true, facilityId: id, reason: null };
}

function resolveSystemFacility(
    systemId: string,
    systemValue: InventoryScopeSystemSnapshot | null,
    companyId: string,
    prefix: string,
): FacilityResolution {
    if (!systemValue || systemValue.id !== systemId) return invalidResolution(`${prefix}_SYSTEM_MISSING`);
    if (systemValue.companyId !== companyId) return invalidResolution(`${prefix}_SYSTEM_FOREIGN`);
    return resolveFacilityRelation(
        systemValue.facilityId,
        systemValue.facility,
        companyId,
        `${prefix}_SYSTEM_FACILITY_MISSING`,
        `${prefix}_SYSTEM_FACILITY_FOREIGN`,
    );
}

function resolvePartFacility(
    partId: string,
    partValue: InventoryScopePartSnapshot | null,
    companyId: string,
    prefix: string,
): FacilityResolution {
    if (!partValue || partValue.id !== partId) return invalidResolution(`${prefix}_PART_MISSING`);
    if (partValue.companyId !== companyId) return invalidResolution(`${prefix}_PART_FOREIGN`);
    return resolveSystemFacility(partValue.systemId, partValue.system, companyId, prefix);
}

function resolveWorkOrderFacility(
    workOrderId: string,
    workOrder: InventoryScopeWorkOrderSnapshot | null,
    companyId: string,
): FacilityResolution {
    if (!workOrder || workOrder.id !== workOrderId) return invalidResolution('WORK_ORDER_MISSING');
    if (workOrder.companyId !== companyId) return invalidResolution('WORK_ORDER_FOREIGN');

    const evidence: string[] = [];
    if (workOrder.facilityId !== null) {
        const direct = resolveFacilityRelation(
            workOrder.facilityId,
            workOrder.facility,
            companyId,
            'WORK_ORDER_DIRECT_FACILITY_MISSING',
            'WORK_ORDER_DIRECT_FACILITY_FOREIGN',
        );
        if (!direct.valid) return direct;
        evidence.push(direct.facilityId!);
    }
    if (workOrder.systemId !== null) {
        const fromSystem = resolveSystemFacility(
            workOrder.systemId,
            workOrder.system,
            companyId,
            'WORK_ORDER',
        );
        if (!fromSystem.valid) return fromSystem;
        evidence.push(fromSystem.facilityId!);
    }
    if (workOrder.partId !== null) {
        const fromPart = resolvePartFacility(workOrder.partId, workOrder.part, companyId, 'WORK_ORDER');
        if (!fromPart.valid) return fromPart;
        evidence.push(fromPart.facilityId!);
    }
    const facilities = sortedUnique(evidence);
    if (facilities.length > 1) return invalidResolution('PARENT_EVIDENCE_CONFLICT');
    return { valid: true, facilityId: facilities[0] ?? null, reason: null };
}

function resolveMaintenanceFacility(
    maintenanceId: string,
    maintenance: InventoryScopeMaintenanceSnapshot | null,
    companyId: string,
): FacilityResolution {
    if (!maintenance || maintenance.id !== maintenanceId) return invalidResolution('MAINTENANCE_MISSING');
    if (maintenance.companyId !== companyId) return invalidResolution('MAINTENANCE_FOREIGN');
    if (maintenance.partId === null) return invalidResolution('MAINTENANCE_PART_MISSING');
    return resolvePartFacility(maintenance.partId, maintenance.part, companyId, 'MAINTENANCE');
}

function resolveMovementParentFacility(
    movement: InventoryScopeMovementSnapshot,
    companyId: string,
): FacilityResolution {
    const evidence: string[] = [];
    if (movement.workOrderId !== null) {
        const workOrder = resolveWorkOrderFacility(movement.workOrderId, movement.workOrder, companyId);
        if (!workOrder.valid) return workOrder;
        if (workOrder.facilityId !== null) evidence.push(workOrder.facilityId);
    }
    if (movement.maintenanceRecordId !== null) {
        const maintenance = resolveMaintenanceFacility(
            movement.maintenanceRecordId,
            movement.maintenanceRecord,
            companyId,
        );
        if (!maintenance.valid) return maintenance;
        if (maintenance.facilityId !== null) evidence.push(maintenance.facilityId);
    }
    const facilities = sortedUnique(evidence);
    if (facilities.length > 1) return invalidResolution('PARENT_EVIDENCE_CONFLICT');
    return { valid: true, facilityId: facilities[0] ?? null, reason: null };
}

function relationReason(relation: CompanyRelation | null, companyId: string): ReferenceReason {
    return relation && relation.companyId !== companyId ? 'CROSS_TENANT' : 'MISSING_OR_FOREIGN';
}

interface PreliminaryCandidate {
    itemId: string;
    facilityId: string;
    algorithm: 'single-active-facility' | 'unanimous-active-bom-parents';
    evidence: InventoryScopeReport['candidates'][number]['evidence'];
}

export function buildInventoryScopeReport(
    companyId: string,
    input: InventoryScopeSnapshot,
): InventoryScopeReport {
    const rootCompanyScopeViolations: InventoryScopeReport['relations']['rootCompanyScopeViolations'] = [];
    const blockingFindings: InventoryScopeBlockingFinding[] = [];
    for (const [entityType, rows] of [
        ['Facility', input.facilities],
        ['InventoryItem', input.inventoryItems],
        ['BillOfMaterial', input.billsOfMaterial],
        ['StockMovement', input.stockMovements],
    ] as const) {
        for (const row of rows) {
            if (row.companyId === companyId) continue;
            rootCompanyScopeViolations.push({ entityId: row.id, entityType });
            blockingFindings.push({
                category: 'ROOT_COMPANY_SCOPE_VIOLATION',
                entityId: row.id,
                reason: entityType,
            });
        }
    }
    const facilities = input.facilities.filter((row) => row.companyId === companyId);
    const items = input.inventoryItems.filter((row) => row.companyId === companyId);
    const boms = input.billsOfMaterial.filter((row) => row.companyId === companyId);
    const movements = input.stockMovements.filter((row) => row.companyId === companyId);
    const activeFacilities = facilities.filter((row) => row.isActive && !isDeleted(row));
    const activeFacilityIds = sortedUnique(activeFacilities.map((row) => row.id));
    const activeItems = items.filter((row) => !isDeleted(row));
    const activeItemById = new Map(activeItems.map((row) => [row.id, row]));

    const inventoryFacilityReferences: InventoryScopeReport['relations']['inventoryFacilityReferences'] = [];
    const supplierReferences: InventoryScopeReport['relations']['supplierReferences'] = [];
    const bomPartReferences: InventoryScopeReport['relations']['bomPartReferences'] = [];
    const bomItemReferences: InventoryScopeReport['relations']['bomItemReferences'] = [];
    const bomFacilityConflicts: InventoryScopeReport['relations']['bomFacilityConflicts'] = [];
    const movementItemReferences: InventoryScopeReport['relations']['movementItemReferences'] = [];
    const movementFacilityReferences: InventoryScopeReport['relations']['movementFacilityReferences'] = [];
    const movementParentConflicts: InventoryScopeReport['relations']['movementParentConflicts'] = [];
    const movementFacilityConflicts: InventoryScopeReport['relations']['movementFacilityConflicts'] = [];
    const nullMovementSnapshots: InventoryScopeReport['relations']['nullMovementSnapshots'] = [];

    for (const inventoryItem of items) {
        if (inventoryItem.facilityId !== null
            && (!inventoryItem.facility
                || inventoryItem.facility.id !== inventoryItem.facilityId
                || inventoryItem.facility.companyId !== companyId)) {
            const reason = relationReason(inventoryItem.facility, companyId);
            inventoryFacilityReferences.push({
                itemId: inventoryItem.id,
                facilityId: inventoryItem.facilityId,
                reason,
            });
            blockingFindings.push({
                category: 'INVENTORY_FACILITY_REFERENCE_INVALID',
                entityId: inventoryItem.id,
                reason,
            });
        }
        if (inventoryItem.supplierId !== null
            && (!inventoryItem.supplier
                || inventoryItem.supplier.id !== inventoryItem.supplierId
                || inventoryItem.supplier.companyId !== companyId)) {
            const reason = relationReason(inventoryItem.supplier, companyId);
            supplierReferences.push({
                itemId: inventoryItem.id,
                supplierId: inventoryItem.supplierId,
                reason,
            });
            blockingFindings.push({
                category: 'SUPPLIER_REFERENCE_INVALID',
                entityId: inventoryItem.id,
                reason,
            });
        }
    }

    const bomEvidenceByItem = new Map<string, Array<{ partId: string; facilityId: string }>>();
    for (const bill of boms) {
        let partFacility: FacilityResolution;
        if (!bill.part || bill.part.id !== bill.partId || bill.part.companyId !== companyId) {
            const reason = relationReason(bill.part, companyId);
            bomPartReferences.push({ bomId: bill.id, partId: bill.partId, reason });
            blockingFindings.push({
                category: 'BOM_PART_REFERENCE_INVALID',
                entityId: bill.id,
                reason,
            });
            partFacility = invalidResolution(reason);
        } else {
            partFacility = resolvePartFacility(bill.partId, bill.part, companyId, 'BOM');
            if (!partFacility.valid) {
                bomPartReferences.push({
                    bomId: bill.id,
                    partId: bill.partId,
                    reason: partFacility.reason!,
                });
                blockingFindings.push({
                    category: 'BOM_PART_REFERENCE_INVALID',
                    entityId: bill.id,
                    reason: partFacility.reason!,
                });
            }
        }

        if (!bill.inventoryItem
            || bill.inventoryItem.id !== bill.inventoryItemId
            || bill.inventoryItem.companyId !== companyId) {
            const reason = relationReason(bill.inventoryItem, companyId);
            bomItemReferences.push({ bomId: bill.id, itemId: bill.inventoryItemId, reason });
            blockingFindings.push({
                category: 'BOM_ITEM_REFERENCE_INVALID',
                entityId: bill.id,
                reason,
            });
        }

        if (partFacility.valid && bill.inventoryItem?.facilityId !== null
            && bill.inventoryItem?.facilityId !== undefined
            && bill.inventoryItem.facilityId !== partFacility.facilityId) {
            bomFacilityConflicts.push({
                bomId: bill.id,
                itemFacilityId: bill.inventoryItem.facilityId,
                partFacilityId: partFacility.facilityId!,
            });
            blockingFindings.push({
                category: 'BOM_FACILITY_CONFLICT',
                entityId: bill.id,
                reason: 'PART_ITEM_FACILITY_MISMATCH',
            });
        }

        // Match the 122000 CTE exactly: candidate BOM evidence only accepts
        // non-deleted part/system rows whose facility is active and non-deleted.
        if (bill.inventoryItemId && bill.part
            && bill.part.id === bill.partId
            && bill.part.companyId === companyId
            && !isDeleted(bill.part)
            && bill.part.system
            && bill.part.system.id === bill.part.systemId
            && bill.part.system.companyId === companyId
            && !isDeleted(bill.part.system)
            && bill.part.system.facility
            && bill.part.system.facility.id === bill.part.system.facilityId
            && bill.part.system.facility.companyId === companyId
            && bill.part.system.facility.isActive === true
            && !isDeleted(bill.part.system.facility)) {
            const current = bomEvidenceByItem.get(bill.inventoryItemId) ?? [];
            current.push({ partId: bill.part.id, facilityId: bill.part.system.facility.id });
            bomEvidenceByItem.set(bill.inventoryItemId, current);
        }
    }

    const preliminaryCandidates: PreliminaryCandidate[] = [];
    const zeroEvidenceIds: string[] = [];
    const conflictingEvidenceIds: string[] = [];
    for (const inventoryItem of activeItems.filter((row) => row.facilityId === null)) {
        const evidence = bomEvidenceByItem.get(inventoryItem.id) ?? [];
        const facilityIds = sortedUnique(evidence.map((row) => row.facilityId));
        if (activeFacilityIds.length === 1) {
            preliminaryCandidates.push({
                itemId: inventoryItem.id,
                facilityId: activeFacilityIds[0],
                algorithm: 'single-active-facility',
                evidence: {
                    activeFacilityCount: '1',
                    activeFacilityId: activeFacilityIds[0],
                },
            });
        } else if (facilityIds.length === 1) {
            preliminaryCandidates.push({
                itemId: inventoryItem.id,
                facilityId: facilityIds[0],
                algorithm: 'unanimous-active-bom-parents',
                evidence: {
                    partIds: sortedUnique(evidence.map((row) => row.partId)),
                    facilityIds,
                },
            });
        } else if (facilityIds.length === 0) {
            zeroEvidenceIds.push(inventoryItem.id);
        } else {
            conflictingEvidenceIds.push(inventoryItem.id);
        }
    }

    const projections = [
        ...activeItems
            .filter((row) => row.facilityId !== null && normalizedSku(row) !== null)
            .map((row) => ({ itemId: row.id, facilityId: row.facilityId!, sku: normalizedSku(row)!, mapped: true })),
        ...preliminaryCandidates
            .map((candidate) => {
                const inventoryItem = activeItemById.get(candidate.itemId)!;
                const sku = normalizedSku(inventoryItem);
                return sku === null ? null : {
                    itemId: candidate.itemId,
                    facilityId: candidate.facilityId,
                    sku,
                    mapped: false,
                };
            })
            .filter((row): row is NonNullable<typeof row> => row !== null),
    ];
    const projectionGroups = new Map<string, typeof projections>();
    for (const projection of projections) {
        const key = `${projection.facilityId}\u0000${projection.sku}`;
        const group = projectionGroups.get(key) ?? [];
        group.push(projection);
        projectionGroups.set(key, group);
    }
    const duplicateNormalizedSkus: InventoryScopeReport['duplicateNormalizedSkus'] = [];
    const duplicateCandidateIds = new Set<string>();
    for (const group of projectionGroups.values()) {
        if (group.length < 2) continue;
        duplicateNormalizedSkus.push({
            facilityId: group[0].facilityId,
            normalizedPartNumber: group[0].sku,
            itemIds: sortedUnique(group.map((row) => row.itemId)),
        });
        for (const row of group) if (!row.mapped) duplicateCandidateIds.add(row.itemId);
        const mappedIds = group.filter((row) => row.mapped).map((row) => row.itemId);
        if (mappedIds.length > 1) {
            for (const itemId of mappedIds) {
                blockingFindings.push({
                    category: 'MAPPED_SKU_DUPLICATE',
                    entityId: itemId,
                    reason: 'NORMALIZED_ACTIVE_SKU_CONFLICT',
                });
            }
        }
    }
    const candidates = preliminaryCandidates.filter((row) => !duplicateCandidateIds.has(row.itemId));

    for (const movement of movements) {
        const itemValid = Boolean(
            movement.inventoryItem
            && movement.inventoryItem.id === movement.inventoryItemId
            && movement.inventoryItem.companyId === companyId,
        );
        if (!itemValid) {
            const reason = relationReason(movement.inventoryItem, companyId);
            movementItemReferences.push({
                movementId: movement.id,
                itemId: movement.inventoryItemId,
                reason,
            });
            blockingFindings.push({
                category: 'MOVEMENT_ITEM_REFERENCE_INVALID',
                entityId: movement.id,
                reason,
            });
        }
        if (movement.facilityId !== null
            && (!movement.facility
                || movement.facility.id !== movement.facilityId
                || movement.facility.companyId !== companyId)) {
            const reason = relationReason(movement.facility, companyId);
            movementFacilityReferences.push({
                movementId: movement.id,
                facilityId: movement.facilityId,
                reason,
            });
            blockingFindings.push({
                category: 'MOVEMENT_FACILITY_REFERENCE_INVALID',
                entityId: movement.id,
                reason,
            });
        }

        const parent = resolveMovementParentFacility(movement, companyId);
        if (!parent.valid) {
            movementParentConflicts.push({ movementId: movement.id, reason: parent.reason! });
            blockingFindings.push({
                category: 'MOVEMENT_PARENT_INVALID',
                entityId: movement.id,
                reason: parent.reason!,
            });
        }

        const itemFacilityId = itemValid ? movement.inventoryItem!.facilityId : null;
        if (movement.facilityId === null) {
            let reason: InventoryScopeReport['relations']['nullMovementSnapshots'][number]['reason'];
            if (!parent.valid) reason = 'PARENT_INVALID';
            else if (itemFacilityId !== null && parent.facilityId !== null && itemFacilityId !== parent.facilityId) {
                reason = 'ITEM_PARENT_CONFLICT';
            } else if (itemFacilityId !== null || parent.facilityId !== null) reason = 'MAPPABLE';
            else reason = 'NO_FACILITY_EVIDENCE';
            nullMovementSnapshots.push({
                movementId: movement.id,
                itemFacilityId,
                parentFacilityId: parent.facilityId,
                reason,
            });
        } else {
            if (itemFacilityId !== null && movement.facilityId !== itemFacilityId) {
                movementFacilityConflicts.push({
                    movementId: movement.id,
                    reason: 'ITEM_FACILITY_MISMATCH',
                });
                blockingFindings.push({
                    category: 'MOVEMENT_FACILITY_CONFLICT',
                    entityId: movement.id,
                    reason: 'ITEM_FACILITY_MISMATCH',
                });
            }
            if (parent.valid && parent.facilityId !== null && movement.facilityId !== parent.facilityId) {
                movementFacilityConflicts.push({
                    movementId: movement.id,
                    reason: 'PARENT_FACILITY_MISMATCH',
                });
                blockingFindings.push({
                    category: 'MOVEMENT_FACILITY_CONFLICT',
                    entityId: movement.id,
                    reason: 'PARENT_FACILITY_MISMATCH',
                });
            }
        }
    }

    const reportWithoutFingerprint = {
        schemaVersion: INVENTORY_SCOPE_SCHEMA_VERSION,
        companyId,
        facilities: {
            totalCount: countString(facilities),
            activeCount: countString(activeFacilities),
            deletedCount: countString(facilities.filter(isDeleted)),
        },
        inventory: {
            rowCount: countString(items),
            mappedItemCount: countString(activeItems.filter((row) => row.facilityId !== null)),
            currentStockTotal: sumDecimalIntegers(items.map((row) => row.currentStock)),
        },
        movements: {
            rowCount: countString(movements),
            signedQuantityTotal: sumDecimalIntegers(
                movements.map((row) => BigInt(row.newStock) - BigInt(row.previousStock)),
            ),
        },
        candidates: sortByCanonical(candidates),
        quarantine: {
            zeroEvidence: {
                count: BigInt(zeroEvidenceIds.length).toString(),
                itemIds: sortedUnique(zeroEvidenceIds),
            },
            multiOrConflictingEvidence: {
                count: BigInt(conflictingEvidenceIds.length).toString(),
                itemIds: sortedUnique(conflictingEvidenceIds),
            },
            prospectiveDuplicateNormalizedSku: {
                count: BigInt(duplicateCandidateIds.size).toString(),
                itemIds: sortedUnique(duplicateCandidateIds),
            },
        },
        duplicateNormalizedSkus: sortByCanonical(duplicateNormalizedSkus),
        relations: {
            rootCompanyScopeViolations: sortByCanonical(rootCompanyScopeViolations),
            inventoryFacilityReferences: sortByCanonical(inventoryFacilityReferences),
            supplierReferences: sortByCanonical(supplierReferences),
            bomPartReferences: sortByCanonical(bomPartReferences),
            bomItemReferences: sortByCanonical(bomItemReferences),
            bomFacilityConflicts: sortByCanonical(bomFacilityConflicts),
            movementItemReferences: sortByCanonical(movementItemReferences),
            movementFacilityReferences: sortByCanonical(movementFacilityReferences),
            movementParentConflicts: sortByCanonical(movementParentConflicts),
            movementFacilityConflicts: sortByCanonical(movementFacilityConflicts),
            nullMovementSnapshots: sortByCanonical(nullMovementSnapshots),
        },
        blockingFindings: sortByCanonical(blockingFindings),
    } satisfies Omit<InventoryScopeReport, 'fingerprint'>;
    const fingerprint = createHash('sha256').update(canonicalJson(reportWithoutFingerprint)).digest('hex');
    return { ...reportWithoutFingerprint, fingerprint };
}

interface ReadDelegate {
    findMany(args: Record<string, unknown>): Promise<unknown[]>;
}

export interface InventoryScopeReadClient {
    facility: ReadDelegate;
    inventoryItem: ReadDelegate;
    billOfMaterial: ReadDelegate;
    stockMovement: ReadDelegate;
    $queryRaw<T = unknown>(query: unknown): Promise<T>;
}

export async function loadInventoryScopeSnapshot(
    db: InventoryScopeReadClient,
    companyId: string,
): Promise<InventoryScopeSnapshot> {
    const [rawFacilities, rawInventoryItems, itemProjections, rawBillsOfMaterial, rawStockMovements, movementProjections] = await Promise.all([
        db.facility.findMany({
            where: { companyId, _includeDeleted: true },
            select: { id: true, companyId: true, isActive: true, deletedAt: true },
        }),
        db.inventoryItem.findMany({
            where: { companyId, _includeDeleted: true },
            select: {
                id: true,
                companyId: true,
                supplierId: true,
                partNumber: true,
                currentStock: true,
                deletedAt: true,
                supplier: { select: { id: true, companyId: true } },
            },
        }),
        db.$queryRaw<Array<{
            id: string;
            facilityId: string | null;
            normalizedPartNumber: string | null;
        }>>(Prisma.sql`
            SELECT
                item."id",
                to_jsonb(item) ->> 'facilityId' AS "facilityId",
                lower(btrim(item."partNumber")) AS "normalizedPartNumber"
            FROM "inventory_items" item
            WHERE item."companyId" = ${companyId}
        `),
        db.billOfMaterial.findMany({
            where: { companyId },
            select: {
                id: true,
                companyId: true,
                partId: true,
                inventoryItemId: true,
                inventoryItem: { select: { id: true, companyId: true } },
                part: {
                    select: {
                        id: true,
                        companyId: true,
                        systemId: true,
                        deletedAt: true,
                        system: {
                            select: {
                                id: true,
                                companyId: true,
                                facilityId: true,
                                deletedAt: true,
                                facility: {
                                    select: {
                                        id: true,
                                        companyId: true,
                                        isActive: true,
                                        deletedAt: true,
                                    },
                                },
                            },
                        },
                    },
                },
            },
        }),
        db.stockMovement.findMany({
            where: { companyId },
            select: {
                id: true,
                companyId: true,
                inventoryItemId: true,
                workOrderId: true,
                maintenanceRecordId: true,
                previousStock: true,
                newStock: true,
                inventoryItem: { select: { id: true, companyId: true } },
                workOrder: {
                    select: {
                        id: true,
                        companyId: true,
                        facilityId: true,
                        systemId: true,
                        partId: true,
                        facility: { select: { id: true, companyId: true } },
                        system: {
                            select: {
                                id: true,
                                companyId: true,
                                facilityId: true,
                                deletedAt: true,
                                facility: { select: { id: true, companyId: true } },
                            },
                        },
                        part: {
                            select: {
                                id: true,
                                companyId: true,
                                systemId: true,
                                deletedAt: true,
                                system: {
                                    select: {
                                        id: true,
                                        companyId: true,
                                        facilityId: true,
                                        deletedAt: true,
                                        facility: { select: { id: true, companyId: true } },
                                    },
                                },
                            },
                        },
                    },
                },
                maintenanceRecord: {
                    select: {
                        id: true,
                        companyId: true,
                        partId: true,
                        part: {
                            select: {
                                id: true,
                                companyId: true,
                                systemId: true,
                                deletedAt: true,
                                system: {
                                    select: {
                                        id: true,
                                        companyId: true,
                                        facilityId: true,
                                        deletedAt: true,
                                        facility: { select: { id: true, companyId: true } },
                                    },
                                },
                            },
                        },
                    },
                },
            },
        }),
        db.$queryRaw<Array<{ id: string; facilityId: string | null }>>(Prisma.sql`
            SELECT
                movement."id",
                to_jsonb(movement) ->> 'facilityId' AS "facilityId"
            FROM "stock_movements" movement
            WHERE movement."companyId" = ${companyId}
        `),
    ]);
    const facilities = rawFacilities as InventoryScopeFacilitySnapshot[];
    const facilityById = new Map(
        facilities.filter((row) => row.companyId === companyId).map((row) => [row.id, row]),
    );
    const itemProjectionById = new Map(itemProjections.map((row) => [row.id, row]));
    const inventoryItems = (rawInventoryItems as Array<Omit<
        InventoryScopeItemSnapshot,
        'facilityId' | 'facility' | 'normalizedPartNumber'
    >>).map((row) => {
        const projection = itemProjectionById.get(row.id);
        if (!projection) throw new Error(`Inventory scope projection missing for item ${row.id}.`);
        if (row.partNumber !== null && projection.normalizedPartNumber === null) {
            throw new Error(`PostgreSQL normalization missing for item ${row.id}.`);
        }
        return {
            ...row,
            facilityId: projection.facilityId,
            facility: projection.facilityId === null
                ? null
                : facilityById.get(projection.facilityId) ?? null,
            normalizedPartNumber: projection.normalizedPartNumber,
        };
    });
    const itemById = new Map(
        inventoryItems.filter((row) => row.companyId === companyId).map((row) => [row.id, row]),
    );
    const billsOfMaterial = (rawBillsOfMaterial as Array<Omit<InventoryScopeBomSnapshot, 'inventoryItem'> & {
        inventoryItem: CompanyRelation | null;
    }>).map((row) => ({
        ...row,
        inventoryItem: row.inventoryItem && row.inventoryItem.companyId === companyId
            ? (() => {
                const inventoryItem = itemById.get(row.inventoryItem!.id);
                return inventoryItem
                    ? { id: inventoryItem.id, companyId: inventoryItem.companyId, facilityId: inventoryItem.facilityId }
                    : null;
            })()
            : row.inventoryItem === null
                ? null
                : { id: row.inventoryItem.id, companyId: row.inventoryItem.companyId, facilityId: null },
    }));
    const movementProjectionById = new Map(movementProjections.map((row) => [row.id, row.facilityId]));
    const stockMovements = (rawStockMovements as Array<Omit<
        InventoryScopeMovementSnapshot,
        'facilityId' | 'facility' | 'inventoryItem'
    > & { inventoryItem: CompanyRelation | null }>).map((row) => {
        if (!movementProjectionById.has(row.id)) {
            throw new Error(`Inventory scope projection missing for movement ${row.id}.`);
        }
        const facilityId = movementProjectionById.get(row.id) ?? null;
        const inventoryItem: Pick<InventoryScopeItemSnapshot, 'id' | 'companyId' | 'facilityId'> | null =
            row.inventoryItem && row.inventoryItem.companyId === companyId
                ? itemById.get(row.inventoryItem.id) ?? null
                : row.inventoryItem
                    ? { ...row.inventoryItem, facilityId: null }
                    : null;
        return {
            ...row,
            facilityId,
            facility: facilityId === null ? null : facilityById.get(facilityId) ?? null,
            inventoryItem: inventoryItem
                ? { id: inventoryItem.id, companyId: inventoryItem.companyId, facilityId: inventoryItem.facilityId }
                : null,
        };
    });
    return {
        facilities,
        inventoryItems,
        billsOfMaterial,
        stockMovements,
    };
}

export interface InventoryScopeCliDependencies {
    createTenantClient(companyId: string): InventoryScopeReadClient;
    disconnect(): Promise<void>;
    stdout(value: string): void;
    stderr(value: string): void;
}

export async function executeInventoryScopeCli(
    args: readonly string[],
    environmentCompanyId: string | undefined,
    dependencies: InventoryScopeCliDependencies,
): Promise<0 | 1 | 2> {
    let clientCreated = false;
    let exitCode: 0 | 1 | 2;
    try {
        const options = parseInventoryScopeCliArgs(args, environmentCompanyId);
        if (options.help) {
            dependencies.stdout(INVENTORY_SCOPE_HELP);
            return 0;
        }
        const db = dependencies.createTenantClient(options.companyId);
        clientCreated = true;
        const snapshot = await loadInventoryScopeSnapshot(db, options.companyId);
        const report = buildInventoryScopeReport(options.companyId, snapshot);
        dependencies.stdout(canonicalPrettyJson(report));
        exitCode = inventoryScopeExitCode(report);
    } catch (error) {
        dependencies.stderr(error instanceof Error ? error.message : 'Inventory scope audit failed.');
        exitCode = 1;
    }
    if (clientCreated) {
        try {
            await dependencies.disconnect();
        } catch (error) {
            dependencies.stderr(error instanceof Error ? error.message : 'Inventory audit disconnect failed.');
            exitCode = 1;
        }
    }
    return exitCode;
}
