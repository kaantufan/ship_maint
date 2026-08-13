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
