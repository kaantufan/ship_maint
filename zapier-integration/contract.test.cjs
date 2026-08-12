const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = __dirname;
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');
const triggers = require('./triggers');

test('Zapier connector uses the scoped API-key boundary and keeps publish manual', () => {
  const auth = read('authentication.js');
  const index = read('index.js');
  const readme = read('README.md');
  assert.match(auth, /apiKey/);
  assert.match(auth, /apiUrl/);
  assert.match(index, /Authorization.*Bearer/);
  assert.doesNotMatch(index, /whatsapp|telemetry|ocr|sensor/i);
  assert.match(readme, /private beta/i);
  assert.match(readme, /do not publish|approval|review/i);
});

test('connector contract exposes explicit gaps instead of claiming idempotency or pagination', () => {
  const actions = read('actions.js');
  const triggers = read('triggers.js');
  assert.match(actions, /idempotency/i);
  assert.match(triggers, /dedup|cursor|pagination/i);
});

test('hook triggers reject payloads without a stable dedupe id', async () => {
  for (const trigger of Object.values(triggers)) {
    await assert.rejects(
      trigger.operation.perform({}, { cleanedRequest: { event: trigger.key } }),
      /stable dedupe id/i,
    );
  }
});

test('hook triggers preserve a stable resource id for Zapier dedupe', async () => {
  const fixtures = [
    ['workOrderCreated', { workOrderId: 'wo-created' }, 'wo-created'],
    ['workOrderCompleted', { eventId: 'evt-completed' }, 'evt-completed'],
    ['slaViolation', { id: 'sla-event' }, 'sla-event'],
    ['stockLow', { inventoryItemId: 'stock-item' }, 'stock-item'],
  ];
  for (const [name, payload, expectedId] of fixtures) {
    const [result] = await triggers[name].operation.perform({}, { cleanedRequest: payload });
    assert.equal(result.id, expectedId);
  }
});
