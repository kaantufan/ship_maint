#!/usr/bin/env node
'use strict';
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.resolve(__dirname, '..');
const CLIENT_PATHS = ['mobile/src/api/client.ts', 'mobile/package-lock.json'];
const SERVER_PATHS = ['backend/src/routes/mobile.ts', 'backend/src/services/mobileAuthService.ts', 'backend/src/services/mobileAuthorizationService.ts', 'backend/src/services/mobileSyncProtocol.ts', 'backend/src/services/mobileSyncService.ts', 'backend/src/services/mobileSyncProcessor.ts', 'backend/src/services/mobileFieldAccessService.ts', 'backend/src/services/mobileFieldOperationsService.ts', 'backend/src/workers/mobileSyncWorker.ts', 'backend/src/services/mobileAttachmentRuntime.ts', 'backend/src/services/mobileAttachmentService.ts'];
const SHARED_PATHS = ['shared/types/mobile/index.ts', 'shared/types/mobile/signing.ts', 'shared/package-lock.json'];
const PRODUCT_MIGRATION_PATHS = ['20260804231000_mobile_auth_device','20260805020000_mobile_durable_sync','20260805040000_mobile_durable_sync_remediation','20260805050000_mobile_attachment_allocation_recovery','20260805060000_mobile_attachment_cleanup_fencing','20260805070000_mobile_attachment_completion_fencing','20260805080000_mobile_attachment_provider_deadline_fencing','20260805090000_mobile_attachment_claim_phase_fencing','20260805100000_mobile_attachment_guc_removal_fencing','20260805110000_mobile_attachment_client_evidence_idempotency','20260805120000_mobile_attachment_late_recovery_fencing','20260814120000_mobile_durable_sync_operation_context'].map((name) => `backend/prisma/migrations/${name}/migration.sql`);
const KILL_SWITCHES = ['mobileAccessDisabled','offlineWritesDisabled','pushRegistrationDisabled','pushDeliveryDisabled','fieldOperationsDisabled','realtimeDisabled'];
const FEATURE_MAPPINGS = Object.freeze({ mobileAccessDisabled: 'mobileAccessDisabled', offlineWritesDisabled: 'mobileOfflineWritesDisabled', pushRegistrationDisabled: 'mobilePushRegistrationDisabled', pushDeliveryDisabled: 'mobilePushDeliveryDisabled', fieldOperationsDisabled: 'mobileFieldOperationsDisabled', realtimeDisabled: 'mobileRealtimeDisabled' });
const REVIEWED_IDENTITIES = Object.freeze({ client: { sha: '847110158f597edcac98b436e96ccc5139c434ef', digest_sha256: 'ae835e94408b7d76d4f5f6b34c7a41fbd108271814baaba0f467cfd2c716ae66' }, server: { sha: 'd71b612bc260164f7e735186274f291ea5acb76b', digest_sha256: '48e92fed26d624cfd570fb7d173623d89bf7e1c18f0427fcf36dc742b4f8db25' }, shared: { sha: '878dd1cdbe190116a083bf853b8ca8a4dbcae631', digest_sha256: '8352fd6182d615570112b0bd17525dd3a9057e3e5ca078a3650764c0207ad85a' }, migrations_tree_sha: 'e3e0945ddf89b36415a6aa8c01cf9f37d826c5cc', migrations_digest_sha256: 'ba7f6b07b3fe7538b96e4ed7b456114c23da2c9042ab195b4ff790d517a37aca' });
function sha256(value) { return crypto.createHash('sha256').update(value).digest('hex'); }
function git(root, args, buffer = false) { const value = execFileSync('git', ['-C', root, ...args], { encoding: buffer ? 'buffer' : 'utf8', stdio: ['ignore','pipe','pipe'] }); return buffer ? value : value.trim(); }
function canonical(value) { return JSON.stringify(value); }
function fileEntry(root, relativePath, commit) {
  const absolute = path.join(root, relativePath); const stat = fs.lstatSync(absolute);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`Unsafe mobile evidence path: ${relativePath}`);
  const record = git(root, ['ls-tree', commit, '--', relativePath]); const match = /^(100644|100755) blob ([0-9a-f]{40})\t/.exec(record);
  if (!match) throw new Error(`Committed mobile evidence path is absent: ${relativePath}`);
  const committed = git(root, ['cat-file','blob',match[2]], true); const working = fs.readFileSync(absolute);
  const mode = (stat.mode & 0o111) ? '100755' : '100644';
  if (mode !== match[1] || !working.equals(committed)) throw new Error(`Working mobile evidence differs from ${commit}: ${relativePath}`);
  return { path: relativePath, blob_oid: match[2], sha256: sha256(committed) };
}
function inventory(root, paths, commit) { const entries = paths.map((entry) => fileEntry(root, entry, commit)); return { sha: git(root, ['rev-parse', `${commit}:${paths[0].split('/')[0]}`]), entries, digest_sha256: sha256(canonical(entries)) }; }
function matchingBrace(source, openIndex) {
  let depth = 0;
  let state = 'code';
  for (let index = openIndex; index < source.length; index += 1) {
    const current = source[index];
    const next = source[index + 1];
    if (state === 'line-comment') { if (current === '\n') state = 'code'; continue; }
    if (state === 'block-comment') { if (current === '*' && next === '/') { state = 'code'; index += 1; } continue; }
    if (state !== 'code') {
      if (current === '\\') { index += 1; continue; }
      if (current === state) state = 'code';
      continue;
    }
    if (current === '/' && next === '/') { state = 'line-comment'; index += 1; continue; }
    if (current === '/' && next === '*') { state = 'block-comment'; index += 1; continue; }
    if (current === "'" || current === '"' || current === '`') { state = current; continue; }
    if (current === '{') depth += 1;
    if (current === '}' && --depth === 0) return index;
  }
  throw new Error('Shared strict kill-switch authority is malformed');
}
function importedNames(source, moduleName) {
  const escapedModule = moduleName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const expression = new RegExp(`import\\s*\\{([\\s\\S]*?)\\}\\s*from\\s*['"]${escapedModule}['"]`, 'g');
  const names = new Set();
  for (const match of source.matchAll(expression)) {
    for (const entry of match[1].split(',')) {
      const name = entry.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0];
      if (name) names.add(name);
    }
  }
  return names;
}
function strictKillSwitchNames(shared) {
  const declaration = /export const MobileMeResponseSchema\s*=\s*z\.object\s*\(\s*\{/.exec(shared);
  if (!declaration) throw new Error('Shared strict kill-switch authority is absent');
  const outerOpen = shared.indexOf('{', declaration.index);
  const outerClose = matchingBrace(shared, outerOpen);
  if (!/^\s*\)\.strict\(\)/.test(shared.slice(outerClose + 1))) throw new Error('Shared strict kill-switch authority is absent');
  const outerBody = shared.slice(outerOpen + 1, outerClose);
  const property = /\bkillSwitches\s*:\s*z\.object\s*\(\s*\{/.exec(outerBody);
  if (!property) throw new Error('Shared strict kill-switch authority is absent');
  const killOpen = outerBody.indexOf('{', property.index);
  const killClose = matchingBrace(outerBody, killOpen);
  if (!/^\s*\)\.strict\(\)/.test(outerBody.slice(killClose + 1))) throw new Error('Shared strict kill-switch authority is absent');
  const killBody = outerBody.slice(killOpen + 1, killClose).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const propertyPattern = /\b([A-Za-z_$][\w$]*)\s*:\s*z\.boolean\(\)\s*,?/g;
  const names = [...killBody.matchAll(propertyPattern)].map((match) => match[1]);
  if (killBody.replace(propertyPattern, '').replace(/[\s,]/g, '') !== '') throw new Error('Shared strict kill-switch authority is malformed');
  return names;
}
function assertContractSources({ client, server, serverProtocol, authorization, shared }) {
  if (!/^export const MOBILE_CURRENT_PROTOCOL_VERSION = 2;$/m.test(shared)) throw new Error('Shared protocol v2 authority is absent');
  const killSwitchNames = strictKillSwitchNames(shared);
  if (new Set(killSwitchNames).size !== KILL_SWITCHES.length
    || [...killSwitchNames].sort().join(',') !== [...KILL_SWITCHES].sort().join(',')) {
    throw new Error('Shared strict kill-switch authority is incomplete');
  }
  if (!/const MobileMeV2BaseResponseSchema\s*=\s*MobileMeResponseSchema\.extend\s*\(/.test(shared)
    || !/export const MobileMeV2ResponseSchema\s*=\s*MobileMeV2BaseResponseSchema\.superRefine\s*\(/.test(shared)
    || !/const MobileBootstrapV2BaseResponseSchema\s*=\s*MobileMeV2BaseResponseSchema\.extend\s*\(/.test(shared)
    || !/export const MobileBootstrapV2ResponseSchema\s*=\s*MobileBootstrapV2BaseResponseSchema\.superRefine\s*\(/.test(shared)) {
    throw new Error('Shared strict response schema authority is absent');
  }
  const clientImports = importedNames(client, '@neryth/shared/mobile');
  for (const name of ['MOBILE_CURRENT_PROTOCOL_VERSION', 'MobileMeResponseSchema', 'MobileMeV2ResponseSchema', 'MobileBootstrapResponseSchema', 'MobileBootstrapV2ResponseSchema']) {
    if (!clientImports.has(name) || (name.endsWith('Schema') && !new RegExp(`\\b${name}\\.parse\\s*\\(`).test(client))) {
      throw new Error(`Client shared strict response schema use is absent: ${name}`);
    }
  }
  if (!client.includes("this.fetcher(`${this.baseUrl}${path}`")
    || !/['"]x-neryth-mobile-protocol-version['"]\s*:\s*String\(requestProtocolVersion\)/.test(client)
    || !/['"`]\/api\/v1\/mobile\//.test(client)) {
    throw new Error('Client v2 header/API base contract is absent');
  }
  const serverProtocolImports = importedNames(serverProtocol, '@neryth/shared/mobile');
  if (!serverProtocolImports.has('MOBILE_CURRENT_PROTOCOL_VERSION')
    || !server.includes("req.headers['x-neryth-mobile-protocol-version']")
    || !server.includes('if (header === undefined) assertSupportedMobileProtocol(Number.NaN)')
    || !server.includes('router.use((req, res, next) =>')
    || !server.includes('const protocolVersion = requestedMobileProtocolVersion(req)')
    || !server.includes("mobileRouteProtocolPolicy(req.method, req.path) === 'CURRENT_ONLY'")
    || !server.includes('assertCurrentMobileProtocol(protocolVersion)')
    || !server.includes('assertMatchingMobileProtocol(requestedMobileProtocolVersion(req), parsed.data.protocolVersion)')) {
    throw new Error('Server mandatory mobile protocol header contract is absent');
  }
  for (const [wire, feature] of Object.entries(FEATURE_MAPPINGS)) {
    if (!authorization.includes(`${wire}: state.features.${feature} === true`)) throw new Error(`Mobile kill switch mapping is absent: ${wire}`);
  }
}
function assertContract(root, commit) {
  assertContractSources({
    client: git(root, ['show', `${commit}:mobile/src/api/client.ts`]),
    server: git(root, ['show', `${commit}:backend/src/routes/mobile.ts`]),
    serverProtocol: git(root, ['show', `${commit}:backend/src/services/mobileSyncProtocol.ts`]),
    authorization: git(root, ['show', `${commit}:backend/src/services/mobileAuthorizationService.ts`]),
    shared: git(root, ['show', `${commit}:shared/types/mobile/index.ts`]),
  });
}
function validateEvidence(evidence) { if (!evidence || evidence.status !== 'LOCAL_STATIC_CONVERGENCE_PASS' || evidence.promotion_allowed !== false || evidence.releaseAllowed !== false || evidence.product.sha !== evidence.expected_sha) throw new Error('Static mobile evidence identity is invalid'); for (const scope of ['client','server','shared']) if (evidence[scope]?.sha !== REVIEWED_IDENTITIES[scope].sha || evidence[scope]?.digest_sha256 !== REVIEWED_IDENTITIES[scope].digest_sha256) throw new Error(`Static mobile ${scope} identity differs from reviewed integration`); if (evidence.migrations?.tree_sha !== REVIEWED_IDENTITIES.migrations_tree_sha || evidence.migrations?.digest_sha256 !== REVIEWED_IDENTITIES.migrations_digest_sha256) throw new Error('Static mobile migration identity differs from reviewed integration'); return evidence; }
function auditBoundary(root = ROOT, expectedSha) { const head = git(root, ['rev-parse','HEAD']); if (expectedSha && head !== expectedSha) throw new Error('Expected SHA does not match protocol boundary HEAD'); const migrations = PRODUCT_MIGRATION_PATHS.map((entry) => fileEntry(root, entry, head)); const serverPaths = [...SERVER_PATHS, 'backend/prisma/schema.prisma', 'backend/prisma/migrations/migration_lock.toml']; assertContract(root, head); return validateEvidence({ schema_version: 2, kind: 'mobile-protocol-boundary', status: 'LOCAL_STATIC_CONVERGENCE_PASS', promotion_allowed: false, releaseAllowed: false, expected_sha: head, product: { sha: head, tree_sha: git(root, ['rev-parse', `${head}^{tree}`]) }, client: inventory(root, CLIENT_PATHS, head), server: inventory(root, serverPaths, head), shared: inventory(root, SHARED_PATHS, head), migrations: { tree_sha: git(root, ['rev-parse', `${head}:backend/prisma/migrations`]), expected: PRODUCT_MIGRATION_PATHS.length, present: migrations.length, entries: migrations, digest_sha256: sha256(canonical(migrations)) }, client_server_contract: { protocol_version: 2, protocol_header: 'x-neryth-mobile-protocol-version', api_base: '/api/v1/mobile', strict_response_schema: true, kill_switches: KILL_SWITCHES }, external_gates: Object.fromEntries(['device','artifact','signing','store'].map((gate) => [gate,{status:'BLOCKED_EXTERNAL_INPUT'}])), safety: { source_only:true, product_writes:false, device_mutations:false, secrets_logged:false } }); }
function main(argv = process.argv.slice(2)) { try { if (argv.length) throw new Error(`Unknown argument: ${argv[0]}`); process.stdout.write(`${JSON.stringify(auditBoundary(),null,2)}\n`); return 0; } catch (error) { process.stdout.write(`${JSON.stringify({schema_version:2,kind:'mobile-protocol-boundary',status:'FAILED_GUARD',promotion_allowed:false,releaseAllowed:false,reason:error.message,external_gates:Object.fromEntries(['device','artifact','signing','store'].map((gate)=>[gate,{status:'BLOCKED_EXTERNAL_INPUT'}]))})}\n`); return 2; } }
if (require.main === module) process.exitCode = main();
module.exports = { CLIENT_PATHS, SERVER_PATHS, SHARED_PATHS, PRODUCT_MIGRATION_PATHS, KILL_SWITCHES, FEATURE_MAPPINGS, REVIEWED_IDENTITIES, assertContractSources, auditBoundary, validateEvidence, main };
