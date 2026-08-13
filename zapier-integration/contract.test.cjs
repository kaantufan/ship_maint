const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = __dirname;
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');

test('connector has a reproducible current runtime lock and no publish script', () => {
  const pkg = require('./package.json');
  const lock = require('./package-lock.json');
  assert.equal(lock.lockfileVersion, 3);
  assert.equal(pkg.dependencies['zapier-platform-core'], '19.1.0');
  assert.equal(pkg.devDependencies?.['zapier-platform-cli'], undefined);
  assert.equal(pkg.scripts.push, undefined);
  assert.equal(lock.packages[''].dependencies['zapier-platform-core'], '19.1.0');
  assert.equal(lock.packages[''].devDependencies?.['zapier-platform-cli'], undefined);
  assert.equal(lock.packages['node_modules/zapier-platform-cli'], undefined);
  assert.match(pkg.scripts.test, /validate-local\.cjs/);
  assert.doesNotMatch(pkg.scripts.test, /\|\|\s*true|;\s*true/);
});

test('local schema validation uses the runtime core without executing a release CLI', () => {
  const source = read('validate-local.cjs');
  assert.match(source, /createAppHandler/);
  assert.match(source, /command: 'validate'/);
  assert.doesNotMatch(source, /spawn|exec|node_modules.*\.bin|zapier-platform-cli/);
});

test('connector exposes only routes implemented by the scoped external API', () => {
  const app = require('./index');
  const source = [read('authentication.js'), read('triggers.js'), read('actions.js')].join('\n');
  assert.deepEqual(Object.keys(app.triggers), ['work_order_created']);
  assert.deepEqual(Object.keys(app.creates), ['create_work_order']);
  assert.doesNotMatch(source, /\/webhooks\/zapier|\/status(?:['"`/])/);
  assert.doesNotMatch(source, /whatsapp|telemetry|ocr|sensor|payment/i);
});

test('authentication proves tenant identity, permissions and facility scope without using health', async () => {
  const authentication = require('./authentication');
  let request;
  const result = await authentication.test({
    request: async (options) => {
      request = options;
      return { status: 200, data: { success: true, data: {
        tenantId: 'tenant-1', apiKeyId: 'key-1', name: 'Zapier',
        permissions: ['read:work-orders'], facilityIds: ['facility-1'],
      } } };
    },
  }, { authData: { apiUrl: 'https://api.example.test/api/external', apiKey: 'gemi_redacted' } });
  assert.equal(request.url, 'https://api.example.test/api/external/auth');
  assert.equal(result.tenantId, 'tenant-1');
  assert.deepEqual(result.permissions, ['read:work-orders']);
  assert.deepEqual(result.facilityIds, ['facility-1']);
  assert.doesNotMatch(JSON.stringify(result), /gemi_|authorization|secret|keyHash/i);
  await assert.rejects(
    authentication.test({ request: async () => ({ status: 200, data: { success: true, data: {
      tenantId: 'tenant-1', permissions: [], facilityIds: ['facility-1'],
    } } }) }, { authData: { apiUrl: 'https://api.example.test/api/external', apiKey: 'gemi_redacted' } }),
    /permissions.*facility scope/i,
  );
  await assert.rejects(
    authentication.test({ request: async () => ({ status: 200, data: {} }) }, { authData: { apiUrl: 'http://127.0.0.1/api/external', apiKey: 'gemi_redacted' } }),
    /valid HTTPS URL/i,
  );
});

test('poll trigger paginates the real work-order route and enforces stable dedupe ids', async () => {
  const trigger = require('./triggers').workOrderCreated;
  let request;
  const rows = [{ id: 'wo-2', createdAt: '2026-08-12T10:00:00Z' }, { id: 'wo-1', createdAt: '2026-08-12T09:00:00Z' }];
  const result = await trigger.operation.perform({
    request: async (options) => { request = options; return { status: 200, data: { success: true, data: rows, pagination: { page: 2, totalPages: 3 } } }; },
  }, { authData: { apiUrl: 'https://api.example.test/api/external' }, inputData: { facilityId: 'facility-1' }, meta: { page: 1 } });
  assert.equal(request.url, 'https://api.example.test/api/external/work-orders');
  assert.deepEqual(request.params, { page: 2, limit: 50, facilityId: 'facility-1' });
  assert.equal(trigger.operation.canPaginate, true);
  assert.deepEqual(result.map(({ id }) => id), ['wo-2', 'wo-1']);
  await assert.rejects(
    trigger.operation.perform({ request: async () => ({ status: 200, data: { success: true, data: [{ title: 'missing id' }] } }) }, { authData: { apiUrl: 'https://api.example.test/api/external' }, inputData: {}, meta: { page: 0 } }),
    /stable id/i,
  );
});

test('create action reuses caller idempotency key across retries and never puts it in the body', async () => {
  const action = require('./actions').createWorkOrder;
  const requests = [];
  const z = { request: async (options) => { requests.push(options); return { status: 201, data: { success: true, data: { workOrderId: 'wo-1' } } }; } };
  const bundle = {
    authData: { apiUrl: 'https://api.example.test/api/external' },
    inputData: { title: 'Inspect pump', facilityId: 'facility-1', priority: 'HIGH', idempotencyKey: 'zap-run-immutable-1' },
  };
  await action.operation.perform(z, bundle);
  await action.operation.perform(z, bundle);
  assert.equal(requests[0].url, 'https://api.example.test/api/external/work-orders');
  assert.equal(requests[0].headers['Idempotency-Key'], 'zap-run-immutable-1');
  assert.equal(requests[1].headers['Idempotency-Key'], 'zap-run-immutable-1');
  assert.equal(requests[0].body.idempotencyKey, undefined);
});

test('HTTP classification retries only 429/5xx with bounded delay and leaves validation 4xx non-retryable', () => {
  const { afterResponse } = require('./http');
  class ThrottledError extends Error { constructor(message, delay) { super(message); this.delay = delay; } }
  const z = { errors: { ThrottledError } };
  const response = (status, retryAfter) => ({
    status,
    getHeader: (name) => name.toLowerCase() === 'retry-after' ? retryAfter : undefined,
    throwForStatus() { throw new Error(`HTTP ${status}`); },
  });
  assert.throws(() => afterResponse(response(429, '9999'), z), (error) => error instanceof ThrottledError && error.delay === 300);
  assert.throws(() => afterResponse(response(503), z), (error) => error instanceof ThrottledError && error.delay === 30);
  assert.throws(() => afterResponse(response(422), z), /HTTP 422/);
  assert.equal(afterResponse(response(204), z).status, 204);
});
