const createWorkOrder = {
  key: 'create_work_order',
  noun: 'Work Order',
  display: {
    label: 'Create Work Order',
    description: 'Creates an idempotent work order inside an API-key-scoped facility.',
  },
  operation: {
    inputFields: [
      { key: 'title', label: 'Title', type: 'string', required: true },
      { key: 'description', label: 'Description', type: 'text' },
      { key: 'facilityId', label: 'Facility ID', type: 'string', required: true },
      { key: 'priority', label: 'Priority', type: 'string', choices: ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'], default: 'MEDIUM' },
      { key: 'equipmentId', label: 'Equipment/Part ID', type: 'string' },
      { key: 'estimatedHours', label: 'Estimated Hours', type: 'number' },
      { key: 'idempotencyKey', label: 'Idempotency Key', type: 'string', required: true, helpText: 'Immutable key for this Zap run. Zapier retries reuse this exact value.' },
    ],
    perform: async (z, bundle) => {
      const { idempotencyKey, ...body } = bundle.inputData;
      if (typeof idempotencyKey !== 'string' || idempotencyKey.trim().length === 0 || idempotencyKey.length > 200) {
        throw new Error('A stable idempotency key between 1 and 200 characters is required.');
      }
      const response = await z.request({
        url: `${bundle.authData.apiUrl.replace(/\/$/, '')}/work-orders`,
        method: 'POST',
        body,
        headers: { 'Idempotency-Key': idempotencyKey },
      });
      if (response.status >= 400) response.throwForStatus?.();
      const result = response.data?.data;
      if (!result?.workOrderId) throw new Error('Neryth create-work-order response is missing a stable workOrderId.');
      return { ...result, id: result.workOrderId };
    },
    sample: {
      id: '00000000-0000-4000-8000-000000000001',
      workOrderId: '00000000-0000-4000-8000-000000000001',
      workOrderNumber: 'WO-2026-0001',
      status: 'OPEN',
      createdAt: '2026-08-12T10:00:00Z',
    },
  },
};

module.exports = { createWorkOrder };
