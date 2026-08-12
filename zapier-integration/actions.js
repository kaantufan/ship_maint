const actions = {
  createWorkOrder: {
    key: 'create_work_order',
    noun: 'Work Order',
    display: {
      label: 'Create Work Order',
      description: 'Creates a new work order in Neryth.',
    },
    operation: {
      inputFields: [
        { key: 'title', label: 'Title', type: 'string', required: true },
        { key: 'description', label: 'Description', type: 'text' },
        { key: 'facilityId', label: 'Facility ID', type: 'string', required: true },
        { key: 'priority', label: 'Priority', type: 'string', choices: ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'], default: 'MEDIUM' },
        { key: 'partId', label: 'Part ID', type: 'string' },
        { key: 'assignedToId', label: 'Assign To (User ID)', type: 'string' },
        { key: 'dueDate', label: 'Due Date', type: 'datetime' },
        { key: 'idempotencyKey', label: 'Idempotency Key', type: 'string', required: true, helpText: 'Stable key reused for a retry of the same action.' },
      ],
      perform: async (z, bundle) => {
        const response = await z.request({
          url: `${bundle.authData.apiUrl}/work-orders`,
          method: 'POST',
          body: bundle.inputData,
          headers: { 'Idempotency-Key': bundle.inputData.idempotencyKey },
        });
        return response.data;
      },
      sample: {
        id: 'wo-123',
        title: 'New Work Order',
        status: 'OPEN',
        priority: 'HIGH',
        createdAt: '2026-04-09T12:00:00Z',
      },
    },
  },

  updateWorkOrderStatus: {
    key: 'update_work_order_status',
    noun: 'Work Order',
    display: {
      label: 'Update Work Order Status',
      description: 'Updates the status of an existing work order.',
    },
    operation: {
      inputFields: [
        { key: 'workOrderId', label: 'Work Order ID', type: 'string', required: true },
        { key: 'status', label: 'New Status', type: 'string', required: true, choices: ['OPEN', 'IN_PROGRESS', 'ON_HOLD', 'COMPLETED', 'CANCELLED'] },
        { key: 'idempotencyKey', label: 'Idempotency Key', type: 'string', required: true, helpText: 'Stable key reused for a retry of the same action.' },
      ],
      perform: async (z, bundle) => {
        const response = await z.request({
          url: `${bundle.authData.apiUrl}/work-orders/${bundle.inputData.workOrderId}/status`,
          method: 'PATCH',
          body: { status: bundle.inputData.status },
          headers: { 'Idempotency-Key': bundle.inputData.idempotencyKey },
        });
        return response.data;
      },
      sample: {
        id: 'wo-123',
        title: 'Updated Work Order',
        status: 'IN_PROGRESS',
        updatedAt: '2026-04-09T12:30:00Z',
      },
    },
  },
};

module.exports = actions;
