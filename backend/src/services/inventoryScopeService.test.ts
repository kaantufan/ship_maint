import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
    buildInventoryScopeReport,
    canonicalJson,
    loadInventoryScopeSnapshot,
    sumDecimalIntegers,
    inventoryScopeExitCode,
    parseInventoryScopeCliArgs,
    executeInventoryScopeCli,
    type InventoryScopeSnapshot,
} from './inventoryScopeService';

const COMPANY_ID = '00000000-0000-4000-8000-000000000001';
const OTHER_COMPANY_ID = '00000000-0000-4000-8000-000000000002';

function snapshot(overrides: Partial<InventoryScopeSnapshot> = {}): InventoryScopeSnapshot {
    return {
        facilities: [],
        inventoryItems: [],
        billsOfMaterial: [],
        stockMovements: [],
        ...overrides,
    };
}

function facility(id: string, active = true, deletedAt: string | null = null) {
    return { id, companyId: COMPANY_ID, isActive: active, deletedAt };
}

function system(id: string, facilityId: string, companyId = COMPANY_ID) {
    return {
        id,
        companyId,
        facilityId,
        deletedAt: null,
        facility: { id: facilityId, companyId, isActive: true, deletedAt: null },
    };
}

function part(id: string, systemId: string, facilityId: string, companyId = COMPANY_ID) {
    return {
        id,
        companyId,
        systemId,
        deletedAt: null,
        system: system(systemId, facilityId, companyId),
    };
}

function item(
    id: string,
    options: Partial<InventoryScopeSnapshot['inventoryItems'][number]> = {},
): InventoryScopeSnapshot['inventoryItems'][number] {
    const partNumber = options.partNumber ?? null;
    return {
        id,
        companyId: COMPANY_ID,
        facilityId: null,
        supplierId: null,
        partNumber,
        normalizedPartNumber: partNumber?.trim().toLowerCase() || null,
        currentStock: 0,
        deletedAt: null,
        supplier: null,
        facility: null,
        ...options,
    };
}

function bom(
    id: string,
    inventoryItemId: string,
    partId: string,
    resolvedPart: InventoryScopeSnapshot['billsOfMaterial'][number]['part'],
    resolvedItem: InventoryScopeSnapshot['billsOfMaterial'][number]['inventoryItem'],
): InventoryScopeSnapshot['billsOfMaterial'][number] {
    return {
        id,
        companyId: COMPANY_ID,
        inventoryItemId,
        partId,
        part: resolvedPart,
        inventoryItem: resolvedItem,
    };
}

describe('inventory scope deterministic report', () => {
    it('produces byte-identical canonical output and fingerprint for shuffled input', () => {
        const a = facility('facility-a');
        const b = facility('facility-b');
        const first = buildInventoryScopeReport(COMPANY_ID, snapshot({
            facilities: [b, a],
            inventoryItems: [item('item-b'), item('item-a')],
        }));
        const second = buildInventoryScopeReport(COMPANY_ID, snapshot({
            facilities: [a, b],
            inventoryItems: [item('item-a'), item('item-b')],
        }));

        expect(canonicalJson(first)).toBe(canonicalJson(second));
        expect(first.fingerprint).toBe(second.fingerprint);
        expect(canonicalJson({ z: 1, a: { y: 2, x: 3 } })).toBe(
            '{"a":{"x":3,"y":2},"z":1}',
        );
    });

    it('uses locale-independent code-unit ordering for Unicode evidence', () => {
        const forward = buildInventoryScopeReport(COMPANY_ID, snapshot({
            facilities: [facility('İ'), facility('ä'), facility('Z'), facility('😀')],
            inventoryItems: [item('İ'), item('ä'), item('Z'), item('😀')],
        }));
        const reverse = buildInventoryScopeReport(COMPANY_ID, snapshot({
            facilities: [facility('😀'), facility('Z'), facility('ä'), facility('İ')],
            inventoryItems: [item('😀'), item('Z'), item('ä'), item('İ')],
        }));
        expect(canonicalJson(forward)).toBe(canonicalJson(reverse));
        expect(forward.fingerprint).toBe(reverse.fingerprint);
    });

    it('uses decimal strings for totals beyond Number.MAX_SAFE_INTEGER', () => {
        expect(sumDecimalIntegers([
            '9007199254740991',
            '9007199254740991',
            '-1',
        ])).toBe('18014398509481981');

        const report = buildInventoryScopeReport(COMPANY_ID, snapshot({
            inventoryItems: [
                item('item-a', { currentStock: 2_147_483_647 }),
                item('item-b', { currentStock: 2_147_483_647 }),
            ],
            stockMovements: [{
                id: 'movement-a',
                companyId: COMPANY_ID,
                inventoryItemId: 'item-a',
                facilityId: null,
                workOrderId: null,
                maintenanceRecordId: null,
                previousStock: -2_147_483_648,
                newStock: 2_147_483_647,
                inventoryItem: { id: 'item-a', companyId: COMPANY_ID, facilityId: null },
                facility: null,
                workOrder: null,
                maintenanceRecord: null,
            }],
        }));

        expect(report.inventory.currentStockTotal).toBe('4294967294');
        expect(report.movements.signedQuantityTotal).toBe('4294967295');
        expect(report.inventory.rowCount).toBe('2');
    });

    it('matches migration precedence and makes candidate/quarantine categories exclusive', () => {
        const facilityA = facility('facility-a');
        const facilityB = facility('facility-b');
        const items = [
            item('bom-candidate', { partNumber: 'A-1' }),
            item('zero-evidence'),
            item('multi-evidence'),
            item('duplicate-candidate', { partNumber: ' DuP ' }),
            item('mapped-duplicate', { facilityId: 'facility-a', partNumber: 'dup' }),
            item('deleted-item', { deletedAt: '2026-01-01T00:00:00.000Z' }),
        ];
        const boms = [
            bom('bom-a', 'bom-candidate', 'part-a', part('part-a', 'system-a', 'facility-a'), {
                id: 'bom-candidate', companyId: COMPANY_ID, facilityId: null,
            }),
            bom('bom-multi-a', 'multi-evidence', 'part-a', part('part-a', 'system-a', 'facility-a'), {
                id: 'multi-evidence', companyId: COMPANY_ID, facilityId: null,
            }),
            bom('bom-multi-b', 'multi-evidence', 'part-b', part('part-b', 'system-b', 'facility-b'), {
                id: 'multi-evidence', companyId: COMPANY_ID, facilityId: null,
            }),
            bom('bom-duplicate', 'duplicate-candidate', 'part-a', part('part-a', 'system-a', 'facility-a'), {
                id: 'duplicate-candidate', companyId: COMPANY_ID, facilityId: null,
            }),
        ];

        const report = buildInventoryScopeReport(COMPANY_ID, snapshot({
            facilities: [facilityA, facilityB],
            inventoryItems: items,
            billsOfMaterial: boms,
        }));

        expect(report.candidates).toEqual([{
            algorithm: 'unanimous-active-bom-parents',
            evidence: { facilityIds: ['facility-a'], partIds: ['part-a'] },
            facilityId: 'facility-a',
            itemId: 'bom-candidate',
        }]);
        expect(report.quarantine.zeroEvidence.itemIds).toEqual(['zero-evidence']);
        expect(report.quarantine.multiOrConflictingEvidence.itemIds).toEqual(['multi-evidence']);
        expect(report.quarantine.prospectiveDuplicateNormalizedSku.itemIds).toEqual([
            'duplicate-candidate',
        ]);
        const categorized = [
            ...report.candidates.map((candidate) => candidate.itemId),
            ...report.quarantine.zeroEvidence.itemIds,
            ...report.quarantine.multiOrConflictingEvidence.itemIds,
            ...report.quarantine.prospectiveDuplicateNormalizedSku.itemIds,
        ];
        expect(new Set(categorized).size).toBe(categorized.length);
        expect(report.duplicateNormalizedSkus).toEqual([{
            facilityId: 'facility-a',
            itemIds: ['duplicate-candidate', 'mapped-duplicate'],
            normalizedPartNumber: 'dup',
        }]);
    });

    it('uses the single active facility before BOM evidence and ignores deleted inventory', () => {
        const report = buildInventoryScopeReport(COMPANY_ID, snapshot({
            facilities: [facility('only-active'), facility('inactive', false)],
            inventoryItems: [item('candidate'), item('deleted', { deletedAt: '2026-01-01' })],
        }));

        expect(report.facilities).toEqual({ activeCount: '1', deletedCount: '0', totalCount: '2' });
        expect(report.candidates).toEqual([{
            algorithm: 'single-active-facility',
            evidence: { activeFacilityCount: '1', activeFacilityId: 'only-active' },
            facilityId: 'only-active',
            itemId: 'candidate',
        }]);
    });

    it('reports every tenant and BOM integrity category as blocking', () => {
        const mapped = item('mapped', {
            facilityId: 'facility-a',
            supplierId: 'foreign-supplier',
            supplier: { id: 'foreign-supplier', companyId: OTHER_COMPANY_ID },
            facility: { id: 'facility-a', companyId: COMPANY_ID },
        });
        const report = buildInventoryScopeReport(COMPANY_ID, snapshot({
            facilities: [facility('facility-a'), facility('facility-b')],
            inventoryItems: [mapped],
            billsOfMaterial: [
                bom('missing-part', 'mapped', 'missing', null, {
                    id: 'mapped', companyId: COMPANY_ID, facilityId: 'facility-a',
                }),
                bom('missing-item', 'missing', 'part-a', part('part-a', 'system-a', 'facility-a'), null),
                bom('facility-conflict', 'mapped', 'part-b', part('part-b', 'system-b', 'facility-b'), {
                    id: 'mapped', companyId: COMPANY_ID, facilityId: 'facility-a',
                }),
            ],
        }));

        expect(report.relations.supplierReferences.map((finding) => finding.reason)).toEqual([
            'CROSS_TENANT',
        ]);
        expect(report.relations.bomPartReferences.map((finding) => finding.bomId)).toEqual([
            'missing-part',
        ]);
        expect(report.relations.bomItemReferences.map((finding) => finding.bomId)).toEqual([
            'missing-item',
        ]);
        expect(report.relations.bomFacilityConflicts.map((finding) => finding.bomId)).toEqual([
            'facility-conflict',
        ]);
        expect(report.blockingFindings.map((finding) => finding.category)).toEqual([
            'BOM_FACILITY_CONFLICT',
            'BOM_ITEM_REFERENCE_INVALID',
            'BOM_PART_REFERENCE_INVALID',
            'SUPPLIER_REFERENCE_INVALID',
        ]);
    });

    it('fails closed for missing, foreign, and internally conflicting movement parents', () => {
        const mappedItem = { id: 'item', companyId: COMPANY_ID, facilityId: 'facility-a' };
        const base = {
            companyId: COMPANY_ID,
            inventoryItemId: 'item',
            facilityId: null,
            maintenanceRecordId: null,
            previousStock: 0,
            newStock: 1,
            inventoryItem: mappedItem,
            facility: null,
            maintenanceRecord: null,
        };
        const report = buildInventoryScopeReport(COMPANY_ID, snapshot({
            facilities: [facility('facility-a'), facility('facility-b')],
            inventoryItems: [item('item', {
                facilityId: 'facility-a',
                facility: { id: 'facility-a', companyId: COMPANY_ID },
            })],
            stockMovements: [
                { ...base, id: 'missing-parent', workOrderId: 'missing', workOrder: null },
                {
                    ...base,
                    id: 'foreign-parent',
                    workOrderId: 'foreign',
                    workOrder: {
                        id: 'foreign', companyId: OTHER_COMPANY_ID, facilityId: null, systemId: null,
                        partId: null, facility: null, system: null, part: null,
                    },
                },
                {
                    ...base,
                    id: 'conflicting-parent',
                    workOrderId: 'conflicting',
                    workOrder: {
                        id: 'conflicting', companyId: COMPANY_ID,
                        facilityId: 'facility-a', systemId: 'system-b', partId: null,
                        facility: { id: 'facility-a', companyId: COMPANY_ID },
                        system: system('system-b', 'facility-b'), part: null,
                    },
                },
            ],
        }));

        expect(report.relations.movementParentConflicts.map((finding) => [
            finding.movementId,
            finding.reason,
        ])).toEqual([
            ['conflicting-parent', 'PARENT_EVIDENCE_CONFLICT'],
            ['foreign-parent', 'WORK_ORDER_FOREIGN'],
            ['missing-parent', 'WORK_ORDER_MISSING'],
        ]);
        expect(report.blockingFindings.filter((finding) =>
            finding.category === 'MOVEMENT_PARENT_INVALID')).toHaveLength(3);
    });

    it('separates ambiguous null snapshots from blocking non-null inconsistencies', () => {
        const mappedItem = { id: 'item', companyId: COMPANY_ID, facilityId: 'facility-a' };
        const workOrder = {
            id: 'work-order', companyId: COMPANY_ID,
            facilityId: 'facility-b', systemId: null, partId: null,
            facility: { id: 'facility-b', companyId: COMPANY_ID }, system: null, part: null,
        };
        const report = buildInventoryScopeReport(COMPANY_ID, snapshot({
            facilities: [facility('facility-a'), facility('facility-b')],
            inventoryItems: [item('item', {
                facilityId: 'facility-a',
                facility: { id: 'facility-a', companyId: COMPANY_ID },
            })],
            stockMovements: [
                {
                    id: 'null-ambiguous', companyId: COMPANY_ID, inventoryItemId: 'item',
                    facilityId: null, workOrderId: 'work-order', maintenanceRecordId: null,
                    previousStock: 0, newStock: 1, inventoryItem: mappedItem, facility: null,
                    workOrder, maintenanceRecord: null,
                },
                {
                    id: 'nonnull-conflict', companyId: COMPANY_ID, inventoryItemId: 'item',
                    facilityId: 'facility-b', workOrderId: null, maintenanceRecordId: null,
                    previousStock: 1, newStock: 2, inventoryItem: mappedItem,
                    facility: { id: 'facility-b', companyId: COMPANY_ID },
                    workOrder: null, maintenanceRecord: null,
                },
            ],
        }));

        expect(report.relations.nullMovementSnapshots).toEqual([{
            itemFacilityId: 'facility-a',
            movementId: 'null-ambiguous',
            parentFacilityId: 'facility-b',
            reason: 'ITEM_PARENT_CONFLICT',
        }]);
        expect(report.blockingFindings).toEqual([{
            category: 'MOVEMENT_FACILITY_CONFLICT',
            entityId: 'nonnull-conflict',
            reason: 'ITEM_FACILITY_MISMATCH',
        }]);
        expect(inventoryScopeExitCode(report)).toBe(2);

        const quarantineOnly = buildInventoryScopeReport(COMPANY_ID, snapshot({
            facilities: [facility('facility-a'), facility('facility-b')],
            inventoryItems: [item('item')],
            stockMovements: [{
                id: 'null', companyId: COMPANY_ID, inventoryItemId: 'item', facilityId: null,
                workOrderId: null, maintenanceRecordId: null, previousStock: 0, newStock: 0,
                inventoryItem: { id: 'item', companyId: COMPANY_ID, facilityId: null },
                facility: null, workOrder: null, maintenanceRecord: null,
            }],
        }));
        expect(inventoryScopeExitCode(quarantineOnly)).toBe(0);
    });

    it('blocks foreign root rows instead of silently excluding them from the fingerprint', () => {
        const report = buildInventoryScopeReport(COMPANY_ID, snapshot({
            facilities: [{ ...facility('foreign-facility'), companyId: OTHER_COMPANY_ID }],
            inventoryItems: [item('foreign-item', { companyId: OTHER_COMPANY_ID })],
            billsOfMaterial: [{
                id: 'foreign-bom', companyId: OTHER_COMPANY_ID, partId: 'part',
                inventoryItemId: 'item', part: null, inventoryItem: null,
            }],
            stockMovements: [{
                id: 'foreign-movement', companyId: OTHER_COMPANY_ID,
                inventoryItemId: 'item', facilityId: null, workOrderId: null,
                maintenanceRecordId: null, previousStock: 0, newStock: 0,
                inventoryItem: null, facility: null, workOrder: null, maintenanceRecord: null,
            }],
        }));

        expect(report.relations.rootCompanyScopeViolations).toEqual([
            { entityId: 'foreign-bom', entityType: 'BillOfMaterial' },
            { entityId: 'foreign-facility', entityType: 'Facility' },
            { entityId: 'foreign-item', entityType: 'InventoryItem' },
            { entityId: 'foreign-movement', entityType: 'StockMovement' },
        ]);
        expect(report.blockingFindings.every((finding) =>
            finding.category === 'ROOT_COMPANY_SCOPE_VIOLATION')).toBe(true);
    });

    it('blocks missing and foreign item/movement facilities and classifies missing suppliers', () => {
        const report = buildInventoryScopeReport(COMPANY_ID, snapshot({
            inventoryItems: [
                item('missing-facility', { facilityId: 'missing' }),
                item('foreign-facility', {
                    facilityId: 'foreign',
                    facility: { id: 'foreign', companyId: OTHER_COMPANY_ID },
                }),
                item('missing-supplier', { supplierId: 'missing-supplier' }),
            ],
            stockMovements: [{
                id: 'movement-foreign-facility', companyId: COMPANY_ID,
                inventoryItemId: 'missing-facility', facilityId: 'foreign',
                workOrderId: null, maintenanceRecordId: null, previousStock: 0, newStock: 0,
                inventoryItem: { id: 'missing-facility', companyId: COMPANY_ID, facilityId: null },
                facility: { id: 'foreign', companyId: OTHER_COMPANY_ID },
                workOrder: null, maintenanceRecord: null,
            }],
        }));

        expect(report.relations.inventoryFacilityReferences.map((row) => row.reason)).toEqual([
            'CROSS_TENANT', 'MISSING_OR_FOREIGN',
        ]);
        expect(report.relations.movementFacilityReferences).toEqual([{
            movementId: 'movement-foreign-facility', facilityId: 'foreign', reason: 'CROSS_TENANT',
        }]);
        expect(report.relations.supplierReferences).toEqual([{
            itemId: 'missing-supplier', supplierId: 'missing-supplier', reason: 'MISSING_OR_FOREIGN',
        }]);
    });

    it('never maps through mismatched or invalid BOM chains and ignores inactive candidate evidence', () => {
        const validItem = { id: 'candidate', companyId: COMPANY_ID, facilityId: null };
        const badPart = { ...part('part-bad', 'system-bad', 'facility-a'), system: null };
        const inactivePart = part('part-inactive', 'system-inactive', 'inactive');
        inactivePart.system!.facility!.isActive = false;
        const report = buildInventoryScopeReport(COMPANY_ID, snapshot({
            facilities: [facility('facility-a'), facility('facility-b'), facility('inactive', false)],
            inventoryItems: [item('candidate'), item('inactive-only')],
            billsOfMaterial: [
                bom('bad-chain', 'candidate', 'part-bad', badPart, validItem),
                bom('id-mismatch', 'candidate', 'expected-part', part('actual-part', 'system', 'facility-a'), validItem),
                bom('inactive-chain', 'inactive-only', 'part-inactive', inactivePart, {
                    id: 'inactive-only', companyId: COMPANY_ID, facilityId: null,
                }),
            ],
        }));

        expect(report.candidates).toEqual([]);
        expect(report.quarantine.zeroEvidence.itemIds).toEqual(['candidate', 'inactive-only']);
        expect(report.relations.bomPartReferences.map((row) => row.bomId)).toEqual([
            'bad-chain', 'id-mismatch',
        ]);
        expect(report.blockingFindings.filter((row) =>
            row.category === 'BOM_PART_REFERENCE_INVALID')).toHaveLength(2);
    });

    it('resolves WO part, maintenance part, dual-parent disagreement, and no-evidence parent exactly', () => {
        const itemRelation = { id: 'item', companyId: COMPANY_ID, facilityId: 'facility-a' };
        const woPart = part('part-a', 'system-a', 'facility-a');
        const maintenancePart = part('part-b', 'system-b', 'facility-b');
        const report = buildInventoryScopeReport(COMPANY_ID, snapshot({
            facilities: [facility('facility-a'), facility('facility-b')],
            inventoryItems: [item('item', {
                facilityId: 'facility-a',
                facility: { id: 'facility-a', companyId: COMPANY_ID },
            })],
            stockMovements: [
                {
                    id: 'dual-disagreement', companyId: COMPANY_ID, inventoryItemId: 'item',
                    facilityId: null, workOrderId: 'wo', maintenanceRecordId: 'maintenance',
                    previousStock: 0, newStock: 1, inventoryItem: itemRelation, facility: null,
                    workOrder: {
                        id: 'wo', companyId: COMPANY_ID, facilityId: null, systemId: null,
                        partId: 'part-a', facility: null, system: null, part: woPart,
                    },
                    maintenanceRecord: {
                        id: 'maintenance', companyId: COMPANY_ID, partId: 'part-b', part: maintenancePart,
                    },
                },
                {
                    id: 'no-evidence-parent', companyId: COMPANY_ID, inventoryItemId: 'item',
                    facilityId: null, workOrderId: 'wo-empty', maintenanceRecordId: null,
                    previousStock: 1, newStock: 1, inventoryItem: itemRelation, facility: null,
                    workOrder: {
                        id: 'wo-empty', companyId: COMPANY_ID, facilityId: null, systemId: null,
                        partId: null, facility: null, system: null, part: null,
                    },
                    maintenanceRecord: null,
                },
            ],
        }));

        expect(report.relations.movementParentConflicts).toEqual([{
            movementId: 'dual-disagreement', reason: 'PARENT_EVIDENCE_CONFLICT',
        }]);
        expect(report.relations.nullMovementSnapshots).toEqual([
            {
                movementId: 'dual-disagreement', itemFacilityId: 'facility-a',
                parentFacilityId: null, reason: 'PARENT_INVALID',
            },
            {
                movementId: 'no-evidence-parent', itemFacilityId: 'facility-a',
                parentFacilityId: null, reason: 'MAPPABLE',
            },
        ]);
    });

    it('blocks missing/foreign maintenance parents and broken work-order part chains', () => {
        const itemRelation = { id: 'item', companyId: COMPANY_ID, facilityId: null };
        const base = {
            companyId: COMPANY_ID, inventoryItemId: 'item', facilityId: null,
            previousStock: 0, newStock: 0, inventoryItem: itemRelation,
            facility: null,
        };
        const brokenPart = { ...part('part', 'missing-system', 'facility-a'), system: null };
        const report = buildInventoryScopeReport(COMPANY_ID, snapshot({
            inventoryItems: [item('item')],
            stockMovements: [
                {
                    ...base, id: 'maintenance-missing', workOrderId: null,
                    maintenanceRecordId: 'missing', workOrder: null, maintenanceRecord: null,
                },
                {
                    ...base, id: 'maintenance-foreign', workOrderId: null,
                    maintenanceRecordId: 'foreign', workOrder: null,
                    maintenanceRecord: {
                        id: 'foreign', companyId: OTHER_COMPANY_ID, partId: 'part', part: null,
                    },
                },
                {
                    ...base, id: 'work-order-part-chain', workOrderId: 'wo',
                    maintenanceRecordId: null,
                    workOrder: {
                        id: 'wo', companyId: COMPANY_ID, facilityId: null, systemId: null,
                        partId: 'part', facility: null, system: null, part: brokenPart,
                    },
                    maintenanceRecord: null,
                },
            ],
        }));
        expect(report.relations.movementParentConflicts.map((row) => row.reason)).toEqual([
            'MAINTENANCE_FOREIGN', 'MAINTENANCE_MISSING', 'WORK_ORDER_SYSTEM_MISSING',
        ]);
        expect(report.blockingFindings.filter((row) =>
            row.category === 'MOVEMENT_PARENT_INVALID')).toHaveLength(3);
    });

    it('counts deleted facilities and only active mapped inventory while retaining total rows', () => {
        const report = buildInventoryScopeReport(COMPANY_ID, snapshot({
            facilities: [
                facility('active'),
                facility('inactive', false),
                facility('deleted', true, '2026-01-01'),
            ],
            inventoryItems: [
                item('mapped', {
                    facilityId: 'active',
                    facility: { id: 'active', companyId: COMPANY_ID },
                }),
                item('mapped-deleted', {
                    facilityId: 'active', deletedAt: '2026-01-01',
                    facility: { id: 'active', companyId: COMPANY_ID },
                }),
                item('unmapped'),
            ],
        }));
        expect(report.facilities).toEqual({ totalCount: '3', activeCount: '1', deletedCount: '1' });
        expect(report.inventory.rowCount).toBe('3');
        expect(report.inventory.mappedItemCount).toBe('1');
    });
});

describe('inventory scope CLI', () => {
    it('rejects apply spellings, unknown options, missing values, and tenant ambiguity', () => {
        for (const apply of ['--apply', '--apply=true', '--APPLY', '--apply-now']) {
            expect(() => parseInventoryScopeCliArgs([apply], undefined)).toThrow(/apply/i);
        }
        expect(() => parseInventoryScopeCliArgs(['--wat'], undefined)).toThrow(/unknown/i);
        expect(() => parseInventoryScopeCliArgs(['--company-id'], undefined)).toThrow(/value/i);
        expect(() => parseInventoryScopeCliArgs([], undefined)).toThrow(/tenant/i);
        expect(() => parseInventoryScopeCliArgs(
            ['--company-id', COMPANY_ID],
            OTHER_COMPANY_ID,
        )).toThrow(/both/i);
        expect(() => parseInventoryScopeCliArgs(
            ['--company-id', COMPANY_ID, '--company-id', COMPANY_ID],
            undefined,
        )).toThrow(/once/i);
    });

    it('accepts exactly one UUID tenant and supports help without a tenant', () => {
        expect(parseInventoryScopeCliArgs(['--company-id', COMPANY_ID], undefined)).toEqual({
            companyId: COMPANY_ID,
            help: false,
        });
        expect(parseInventoryScopeCliArgs([], COMPANY_ID)).toEqual({
            companyId: COMPANY_ID,
            help: false,
        });
        expect(parseInventoryScopeCliArgs(['--help'], undefined)).toEqual({ help: true });
        expect(() => parseInventoryScopeCliArgs(['--company-id', 'not-a-uuid'], undefined)).toThrow(/uuid/i);
    });

    it('uses exit 0 for quarantine, 2 for corruption, and leaves runtime failure to exit 1', () => {
        const clean = buildInventoryScopeReport(COMPANY_ID, snapshot());
        expect(inventoryScopeExitCode(clean)).toBe(0);
        expect(inventoryScopeExitCode({ ...clean, blockingFindings: [{
            category: 'BOM_PART_REFERENCE_INVALID', entityId: 'bom', reason: 'MISSING_OR_FOREIGN',
        }] })).toBe(2);
    });

    it('loads tenant root rows without calling any write delegate', async () => {
        const findMany = vi.fn().mockResolvedValue([]);
        const writes = {
            create: vi.fn(() => { throw new Error('write called'); }),
            update: vi.fn(() => { throw new Error('write called'); }),
            delete: vi.fn(() => { throw new Error('write called'); }),
            updateMany: vi.fn(() => { throw new Error('write called'); }),
            deleteMany: vi.fn(() => { throw new Error('write called'); }),
            createMany: vi.fn(() => { throw new Error('write called'); }),
        };
        const delegate = { findMany, ...writes };
        const queryRaw = vi.fn().mockResolvedValue([]);
        const executeRaw = vi.fn(() => { throw new Error('write called'); });
        const db = {
            facility: delegate,
            inventoryItem: delegate,
            billOfMaterial: delegate,
            stockMovement: delegate,
            $queryRaw: queryRaw,
            $executeRaw: executeRaw,
        };

        await loadInventoryScopeSnapshot(db as never, COMPANY_ID);

        expect(findMany).toHaveBeenCalledTimes(4);
        for (const call of findMany.mock.calls) {
            expect(call[0].where.companyId).toBe(COMPANY_ID);
        }
        expect(queryRaw).toHaveBeenCalledTimes(2);
        expect(executeRaw).not.toHaveBeenCalled();
        for (const write of Object.values(writes)) expect(write).not.toHaveBeenCalled();

        const inventorySelect = findMany.mock.calls[1][0].select;
        const movementSelect = findMany.mock.calls[3][0].select;
        expect(inventorySelect).not.toHaveProperty('facilityId');
        expect(inventorySelect).not.toHaveProperty('facility');
        expect(movementSelect).not.toHaveProperty('facilityId');
        expect(movementSelect).not.toHaveProperty('facility');
        expect(movementSelect.inventoryItem.select).not.toHaveProperty('facilityId');
        const rawSql = queryRaw.mock.calls
            .map((call) => (call[0] as { strings: string[] }).strings.join('?'))
            .join('\n');
        expect(rawSql).toContain("to_jsonb(item) ->> 'facilityId'");
        expect(rawSql).toContain("to_jsonb(movement) ->> 'facilityId'");
        expect(rawSql).toContain('lower(btrim(item."partNumber"))');
        expect(rawSql.match(/"companyId" = \?/g)).toHaveLength(2);
    });

    it('fails rather than treating a missing PostgreSQL normalization row as no SKU', async () => {
        const responses = [
            [],
            [{
                id: 'item', companyId: COMPANY_ID, supplierId: null, partNumber: 'SKU',
                currentStock: 1, deletedAt: null, supplier: null,
            }],
            [],
            [],
        ];
        let readIndex = 0;
        const findMany = vi.fn().mockImplementation(() => Promise.resolve(responses[readIndex++]));
        const db = {
            facility: { findMany }, inventoryItem: { findMany },
            billOfMaterial: { findMany }, stockMovement: { findMany },
            $queryRaw: vi.fn().mockResolvedValue([]),
        };
        await expect(loadInventoryScopeSnapshot(db as never, COMPANY_ID)).rejects.toThrow(
            /projection missing for item/i,
        );
    });

    it('rejects invalid arguments before constructing or disconnecting a DB client', async () => {
        const dependencies = {
            createTenantClient: vi.fn(),
            disconnect: vi.fn(),
            stdout: vi.fn(),
            stderr: vi.fn(),
        };
        const exit = await executeInventoryScopeCli(['--APPLY=true'], undefined, dependencies as never);
        expect(exit).toBe(1);
        expect(dependencies.createTenantClient).not.toHaveBeenCalled();
        expect(dependencies.disconnect).not.toHaveBeenCalled();
        expect(dependencies.stdout).not.toHaveBeenCalled();
        expect(dependencies.stderr).toHaveBeenCalledTimes(1);
    });

    it('turns disconnect rejection into exit 1 without emitting a second JSON document', async () => {
        const findMany = vi.fn().mockResolvedValue([]);
        const dependencies = {
            createTenantClient: vi.fn(() => ({
                facility: { findMany }, inventoryItem: { findMany },
                billOfMaterial: { findMany }, stockMovement: { findMany },
                $queryRaw: vi.fn().mockResolvedValue([]),
            })),
            disconnect: vi.fn().mockRejectedValue(new Error('disconnect failed')),
            stdout: vi.fn(),
            stderr: vi.fn(),
        };
        const exit = await executeInventoryScopeCli(
            ['--company-id', COMPANY_ID], undefined, dependencies as never,
        );
        expect(exit).toBe(1);
        expect(dependencies.stdout).toHaveBeenCalledTimes(1);
        expect(() => JSON.parse(dependencies.stdout.mock.calls[0][0])).not.toThrow();
        expect(dependencies.stderr).toHaveBeenCalledTimes(1);
        expect(dependencies.disconnect).toHaveBeenCalledTimes(1);
    });

    it('keeps the default rehearsal fixture baseline-only and non-poisoning', () => {
        const fixture = readFileSync(path.resolve(
            __dirname,
            '../../prisma/fixtures/inventory-scope-production-shaped.sql',
        ), 'utf8');
        const itemInsert = fixture.match(/INSERT INTO "inventory_items" \(([^)]*)\)/)?.[1] ?? '';
        const movementInsert = fixture.match(/INSERT INTO "stock_movements" \(([^)]*)\)/)?.[1] ?? '';
        expect(itemInsert).not.toMatch(/"facilityId"|"inventoryCommandId"/);
        expect(movementInsert).not.toMatch(/"facilityId"|"inventoryCommandId"/);
        expect(fixture).not.toMatch(/INSERT INTO "inventory_commands"/);
        expect(fixture).not.toMatch(/AUDIT_COMPANY_ID|DATABASE_URL|password/i);
        expect(fixture).toContain('mapped inventory items: 3');
        expect(fixture).toContain('quarantined inventory items: 4');

        const baseline = readFileSync(path.resolve(
            __dirname,
            '../../prisma/migrations/20260710120000_v76_baseline/migration.sql',
        ), 'utf8');
        const inserts = [...fixture.matchAll(/INSERT INTO "([^"]+)" \(([^)]*)\)/g)];
        for (const [, table, columnList] of inserts) {
            const tableBlock = baseline.match(new RegExp(
                `CREATE TABLE IF NOT EXISTS "${table}" \\(([\\s\\S]*?)\\n\\);`,
            ))?.[1];
            expect(tableBlock, `baseline table ${table}`).toBeDefined();
            const columns = [...columnList.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
            for (const column of columns) {
                expect(tableBlock, `${table}.${column} must exist in baseline`).toContain(`"${column}"`);
            }
        }
    });
});
