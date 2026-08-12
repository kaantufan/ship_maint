function requireStableIds(rows) {
  if (!Array.isArray(rows)) throw new Error('Neryth work-order response must contain an array.');
  return rows.map((row) => {
    if (!row || typeof row.id !== 'string' || row.id.trim().length === 0) {
      throw new Error('Neryth work-order polling result is missing a stable id.');
    }
    return row;
  });
}

const workOrderCreated = {
  key: 'work_order_created',
  noun: 'Work Order',
  display: {
    label: 'New Work Order',
    description: 'Triggers when a new work order appears inside the API key facility scope.',
  },
  operation: {
    type: 'polling',
    canPaginate: true,
    inputFields: [
      { key: 'facilityId', label: 'Facility ID', type: 'string', required: false, helpText: 'Optional; must be inside the API key facility scope.' },
    ],
    perform: async (z, bundle) => {
      const params = {
        page: (bundle.meta?.page ?? 0) + 1,
        limit: 50,
        ...(bundle.inputData?.facilityId ? { facilityId: bundle.inputData.facilityId } : {}),
      };
      const response = await z.request({
        url: `${bundle.authData.apiUrl.replace(/\/$/, '')}/work-orders`,
        method: 'GET',
        params,
      });
      if (response.status >= 400) response.throwForStatus?.();
      return requireStableIds(response.data?.data);
    },
    sample: {
      id: '00000000-0000-4000-8000-000000000001',
      workOrderNumber: 'WO-2026-0001',
      title: 'Inspect main pump',
      status: 'OPEN',
      priority: 'HIGH',
      facilityId: '00000000-0000-4000-8000-000000000002',
      createdAt: '2026-08-12T10:00:00Z',
    },
  },
};

module.exports = { workOrderCreated, requireStableIds };
