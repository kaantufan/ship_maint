import { createHash } from 'node:crypto';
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

function loaderClient(options: {
    facilities?: unknown[];
    inventoryItems?: unknown[];
    itemProjections?: unknown[];
    billsOfMaterial?: unknown[];
    stockMovements?: unknown[];
    movementProjections?: unknown[];
    rejectInventoryRead?: Error;
} = {}) {
    const facilityFindMany = vi.fn().mockResolvedValue(options.facilities ?? []);
    const inventoryFindMany = options.rejectInventoryRead
        ? vi.fn().mockRejectedValue(options.rejectInventoryRead)
        : vi.fn().mockResolvedValue(options.inventoryItems ?? []);
    const bomFindMany = vi.fn().mockResolvedValue(options.billsOfMaterial ?? []);
    const movementFindMany = vi.fn().mockResolvedValue(options.stockMovements ?? []);
    const queryRaw = vi.fn()
        .mockResolvedValueOnce(options.itemProjections ?? [])
        .mockResolvedValueOnce(options.movementProjections ?? []);
    return {
        facility: { findMany: facilityFindMany },
        inventoryItem: { findMany: inventoryFindMany },
        billOfMaterial: { findMany: bomFindMany },
        stockMovement: { findMany: movementFindMany },
        $queryRaw: queryRaw,
    };
}

type ParsedSqlRow = Record<string, string | null>;

function splitSqlValues(row: string): Array<string | null> {
    const values: string[] = [];
    let current = '';
    let quoted = false;
    for (let index = 0; index < row.length; index += 1) {
        const character = row[index];
        if (character === "'") {
            if (quoted && row[index + 1] === "'") {
                current += "''";
                index += 1;
                continue;
            }
            quoted = !quoted;
            current += character;
            continue;
        }
        if (character === ',' && !quoted) {
            values.push(current.trim());
            current = '';
        } else {
            current += character;
        }
    }
    values.push(current.trim());
    return values.map((value) => {
        if (value === 'NULL') return null;
        if (value.startsWith("'") && value.endsWith("'")) {
            return value.slice(1, -1).replace(/''/g, "'");
        }
        return value;
    });
}

function parseFixtureRows(sql: string, table: string): ParsedSqlRow[] {
    const escapedTable = table.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = sql.match(new RegExp(
        `INSERT INTO "${escapedTable}" \\(([^)]*)\\) VALUES\\n([\\s\\S]*?);`,
    ));
    expect(match, `fixture insert for ${table}`).not.toBeNull();
    const columns = [...match![1].matchAll(/"([^"]+)"/g)].map((entry) => entry[1]);
    return match![2].trim().split('\n').map((line) => {
        const row = line.trim().replace(/^\(/, '').replace(/\)[,;]?$/, '');
        const values = splitSqlValues(row);
        expect(values, `${table} fixture column count`).toHaveLength(columns.length);
        return Object.fromEntries(columns.map((column, index) => [column, values[index]]));
    });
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

    it('uses exact SHA-256 over the canonical payload with fingerprint excluded', () => {
        const report = buildInventoryScopeReport(COMPANY_ID, snapshot({
            facilities: [facility('facility-a')],
            inventoryItems: [item('item-a', { currentStock: 7 })],
        }));
        const { fingerprint, ...payload } = report;
        const independentDigest = createHash('sha256')
            .update(canonicalJson(payload))
            .digest('hex');

        expect(fingerprint).toMatch(/^[0-9a-f]{64}$/);
        expect(fingerprint).toBe(independentDigest);
        expect(createHash('sha256')
            .update(canonicalJson({ ...report, fingerprint: 'ignored-mutation' }))
            .digest('hex')).not.toBe(fingerprint);

        const changed = buildInventoryScopeReport(COMPANY_ID, snapshot({
            facilities: [facility('facility-a')],
            inventoryItems: [item('item-a', { currentStock: 8 })],
        }));
        expect(changed.fingerprint).not.toBe(fingerprint);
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
            billsOfMaterial: [bom(
                'real-bom-evidence',
                'candidate',
                'part-active',
                part('part-active', 'system-active', 'only-active'),
                { id: 'candidate', companyId: COMPANY_ID, facilityId: null },
            )],
        }));

        expect(report.facilities).toEqual({ activeCount: '1', deletedCount: '0', totalCount: '2' });
        expect(report.candidates).toEqual([{
            algorithm: 'single-active-facility',
            evidence: { activeFacilityCount: '1', activeFacilityId: 'only-active' },
            facilityId: 'only-active',
            itemId: 'candidate',
        }]);
    });

    it('uses distinct BOM facilities and handles candidate/candidate plus mapped/mapped SKU conflicts', () => {
        const inventoryItems = [
            item('unanimous', { partNumber: 'UNIQUE' }),
            item('candidate-dup-a', { partNumber: ' DUP-CANDIDATE ' }),
            item('candidate-dup-b', { partNumber: 'dup-candidate' }),
            item('mapped-dup-a', {
                facilityId: 'facility-a', partNumber: ' DUP-MAPPED ',
                facility: { id: 'facility-a', companyId: COMPANY_ID },
            }),
            item('mapped-dup-b', {
                facilityId: 'facility-a', partNumber: 'dup-mapped',
                facility: { id: 'facility-a', companyId: COMPANY_ID },
            }),
        ];
        const inventoryRelation = (id: string) => ({ id, companyId: COMPANY_ID, facilityId: null });
        const report = buildInventoryScopeReport(COMPANY_ID, snapshot({
            facilities: [facility('facility-a'), facility('facility-b')],
            inventoryItems,
            billsOfMaterial: [
                bom('unanimous-1', 'unanimous', 'part-a1', part('part-a1', 'system-a', 'facility-a'), inventoryRelation('unanimous')),
                bom('unanimous-2', 'unanimous', 'part-a2', part('part-a2', 'system-a', 'facility-a'), inventoryRelation('unanimous')),
                bom('candidate-a', 'candidate-dup-a', 'part-a1', part('part-a1', 'system-a', 'facility-a'), inventoryRelation('candidate-dup-a')),
                bom('candidate-b', 'candidate-dup-b', 'part-a2', part('part-a2', 'system-a', 'facility-a'), inventoryRelation('candidate-dup-b')),
            ],
        }));

        expect(report.candidates).toEqual([{
            algorithm: 'unanimous-active-bom-parents',
            evidence: { facilityIds: ['facility-a'], partIds: ['part-a1', 'part-a2'] },
            facilityId: 'facility-a',
            itemId: 'unanimous',
        }]);
        expect(report.quarantine.prospectiveDuplicateNormalizedSku.itemIds).toEqual([
            'candidate-dup-a', 'candidate-dup-b',
        ]);
        expect(report.duplicateNormalizedSkus).toEqual([
            {
                facilityId: 'facility-a',
                itemIds: ['candidate-dup-a', 'candidate-dup-b'],
                normalizedPartNumber: 'dup-candidate',
            },
            {
                facilityId: 'facility-a',
                itemIds: ['mapped-dup-a', 'mapped-dup-b'],
                normalizedPartNumber: 'dup-mapped',
            },
        ]);
        expect(report.blockingFindings.filter((finding) =>
            finding.category === 'MAPPED_SKU_DUPLICATE')).toHaveLength(2);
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

    it('executes loader-backed exit 2 with one JSON document and one disconnect', async () => {
        const client = loaderClient({
            facilities: [{ ...facility('foreign-root'), companyId: OTHER_COMPANY_ID }],
            inventoryItems: [{
                id: 'nested-corruption', companyId: COMPANY_ID,
                supplierId: 'foreign-supplier', partNumber: null,
                currentStock: 0, deletedAt: null,
                supplier: { id: 'foreign-supplier', companyId: OTHER_COMPANY_ID },
            }],
            itemProjections: [{
                id: 'nested-corruption', facilityId: null, normalizedPartNumber: null,
            }],
        });
        const dependencies = {
            createTenantClient: vi.fn(() => client),
            disconnect: vi.fn().mockResolvedValue(undefined),
            stdout: vi.fn(),
            stderr: vi.fn(),
        };

        const exit = await executeInventoryScopeCli(
            ['--company-id', COMPANY_ID], undefined, dependencies,
        );

        expect(exit).toBe(2);
        expect(dependencies.stdout).toHaveBeenCalledTimes(1);
        const output = JSON.parse(dependencies.stdout.mock.calls[0][0]);
        expect(output.blockingFindings).toContainEqual({
            category: 'ROOT_COMPANY_SCOPE_VIOLATION',
            entityId: 'foreign-root',
            reason: 'Facility',
        });
        expect(output.blockingFindings).toContainEqual({
            category: 'SUPPLIER_REFERENCE_INVALID',
            entityId: 'nested-corruption',
            reason: 'CROSS_TENANT',
        });
        expect(dependencies.stderr).not.toHaveBeenCalled();
        expect(dependencies.disconnect).toHaveBeenCalledTimes(1);
    });

    it('executes loader-backed quarantine-only exit 0 with one JSON document', async () => {
        const client = loaderClient({
            facilities: [facility('facility-a'), facility('facility-b')],
            inventoryItems: [{
                id: 'quarantine-item', companyId: COMPANY_ID, supplierId: null,
                partNumber: null, currentStock: 4, deletedAt: null, supplier: null,
            }],
            itemProjections: [{
                id: 'quarantine-item', facilityId: null, normalizedPartNumber: null,
            }],
        });
        const dependencies = {
            createTenantClient: vi.fn(() => client),
            disconnect: vi.fn().mockResolvedValue(undefined),
            stdout: vi.fn(),
            stderr: vi.fn(),
        };

        const exit = await executeInventoryScopeCli(
            ['--company-id', COMPANY_ID], undefined, dependencies,
        );

        expect(exit).toBe(0);
        expect(dependencies.stdout).toHaveBeenCalledTimes(1);
        const output = JSON.parse(dependencies.stdout.mock.calls[0][0]);
        expect(output.blockingFindings).toEqual([]);
        expect(output.quarantine.zeroEvidence.itemIds).toEqual(['quarantine-item']);
        expect(dependencies.disconnect).toHaveBeenCalledTimes(1);
    });

    it('executes loader rejection as exit 1 with no success JSON and one disconnect', async () => {
        const client = loaderClient({ rejectInventoryRead: new Error('loader failed') });
        const dependencies = {
            createTenantClient: vi.fn(() => client),
            disconnect: vi.fn().mockResolvedValue(undefined),
            stdout: vi.fn(),
            stderr: vi.fn(),
        };

        const exit = await executeInventoryScopeCli(
            ['--company-id', COMPANY_ID], undefined, dependencies,
        );

        expect(exit).toBe(1);
        expect(dependencies.stdout).not.toHaveBeenCalled();
        expect(dependencies.stderr).toHaveBeenCalledOnce();
        expect(dependencies.disconnect).toHaveBeenCalledTimes(1);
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
        expect(fixture).toContain('Tenant 10000000-0000-4000-8000-000000000001: mapped=1, quarantined=0');
        expect(fixture).toContain('Tenant 20000000-0000-4000-8000-000000000001: mapped=2, quarantined=4');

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

        const companies = parseFixtureRows(fixture, 'companies');
        const facilities = parseFixtureRows(fixture, 'facilities');
        const systems = parseFixtureRows(fixture, 'systems');
        const parts = parseFixtureRows(fixture, 'parts');
        const items = parseFixtureRows(fixture, 'inventory_items');
        const boms = parseFixtureRows(fixture, 'bill_of_materials');
        const workOrders = parseFixtureRows(fixture, 'work_orders');
        const maintenance = parseFixtureRows(fixture, 'maintenance_records');
        const movements = parseFixtureRows(fixture, 'stock_movements');
        const byId = (rows: ParsedSqlRow[]) => new Map(rows.map((row) => [row.id!, row]));
        const companyIds = new Set(companies.map((row) => row.id));
        const facilityById = byId(facilities);
        const systemById = byId(systems);
        const partById = byId(parts);
        const itemById = byId(items);
        const workOrderById = byId(workOrders);
        const maintenanceById = byId(maintenance);

        for (const row of facilities) expect(companyIds).toContain(row.companyId);
        for (const row of systems) {
            expect(facilityById.get(row.facilityId!)?.companyId).toBe(row.companyId);
        }
        for (const row of parts) {
            expect(systemById.get(row.systemId!)?.companyId).toBe(row.companyId);
        }
        for (const row of items) expect(companyIds).toContain(row.companyId);
        for (const row of boms) {
            expect(partById.get(row.partId!)?.companyId).toBe(row.companyId);
            expect(itemById.get(row.inventoryItemId!)?.companyId).toBe(row.companyId);
        }
        for (const row of workOrders) {
            expect(facilityById.get(row.facilityId!)?.companyId).toBe(row.companyId);
            expect(systemById.get(row.systemId!)?.companyId).toBe(row.companyId);
            expect(partById.get(row.partId!)?.companyId).toBe(row.companyId);
            const systemFacility = systemById.get(row.systemId!)?.facilityId;
            const partSystem = systemById.get(partById.get(row.partId!)?.systemId ?? '');
            expect(new Set([row.facilityId, systemFacility, partSystem?.facilityId])).toEqual(
                new Set([row.facilityId]),
            );
        }
        for (const row of maintenance) {
            expect(partById.get(row.partId!)?.companyId).toBe(row.companyId);
        }
        for (const row of movements) {
            expect(itemById.get(row.inventoryItemId!)?.companyId).toBe(row.companyId);
            const parentFacilities: string[] = [];
            if (row.workOrderId) {
                const parent = workOrderById.get(row.workOrderId);
                expect(parent?.companyId).toBe(row.companyId);
                parentFacilities.push(parent!.facilityId!);
            }
            if (row.maintenanceRecordId) {
                const parent = maintenanceById.get(row.maintenanceRecordId);
                expect(parent?.companyId).toBe(row.companyId);
                const parentPart = partById.get(parent!.partId!);
                parentFacilities.push(systemById.get(parentPart!.systemId!)!.facilityId!);
            }
            expect(new Set(parentFacilities).size).toBeLessThanOrEqual(1);
        }

        const tenantExpectations = new Map([
            ['10000000-0000-4000-8000-000000000001', {
                facilities: 1, items: 1, stock: 10, movements: 1, delta: 2,
                candidates: 1, zero: 0, multi: 0, duplicates: 0,
            }],
            ['20000000-0000-4000-8000-000000000001', {
                facilities: 2, items: 6, stock: 67, movements: 2, delta: 5,
                candidates: 2, zero: 1, multi: 1, duplicates: 2,
            }],
        ]);
        for (const [companyId, expected] of tenantExpectations) {
            const tenantFacilities = facilities.filter((row) =>
                row.companyId === companyId && row.isActive === 'true' && row.deletedAt == null);
            const tenantItems = items.filter((row) => row.companyId === companyId);
            const tenantMovements = movements.filter((row) => row.companyId === companyId);
            const bomFacilities = new Map<string, Set<string>>();
            for (const relation of boms.filter((row) => row.companyId === companyId)) {
                const relationPart = partById.get(relation.partId!)!;
                const relationSystem = systemById.get(relationPart.systemId!)!;
                const evidence = bomFacilities.get(relation.inventoryItemId!) ?? new Set<string>();
                evidence.add(relationSystem.facilityId!);
                bomFacilities.set(relation.inventoryItemId!, evidence);
            }
            const preliminary = tenantItems.flatMap((inventoryItem) => {
                const evidence = [...(bomFacilities.get(inventoryItem.id!) ?? [])];
                if (tenantFacilities.length === 1) {
                    return [{ item: inventoryItem, facilityId: tenantFacilities[0].id! }];
                }
                return evidence.length === 1 ? [{ item: inventoryItem, facilityId: evidence[0] }] : [];
            });
            const duplicateGroups = new Map<string, string[]>();
            for (const candidate of preliminary) {
                const normalized = candidate.item.partNumber?.trim().toLowerCase();
                if (!normalized) continue;
                const key = `${candidate.facilityId}\u0000${normalized}`;
                duplicateGroups.set(key, [...(duplicateGroups.get(key) ?? []), candidate.item.id!]);
            }
            const duplicateIds = new Set(
                [...duplicateGroups.values()].filter((ids) => ids.length > 1).flat(),
            );
            const zeroCount = tenantFacilities.length === 1 ? 0 : tenantItems.filter((row) =>
                (bomFacilities.get(row.id!)?.size ?? 0) === 0).length;
            const multiCount = tenantFacilities.length === 1 ? 0 : tenantItems.filter((row) =>
                (bomFacilities.get(row.id!)?.size ?? 0) > 1).length;

            expect(tenantFacilities).toHaveLength(expected.facilities);
            expect(tenantItems).toHaveLength(expected.items);
            expect(tenantItems.reduce((sum, row) => sum + Number(row.currentStock), 0)).toBe(expected.stock);
            expect(tenantMovements).toHaveLength(expected.movements);
            expect(tenantMovements.reduce((sum, row) =>
                sum + Number(row.newStock) - Number(row.previousStock), 0)).toBe(expected.delta);
            expect(preliminary.filter((row) => !duplicateIds.has(row.item.id!))).toHaveLength(expected.candidates);
            expect(zeroCount).toBe(expected.zero);
            expect(multiCount).toBe(expected.multi);
            expect(duplicateIds.size).toBe(expected.duplicates);
        }
    });
});
