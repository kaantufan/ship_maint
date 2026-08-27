function exactChecklistIds(work, manifest) {
  return JSON.stringify(work.payload?.checklistItems?.map((item) => item.id))
    === JSON.stringify(manifest.fixture.checklistItemIds);
}

export function assertExecutableAssignedWorkProjection(work, manifest) {
  if (work.entityType !== 'WorkOrder'
      || work.entityId !== manifest.fixture.workOrderId
      || work.payload?.companyId !== manifest.companyId
      || work.payload?.principalId !== manifest.fixture.principalIds.technician
      || work.payload?.facilityId !== manifest.fixture.facilityId
      || work.payload?.workOrderId !== manifest.fixture.workOrderId
      || work.payload?.projection !== 'ASSIGNED_WORK'
      || !exactChecklistIds(work, manifest)
      || work.payload?.meteredPartId !== manifest.fixture.assetId
      || work.payload?.expectedVersion !== manifest.fixture.meter.expectedVersion) {
    throw new Error('Assigned My Work projection is not executable by the disposable metered-work flow');
  }
  return {
    status: 'PASS',
    checklistCount: work.payload.checklistItems.length,
    meteredPartIdMatches: true,
    expectedVersionMatches: true,
  };
}

function exactSortedStrings(actual, expected) {
  return Array.isArray(actual) && Array.isArray(expected)
    && JSON.stringify([...actual].sort()) === JSON.stringify([...expected].sort());
}

function scenarioWorkGraphs(manifest, scenarioName, scenario) {
  if (scenarioName === 'baseline') {
    return [{
      workOrderId: manifest.fixture.workOrderId,
      checklistItemIds: manifest.fixture.checklistItemIds,
      assetId: manifest.fixture.assetId,
      workOrderVersion: 1,
      expectedVersion: manifest.fixture.meter.expectedVersion,
    }];
  }
  if (scenarioName === 'multipartConflict') {
    return [{
      workOrderId: scenario.workOrderId,
      checklistItemIds: scenario.checklistItemIds,
      assetId: scenario.assetId,
      workOrderVersion: scenario.expectedVersion,
      expectedVersion: scenario.expectedVersion,
    }];
  }
  return scenario.workGraphs;
}

function exactScenarioProjection(change, scenario, graph) {
  return change?.entityType === 'WorkOrder'
    && change.entityId === graph.workOrderId
    && change.payload?.companyId === scenario.companyId
    && change.payload?.principalId === scenario.principalId
    && change.payload?.facilityId === scenario.facilityId
    && change.payload?.workOrderId === graph.workOrderId
    && change.payload?.projection === 'ASSIGNED_WORK'
    && change.payload?.baseVersion === String(graph.workOrderVersion)
    && Array.isArray(change.payload?.checklistItems)
    && JSON.stringify(change.payload.checklistItems.map((item) => item?.id))
      === JSON.stringify(graph.checklistItemIds)
    && change.payload?.meteredPartId === graph.assetId
    && change.payload?.expectedVersion === graph.expectedVersion;
}

export function assertExactScenarioProjectionSet(changes, manifest, scenarioName) {
  const scenario = manifest?.fixture?.scenarios?.[scenarioName];
  const expectedWorkOrderIds = Array.isArray(scenario?.workOrderIds)
    ? scenario.workOrderIds
    : typeof scenario?.workOrderId === 'string' ? [scenario.workOrderId] : null;
  const workGraphs = scenario ? scenarioWorkGraphs(manifest, scenarioName, scenario) : null;
  if (manifest?.schemaVersion !== 2 || !scenario
      || typeof scenario.companyId !== 'string'
      || typeof scenario.principalId !== 'string'
      || typeof scenario.facilityId !== 'string'
      || !expectedWorkOrderIds || expectedWorkOrderIds.length < 1
      || !Array.isArray(workGraphs) || workGraphs.length !== expectedWorkOrderIds.length
      || !exactSortedStrings(workGraphs.map((graph) => graph?.workOrderId), expectedWorkOrderIds)
      || workGraphs.some((graph) => !graph
        || !Array.isArray(graph.checklistItemIds)
        || graph.checklistItemIds.some((id) => typeof id !== 'string')
        || typeof graph.assetId !== 'string'
        || !Number.isSafeInteger(graph.workOrderVersion)
        || !Number.isSafeInteger(graph.expectedVersion))
      || !Array.isArray(changes) || !exactSortedStrings(
        changes.map((change) => change?.entityId), expectedWorkOrderIds,
      )
      || changes.some((change) => {
        const graph = workGraphs.find((candidate) => candidate.workOrderId === change?.entityId);
        return !graph || !exactScenarioProjection(change, scenario, graph);
      })) {
    throw new Error('Mobile E2E scenario projection set is not exact');
  }
  return { status: 'PASS', count: changes.length, facilityId: scenario.facilityId };
}

const operationShape = (value) => ({
  entityId: value?.entityId,
  operationType: value?.operationType,
  status: value?.status,
  errorCode: value?.errorCode ?? null,
});
const recoveryShape = (value) => ({
  originalOperationId: value?.originalOperationId,
  successorOperationId: value?.successorOperationId ?? null,
  action: value?.action,
  outcome: value?.outcome,
});
const reviewShape = (value) => ({
  workOrderId: value?.workOrderId,
  maintenanceRecordId: value?.maintenanceRecordId,
  command: value?.command,
  reviewStatus: value?.reviewStatus,
  expectedVersion: value?.expectedVersion,
});
const canonicalSet = (values, shape) => JSON.stringify(values.map(shape)
  .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right))));

export function resolveNativeScenarioExpectation(manifest, scenarioName) {
  const expectation = manifest?.fixture?.scenarios?.nativeVerification?.[scenarioName];
  if (manifest?.schemaVersion !== 2 || !expectation) {
    throw new Error('Native scenario expectation requires a fixture manifest v2 entry');
  }
  const entityIds = new Set([
    expectation.workOrderId, expectation.assetId, ...(expectation.checklistItemIds ?? []),
  ]);
  const operationsValid = Array.isArray(expectation.operationSet)
    && expectation.operationSet.every((entry) => entry && entityIds.has(entry.entityId)
      && typeof entry.operationType === 'string' && entry.operationType.length > 0
      && typeof entry.status === 'string' && entry.status.length > 0
      && (entry.errorCode === null || (typeof entry.errorCode === 'string' && entry.errorCode.length > 0)));
  const recoveryValid = Array.isArray(expectation.receiptSet?.recovery)
    && expectation.receiptSet.recovery.every((entry) => entry
      && typeof entry.originalOperationId === 'string' && entry.originalOperationId.length > 0
      && (entry.successorOperationId === null
        || (typeof entry.successorOperationId === 'string' && entry.successorOperationId.length > 0))
      && typeof entry.action === 'string' && entry.action.length > 0
      && typeof entry.outcome === 'string' && entry.outcome.length > 0);
  const reviewValid = Array.isArray(expectation.receiptSet?.review)
    && expectation.receiptSet.review.every((entry) => entry
      && entry.workOrderId === expectation.workOrderId
      && typeof entry.maintenanceRecordId === 'string' && entry.maintenanceRecordId.length > 0
      && typeof entry.command === 'string' && entry.command.length > 0
      && typeof entry.reviewStatus === 'string' && entry.reviewStatus.length > 0
      && Number.isSafeInteger(entry.expectedVersion) && entry.expectedVersion > 0);
  if (typeof expectation.companyId !== 'string' || typeof expectation.principalId !== 'string'
      || typeof expectation.facilityId !== 'string' || typeof expectation.workOrderId !== 'string'
      || typeof expectation.assetId !== 'string'
      || !Array.isArray(expectation.checklistItemIds)
      || expectation.checklistItemIds.some((id) => typeof id !== 'string')
      || !operationsValid
      || !expectation.receiptSet || !Array.isArray(expectation.receiptSet.recovery)
      || !recoveryValid || !reviewValid
      || !Number.isSafeInteger(expectation.completedBatchCount)
      || expectation.completedBatchCount < 0) {
    throw new Error('Native scenario expectation is malformed');
  }
  return expectation;
}

export function assertExactNativeScenarioEvidence(observed, expectation) {
  if (!observed || !expectation
      || canonicalSet(observed.operations ?? [], operationShape)
        !== canonicalSet(expectation.operationSet ?? [], operationShape)) {
    throw new Error('Native scenario operation set is not exact');
  }
  if (canonicalSet(observed.recoveryReceipts ?? [], recoveryShape)
        !== canonicalSet(expectation.receiptSet?.recovery ?? [], recoveryShape)
      || canonicalSet(observed.reviewReceipts ?? [], reviewShape)
        !== canonicalSet(expectation.receiptSet?.review ?? [], reviewShape)) {
    throw new Error('Native scenario receipt set is not exact');
  }
  if (observed.completedBatchCount !== expectation.completedBatchCount) {
    throw new Error('Native scenario batch set is not exact');
  }
  return {
    status: 'PASS',
    operations: observed.operations.length,
    recoveryReceipts: observed.recoveryReceipts.length,
    reviewReceipts: observed.reviewReceipts.length,
    completedBatches: observed.completedBatchCount,
  };
}
