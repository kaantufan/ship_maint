function withStableDedupeId(payload, fallbackKeys) {
  const id = [payload.id, payload.eventId, ...fallbackKeys.map((key) => payload[key])]
    .find((value) => typeof value === 'string' && value.trim().length > 0);
  if (!id) throw new Error('Webhook payload is missing a stable dedupe id.');
  return { ...payload, id };
}

const triggers = {
  // Webhook payloads must include a stable id; Zapier uses it as the dedupe
  // cursor. The backend subscription contract must never emit an event without
  // this key; pagination is intentionally not claimed for hook triggers.
  workOrderCreated: {
    key: 'work_order_created',
    noun: 'Work Order',
    display: {
      label: 'New Work Order',
      description: 'Triggers when a new work order is created.',
    },
    operation: {
      type: 'hook',
      performSubscribe: async (z, bundle) => {
        const response = await z.request({
          url: `${bundle.authData.apiUrl}/webhooks/zapier`,
          method: 'POST',
          body: {
            event: 'work_order.created',
            targetUrl: bundle.targetUrl,
          },
        });
        return response.data;
      },
      performUnsubscribe: async (z, bundle) => {
        const response = await z.request({
          url: `${bundle.authData.apiUrl}/webhooks/zapier/${bundle.subscribeData?.id}`,
          method: 'DELETE',
        });
        return response.data;
      },
      perform: async (z, bundle) => {
        const payload = bundle.cleanedRequest || {};
        return [withStableDedupeId(payload, ['workOrderId'])];
      },
      sample: {
        id: 'wo-123',
        title: 'Sample Work Order',
        description: 'Maintenance required',
        status: 'OPEN',
        priority: 'HIGH',
        facility: 'Facility A',
        createdAt: '2026-04-09T12:00:00Z',
      },
    },
  },

  workOrderCompleted: {
    key: 'work_order_completed',
    noun: 'Work Order',
    display: {
      label: 'Work Order Completed',
      description: 'Triggers when a work order is marked as completed.',
    },
    operation: {
      type: 'hook',
      performSubscribe: async (z, bundle) => {
        const response = await z.request({
          url: `${bundle.authData.apiUrl}/webhooks/zapier`,
          method: 'POST',
          body: {
            event: 'work_order.completed',
            targetUrl: bundle.targetUrl,
          },
        });
        return response.data;
      },
      performUnsubscribe: async (z, bundle) => {
        const response = await z.request({
          url: `${bundle.authData.apiUrl}/webhooks/zapier/${bundle.subscribeData?.id}`,
          method: 'DELETE',
        });
        return response.data;
      },
      perform: async (z, bundle) => {
        const payload = bundle.cleanedRequest || {};
        return [withStableDedupeId(payload, ['workOrderId'])];
      },
      sample: {
        id: 'wo-123',
        title: 'Sample Work Order',
        status: 'COMPLETED',
        completedAt: '2026-04-09T14:00:00Z',
        completedBy: 'John Doe',
      },
    },
  },

  slaViolation: {
    key: 'sla_violation',
    noun: 'SLA',
    display: {
      label: 'SLA Violation',
      description: 'Triggers when an SLA is violated.',
    },
    operation: {
      type: 'hook',
      performSubscribe: async (z, bundle) => {
        const response = await z.request({
          url: `${bundle.authData.apiUrl}/webhooks/zapier`,
          method: 'POST',
          body: {
            event: 'sla.violation',
            targetUrl: bundle.targetUrl,
          },
        });
        return response.data;
      },
      performUnsubscribe: async (z, bundle) => {
        const response = await z.request({
          url: `${bundle.authData.apiUrl}/webhooks/zapier/${bundle.subscribeData?.id}`,
          method: 'DELETE',
        });
        return response.data;
      },
      perform: async (z, bundle) => {
        const payload = bundle.cleanedRequest || {};
        return [withStableDedupeId(payload, ['workOrderId'])];
      },
      sample: {
        workOrderId: 'wo-123',
        workOrderTitle: 'Sample Work Order',
        slaType: 'Response Time',
        targetHours: 4,
        actualHours: 6,
        violationTime: '2026-04-09T18:00:00Z',
      },
    },
  },

  stockLow: {
    key: 'stock_low',
    noun: 'Stock',
    display: {
      label: 'Low Stock Alert',
      description: 'Triggers when inventory item stock is below minimum.',
    },
    operation: {
      type: 'hook',
      performSubscribe: async (z, bundle) => {
        const response = await z.request({
          url: `${bundle.authData.apiUrl}/webhooks/zapier`,
          method: 'POST',
          body: {
            event: 'stock.low',
            targetUrl: bundle.targetUrl,
          },
        });
        return response.data;
      },
      performUnsubscribe: async (z, bundle) => {
        const response = await z.request({
          url: `${bundle.authData.apiUrl}/webhooks/zapier/${bundle.subscribeData?.id}`,
          method: 'DELETE',
        });
        return response.data;
      },
      perform: async (z, bundle) => {
        const payload = bundle.cleanedRequest || {};
        return [withStableDedupeId(payload, ['inventoryItemId'])];
      },
      sample: {
        inventoryItemId: 'inv-123',
        itemName: 'Oil Filter',
        currentStock: 3,
        minimumStock: 10,
        recommendedOrder: 20,
      },
    },
  },
};

module.exports = triggers;
