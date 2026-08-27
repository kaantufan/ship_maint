const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '../..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

test('migration 14 partitions field projections by complete authorization and query scope', () => {
  const migrations = read('src/db/migrations.ts');
  assert.match(migrations, /id: 14[\s\S]*CREATE TABLE field_projection_cache/);
  for (const column of [
    'company_id', 'principal_id', 'authz_version', 'facility_id', 'device_id', 'role',
    'capability_fingerprint', 'projection_kind', 'query_hash', 'payload_hash', 'invalidated_at',
  ]) assert.match(migrations, new RegExp(`${column} (?:TEXT|INTEGER)`));
  assert.match(migrations, /field_projection_cache_monotonic_invalidation_guard/);
  assert.doesNotMatch(migrations.match(/id: 14[\s\S]*?\n\s*},\n\];/)?.[0] ?? '', /DELETE\s+FROM/i);
});

test('field projection runtime keeps forbidden paths I/O free and validates before persistence', () => {
  const cache = read('src/field/projectionCache.ts');
  assert.match(cache, /if \(!input\.authorized\) return \{ state: 'FORBIDDEN', data: null \}/);
  assert.match(cache, /MobileFieldRequestListResponseSchema/);
  assert.match(cache, /MobileAssetListResponseSchema/);
  assert.match(cache, /MobileInboxResponseSchema/);
  assert.match(cache, /redact[\s\S]*persist/i);
  assert.match(cache, /role === 'REQUESTER'[\s\S]*item\.kind === 'WORK_ORDER'[\s\S]*FieldProjectionSecurityError/);
  assert.match(cache, /MobileTransportError/);
  assert.match(cache, /payload_hash/);
});

test('query and delivery scopes include device, role, capabilities, and canonical query hash', () => {
  const queries = read('src/field/queries.ts');
  const delivery = read('src/delivery/DeliveryBridge.tsx');
  for (const dimension of ['scope.deviceId', 'scope.role', 'scope.capabilityFingerprint']) {
    assert.match(queries, new RegExp(dimension.replace('.', '\\.')));
  }
  assert.match(queries, /canonicalFieldQueryHash/);
  assert.match(delivery, /fieldAuthorizationFingerprint/);
  assert.match(delivery, /await queryClient\.cancelQueries\([\s\S]*queryClient\.removeQueries/);
});
