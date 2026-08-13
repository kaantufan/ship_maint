import assert from 'node:assert/strict';
import test from 'node:test';
import { assertExecutableAssignedWorkProjection } from './verify-backend-contract.mjs';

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
  companyId: ids.company,
  fixture: {
    facilityId: ids.facility,
    assetId: ids.part,
    workOrderId: ids.workOrder,
    checklistItemIds: [ids.checklist1, ids.checklist2, ids.checklist3],
    principalIds: { technician: ids.technician },
    meter: { baseReading: 100, expectedVersion: 1 },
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
