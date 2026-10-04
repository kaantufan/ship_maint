const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '../..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

test('migration 14 keeps its shipped statement checksum and migration 15 hardens additively', () => {
  const migrations = read('src/db/migrations.ts');
  const migration14 = migrations.match(/id: 14,\n\s+statements: \[([\s\S]*?)\n\s+\],\n\s+},\n\s+{\n\s+id: 15,/);
  assert.ok(migration14, 'migrations 14 and 15 must remain adjacent and additive');
  const migration14Statements = [...migration14[1].matchAll(/`([\s\S]*?)`/g)].map((match) => match[1]);
  assert.equal(migration14Statements.length, 5);
  assert.equal(
    crypto.createHash('sha256').update(migration14Statements.join('\n-- statement --\n')).digest('hex'),
    '74bc3533e589bdaeee8fc997d82f97046cf7035facd9e88fde1e23495dcb4f88',
  );
  assert.doesNotMatch(migration14[1], /length\(capability_fingerprint\)=64|length\(cached_at\)=24/);

  const migration15 = migrations.match(/id: 15,\n\s+statements: \[([\s\S]*?)\n\s+\],\n\s+},\n\];/);
  assert.ok(migration15, 'migration 15 must be the additive field cache hardening migration');
  const hardenedSql = migration15[1];
  assert.match(hardenedSql, /CREATE TABLE field_projection_cache_v15/);
  assert.match(hardenedSql, /INSERT INTO field_projection_cache_v15/);
  assert.match(hardenedSql, /DROP TABLE field_projection_cache/);
  assert.match(hardenedSql, /ALTER TABLE field_projection_cache_v15 RENAME TO field_projection_cache/);
  for (const column of [
    'company_id', 'principal_id', 'authz_version', 'facility_id', 'device_id', 'role',
    'capability_fingerprint', 'projection_kind', 'query_hash', 'payload_hash', 'invalidated_at',
  ]) assert.match(hardenedSql, new RegExp(`${column} (?:TEXT|INTEGER)`));
  assert.match(hardenedSql, /field_projection_cache_scope_idx/);
  assert.match(hardenedSql, /field_projection_cache_scope_guard/);
  assert.match(hardenedSql, /field_projection_cache_monotonic_invalidation_guard/);
  assert.match(hardenedSql, /field_projection_cache_invalidated_delete_guard/);
  for (const hash of ['capability_fingerprint', 'query_hash', 'payload_hash']) {
    assert.ok(hardenedSql.includes(
      `${hash} TEXT NOT NULL CHECK (length(${hash})=64 AND ${hash} NOT GLOB '*[^0-9a-f]*')`,
    ));
  }
  assert.match(hardenedSql, /length\(payload_json\) BETWEEN 2 AND \d+/);
  assert.match(hardenedSql, /length\(cached_at\)=24 AND strftime\('%Y-%m-%dT%H:%M:%fZ',cached_at\)=cached_at/);
  assert.match(hardenedSql, /length\(invalidated_at\)=24 AND strftime\('%Y-%m-%dT%H:%M:%fZ',invalidated_at\)=invalidated_at/);
  assert.match(hardenedSql, /invalidated_at IS NULL AND invalidation_reason IS NULL/);
  assert.match(hardenedSql, /invalidated_at IS NOT NULL AND invalidation_reason IS NOT NULL/);
  assert.doesNotMatch(hardenedSql, /migration_journal/);
});

test('field projection runtime keeps forbidden paths I/O free and validates before persistence', () => {
  const cache = read('src/field/projectionCache.ts');
  assert.match(cache, /if \(!input\.authorized\) return \{ state: 'FORBIDDEN', data: null, cachedAt: null \}/);
  assert.match(cache, /MobileFieldRequestListResponseSchema/);
  assert.match(cache, /MobileAssetListResponseSchema/);
  assert.match(cache, /MobileInboxResponseSchema/);
  assert.match(cache, /redact[\s\S]*persist/i);
  assert.match(cache, /role === 'REQUESTER'[\s\S]*item\.kind === 'WORK_ORDER'[\s\S]*FieldProjectionSecurityError/);
  assert.match(cache, /MobileTransportError/);
  assert.match(cache, /payload_hash/);
  assert.match(cache, /captureStorage/);
  assert.match(cache, /isCurrent/);
  assert.match(cache, /beforePersistenceCheck/);
  assert.doesNotMatch(cache, /getDatabase/);
  assert.match(cache, /FIELD_PROJECTION_AUTHORITY_RETIRED/);
  assert.match(cache, /authorizationRevision/);
});

test('query and delivery scopes include full authorization revision, device, role, capabilities, and canonical query hash', () => {
  const queries = read('src/field/queries.ts');
  const delivery = read('src/delivery/DeliveryBridge.tsx');
  for (const dimension of ['scope.authorizationRevision', 'scope.deviceId', 'scope.role', 'scope.capabilityFingerprint']) {
    assert.match(queries, new RegExp(dimension.replace('.', '\\.')));
  }
  assert.match(delivery, /scope\.authorizationRevision/);
  assert.match(queries, /canonicalFieldQueryHash/);
  assert.match(delivery, /fieldAuthorizationFingerprint/);
  assert.match(delivery, /await queryClient\.cancelQueries\([\s\S]*queryClient\.removeQueries/);
  assert.match(queries, /const normalizedSearch = search\.trim\(\)/);
  assert.match(queries, /canonicalFieldQueryHash\(\{ limit: 50, search: normalizedSearch \}\)/);
});
