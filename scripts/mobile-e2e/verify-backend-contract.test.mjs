import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertExactNativeScenarioEvidence,
  assertExactScenarioProjectionSet,
  assertExecutableAssignedWorkProjection,
  resolveNativeScenarioExpectation,
} from './verify-backend-contract.mjs';

const ids = {
  company: '00000000-0000-4000-8000-000000000001',
  technician: '00000000-0000-4000-8000-000000000002',
  facility: '00000000-0000-4000-8000-000000000003',
  workOrder: '00000000-0000-4000-8000-000000000004',
  part: '00000000-0000-4000-8000-000000000005',
  checklist1: '00000000-0000-4000-8000-000000000006',
  checklist2: '00000000-0000-4000-8000-000000000007',
  checklist3: '00000000-0000-4000-8000-000000000008',
};

const manifest = {
  schemaVersion: 2,
  companyId: ids.company,
  fixture: {
    facilityId: ids.facility,
    assetId: ids.part,
    workOrderId: ids.workOrder,
    checklistItemIds: [ids.checklist1, ids.checklist2, ids.checklist3],
    principalIds: { technician: ids.technician },
    meter: { baseReading: 100, expectedVersion: 1 },
    scenarios: {
      multiWork: {
        companyId: ids.company,
        principalId: ids.technician,
        facilityId: ids.facility,
        workOrderIds: [ids.workOrder, '00000000-0000-4000-8000-000000000009'],
        workGraphs: [
          {
            workOrderId: ids.workOrder,
            checklistItemIds: [ids.checklist1, ids.checklist2, ids.checklist3],
            assetId: ids.part,
            workOrderVersion: 1,
            expectedVersion: 1,
          },
          {
            workOrderId: '00000000-0000-4000-8000-000000000009',
            checklistItemIds: [],
            assetId: ids.part,
            workOrderVersion: 1,
            expectedVersion: 1,
          },
        ],
      },
      multipartConflict: {
        companyId: ids.company,
        principalId: ids.technician,
        facilityId: ids.facility,
        workOrderId: ids.workOrder,
        checklistItemIds: [ids.checklist1, ids.checklist2, ids.checklist3],
        assetId: ids.part,
        expectedVersion: 1,
      },
      nativeVerification: {
        baseline: {
          companyId: ids.company,
          principalId: ids.technician,
          facilityId: ids.facility,
          workOrderId: ids.workOrder,
          assetId: ids.part,
          checklistItemIds: [ids.checklist1, ids.checklist2, ids.checklist3],
          operationSet: [
            { entityId: ids.workOrder, operationType: 'WORK_ORDER_START', status: 'APPLIED', errorCode: null },
          ],
          receiptSet: { recovery: [], review: [] },
          completedBatchCount: 1,
        },
      },
    },
  },
};

function projection(overrides = {}) {
  return {
    entityType: 'WorkOrder',
    entityId: ids.workOrder,
    payload: {
      companyId: ids.company,
      principalId: ids.technician,
      facilityId: ids.facility,
      workOrderId: ids.workOrder,
      projection: 'ASSIGNED_WORK',
      baseVersion: '1',
      checklistItems: [ids.checklist1, ids.checklist2, ids.checklist3]
        .map((id, sortOrder) => ({ id, description: `Step ${sortOrder + 1}`, isCompleted: false, sortOrder })),
      meteredPartId: ids.part,
      expectedVersion: 1,
      ...overrides,
    },
  };
}

test('accepts the exact executable assigned-work projection', () => {
  assert.deepEqual(assertExecutableAssignedWorkProjection(projection(), manifest), {
    status: 'PASS',
    checklistCount: 3,
    meteredPartIdMatches: true,
    expectedVersionMatches: true,
  });
});

test('rejects projections that cannot execute the metered work flow', () => {
  for (const invalid of [
    projection({ meteredPartId: null }),
    projection({ meteredPartId: '00000000-0000-4000-8000-000000000099' }),
    projection({ expectedVersion: null }),
    projection({ expectedVersion: 2 }),
    projection({ checklistItems: [] }),
  ]) {
    assert.throws(
      () => assertExecutableAssignedWorkProjection(invalid, manifest),
      /Assigned My Work projection is not executable/,
    );
  }
});

test('requires an exact scenario projection set without cross-facility or principal drift', () => {
  const secondId = manifest.fixture.scenarios.multiWork.workOrderIds[1];
  const changes = [projection(), projection({ workOrderId: secondId })].map((value, index) => ({
    ...value,
    entityId: manifest.fixture.scenarios.multiWork.workOrderIds[index],
    payload: {
      ...value.payload,
      workOrderId: manifest.fixture.scenarios.multiWork.workOrderIds[index],
      checklistItems: index === 0 ? value.payload.checklistItems : [],
    },
  }));
  assert.deepEqual(assertExactScenarioProjectionSet(changes, manifest, 'multiWork'), {
    status: 'PASS', count: 2, facilityId: ids.facility,
  });
  assert.throws(
    () => assertExactScenarioProjectionSet([changes[0]], manifest, 'multiWork'),
    /scenario projection set is not exact/,
  );
  assert.throws(
    () => assertExactScenarioProjectionSet([
      changes[0], { ...changes[1], payload: { ...changes[1].payload, principalId: 'foreign' } },
    ], manifest, 'multiWork'),
    /scenario projection set is not exact/,
  );
  for (const invalid of [
    { ...changes[0], payload: { ...changes[0].payload, checklistItems: [
      ...changes[0].payload.checklistItems.slice(0, 2),
      { ...changes[0].payload.checklistItems[2], id: '00000000-0000-4000-8000-000000000099' },
    ] } },
    { ...changes[0], payload: { ...changes[0].payload, checklistItems: [...changes[0].payload.checklistItems].reverse() } },
    { ...changes[0], payload: { ...changes[0].payload, meteredPartId: '00000000-0000-4000-8000-000000000099' } },
    { ...changes[0], payload: { ...changes[0].payload, expectedVersion: 99 } },
    { ...changes[0], payload: { ...changes[0].payload, baseVersion: '99' } },
  ]) {
    assert.throws(
      () => assertExactScenarioProjectionSet([invalid, changes[1]], manifest, 'multiWork'),
      /scenario projection set is not exact/,
    );
  }
  assert.deepEqual(assertExactScenarioProjectionSet([projection()], manifest, 'multipartConflict'), {
    status: 'PASS', count: 1, facilityId: ids.facility,
  });
});

test('verifies scenario-specific operation and receipt sets instead of a global count', () => {
  const expected = resolveNativeScenarioExpectation(manifest, 'baseline');
  assert.deepEqual(assertExactNativeScenarioEvidence({
    operations: [{
      entityId: ids.workOrder, operationType: 'WORK_ORDER_START', status: 'APPLIED', errorCode: null,
    }],
    recoveryReceipts: [], reviewReceipts: [], completedBatchCount: 1,
  }, expected), { status: 'PASS', operations: 1, recoveryReceipts: 0, reviewReceipts: 0, completedBatches: 1 });
  assert.throws(() => assertExactNativeScenarioEvidence({
    operations: [], recoveryReceipts: [], reviewReceipts: [], completedBatchCount: 1,
  }, expected), /Native scenario operation set is not exact/);
  assert.throws(() => resolveNativeScenarioExpectation({ ...manifest, schemaVersion: 1 }, 'baseline'), /v2/);
});
