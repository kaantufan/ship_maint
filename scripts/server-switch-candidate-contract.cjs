#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const fixtureContract = require('./server-switch-candidate-fixture.cjs');
const originContract = require('./server-switch-origin-exception.cjs');
const runtimeProducerContract = require('./produce-admin-control-plane-runtime-acceptance.cjs');

const PROFILE = 'server-switch-candidate-100vu';
const IMAGE_RE = /^sha256:[0-9a-f]{64}$/;
const SHA_RE = /^[0-9a-f]{40}$/;
const HEX64_RE = /^[0-9a-f]{64}$/;
const NONCE_RE = /^[0-9a-f]{32}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HOST_KEY_RE = /^SHA256:[A-Za-z0-9+/]{43}$/;
const JWT_RE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const WHOLE_SECOND = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const TARGET_KEYS = ['origin', 'hostname', 'ip', 'sourceIp', 'sshAlias', 'deployUser', 'repoPath',
  'stateDir', 'knownHostsFile', 'hostKeyFingerprint'];
const REQUEST_KEYS = ['schemaVersion', 'profile', 'expectedSha', 'target', 'images', 'workload',
  'fixtureRunNonce', 'ownerIpv4'];
const COMMISSION_ARTIFACTS = Object.freeze([
  ['samplerWrapper', '/usr/local/libexec/neryth-gate/run-server-switch-candidate-resource-sample', 0o500],
  ['samplerWrapperInternal', '/usr/local/libexec/neryth-gate/run-server-switch-candidate-resource-sample.cjs', 0o500],
  ['originGuard', '/usr/local/libexec/neryth-gate/server-switch-origin-guard', 0o500],
  ['originGuardInternal', '/usr/local/libexec/neryth-gate/server-switch-origin-guard.cjs', 0o500],
  ['evidenceExporter', '/usr/local/libexec/neryth-gate/export-server-switch-candidate-evidence', 0o500],
  ['evidenceExporterInternal', '/usr/local/libexec/neryth-gate/export-server-switch-candidate-evidence.cjs', 0o500],
  ['runtimeFinalizer', '/usr/local/libexec/neryth-gate/finalize-admin-runtime-acceptance-signature', 0o500],
  ['runtimeFinalizerInternal', '/usr/local/libexec/neryth-gate/finalize-admin-runtime-acceptance-signature.cjs', 0o500],
  ['sudoers', '/etc/sudoers.d/neryth-server-switch-candidate', 0o440],
  ['composeConfig', '/usr/local/libexec/neryth-gate/docker-compose.prod.yml', 0o600],
  ['dockerConfig', '/etc/neryth/docker-cli/config.json', 0o600],
  ['adminTransfer', '/usr/local/libexec/neryth-admin-control-plane-transfer', 0o500],
  ['adminTransferInternal', '/usr/local/libexec/neryth-gate/neryth-admin-control-plane-transfer.cjs', 0o500],
  ['adminSudoers', '/etc/sudoers.d/neryth-admin-control-plane-transfer', 0o440],
  ['commission-trust', '/etc/neryth/runtime-authority-commission.allowed_signers', 0o600],
  ['fixtureWrapper', '/usr/local/libexec/neryth-gate/run-server-switch-candidate-fixture', 0o500],
  ['fixtureWrapperInternal', '/usr/local/libexec/neryth-gate/run-server-switch-candidate-fixture.cjs', 0o500],
  ['fixtureContract', '/usr/local/libexec/neryth-gate/server-switch-candidate-fixture-contract.cjs', 0o500],
]);

function invariant(condition, message) {
  if (!condition) throw new Error(message);
}

function exactKeys(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).join('\0') === keys.join('\0');
}

function rejectSensitive(value, location = '$') {
  const sensitiveName = /(?:secret|password|token|credential|api.?key|private.?key|database.?url)$/i;
  if (Array.isArray(value)) return value.forEach((child, index) => rejectSensitive(child, `${location}[${index}]`));
  if (value !== null && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      invariant(!sensitiveName.test(key), `sensitive request field is forbidden at ${location}.${key}`);
      rejectSensitive(child, `${location}.${key}`);
    }
  } else if (typeof value === 'string') {
    invariant(!/\bsk-[A-Za-z0-9_-]+|postgres(?:ql)?:\/\/|-----BEGIN |[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/i.test(value),
      `sensitive request value is forbidden at ${location}`);
  }
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function canonicalBytes(value) {
  return Buffer.from(`${JSON.stringify(value)}\n`, 'utf8');
}

function readCanonicalEvidence(file, label) {
  const bytes = fs.readFileSync(file);
  const value = JSON.parse(bytes);
  invariant(canonicalBytes(value).equals(bytes), `${label} is not canonical JSON`);
  rejectSensitive(value, `$${label}`);
  return { bytes, value };
}

function validateAllowedSigners(bytes, principal, label) {
  invariant(bytes.length > 0 && bytes.length <= 131072, `${label} is missing or oversized`);
  const lines = bytes.toString('utf8').split(/\r?\n/).filter(Boolean);
  invariant(lines.length === 1, `${label} must contain exactly one authority`);
  const fields = lines[0].split(/\s+/);
  invariant(fields.length === 3 && fields[0] === principal && fields[1] === 'ssh-ed25519'
    && /^[A-Za-z0-9+/]+={0,2}$/.test(fields[2]), `${label} authority is invalid`);
}

function validateOriginAuthority(value) {
  invariant(exactKeys(value, ['sourceTree', 'installReceiptSha256', 'commissionId', 'commissionReceiptSha256'])
    && SHA_RE.test(value.sourceTree || '') && HEX64_RE.test(value.installReceiptSha256 || '')
    && HEX64_RE.test(value.commissionId || '') && HEX64_RE.test(value.commissionReceiptSha256 || ''),
  'candidate origin commission authority is invalid');
  return value;
}

function validateCommissionBundle(preflightPath, commissionReceiptPath, commissionSignaturePath,
  commissionTrustPath, installReceiptPath, installSignaturePath, installTrustPath, expectedSha) {
  const preflightEvidence = readCanonicalEvidence(preflightPath, '.commissionPreflight');
  const commissionEvidence = readCanonicalEvidence(commissionReceiptPath, '.commissionReceipt');
  const installEvidence = readCanonicalEvidence(installReceiptPath, '.installReceipt');
  const commissionSignature = fs.readFileSync(commissionSignaturePath);
  const commissionTrust = fs.readFileSync(commissionTrustPath);
  const installSignature = fs.readFileSync(installSignaturePath);
  const installTrust = fs.readFileSync(installTrustPath);
  invariant(commissionSignature.length > 0 && commissionSignature.length <= 131072,
    'runtime commission signature is missing or oversized');
  invariant(installSignature.length > 0 && installSignature.length <= 131072,
    'runtime install signature is missing or oversized');
  validateAllowedSigners(commissionTrust, 'neryth-runtime-authority-commission-v1',
    'runtime commission allowed_signers');
  validateAllowedSigners(installTrust, 'neryth-runtime-acceptance-installer-v1',
    'runtime install allowed_signers');
  const preflight = preflightEvidence.value;
  const commission = commissionEvidence.value;
  const install = installEvidence.value;
  const artifactKeys = ['kind', 'path', 'sha256', 'bytes', 'mode'];
  invariant(exactKeys(preflight, ['schemaVersion', 'kind', 'tool', 'releaseSha', 'sourceTree',
    'installReceiptSha256', 'commissionId', 'commissionReceiptSha256', 'artifactCount', 'artifacts', 'ready'])
    && preflight.schemaVersion === 1 && preflight.kind === 'neryth-runtime-authority-preflight'
    && preflight.tool === 'evidence-exporter' && preflight.releaseSha === expectedSha
    && SHA_RE.test(preflight.sourceTree || '') && HEX64_RE.test(preflight.installReceiptSha256 || '')
    && HEX64_RE.test(preflight.commissionId || '') && HEX64_RE.test(preflight.commissionReceiptSha256 || '')
    && preflight.ready === true && preflight.artifactCount === 32
    && Array.isArray(preflight.artifacts) && preflight.artifacts.length === 32,
  'runtime authority preflight identity is invalid');
  invariant(exactKeys(commission, ['schemaVersion', 'kind', 'releaseSha', 'sourceTree',
    'installReceiptSha256', 'commissionId', 'installedAt', 'moveAuthority', 'artifacts'])
    && commission.schemaVersion === 1 && commission.kind === 'neryth-runtime-authority-commission'
    && commission.releaseSha === expectedSha && commission.sourceTree === preflight.sourceTree
    && commission.installReceiptSha256 === preflight.installReceiptSha256
    && commission.commissionId === preflight.commissionId
    && WHOLE_SECOND.test(commission.installedAt || '') && Array.isArray(commission.artifacts)
    && commission.artifacts.length === 32,
  'runtime authority commission receipt identity is invalid');
  invariant(exactKeys(commission.moveAuthority, ['platform', 'path', 'realPath', 'sha256', 'bytes',
    'mode', 'uid', 'gid', 'dev', 'ino', 'nlink', 'noReplaceMechanism', 'noReplaceProbe'])
    && commission.moveAuthority.platform === 'linux'
    && commission.moveAuthority.path === '/usr/bin/mv'
    && commission.moveAuthority.realPath === '/usr/bin/mv'
    && HEX64_RE.test(commission.moveAuthority.sha256 || '')
    && Number.isSafeInteger(commission.moveAuthority.bytes) && commission.moveAuthority.bytes > 0
    && commission.moveAuthority.uid === 0 && Number.isSafeInteger(commission.moveAuthority.gid)
    && /^\d+$/.test(commission.moveAuthority.dev || '')
    && /^\d+$/.test(commission.moveAuthority.ino || '') && commission.moveAuthority.nlink === 1
    && commission.moveAuthority.noReplaceMechanism === 'gnu-mv-n-renameat2-noreplace'
    && commission.moveAuthority.noReplaceProbe === 'PASS_DESTINATION_INSERTION_RACE',
  'runtime authority atomic move binding is invalid');
  invariant(sha256(commissionEvidence.bytes) === preflight.commissionReceiptSha256,
    'runtime authority commission receipt hash changed');
  invariant(exactKeys(install, ['schemaVersion', 'kind', 'releaseSha', 'sourceRoot', 'sourceTree',
    'installedAt', 'files']) && install.schemaVersion === 1
    && install.kind === 'neryth-runtime-acceptance-install' && install.releaseSha === expectedSha
    && install.sourceRoot === `/srv/neryth-rehearsals/${expectedSha}/source`
    && install.sourceTree === commission.sourceTree && install.installedAt === commission.installedAt
    && exactKeys(install.files, ['producer', 'observer', 'sampler']),
  'runtime install receipt identity is invalid');
  for (const [kind, expectedPath] of [
    ['producer', '/usr/local/libexec/neryth-gate/produce-admin-control-plane-runtime-acceptance.cjs'],
    ['observer', '/usr/local/libexec/neryth-gate/neryth-admin-runtime-observer.cjs'],
    ['sampler', '/usr/local/libexec/neryth-gate/sample-server-switch-candidate-resources.sh'],
  ]) {
    const binding = install.files[kind];
    invariant(exactKeys(binding, ['path', 'sha256', 'bytes']) && binding.path === expectedPath
      && HEX64_RE.test(binding.sha256 || '') && Number.isSafeInteger(binding.bytes) && binding.bytes > 0,
    `runtime install ${kind} binding is invalid`);
  }
  invariant(sha256(installEvidence.bytes) === commission.installReceiptSha256,
    'runtime install receipt hash changed');
  const seenKinds = new Set(); const seenPaths = new Set();
  for (const artifact of commission.artifacts) {
    invariant(exactKeys(artifact, artifactKeys) && typeof artifact.kind === 'string'
      && path.isAbsolute(artifact.path || '') && HEX64_RE.test(artifact.sha256 || '')
      && Number.isSafeInteger(artifact.bytes) && artifact.bytes > 0
      && [0o440, 0o500, 0o600].includes(artifact.mode),
    'runtime authority artifact binding is invalid');
    invariant(!seenKinds.has(artifact.kind) && !seenPaths.has(artifact.path),
      'runtime authority artifact bindings are duplicated');
    seenKinds.add(artifact.kind); seenPaths.add(artifact.path);
  }
  invariant(JSON.stringify(preflight.artifacts) === JSON.stringify(commission.artifacts),
    'runtime authority live artifact bindings differ from the commission receipt');
  const plan = { schemaVersion: 1, kind: 'neryth-runtime-authority-commission-plan',
    releaseSha: expectedSha, sourceTree: commission.sourceTree,
    installReceiptSha256: commission.installReceiptSha256,
    moveAuthority: commission.moveAuthority, artifacts: commission.artifacts };
  invariant(sha256(canonicalBytes(plan)) === commission.commissionId,
    'runtime authority commissionId is invalid');
  const commissionedAuthorities = COMMISSION_ARTIFACTS.map(([kind, expectedPath, mode]) => {
    const artifact = commission.artifacts.find((item) => item.kind === kind);
    invariant(artifact && artifact.path === expectedPath && artifact.mode === mode,
      `commissioned ${kind} authority is missing or wrong`);
    return artifact;
  });
  const fixtureContractBinding = commission.artifacts.find((item) => item.kind === 'fixtureContract');
  const fixtureContractPath = require.resolve('./server-switch-candidate-fixture-contract.cjs');
  const fixtureContractBytes = fs.readFileSync(fixtureContractPath);
  invariant(fixtureContractBinding.sha256 === sha256(fixtureContractBytes)
    && fixtureContractBinding.bytes === fixtureContractBytes.length,
  'commissioned fixture contract differs from the exact candidate release bytes');
  const commissionTrustBinding = commission.artifacts.find((item) => item.kind === 'commission-trust');
  invariant(commissionTrustBinding?.path === '/etc/neryth/runtime-authority-commission.allowed_signers'
    && commissionTrustBinding.mode === 0o600 && commissionTrustBinding.sha256 === sha256(commissionTrust)
    && commissionTrustBinding.bytes === commissionTrust.length,
  'commission trust root is not bound by the signed authority receipt');
  return { preflightSha256: sha256(preflightEvidence.bytes), sourceTree: commission.sourceTree,
    commissionReceiptSha256: sha256(commissionEvidence.bytes), commissionId: commission.commissionId,
    commissionReceiptSignatureSha256: sha256(commissionSignature),
    commissionTrustSha256: sha256(commissionTrust),
    installReceiptSha256: sha256(installEvidence.bytes),
    installReceiptSignatureSha256: sha256(installSignature), installTrustSha256: sha256(installTrust),
    commissionedAuthorities };
}

function validateManifest(manifest, expectedSha) {
  invariant(manifest && manifest.schemaVersion === 1, 'candidate manifest schemaVersion must be 1');
  invariant(manifest.profile === PROFILE, `candidate profile must be ${PROFILE}`);
  invariant(SHA_RE.test(expectedSha), 'expected SHA must be lowercase 40-hex');
  invariant(manifest.expectedSha === expectedSha, 'candidate manifest SHA mismatch');
  invariant(manifest.target && typeof manifest.target === 'object', 'candidate target is missing');
  invariant(exactKeys(manifest.target, TARGET_KEYS), 'candidate target keys or order are invalid');
  rejectSensitive(manifest.target, '$.target');
  const origin = new URL(manifest.target.origin);
  invariant(origin.protocol === 'https:' && origin.pathname === '/' && !origin.search && !origin.hash,
    'candidate target origin must be a credential-free HTTPS origin');
  invariant(origin.username === '' && origin.password === '', 'candidate target origin must not contain credentials');
  invariant(origin.hostname === manifest.target.hostname, 'candidate target hostname must match its origin');
  invariant(origin.href === 'https://app.neryth.com/' && manifest.target.hostname === 'app.neryth.com',
    'candidate target must use the canonical app origin');
  invariant(net.isIPv4(manifest.target.ip), 'candidate target must use a pinned IPv4 address');
  invariant(net.isIPv4(manifest.target.sourceIp) && manifest.target.sourceIp !== manifest.target.ip,
    'candidate target must bind the distinct pre-DNS source IPv4');
  invariant(/^[A-Za-z0-9._-]+$/.test(manifest.target.sshAlias || ''), 'candidate SSH alias is invalid');
  invariant(manifest.target.deployUser === 'nerythdeploy', 'candidate deploy user is not canonical');
  invariant(manifest.target.repoPath === `/srv/neryth-rehearsals/${expectedSha}/source`,
    'candidate repository path is not the root-owned exact release source');
  invariant(manifest.target.stateDir === '/home/nerythdeploy/.local/state/neryth', 'candidate state path is not canonical');
  invariant(path.isAbsolute(manifest.target.knownHostsFile || ''), 'candidate known-hosts file must be absolute');
  invariant(HOST_KEY_RE.test(manifest.target.hostKeyFingerprint || ''), 'candidate host-key fingerprint is invalid');

  invariant(manifest.images && Object.keys(manifest.images).sort().join(',') === 'backend,frontend,worker',
    'candidate image set must contain exactly backend, frontend, and worker');
  for (const service of ['backend', 'worker', 'frontend']) {
    invariant(IMAGE_RE.test(manifest.images[service]), `candidate ${service} image ID is invalid`);
  }

  invariant(JSON.stringify(manifest.workload) === JSON.stringify({
    virtualUsers: 100,
    soakDurationSeconds: 1800,
    staticPaths: ['/', '/login'],
    apiHealthVirtualUser: 0,
    apiHealthEveryIterations: 10,
  }), 'candidate public/readiness workload is not immutable');

  const hostile = manifest.hostile;
  invariant(exactKeys(hostile, ['tenant', 'facility', 'rbac'])
    && exactKeys(hostile.tenant, ['accessToken', 'technicianAccessToken', 'deleteAuthorizedAccessToken',
      'authorizedFacilityId', 'foreignWorkOrderId'])
    && exactKeys(hostile.facility, ['accessToken', 'foreignWorkOrderId'])
    && exactKeys(hostile.rbac, ['viewerAccessToken']), 'candidate hostile probe shape is invalid');
  invariant(JWT_RE.test(hostile.tenant?.accessToken || '')
    && JWT_RE.test(hostile.tenant?.technicianAccessToken || '')
    && JWT_RE.test(hostile.tenant?.deleteAuthorizedAccessToken || '')
    && UUID_RE.test(hostile.tenant?.authorizedFacilityId || '')
    && typeof hostile.tenant.foreignWorkOrderId === 'string'
    && hostile.tenant.foreignWorkOrderId.length > 0, 'candidate tenant probe is incomplete');
  invariant(JWT_RE.test(hostile.facility?.accessToken || '') && typeof hostile.facility.foreignWorkOrderId === 'string'
    && hostile.facility.foreignWorkOrderId.length > 0, 'candidate facility probe is incomplete');
  invariant(JWT_RE.test(hostile.rbac?.viewerAccessToken || ''), 'candidate RBAC probe is incomplete');
  const evidence = manifest.evidence;
  invariant(evidence && HEX64_RE.test(evidence.fixtureAttestationSha256 || '')
    && HEX64_RE.test(evidence.fixtureObservationSha256 || '')
    && Number.isFinite(Date.parse(evidence.fixtureObservedAt))
    && HEX64_RE.test(evidence.fixtureStateDigest || '') && NONCE_RE.test(evidence.fixtureRunNonce || '')
    && HEX64_RE.test(evidence.requestSha256 || ''),
  'candidate fixture evidence is incomplete');
  invariant(HEX64_RE.test(evidence.originApplyReceiptSha256 || '')
    && HEX64_RE.test(evidence.originActiveObservationSha256 || '')
    && Number.isFinite(Date.parse(evidence.originActiveObservedAt))
    && HEX64_RE.test(evidence.originOriginalConfigSha256 || '')
    && HEX64_RE.test(evidence.originOverrideConfigSha256 || '')
    && validateOriginAuthority(evidence.originAuthority)
    && net.isIPv4(evidence.ownerIpv4) && !isUnsafeOwnerIpv4(evidence.ownerIpv4),
  'candidate origin evidence is incomplete');
  return manifest;
}

function isUnsafeOwnerIpv4(ip) {
  const octets = ip.split('.').map(Number);
  return octets[0] === 0 || octets[0] === 10 || octets[0] === 127
    || (octets[0] === 169 && octets[1] === 254)
    || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31)
    || (octets[0] === 192 && octets[1] === 168)
    || octets[0] >= 224;
}

function validateRequest(request, expectedSha) {
  invariant(exactKeys(request, REQUEST_KEYS), 'candidate request keys or order are invalid');
  rejectSensitive(request);
  const placeholder = { ...request,
    hostile: { tenant: { accessToken: 'a.b.c', technicianAccessToken: 'd.e.f',
      deleteAuthorizedAccessToken: 'g.h.i', authorizedFacilityId: '11111111-1111-4111-8111-111111111111',
      foreignWorkOrderId: 'tenant' },
      facility: { accessToken: 'd.e.f', foreignWorkOrderId: 'facility' }, rbac: { viewerAccessToken: 'a.b.c' } },
    evidence: { fixtureAttestationSha256: '1'.repeat(64), fixtureObservationSha256: '2'.repeat(64),
      fixtureObservedAt: new Date().toISOString(), fixtureStateDigest: '3'.repeat(64),
      fixtureRunNonce: request.fixtureRunNonce, requestSha256: '8'.repeat(64),
      originApplyReceiptSha256: '4'.repeat(64),
      originActiveObservationSha256: '5'.repeat(64), originActiveObservedAt: new Date().toISOString(),
      originOriginalConfigSha256: '6'.repeat(64), originOverrideConfigSha256: '7'.repeat(64),
      originAuthority: { sourceTree: 'a'.repeat(40), installReceiptSha256: 'b'.repeat(64),
        commissionId: 'c'.repeat(64), commissionReceiptSha256: 'd'.repeat(64) },
      ownerIpv4: request.ownerIpv4 } };
  validateManifest(placeholder, expectedSha);
  invariant(NONCE_RE.test(request.fixtureRunNonce || ''), 'candidate request fixture nonce is invalid');
  invariant(net.isIPv4(request.ownerIpv4) && !isUnsafeOwnerIpv4(request.ownerIpv4),
    'candidate request owner IPv4 is invalid');
  invariant(!Object.hasOwn(request, 'hostile') && !Object.hasOwn(request, 'evidence'),
    'candidate request must not contain runtime evidence');
  return request;
}

function buildManifest(requestPath, secretPath, creationPath, observationPath, originApplyPath,
  originActivePath, outputPath, expectedSha) {
  const request = validateRequest(readJson(requestPath), expectedSha);
  const secret = fixtureContract.validateSecret(readJson(secretPath), expectedSha);
  fixtureContract.validateAttestation(readJson(creationPath), secret.fixture);
  const observation = fixtureContract.validateObservedAttestation(readJson(observationPath), secret.fixture);
  const originApply = originContract.validateApplyReceipt(readJson(originApplyPath), expectedSha);
  const originActive = originContract.validateActiveObservation(readJson(originActivePath), expectedSha);
  const requestSha256 = sha256File(requestPath);
  invariant(secret.fixture.runNonce === request.fixtureRunNonce && secret.fixture.requestSha256 === requestSha256
    && secret.targetIp === request.target.ip
    && secret.sshAlias === request.target.sshAlias && secret.knownHostsFile === request.target.knownHostsFile,
  'fixture secret does not bind candidate request');
  invariant(originApply.targetIp === request.target.ip && originApply.ownerIpv4 === request.ownerIpv4
    && originApply.sourceOriginIp === request.target.sourceIp
    && originApply.runNonce === request.fixtureRunNonce && originApply.requestSha256 === requestSha256
    && originActive.runNonce === request.fixtureRunNonce && originActive.requestSha256 === requestSha256
    && originActive.originalConfigSha256 === originApply.originalConfigSha256
    && originActive.overrideConfigSha256 === originApply.overrideConfigSha256
    && JSON.stringify(originActive.authority) === JSON.stringify(originApply.authority),
  'origin evidence does not bind candidate request');
  const manifest = { schemaVersion: 1, profile: PROFILE, expectedSha, target: request.target,
    images: request.images, workload: request.workload,
    hostile: { tenant: { accessToken: secret.technicianAccessToken,
      technicianAccessToken: secret.technicianAccessToken,
      deleteAuthorizedAccessToken: secret.adminAccessToken,
      authorizedFacilityId: secret.fixture.facilityAId,
      foreignWorkOrderId: secret.fixture.foreignTenantWorkOrderId },
    facility: { accessToken: secret.technicianAccessToken,
      foreignWorkOrderId: secret.fixture.foreignFacilityWorkOrderId },
    rbac: { viewerAccessToken: secret.viewerAccessToken } },
    evidence: { fixtureAttestationSha256: sha256File(creationPath),
      fixtureObservationSha256: sha256File(observationPath), fixtureObservedAt: observation.observedAt,
      fixtureStateDigest: secret.fixture.stateDigest, fixtureRunNonce: secret.fixture.runNonce, requestSha256,
      originApplyReceiptSha256: sha256File(originApplyPath),
      originActiveObservationSha256: sha256File(originActivePath), originActiveObservedAt: originActive.observedAt,
      originOriginalConfigSha256: originApply.originalConfigSha256,
      originOverrideConfigSha256: originApply.overrideConfigSha256,
      originAuthority: validateOriginAuthority(originApply.authority), ownerIpv4: request.ownerIpv4 } };
  validateManifest(manifest, expectedSha);
  fs.writeFileSync(outputPath, `${JSON.stringify(manifest)}\n`, { mode: 0o600, flag: 'wx' });
  return manifest;
}

function validateLoadResult(result, manifest) {
  invariant(result?.schemaVersion === 1 && result.profile === PROFILE, 'candidate load result contract is invalid');
  invariant(result.expectedSha === manifest.expectedSha, 'candidate load result SHA mismatch');
  invariant(exactKeys(result.target, TARGET_KEYS) && JSON.stringify(result.target) === JSON.stringify(manifest.target),
    'candidate load target shape or value mismatch');
  invariant(['backend', 'worker', 'frontend'].every((service) => result.images?.[service] === manifest.images[service]),
    'candidate image result mismatch');
  invariant(result.schedule?.vus === 100 && result.schedule?.soakDurationSeconds === 1800,
    'candidate load schedule must be exactly 100 VU for 1800 seconds');
  invariant(result.schedule.observedRunDurationMs >= 1800000,
    'candidate load did not run for at least 30 minutes');
  invariant(Number.isFinite(result.metrics?.iterations) && result.metrics.iterations >= 100,
    'candidate load needs at least one soak iteration per virtual user');
  invariant(Number.isFinite(result.metrics?.p95Ms) && result.metrics.p95Ms >= 0 && result.metrics.p95Ms < 400,
    'candidate p95 must be present and below 400 ms');
  invariant(result.metrics?.failureRate < 0.005, 'candidate failure rate must be below 0.5%');
  invariant(result.metrics?.httpFailureRate < 0.005, 'candidate HTTP failure rate must be below 0.5%');
  invariant(result.metrics?.responses429 === 0, 'candidate load must have zero 429 responses');
  invariant(result.metrics?.droppedIterations === 0, 'candidate load must have zero dropped iterations');
  invariant(result.hostile?.tenantAttempts === 1 && result.hostile?.tenantFailures === 0,
    'candidate tenant-isolation probe failed');
  invariant(result.hostile?.tenantDeleteAttempts === 1 && result.hostile?.tenantDeleteFailures === 0,
    'candidate foreign-tenant delete probe failed');
  invariant(result.hostile?.authorizedTenantDeleteAttempts === 1
    && result.hostile?.authorizedTenantDeleteFailures === 0,
  'candidate delete-authorized foreign-tenant mutation probe failed');
  invariant(result.hostile?.facilityAttempts === 1 && result.hostile?.facilityFailures === 0,
    'candidate facility-isolation probe failed');
  invariant(result.hostile?.rbacAttempts === 1 && result.hostile?.rbacFailures === 0,
    'candidate RBAC probe failed');
  invariant(exactKeys(result.evidence, ['requestSha256', 'fixtureRunNonce', 'fixtureStateDigest'])
    && result.evidence.requestSha256 === manifest.evidence.requestSha256
    && result.evidence.fixtureRunNonce === manifest.evidence.fixtureRunNonce
    && result.evidence.fixtureStateDigest === manifest.evidence.fixtureStateDigest,
  'candidate load request/fixture evidence mismatch');
}

function validateResourceSamples(samples, manifest) {
  invariant(samples.length >= 118, 'candidate resource evidence needs at least 118 samples');
  const times = [];
  let maxLoad = 0;
  let maxMemory = 0;
  let maxDisk = 0;
  let maxContainerMemory = 0;
  const dependencyImages = {};
  for (const sample of samples) {
    invariant(sample?.schemaVersion === 1 && sample.kind === 'server-switch-candidate-resource-sample',
      'candidate resource sample contract is invalid');
    invariant(sample.releaseSha === manifest.expectedSha, 'candidate resource sample SHA mismatch');
    invariant(['backend', 'worker', 'frontend'].every((service) => sample.images?.[service] === manifest.images[service]),
      'candidate resource sample image mismatch');
    const epoch = Date.parse(sample.observedAt);
    invariant(Number.isFinite(epoch), 'candidate resource timestamp is invalid');
    if (times.length > 0) {
      const gap = epoch - times[times.length - 1];
      invariant(gap > 0, 'candidate resource timestamps must be strictly monotonic');
      invariant(gap <= 30000, 'candidate resource sample gap exceeds 30 seconds');
    }
    times.push(epoch);
    for (const [name, value] of Object.entries({
      load1PerCore: sample.host?.load1PerCore,
      memoryUsedPercent: sample.host?.memoryUsedPercent,
      diskUsedPercent: sample.host?.diskUsedPercent,
    })) invariant(Number.isFinite(value) && value >= 0, `candidate resource ${name} is invalid`);
    maxLoad = Math.max(maxLoad, sample.host.load1PerCore);
    maxMemory = Math.max(maxMemory, sample.host.memoryUsedPercent);
    maxDisk = Math.max(maxDisk, sample.host.diskUsedPercent);
    invariant(sample.containers && Object.keys(sample.containers).sort().join(',') === 'backend,frontend,worker',
      'candidate resource container set is incomplete');
    for (const service of ['backend', 'worker', 'frontend']) {
      const container = sample.containers[service];
      const memory = container?.memoryUsedPercent;
      invariant(exactKeys(container, ['imageId', 'sourceRevision', 'memoryUsedPercent',
        'running', 'healthy', 'restartCount'])
        && container.imageId === manifest.images[service] && container.sourceRevision === manifest.expectedSha,
      `candidate ${service} image or source revision is invalid`);
      invariant(Number.isFinite(memory) && memory >= 0, `candidate ${service} memory sample is invalid`);
      invariant(container.running === true && container.healthy === true,
        `candidate ${service} health sample is not green`);
      invariant(container.restartCount === 0, `candidate ${service} restart count is non-zero`);
      maxContainerMemory = Math.max(maxContainerMemory, memory);
    }
    invariant(sample.dependencies && Object.keys(sample.dependencies).sort().join(',') === 'clamav,db,redis',
      'candidate dependency sample set is incomplete');
    for (const dependency of ['db', 'redis', 'clamav']) {
      const item = sample.dependencies[dependency];
      invariant(exactKeys(item, ['imageId', 'running', 'healthy', 'restartCount'])
        && IMAGE_RE.test(item.imageId || '') && item.running === true && item.healthy === true,
      `candidate ${dependency} dependency health/image sample is invalid`);
      invariant(item.restartCount === 0, `candidate ${dependency} dependency restart count is non-zero`);
      if (dependencyImages[dependency] === undefined) dependencyImages[dependency] = item.imageId;
      invariant(dependencyImages[dependency] === item.imageId,
        `candidate ${dependency} dependency image changed during load`);
    }
  }
  invariant(times[times.length - 1] - times[0] >= 1780000,
    'candidate resource evidence does not span the 30-minute soak');
  invariant(maxLoad < 0.85, 'candidate host load has less than 15% CPU headroom');
  invariant(maxMemory < 85, 'candidate host memory has less than 15% headroom');
  invariant(maxDisk < 80, 'candidate host disk has less than 20% headroom');
  invariant(maxContainerMemory < 80, 'candidate container memory has less than 20% headroom');
  return {
    samples: samples.length,
    observedSpanSeconds: Math.floor((times[times.length - 1] - times[0]) / 1000),
    maxLoad1PerCore: maxLoad,
    maxMemoryUsedPercent: maxMemory,
    maxDiskUsedPercent: maxDisk,
    maxContainerMemoryUsedPercent: maxContainerMemory,
    dependencyImages,
  };
}

function validateOwnerIpSamples(samples, manifest) {
  invariant(Array.isArray(samples) && samples.length >= 118,
    'owner IPv4 evidence needs at least 118 samples');
  const times = [];
  let maxGapMs = 0;
  for (const sample of samples) {
    invariant(exactKeys(sample, ['schemaVersion', 'kind', 'releaseSha', 'runNonce', 'requestSha256',
      'observedAt', 'observedIpv4'])
      && sample.schemaVersion === 1 && sample.kind === 'server-switch-candidate-owner-ip-observation'
      && sample.releaseSha === manifest.expectedSha
      && sample.runNonce === manifest.evidence.fixtureRunNonce
      && sample.requestSha256 === manifest.evidence.requestSha256,
    'owner IPv4 observation identity is invalid');
    invariant(sample.observedIpv4 === manifest.evidence.ownerIpv4, 'owner IPv4 drift was observed during load');
    invariant(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(sample.observedAt || ''),
      'owner IPv4 observation timestamp is not whole-second UTC');
    const epoch = Date.parse(sample.observedAt);
    invariant(Number.isFinite(epoch), 'owner IPv4 observation timestamp is invalid');
    if (times.length > 0) {
      const gap = epoch - times[times.length - 1];
      invariant(gap > 0 && gap <= 30000, 'owner IPv4 observation gap exceeds 30 seconds');
      maxGapMs = Math.max(maxGapMs, gap);
    }
    times.push(epoch);
  }
  const observedSpanSeconds = Math.floor((times[times.length - 1] - times[0]) / 1000);
  invariant(observedSpanSeconds >= 1780, 'owner IPv4 observations do not span the 30-minute load');
  return { ownerIpv4: manifest.evidence.ownerIpv4, samples: samples.length,
    observedSpanSeconds, maxGapSeconds: Math.floor(maxGapMs / 1000) };
}

function readEvidence(file, label) {
  const stat = fs.lstatSync(file);
  invariant(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1, `${label} must be a regular single-link file`);
  invariant((stat.mode & 0o077) === 0, `${label} must be owner-only`);
  return readJson(file);
}

function validateFixtureCleanup(value, manifest, loadResultSha256) {
  invariant(value?.schemaVersion === 1 && value.kind === 'server-switch-candidate-fixture-cleanup'
    && value.expectedSha === manifest.expectedSha && value.result === 'CLEAN', 'fixture cleanup receipt is invalid');
  invariant(value.runNonce === manifest.evidence.fixtureRunNonce
    && value.stateDigest === manifest.evidence.fixtureStateDigest
    && value.attestationSha256 === manifest.evidence.fixtureAttestationSha256
    && value.requestSha256 === manifest.evidence.requestSha256
    && value.loadResultSha256 === loadResultSha256,
  'fixture cleanup receipt evidence mismatch');
  const post = value.postAuthorizedDeleteObservation;
  invariant(exactKeys(post, ['observedAt', 'foreignWorkOrderIdSha256',
    'postAuthorizedDeleteForeignTenantRowExists', 'adminDeleteAuthorized',
    'authorizedTenantDeleteAttempts', 'authorizedTenantDeleteFailures'])
    && Number.isFinite(Date.parse(post.observedAt)) && HEX64_RE.test(post.foreignWorkOrderIdSha256 || '')
    && post.postAuthorizedDeleteForeignTenantRowExists === true && post.adminDeleteAuthorized === true
    && post.authorizedTenantDeleteAttempts === 1 && post.authorizedTenantDeleteFailures === 0,
  'fixture cleanup authorized-delete observation is invalid');
  invariant(['companies', 'users', 'facilities', 'assignments', 'workOrders', 'refreshTokens']
    .every((key) => value.zeros?.[key] === 0), 'fixture cleanup receipt lacks tenant zero proof');
  invariant(value.tokenDenied === true && value.cacheInvalidationPublished === true
    && value.tokenArtifactRemoved === true && value.foreignTenantDeletePreserved === true
    && value.authorizedForeignTenantDeletePreserved === true,
    'fixture cleanup receipt lacks token denial proof');
}

function validateOriginRestore(value, manifest) {
  invariant(value?.schemaVersion === 1 && value.kind === 'server-switch-origin-exception-restore'
    && value.expectedSha === manifest.expectedSha && value.result === 'RESTORED', 'origin restore receipt is invalid');
  invariant(value.targetIp === manifest.target.ip && value.ownerIpv4 === manifest.evidence.ownerIpv4
    && value.runNonce === manifest.evidence.fixtureRunNonce
    && value.requestSha256 === manifest.evidence.requestSha256
    && value.applyReceiptSha256 === manifest.evidence.originApplyReceiptSha256
    && value.originalConfigSha256 === manifest.evidence.originOriginalConfigSha256
    && value.overrideConfigSha256 === manifest.evidence.originOverrideConfigSha256,
  'origin restore receipt evidence mismatch');
  invariant(value.directTlsVerified === true && value.directOriginAborted === true
    && HEX64_RE.test(value.restoredExpectedActiveConfigSha256 || '')
    && value.restoredActiveConfigSha256 === value.restoredExpectedActiveConfigSha256
    && value.publicDnsStillSource === true && HEX64_RE.test(value.cloudflareReadbackSha256 || '')
    && net.isIP(value.restoreSourceIp) !== 0,
  'origin restore receipt lacks direct-origin abort proof');
  invariant(JSON.stringify(validateOriginAuthority(value.authority))
    === JSON.stringify(manifest.evidence.originAuthority),
  'origin restore commission authority mismatch');
}

const RUNTIME_ARTIFACT_NAMES = Object.freeze({
  provenance: 'runtime-provenance.evidence.json', ai: 'runtime-ai.evidence.json',
  emailStorage: 'runtime-email-storage.evidence.json', malware: 'runtime-malware.evidence.json',
  monitor: 'runtime-monitor-zero-incidents.evidence.json',
  backupRestore: 'runtime-backup-restore.evidence.json',
});

function validateRuntimeBundle(runtimeReceiptPath, runtimeSignaturePath, runtimeRoot, manifest) {
  const runtimeBytes = fs.readFileSync(runtimeReceiptPath);
  const runtime = readEvidence(runtimeReceiptPath, 'runtime acceptance receipt');
  invariant(canonicalBytes(runtime).equals(runtimeBytes), 'runtime acceptance receipt is not canonical JSON');
  const signatureStat = fs.lstatSync(runtimeSignaturePath);
  invariant(signatureStat.isFile() && !signatureStat.isSymbolicLink() && signatureStat.nlink === 1
    && (signatureStat.mode & 0o077) === 0 && signatureStat.size > 0,
  'runtime acceptance signature is unsafe');
  invariant(runtime?.schemaVersion === 2 && runtime.kind === 'neryth-admin-control-plane-runtime-acceptance'
    && runtime.releaseSha === manifest.expectedSha && typeof runtime.targetDatabase === 'string'
    && HEX64_RE.test(runtime.targetContextSha256 || '') && Number.isFinite(Date.parse(runtime.completedAt))
    && runtime.runtime && typeof runtime.runtime === 'object' && !Array.isArray(runtime.runtime),
  'runtime acceptance receipt identity is invalid');
  invariant(runtime.observer?.path === '/usr/local/libexec/neryth-gate/neryth-admin-runtime-observer.cjs'
    && runtime.observer.sourceSha256 === runtime.observer.installedSha256
    && HEX64_RE.test(runtime.observer.sourceSha256 || '') && Number.isSafeInteger(runtime.observer.bytes)
    && runtime.observer.bytes > 0, 'runtime acceptance observer binding is invalid');
  invariant(runtime.signing?.principal === 'neryth-admin-runtime-acceptance-v1'
    && runtime.signing.namespace === 'neryth-admin-runtime-acceptance'
    && runtime.signing.signaturePath === '/var/lib/neryth/admin-control-plane-cutover/runtime-acceptance.json.sig',
  'runtime acceptance signing authority is invalid');
  invariant(Array.isArray(runtime.artifacts) && runtime.artifacts.length === 6,
    'runtime acceptance artifact set is incomplete');
  const artifacts = [];
  const artifactValues = {};
  for (const [kind, filename] of Object.entries(RUNTIME_ARTIFACT_NAMES)) {
    const binding = runtime.artifacts.find((item) => item?.kind === kind);
    invariant(binding && binding.path === `/var/lib/neryth/admin-control-plane-cutover/${filename}`
      && HEX64_RE.test(binding.sha256 || '') && Number.isSafeInteger(binding.bytes) && binding.bytes > 0,
    `runtime acceptance ${kind} artifact binding is invalid`);
    const local = path.join(runtimeRoot, filename);
    const stat = fs.lstatSync(local);
    invariant(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1 && (stat.mode & 0o077) === 0
      && stat.size === binding.bytes && sha256File(local) === binding.sha256,
    `runtime acceptance ${kind} artifact changed or is missing`);
    const artifactBytes = fs.readFileSync(local);
    const artifactValue = readEvidence(local, `runtime acceptance ${kind} artifact`);
    invariant(canonicalBytes(artifactValue).equals(artifactBytes),
      `runtime acceptance ${kind} artifact is not canonical JSON`);
    artifactValues[kind] = artifactValue;
    artifacts.push({ kind, sha256: binding.sha256, bytes: binding.bytes });
  }
  const observation = { schemaVersion: 1, kind: 'neryth-admin-runtime-observation',
    releaseSha: runtime.releaseSha, targetDatabase: runtime.targetDatabase,
    targetContextSha256: runtime.targetContextSha256, observedAt: runtime.completedAt,
    provenance: artifactValues.provenance.provenance,
    runtimeEnvironment: artifactValues.provenance.runtimeEnvironment,
    runtimeEnvironmentAfter: artifactValues.provenance.runtimeEnvironment,
    billing: artifactValues.ai.billing, aiProbe: artifactValues.ai.activeProbes,
    malware: artifactValues.malware.malware, monitor: artifactValues.monitor.monitor,
    backupRestore: artifactValues.backupRestore.backupRestore, zeros: artifactValues.monitor.zeros };
  runtimeProducerContract.validateObservation(observation, manifest.expectedSha, Date.parse(runtime.completedAt));
  const rebuiltArtifacts = runtimeProducerContract.buildArtifacts(observation);
  for (const [kind, filename] of Object.entries(RUNTIME_ARTIFACT_NAMES)) {
    invariant(runtimeProducerContract.canonicalBytes(rebuiltArtifacts[kind])
      .equals(fs.readFileSync(path.join(runtimeRoot, filename))),
    `runtime acceptance ${kind} artifact semantics drifted`);
  }
  const rebuiltReceipt = runtimeProducerContract.buildReceipt(observation, rebuiltArtifacts, {
    artifactPaths: Object.fromEntries(Object.entries(RUNTIME_ARTIFACT_NAMES)
      .map(([kind, filename]) => [kind, `/var/lib/neryth/admin-control-plane-cutover/${filename}`])),
    observerBinding: runtime.observer, signaturePath: runtime.signing.signaturePath });
  invariant(runtimeProducerContract.canonicalBytes(rebuiltReceipt).equals(runtimeBytes),
    'runtime acceptance receipt semantics drifted from its measured artifacts');
  const signingRequestPath = path.join(runtimeRoot, 'runtime-acceptance.json.signing-request.json');
  const signingRequest = readEvidence(signingRequestPath, 'runtime acceptance signing request');
  const requestKeys = ['schemaVersion', 'kind', 'releaseSha', 'targetDatabase', 'targetContextSha256',
    'receiptPath', 'signaturePath', 'receiptSha256', 'principal', 'namespace', 'createdAt', 'challengeSha256'];
  const requestMaterial = Object.fromEntries(requestKeys.slice(0, -1).map((key) => [key, signingRequest[key]]));
  invariant(exactKeys(signingRequest, requestKeys)
    && signingRequest.schemaVersion === 1 && signingRequest.kind === 'neryth-admin-runtime-acceptance-signing-request'
    && signingRequest.releaseSha === runtime.releaseSha && signingRequest.targetDatabase === runtime.targetDatabase
    && signingRequest.targetContextSha256 === runtime.targetContextSha256
    && signingRequest.receiptPath === '/var/lib/neryth/admin-control-plane-cutover/runtime-acceptance.json'
    && signingRequest.signaturePath === runtime.signing.signaturePath
    && signingRequest.receiptSha256 === sha256File(runtimeReceiptPath)
    && signingRequest.principal === runtime.signing.principal && signingRequest.namespace === runtime.signing.namespace
    && signingRequest.createdAt === runtime.completedAt
    && signingRequest.challengeSha256 === sha256(Buffer.from(`${JSON.stringify(requestMaterial)}\n`)),
  'runtime acceptance signing request or challenge is invalid');
  const finalizationPath = path.join(runtimeRoot, 'runtime-acceptance.signature-finalization.json');
  const finalization = readEvidence(finalizationPath, 'runtime acceptance signature finalization');
  invariant(exactKeys(finalization, ['schemaVersion', 'kind', 'releaseSha', 'receiptSha256',
    'challengeSha256', 'principal', 'namespace', 'signatureSha256', 'signatureVerified', 'noPrivateKeyOnHost'])
    && finalization.schemaVersion === 1
    && finalization.kind === 'neryth-admin-runtime-acceptance-signature-finalization'
    && finalization.releaseSha === runtime.releaseSha
    && finalization.receiptSha256 === signingRequest.receiptSha256
    && finalization.challengeSha256 === signingRequest.challengeSha256
    && finalization.principal === runtime.signing.principal && finalization.namespace === runtime.signing.namespace
    && finalization.signatureSha256 === sha256File(runtimeSignaturePath)
    && finalization.signatureVerified === true && finalization.noPrivateKeyOnHost === true,
  'runtime acceptance publish-only signature finalization is invalid');
  const journalPath = path.join(runtimeRoot, 'runtime-acceptance.json.sig.finalization-journal.json');
  const journal = readEvidence(journalPath, 'runtime acceptance finalization journal');
  invariant(exactKeys(journal, ['schemaVersion', 'kind', 'releaseSha', 'receiptSha256',
    'challengeSha256', 'signatureSha256']) && journal.schemaVersion === 1
    && journal.kind === 'neryth-runtime-signature-finalization-journal'
    && journal.releaseSha === runtime.releaseSha
    && journal.receiptSha256 === signingRequest.receiptSha256
    && journal.challengeSha256 === signingRequest.challengeSha256
    && journal.signatureSha256 === sha256File(runtimeSignaturePath),
  'runtime acceptance persisted finalization journal is invalid');
  return { receiptSha256: sha256File(runtimeReceiptPath), signatureSha256: sha256File(runtimeSignaturePath),
    signingRequestSha256: sha256File(signingRequestPath), signatureFinalizationSha256: sha256File(finalizationPath),
    finalizationJournalSha256: sha256File(journalPath), artifacts };
}

function finalize(manifestPath, loadPath, resourcesPath, ownerIpPath, fixtureReceiptPath, originReceiptPath,
  runtimeReceiptPath, runtimeSignaturePath, runtimeRoot, commissionPreflightPath, commissionReceiptPath,
  commissionSignaturePath, commissionTrustPath, installReceiptPath, installSignaturePath, installTrustPath,
  receiptPath, expectedSha) {
  const manifest = validateManifest(readJson(manifestPath), expectedSha);
  const load = readJson(loadPath);
  validateLoadResult(load, manifest);
  const resourceLines = fs.readFileSync(resourcesPath, 'utf8').trim().split(/\r?\n/).filter(Boolean);
  const resources = validateResourceSamples(resourceLines.map((line) => JSON.parse(line)), manifest);
  const ownerIpLines = fs.readFileSync(ownerIpPath, 'utf8').trim().split(/\r?\n/).filter(Boolean);
  const network = validateOwnerIpSamples(ownerIpLines.map((line) => JSON.parse(line)), manifest);
  const fixtureCleanup = readEvidence(fixtureReceiptPath, 'fixture cleanup receipt');
  const fixtureJournalPath = path.join(path.dirname(fixtureReceiptPath),
    `candidate-fixture-journal-${expectedSha}.json`);
  const fixtureCleanupIntentPath = `${fixtureJournalPath}.cleanup-intent.json`;
  const fixtureJournal = readEvidence(fixtureJournalPath, 'retained fixture journal');
  const fixtureCleanupIntent = readEvidence(fixtureCleanupIntentPath, 'fixture cleanup intent');
  const originRestore = readEvidence(originReceiptPath, 'origin restore receipt');
  validateFixtureCleanup(fixtureCleanup, manifest, sha256File(loadPath));
  invariant(fixtureJournal?.expectedSha === expectedSha
    && fixtureJournal.runNonce === manifest.evidence.fixtureRunNonce
    && fixtureJournal.stateDigest === manifest.evidence.fixtureStateDigest
    && fixtureJournal.requestSha256 === manifest.evidence.requestSha256
    && HEX64_RE.test(fixtureJournal.journalDigest || ''),
  'retained fixture journal identity is invalid');
  invariant(fixtureCleanupIntent?.expectedSha === expectedSha
    && fixtureCleanupIntent.runNonce === fixtureJournal.runNonce
    && fixtureCleanupIntent.stateDigest === fixtureJournal.stateDigest
    && fixtureCleanupIntent.requestSha256 === fixtureJournal.requestSha256
    && fixtureCleanupIntent.journalDigest === fixtureJournal.journalDigest
    && fixtureCleanupIntent.cleanupReceiptSha256 === sha256File(fixtureReceiptPath)
    && fixtureCleanupIntent.state === 'cleanup-proven',
  'fixture cleanup intent does not bind the retained journal and receipt');
  validateOriginRestore(originRestore, manifest);
  const runtimeAcceptance = validateRuntimeBundle(runtimeReceiptPath, runtimeSignaturePath, runtimeRoot, manifest);
  const commission = validateCommissionBundle(commissionPreflightPath, commissionReceiptPath,
    commissionSignaturePath, commissionTrustPath, installReceiptPath, installSignaturePath,
    installTrustPath, expectedSha);
  invariant(manifest.evidence.originAuthority.sourceTree === commission.sourceTree
    && manifest.evidence.originAuthority.installReceiptSha256 === commission.installReceiptSha256
    && manifest.evidence.originAuthority.commissionId === commission.commissionId
    && manifest.evidence.originAuthority.commissionReceiptSha256 === commission.commissionReceiptSha256,
  'origin guard authority does not match the final commissioned authority bundle');
  const receipt = {
    schemaVersion: 1,
    kind: 'server-switch-candidate-gate',
    profile: PROFILE,
    result: 'PASS',
    expectedSha,
    createdAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    target: manifest.target,
    images: manifest.images,
    workload: manifest.workload,
    schedule: load.schedule,
    metrics: load.metrics,
    hostile: load.hostile,
    network,
    resources,
    evidence: {
      fixtureAttestationSha256: manifest.evidence.fixtureAttestationSha256,
      fixtureObservationSha256: manifest.evidence.fixtureObservationSha256,
      fixtureObservedAt: manifest.evidence.fixtureObservedAt,
      fixtureStateDigest: manifest.evidence.fixtureStateDigest,
      fixtureRunNonce: manifest.evidence.fixtureRunNonce,
      requestSha256: manifest.evidence.requestSha256,
      fixtureCleanupReceiptSha256: sha256File(fixtureReceiptPath),
      fixtureCleanupIntentSha256: sha256File(fixtureCleanupIntentPath),
      fixtureJournalSha256: sha256File(fixtureJournalPath),
      fixtureTerminalRequired: true,
      originApplyReceiptSha256: manifest.evidence.originApplyReceiptSha256,
      originActiveObservationSha256: manifest.evidence.originActiveObservationSha256,
      originActiveObservedAt: manifest.evidence.originActiveObservedAt,
      originOriginalConfigSha256: manifest.evidence.originOriginalConfigSha256,
      originOverrideConfigSha256: manifest.evidence.originOverrideConfigSha256,
      originAuthority: manifest.evidence.originAuthority,
      originRestoreReceiptSha256: sha256File(originReceiptPath),
      commissionPreflightSha256: commission.preflightSha256,
      commissionReceiptSha256: commission.commissionReceiptSha256,
      commissionReceiptSignatureSha256: commission.commissionReceiptSignatureSha256,
      commissionTrustSha256: commission.commissionTrustSha256,
      commissionId: commission.commissionId,
      installReceiptSha256: commission.installReceiptSha256,
      installReceiptSignatureSha256: commission.installReceiptSignatureSha256,
      installTrustSha256: commission.installTrustSha256,
      commissionedAuthorities: commission.commissionedAuthorities,
      runtimeAcceptanceReceiptSha256: runtimeAcceptance.receiptSha256,
      runtimeAcceptanceSignatureSha256: runtimeAcceptance.signatureSha256,
      runtimeAcceptanceSigningRequestSha256: runtimeAcceptance.signingRequestSha256,
      runtimeAcceptanceSignatureFinalizationSha256: runtimeAcceptance.signatureFinalizationSha256,
      runtimeAcceptanceFinalizationJournalSha256: runtimeAcceptance.finalizationJournalSha256,
      runtimeAcceptanceArtifacts: runtimeAcceptance.artifacts,
      ownerIpv4: manifest.evidence.ownerIpv4,
    },
    inputs: {
      manifestSha256: sha256File(manifestPath),
      loadResultSha256: sha256File(loadPath),
      resourceEvidenceSha256: sha256File(resourcesPath),
      ownerIpv4EvidenceSha256: sha256File(ownerIpPath),
    },
  };
  fs.writeFileSync(receiptPath, `${JSON.stringify(receipt)}\n`, { mode: 0o600, flag: 'wx' });
}

function validateExternalBundles(commissionPreflightPath, commissionReceiptPath, commissionSignaturePath,
  commissionTrustPath, installReceiptPath, installSignaturePath, installTrustPath, runtimeReceiptPath,
  runtimeSignaturePath, runtimeRoot, candidateReceiptPath, expectedSha) {
  const candidate = readEvidence(candidateReceiptPath, 'candidate receipt');
  invariant(candidate?.schemaVersion === 1 && candidate.kind === 'server-switch-candidate-gate'
    && candidate.result === 'PASS' && candidate.expectedSha === expectedSha
    && candidate.evidence?.fixtureTerminalRequired === true
    && HEX64_RE.test(candidate.evidence.fixtureCleanupIntentSha256 || '')
    && HEX64_RE.test(candidate.evidence.fixtureJournalSha256 || ''),
  'candidate receipt identity is invalid for external bundle validation');
  const commission = validateCommissionBundle(commissionPreflightPath, commissionReceiptPath,
    commissionSignaturePath, commissionTrustPath, installReceiptPath, installSignaturePath,
    installTrustPath, expectedSha);
  const runtimeAcceptance = validateRuntimeBundle(runtimeReceiptPath, runtimeSignaturePath,
    runtimeRoot, { expectedSha });
  invariant(candidate.evidence?.commissionPreflightSha256 === commission.preflightSha256
    && candidate.evidence.commissionReceiptSha256 === commission.commissionReceiptSha256
    && candidate.evidence.commissionReceiptSignatureSha256 === commission.commissionReceiptSignatureSha256
    && candidate.evidence.commissionTrustSha256 === commission.commissionTrustSha256
    && candidate.evidence.commissionId === commission.commissionId
    && candidate.evidence.installReceiptSha256 === commission.installReceiptSha256
    && candidate.evidence.installReceiptSignatureSha256 === commission.installReceiptSignatureSha256
    && candidate.evidence.installTrustSha256 === commission.installTrustSha256
    && JSON.stringify(candidate.evidence.commissionedAuthorities) === JSON.stringify(commission.commissionedAuthorities),
  'candidate receipt does not bind the commissioned authority bundle');
  invariant(candidate.evidence.originAuthority?.sourceTree === commission.sourceTree
    && candidate.evidence.originAuthority.installReceiptSha256 === commission.installReceiptSha256
    && candidate.evidence.originAuthority.commissionId === commission.commissionId
    && candidate.evidence.originAuthority.commissionReceiptSha256 === commission.commissionReceiptSha256,
  'candidate origin guard authority does not bind the commissioned authority bundle');
  invariant(candidate.evidence.runtimeAcceptanceReceiptSha256 === runtimeAcceptance.receiptSha256
    && candidate.evidence.runtimeAcceptanceSignatureSha256 === runtimeAcceptance.signatureSha256
    && candidate.evidence.runtimeAcceptanceSigningRequestSha256 === runtimeAcceptance.signingRequestSha256
    && candidate.evidence.runtimeAcceptanceSignatureFinalizationSha256 === runtimeAcceptance.signatureFinalizationSha256
    && candidate.evidence.runtimeAcceptanceFinalizationJournalSha256 === runtimeAcceptance.finalizationJournalSha256
    && JSON.stringify(candidate.evidence.runtimeAcceptanceArtifacts) === JSON.stringify(runtimeAcceptance.artifacts),
  'candidate receipt does not bind the independent runtime acceptance bundle');
  return { commission, runtimeAcceptance };
}

function main(argv) {
  const [command, ...args] = argv;
  if (command === 'validate-manifest' && args.length === 2) {
    validateManifest(readJson(path.resolve(args[0])), args[1]);
    process.stdout.write('CANDIDATE_MANIFEST result=PASS\n');
    return;
  }
  if (command === 'validate-request' && args.length === 2) {
    validateRequest(readJson(path.resolve(args[0])), args[1]);
    process.stdout.write('CANDIDATE_REQUEST result=PASS\n');
    return;
  }
  if (command === 'build-manifest' && args.length === 8) {
    buildManifest(...args.map((item, index) => index < 7 ? path.resolve(item) : item));
    process.stdout.write('CANDIDATE_MANIFEST result=BUILT\n');
    return;
  }
  if (command === 'finalize' && args.length === 18) {
    finalize(...args.map((item, index) => index < 17 ? path.resolve(item) : item));
    process.stdout.write('CANDIDATE_RECEIPT result=PASS\n');
    return;
  }
  if (command === 'validate-commission-bundle' && args.length === 8) {
    validateCommissionBundle(...args.map((item, index) => index < 7 ? path.resolve(item) : item));
    process.stdout.write('CANDIDATE_COMMISSION_BUNDLE result=PASS\n');
    return;
  }
  if (command === 'validate-external-bundles' && args.length === 12) {
    validateExternalBundles(...args.map((item, index) => index < 11 ? path.resolve(item) : item));
    process.stdout.write('CANDIDATE_EXTERNAL_BUNDLES result=PASS\n');
    return;
  }
  throw new Error('Usage: server-switch-candidate-contract.cjs validate-request <request> <sha> | build-manifest <request> <secret> <creation> <observation> <origin-apply> <origin-active> <manifest> <sha> | validate-commission-bundle <preflight> <commission> <commission-signature> <commission-trust> <install> <install-signature> <install-trust> <sha> | validate-external-bundles <preflight> <commission> <commission-signature> <commission-trust> <install> <install-signature> <install-trust> <runtime-receipt> <runtime-signature> <runtime-root> <candidate-receipt> <sha> | finalize <manifest> <load> <resources> <owner-ip> <fixture-cleanup> <origin-restore> <runtime-receipt> <runtime-signature> <runtime-root> <commission-preflight> <commission-receipt> <commission-signature> <commission-trust> <install-receipt> <install-signature> <install-trust> <receipt> <sha>');
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`ERROR: ${error.message}\n`);
    process.exitCode = 1;
  }
}

module.exports = { COMMISSION_ARTIFACTS, PROFILE, buildManifest, finalize, validateCommissionBundle,
  validateExternalBundles, validateLoadResult, validateManifest, validateRequest,
  validateOwnerIpSamples, validateResourceSamples, validateRuntimeBundle };
