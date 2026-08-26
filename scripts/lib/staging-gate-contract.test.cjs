'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const structuredClone = globalThis.structuredClone;

const contract = require('./staging-gate-contract.cjs');

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function writeCanonical(file, value, mode = 0o600) {
  const bytes = Buffer.from(`${JSON.stringify(value)}\n`);
  fs.writeFileSync(file, bytes, { mode });
  fs.chmodSync(file, mode);
  return { bytes, sha256: sha256(bytes) };
}

function credentialToken(input, seed) {
  if (input === 'r2SecretAccessKeyCredential') return sha256(Buffer.from(seed)).repeat(2);
  if (input === 'sentryIngestCredential') return sha256(Buffer.from(seed));
  if (input === 'scannerWriterCredential') return `ScannerFixture${sha256(Buffer.from(seed)).slice(0, 48)}`;
  if (input === 'rotationCurrentCredential' || input === 'rotationReplacementCredential') return `EmailCorrelationSecret${sha256(Buffer.from(seed))}`;
  if (input.endsWith('Credential') && /(sendgrid|openai|sentry|cloudflare|Smtp)/i.test(input)) return `ProviderBearer${sha256(Buffer.from(seed))}`;
  return `RoleSecret${sha256(Buffer.from(seed)).slice(0, 48)}`;
}

function credentialSecret({ gate, input, targetSha256, runId, token }) {
  const material = token ?? credentialToken(input, `${gate}:${input}`);
  return {
    schemaVersion: 2,
    scope: 'neryth-production-like-staging-credential-secret',
    runId,
    gate,
    input,
    targetSha256,
    credentialClass: contract.CREDENTIAL_CLASSES[input],
    secretMaterialBase64: Buffer.from(material, 'utf8').toString('base64'),
  };
}

function signedWorkloadJwt(input, { runId, fixtures, authorization }) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({
    userId: fixtures.adminUserId,
    email: authorization.email,
    role: authorization.role,
    companyId: fixtures.companyId,
    type: 'user',
    authzVersion: authorization.authzVersion,
    securityVersion: authorization.securityVersion,
    jti: sha256(Buffer.from(`${runId}\0${input}`)),
    iat: Date.parse(authorization.createdAt) / 1000,
    exp: (Date.parse(authorization.createdAt) / 1000) + 900,
  })).toString('base64url');
  const deployment = credentialToken('deploymentCredential', 'failed-deploy:deploymentCredential');
  const signature = crypto.createHmac('sha256', deployment)
    .update(`${header}.${payload}`, 'ascii').digest('base64url');
  return `${header}.${payload}.${signature}`;
}

test('fixture authorization emits only current v2 fingerprints and binds the security epoch', () => {
  const runId = '20260814T010203Z-contract';
  const fixtures = {
    companyId: contract.deterministicFixtureId(runId, 'company'),
    adminUserId: contract.deterministicFixtureId(runId, 'admin'),
  };
  const hostname = 'neryth-staging-authz.neryth.com';
  const initial = contract.deterministicFixtureAuthorization(runId, fixtures, hostname, 1);
  const bumped = contract.deterministicFixtureAuthorization(runId, fixtures, hostname, 2);

  assert.match(initial.authzVersion, /^v2:[0-9a-f]{64}$/);
  assert.match(bumped.authzVersion, /^v2:[0-9a-f]{64}$/);
  assert.notEqual(initial.authzVersion, bumped.authzVersion);
  assert.equal(initial.securityVersion, 1);
  assert.equal(bumped.securityVersion, 2);
});

test('staging workload JWT validation rejects a legacy raw authorization fingerprint', () => {
  const runId = '20260814T010203Z-contract';
  const fixtures = {
    companyId: contract.deterministicFixtureId(runId, 'company'),
    adminUserId: contract.deterministicFixtureId(runId, 'admin'),
  };
  const authorization = contract.deterministicFixtureAuthorization(
    runId,
    fixtures,
    'neryth-staging-authz.neryth.com',
    1,
  );
  const definition = contract.GATE_DEFINITIONS.find((candidate) => (
    candidate.inputKeys.includes('workloadAuthorizationCredential')
  ));
  assert.ok(definition);
  const targetSha256 = 'a'.repeat(64);
  const validation = (authzVersion) => contract.validateCredentialSecret(
    credentialSecret({
      gate: definition.slug,
      input: 'workloadAuthorizationCredential',
      targetSha256,
      runId,
      token: signedWorkloadJwt('workloadAuthorizationCredential', {
        runId,
        fixtures,
        authorization: { ...authorization, authzVersion },
      }),
    }),
    { definition, inputKey: 'workloadAuthorizationCredential', targetSha256, runId },
  );

  assert.doesNotThrow(() => validation(authorization.authzVersion));
  assert.throws(() => validation(authorization.authzVersion.slice('v2:'.length)), /JWT claims are invalid/);
});

function externalProviders() {
  const cloudflareAccountId = '1'.repeat(32);
  const webhookPublicKey = 'staging-sendgrid-p256-public-key';
  return {
    mail: {
      provider: 'sendgrid',
      parentUsername: 'neryth-staging-parent',
      subuser: 'neryth-staging-gate',
      subuserId: 123456789,
      senderAddress: 'gate@staging.example.invalid',
      testRecipientAddress: 'receipt@staging.example.invalid',
      eventWebhookPublicKeySha256: sha256(Buffer.from(webhookPublicKey)),
    },
    ai: {
      provider: 'openai',
      projectId: `proj_${'a'.repeat(24)}`,
      projectName: 'neryth-staging',
      chatModel: 'gpt-4o-mini',
      embeddingModel: 'text-embedding-3-small',
    },
    storage: {
      provider: 'cloudflare-r2',
      accountId: cloudflareAccountId,
      accessKeyId: '2'.repeat(32),
      bucket: 'neryth-staging-gate',
      region: 'auto',
    },
    scanner: {
      provider: 'clamav',
      imageDigest: 'sha256:c730bead5fe766dc0edbac5e389b71fc1403a5d3a35c6af9397ad79a52fdc27a',
      definitionsDigest: 'sha256:2be7c3812c81f4f0f9577f718d3bb644e0fd6e021d74b3289fe203bcbdc2ece1',
      writerContract: 'document-malware-scan-v1',
    },
  };
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'neryth-staging-contract-'));
  fs.chmodSync(root, 0o700);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sourceSha = 'a'.repeat(40);
  const runId = '20260814T010203Z-contract';
  const imagePath = path.join(root, 'images.json');
  const stateDirectory = path.join(root, 'neryth-staging-state');
  fs.mkdirSync(stateDirectory, { mode: 0o700 });
  const target = {
    environment: 'staging',
    hostname: `neryth-staging-${sha256(Buffer.from(runId)).slice(0, 12)}.neryth.com`,
    targetIp: '127.0.0.1',
    stateDirectory,
    composeProject: 'neryth-staging-contract',
    cloudflareParentZone: 'neryth.com',
    cloudflareAccountId: '1'.repeat(32),
    sentryOrganization: 'neryth',
    sentryRegion: 'us',
    sentryProject: 'neryth-staging',
    sentryProjectId: '4501234567890123',
    externalProviders: externalProviders(),
  };
  const definitionsArtifactPath = path.join(root, 'fresh-definitions.cvd');
  fs.writeFileSync(definitionsArtifactPath, Buffer.from('fresh-clamav-definitions-fixture'), { mode: 0o600 });
  fs.chmodSync(definitionsArtifactPath, 0o600);
  const definitionsArtifactSha256 = sha256(fs.readFileSync(definitionsArtifactPath));
  target.externalProviders.scanner.definitionsDigest = `sha256:${definitionsArtifactSha256}`;
  const webhookKeyPair = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const webhookPublicKeyDerBase64 = webhookKeyPair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  target.externalProviders.mail.eventWebhookPublicKeySha256 = sha256(Buffer.from(webhookPublicKeyDerBase64));
  const targetSha256 = sha256(Buffer.from(`${JSON.stringify(target)}\n`));
  const fixtureIds = Object.freeze({
    companyId: contract.deterministicFixtureId(runId, 'company'),
    facilityId: contract.deterministicFixtureId(runId, 'facility'),
    adminUserId: contract.deterministicFixtureId(runId, 'admin'),
    systemId: contract.deterministicFixtureId(runId, 'system'),
    partId: contract.deterministicFixtureId(runId, 'part'),
    testDocumentId: contract.deterministicFixtureId(runId, 'test-document'),
    workOrderId: contract.deterministicFixtureId(runId, 'work-order'),
    maintenanceRecordId: contract.deterministicFixtureId(runId, 'maintenance-record'),
  });
  const fixtureAuthorization = contract.deterministicFixtureAuthorization(runId, fixtureIds, target.hostname);
  const definitionsPath = path.join(root, 'definitions.json');
  const definitions = writeCanonical(definitionsPath, {
    schemaVersion: 1,
    clamavImageDigest: target.externalProviders.scanner.imageDigest,
    definitionsArtifactPath,
    definitionsArtifactSha256,
    definitionsDigest: target.externalProviders.scanner.definitionsDigest,
    capturedAt: new Date(Math.floor(Date.now() / 1000) * 1000).toISOString().replace('.000Z', 'Z'),
  });
  const minifiedName = '~/assets/index.js';
  const sourceMapName = `${minifiedName}.map`;
  const minifiedBytes = Buffer.from('function nerythStagingProbe(){throw new Error("staging-probe")}\n');
  const sourceMapBytes = Buffer.from(`${JSON.stringify({
    version: 3, file: 'index.js', sources: ['src/staging-probe.ts'],
    sourcesContent: ['export function nerythStagingProbe(){ throw new Error("staging-probe"); }'],
    names: ['nerythStagingProbe'],
    mappings: 'AAAA,SAASA,kBAAkB,CAAC,CAAC,MAAM,IAAIC,KAAK,CAAC,eAAe,CAAC,CAAC',
  })}\n`);
  const servedJsSetSha256 = sha256(Buffer.from(`${JSON.stringify([[minifiedName, sha256(minifiedBytes)]])}\n`));
  const hiddenSourceMapSetSha256 = sha256(Buffer.from(`${JSON.stringify([[sourceMapName, sha256(sourceMapBytes)]])}\n`));
  const sourceMapArtifactPath = path.join(root, 'source-map-artifact.json');
  const sourceMapArtifact = writeCanonical(sourceMapArtifactPath, {
    schemaVersion: 2, sourceSha, servedJsSetSha256, hiddenSourceMapSetSha256,
    files: [{
      minifiedName, minifiedSha256: sha256(minifiedBytes), minifiedBytesBase64: minifiedBytes.toString('base64'),
      sourceMapName, sourceMapSha256: sha256(sourceMapBytes), sourceMapBytesBase64: sourceMapBytes.toString('base64'),
      probe: {
        minifiedLine: 1, minifiedColumn: 30, originalSource: 'src/staging-probe.ts',
        originalLine: 1, originalColumn: 0, originalFunction: 'nerythStagingProbe',
      },
    }],
  });
  const sourceMapsPath = path.join(root, 'source-maps.json');
  const sourceMaps = writeCanonical(sourceMapsPath, {
    schemaVersion: 3,
    sourceSha,
    frontendImageDigest: `sha256:${'c'.repeat(64)}`,
    servedJsSetSha256,
    hiddenSourceMapSetSha256,
    sourceMapArtifact: { path: sourceMapArtifactPath, sha256: sourceMapArtifact.sha256 },
    mapsExcludedFromImage: true,
  });
  const images = {
    backend: `sha256:${'b'.repeat(64)}`, frontend: `sha256:${'c'.repeat(64)}`,
    worker: `sha256:${'d'.repeat(64)}`, postgres: `sha256:${'e'.repeat(64)}`,
    redis: `sha256:${'f'.repeat(64)}`, clamav: target.externalProviders.scanner.imageDigest,
    faultProxy: `sha256:${'9'.repeat(64)}`,
  };
  const provenanceReceiptPath = path.join(root, 'image-provenance.json');
  const provenanceReceipt = writeCanonical(provenanceReceiptPath, {
    schemaVersion: 2, scope: 'neryth-staging-image-provenance', sourceSha,
  });
  const provenanceSignaturePath = path.join(root, 'image-provenance.json.sig');
  fs.writeFileSync(provenanceSignaturePath, 'fixture signature\n', { mode: 0o600 });
  fs.chmodSync(provenanceSignaturePath, 0o600);
  const provenanceSignatureSha256 = sha256(fs.readFileSync(provenanceSignaturePath));
  const image = writeCanonical(imagePath, {
    schemaVersion: 3,
    sourceSha,
    images,
    definitions: { manifestPath: definitionsPath, manifestSha256: definitions.sha256 },
    sourceMaps: { manifestPath: sourceMapsPath, manifestSha256: sourceMaps.sha256, servedJsSha256: servedJsSetSha256 },
    baseline: { sourceSha: 'f'.repeat(40), capturedAt: '2026-08-14T00:00:00Z', images: Object.fromEntries(Object.entries(images).map(([key, digest]) => [key, digest.replace(/^sha256:./, 'sha256:8')])) },
    provenance: {
      receiptPath: provenanceReceiptPath, receiptSha256: provenanceReceipt.sha256,
      signaturePath: provenanceSignaturePath, signatureSha256: provenanceSignatureSha256,
    },
  });
  const adapterDependencyPath = path.join(root, 'staging-adapter-helper.cjs');
  fs.writeFileSync(adapterDependencyPath, Buffer.from("'use strict';\nmodule.exports = {};\n"), { mode: 0o600 });
  fs.chmodSync(adapterDependencyPath, 0o600);
  const adapterDependency = { path: adapterDependencyPath, sha256: sha256(fs.readFileSync(adapterDependencyPath)) };
  const adapters = {};
  for (const gate of contract.GATE_DEFINITIONS) {
    const executablePath = path.join(root, `${gate.slug}.sh`);
    const executableBytes = Buffer.from('#!/bin/sh\nexit 0\n');
    fs.writeFileSync(executablePath, executableBytes, { mode: 0o700 });
    fs.chmodSync(executablePath, 0o700);
    const configPath = path.join(root, `${gate.slug}.config.json`);
    const inputs = {};
    for (const inputKey of gate.inputKeys) {
      const inputPath = path.join(root, `${gate.slug}-${inputKey}-staging.input`);
      const input = writeCanonical(inputPath, credentialSecret({
        gate: gate.slug,
        input: inputKey,
        targetSha256,
        runId,
        token: ['workloadAuthorizationCredential', 'providerWorkloadAuthorizationCredential'].includes(inputKey)
          ? signedWorkloadJwt(inputKey, { runId, fixtures: fixtureIds, authorization: fixtureAuthorization })
          : credentialToken(inputKey, `${gate.slug}:${inputKey}`),
      }));
      inputs[inputKey] = { path: inputPath, sha256: input.sha256 };
    }
    const config = writeCanonical(configPath, {
      schemaVersion: 3,
      scope: contract.ADAPTER_CONFIG_SCOPE,
      gate: gate.slug,
      target,
      inputs,
    });
    adapters[gate.key] = {
      executablePath,
      executableSha256: sha256(executableBytes),
      configPath,
      configSha256: config.sha256,
      dependencies: [adapterDependency],
    };
  }
  const signingKeyPath = path.join(root, 'signing-key');
  const syntheticPrivateKeyLabel = ['PRIVATE', 'KEY'].join(' ');
  const signingBytes = Buffer.from(`-----BEGIN OPENSSH ${syntheticPrivateKeyLabel}-----\nfixture\n-----END OPENSSH ${syntheticPrivateKeyLabel}-----\n`);
  fs.writeFileSync(signingKeyPath, signingBytes, { mode: 0o600 });
  fs.chmodSync(signingKeyPath, 0o600);
  const allowedSignersPath = path.join(root, 'allowed_signers');
  const allowedSignersBytes = Buffer.from('neryth-staging-backup ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFixtureOnly\n');
  fs.writeFileSync(allowedSignersPath, allowedSignersBytes, { mode: 0o600 });
  fs.chmodSync(allowedSignersPath, 0o600);
  const forbiddenSecretDigestsPath = path.join(root, 'staging-forbidden-secret-digests.json');
  const credentialRoles = contract.CREDENTIAL_ROLE_KEYS;
  const forbiddenSecretDigests = writeCanonical(
    forbiddenSecretDigestsPath,
    {
      schemaVersion: 4,
      scope: contract.CREDENTIAL_POLICY_SCOPE,
      roles: Object.fromEntries(credentialRoles.map((role, index) => [role, {
        active: [sha256(Buffer.from(`active-secret-${index}`))],
        previous: [sha256(Buffer.from(`previous-secret-${index}`))],
        overlap: [sha256(Buffer.from(`overlap-secret-${index}`))],
      }])),
    },
  );
  const writeExecutable = (name, body = '#!/bin/sh\nexit 0\n') => {
    const file = path.join(root, name);
    const bytes = Buffer.from(body);
    fs.writeFileSync(file, bytes, { mode: 0o700 }); fs.chmodSync(file, 0o700);
    return { path: file, sha256: sha256(bytes) };
  };
  const sharedCorePath = path.join(root, 'shared-core.cjs');
  const sharedCore = writeCanonical(sharedCorePath, { reviewed: true }, 0o600);
  const coreDependencies = Object.fromEntries(contract.CORE_DEPENDENCY_KEYS.map((role) => {
    const dependencyPath = path.join(root, `core-${role}.cjs`);
    const dependency = writeCanonical(dependencyPath, { role }, 0o600);
    return [role, { path: dependencyPath, sha256: dependency.sha256 }];
  }));
  const composition = writeExecutable('composition');
  const isolation = { provider: 'colima', profile: 'neryth-staging', dockerContext: 'colima-neryth-staging', targetIp: '127.0.0.1', vmIdentitySha256: '5'.repeat(64) };
  const infrastructurePath = path.join(root, 'infrastructure.json');
  const infrastructure = writeCanonical(infrastructurePath, {
    schemaVersion: 1, scope: 'neryth-production-like-staging-infrastructure', runId, sourceSha, targetSha256,
    compositionSha256: composition.sha256, imageManifestSha256: image.sha256,
    isolationSha256: sha256(Buffer.from(`${JSON.stringify(isolation)}\n`)),
    compositionDriver: 'docker-cli-primitives',
    services: Object.fromEntries(contract.SERVICE_ROLE_KEYS.map((role, index) => [role, {
      host: '127.0.0.1', port: 24100 + index, protocol: 'tcp',
    }])),
    ownership: {
      composeProject: target.composeProject,
      dockerContext: isolation.dockerContext,
      profile: isolation.profile,
      networkName: `${target.composeProject}-network`,
      volumes: {
        postgres: `${target.composeProject}-postgres`,
        redis: `${target.composeProject}-redis`,
        clamav: `${target.composeProject}-clamav`,
        uploads: `${target.composeProject}-uploads`,
      },
    },
  });
  const applicationConfigPath = path.join(root, 'application-config.json');
  const applicationConfig = writeCanonical(applicationConfigPath, {
    schemaVersion: 1, scope: contract.APPLICATION_CONFIG_SCOPE, runId, sourceSha, targetSha256,
    database: {
      host: '127.0.0.1', port: 24102, databaseName: 'neryth_staging_contract',
      appUsername: 'neryth_staging_app', ownerUsername: 'neryth_staging_owner',
      migrationUsername: 'neryth_staging_migration', providerUsername: 'neryth_staging_provider',
    },
    redis: { host: '127.0.0.1', port: 24103, database: 7, username: 'neryth-staging-app' },
    http: { host: '127.0.0.1', apiPort: 24100, frontendPort: 24101 },
    fixtures: fixtureIds,
    authorization: fixtureAuthorization,
    scanner: { writerUsername: 'scanner-staging-writer' },
    mail: { ...target.externalProviders.mail },
    turnstile: {
      siteKey: 'neryth-staging-turnstile-site-key',
      expectedHostname: target.hostname,
      expectedAction: 'admin-login',
      secretSha256: sha256(Buffer.from(credentialToken('turnstileCredential', 'secret-rotation:turnstileCredential'))),
    },
  });
  const privateArtifact = (name, bytes) => {
    const artifactPath = path.join(root, name);
    fs.writeFileSync(artifactPath, bytes, { mode: 0o600 });
    fs.chmodSync(artifactPath, 0o600);
    return { path: artifactPath, sha256: sha256(bytes) };
  };
  const failedMigration = privateArtifact('failed-migration.sql', Buffer.from('BEGIN;\nSELECT 1/0;\n'));
  const repairMigration = privateArtifact('repair-migration.sql', Buffer.from('BEGIN;\nSELECT 1;\nCOMMIT;\n'));
  const durableWorkload = privateArtifact('durable-workload.json', Buffer.from(`${JSON.stringify([{
    fileName: 'neryth-staging-redis-probe.txt',
    fileType: 'text/plain',
    fileBytesBase64: Buffer.from('neryth staging redis outage queue probe').toString('base64'),
  }])}\n`));
  const sendgridWebhookPublicKey = privateArtifact('sendgrid-webhook-public-key.txt', Buffer.from(`${webhookPublicKeyDerBase64}\n`));
  const faultRoutes = {
    mail: { route: 'neryth-staging-mail', protocol: 'tcp', listenPort: 587, upstreamHost: 'smtp.sendgrid.net', upstreamPort: 587, sni: null },
    ai: { route: 'neryth-staging-openai', protocol: 'tls-sni', listenPort: 443, upstreamHost: 'api.openai.com', upstreamPort: 443, sni: 'api.openai.com' },
    storage: { route: 'neryth-staging-storage', protocol: 'tls-sni', listenPort: 443, upstreamHost: `${target.externalProviders.storage.accountId}.r2.cloudflarestorage.com`, upstreamPort: 443, sni: `${target.externalProviders.storage.accountId}.r2.cloudflarestorage.com` },
    scanner: { route: 'neryth-staging-scanner', protocol: 'tcp', listenPort: 3310, upstreamHost: 'clamav', upstreamPort: 3310, sni: null },
  };
  const faultProxyConfig = privateArtifact('fault-proxy.json', Buffer.from(`${JSON.stringify({
    schemaVersion: 1, interface: 'neryth-fault-proxy-v1', adminPort: 8474,
    upstreamResolver: { protocol: 'udp', host: '1.1.1.1', port: 53 }, routes: faultRoutes,
  })}\n`));
  const faultProxyProducer = writeExecutable('fault-proxy-image-producer');
  const faultProxySource = writeExecutable('fault-proxy-source');
  const faultProxyDockerfile = privateArtifact('fault-proxy.Dockerfile', Buffer.from(
    `FROM node:22.13.0-alpine@${contract.FAULT_PROXY_ARM64_BASE_DIGEST}\n`,
  ));
  const dockerTool = writeExecutable('tool-docker');
  const faultProxyImageManifestPath = path.join(root, 'fault-proxy-image.json');
  const faultProxyImageManifest = writeCanonical(faultProxyImageManifestPath, {
    schemaVersion: 1, scope: 'neryth-staging-fault-proxy-image', sourceSha,
    platform: 'linux/arm64', baseImageDigest: contract.FAULT_PROXY_ARM64_BASE_DIGEST,
    imageDigest: images.faultProxy, sourceSha256: faultProxySource.sha256,
    dockerfileSha256: faultProxyDockerfile.sha256, dockerClientSha256: dockerTool.sha256,
    dockerContext: isolation.dockerContext, faultctlPath: '/neryth-faultctl',
    daemonPath: '/opt/neryth/fault-proxy.cjs',
  });
  const connectorSupervisor = writeExecutable('cloudflared-connector-supervisor');
  const executionConfigPath = path.join(root, 'execution-config.json');
  const executionConfig = writeCanonical(executionConfigPath, {
    schemaVersion: 2, scope: contract.EXECUTION_CONFIG_SCOPE, runId, sourceSha, targetSha256,
    executionLocus: { kind: 'host-controller', dockerContext: isolation.dockerContext, targetIp: '127.0.0.1' },
    persistentBaseline: [
      { kind: 'colima-profile', identity: isolation.profile, identitySha256: sha256(Buffer.from(isolation.profile)) },
      { kind: 'provider-account', identity: target.externalProviders.mail.parentUsername, identitySha256: sha256(Buffer.from(target.externalProviders.mail.parentUsername)) },
    ],
    faultProxy: {
      schemaVersion: 1, interface: 'neryth-fault-proxy-v1', adminPort: 8474,
      upstreamResolver: { protocol: 'udp', host: '1.1.1.1', port: 53 },
      config: faultProxyConfig,
      supplyChain: {
        platform: 'linux/arm64', baseImageDigest: contract.FAULT_PROXY_ARM64_BASE_DIGEST,
        producer: faultProxyProducer, source: faultProxySource, dockerfile: faultProxyDockerfile,
        imageManifest: { path: faultProxyImageManifestPath, sha256: faultProxyImageManifest.sha256 },
      },
      routes: faultRoutes,
    },
    cloudflaredConnector: {
      schemaVersion: 1, interface: 'neryth-cloudflared-connector-v1',
      supervisor: connectorSupervisor,
      tokenFilePath: path.join(stateDirectory, 'cloudflared-token'),
      readyFilePath: path.join(stateDirectory, 'cloudflared-ready.json'),
      metricsPort: 60123, maxLifetimeSeconds: 7200,
      tunnelId: '123e4567-e89b-42d3-a456-426614174000',
      hostname: target.hostname,
      origin: 'http://127.0.0.1:24101',
    },
    runtimeMounts: {
      secretsTmpfs: '/run/neryth-staging-secrets', uploadsTarget: '/app/uploads',
      postgresPasswordTarget: '/run/neryth-staging-secrets/postgres-password',
      postgresInitTarget: '/run/neryth-staging-secrets/postgres-init.sql',
      postgresBootstrapPasswordTarget: '/run/neryth-staging-secrets/postgres-bootstrap-password',
      databaseAppPasswordTarget: '/run/neryth-staging-secrets/database-app-password',
      migrationPasswordTarget: '/run/neryth-staging-secrets/migration-password',
      providerDatabasePasswordTarget: '/run/neryth-staging-secrets/provider-database-password',
      redisConfigTarget: '/run/neryth-staging-secrets/redis.conf',
      backendEnvironmentTarget: '/run/neryth-staging-secrets/backend.env',
      frontendConfigTarget: '/run/neryth-staging-secrets/Caddyfile',
      faultProxyConfigTarget: '/run/neryth-staging-secrets/fault-proxy.json',
    },
    gateCapabilities: {
      backupRestore: { backupArtifactPath: path.join(stateDirectory, 'backup.dump'), restoreDatabaseName: 'neryth_staging_restore' },
      failedDeploy: { candidateTransactionId: 'neryth-staging-candidate', rollbackTransactionId: 'neryth-staging-rollback', failureInjectionId: 'neryth-staging-failure' },
      forwardFix: { failedMigration, repairMigration, recoveryDatabaseName: 'neryth_staging_forward_fix' },
      redisOutage: { workload: durableWorkload, submitPath: '/api/v1/documents/upload/wo', statusPath: '/api/v1/documents' },
      providerOutage: {
        faultRoutes: { mail: 'neryth-staging-mail', ai: 'neryth-staging-openai', storage: 'neryth-staging-storage', scanner: 'neryth-staging-scanner' },
        sendgridWebhookId: '123456789', sendgridWebhookPath: '/api/v1/webhooks/sendgrid',
        sendgridWebhookEvents: ['bounce', 'deferred', 'delivered', 'dropped', 'processed', 'spam_report'],
        sendgridWebhookPublicKey,
        signedUrlReceipt: {
          path: path.join(stateDirectory, 'signed-url-issuance-receipt.json'),
          routeTemplate: '/api/v1/documents/{documentId}/download',
          responseMode: 'redirect-location-v1', maxTtlSeconds: 600,
        },
      },
      secretRotation: { boundary: 'email-delivery-correlation', containerRole: 'api', currentVariable: 'EMAIL_DELIVERY_CORRELATION_SECRET', previousVariable: 'EMAIL_DELIVERY_CORRELATION_SECRET_PREVIOUS' },
      sentry: {
        sourceMapArtifact: { path: sourceMapArtifactPath, sha256: sourceMapArtifact.sha256 },
        runtimeDsn: `https://${credentialToken('sentryIngestCredential', 'sentry:sentryIngestCredential')}@o123.ingest.sentry.io/${target.sentryProjectId}`,
      },
      cloudflareWaf: {
        zoneId: 'a'.repeat(32), dnsRecordId: 'b'.repeat(32),
        tunnelId: '123e4567-e89b-42d3-a456-426614174000', tunnelRouteHostname: target.hostname,
        tunnelConfigurationSha256: 'd'.repeat(64),
        tunnelOrigin: 'http://127.0.0.1:24101',
        rulesetId: 'c'.repeat(32), wafPhase: 'http_request_firewall_custom', wafEntrypoint: 'entry_point_ruleset',
      },
    },
  });
  const tools = Object.fromEntries(contract.TOOL_ROLE_KEYS.map((role) => {
    const tool = role === 'docker' ? dockerTool : writeExecutable(`tool-${role}`);
    return [role, tool];
  }));
  const nodePath = fs.realpathSync.native(process.execPath);
  const node = { path: nodePath, sha256: sha256(fs.readFileSync(nodePath)) };
  const lifecycleExecutable = writeExecutable('lifecycle');
  const lifecycleConfigPath = path.join(root, 'lifecycle-config.json');
  const lifecycleConfig = writeCanonical(lifecycleConfigPath, {
    schemaVersion: 3, scope: 'neryth-production-like-staging-lifecycle-config', runId, sourceSha, targetSha256,
    artifacts: { infrastructureSha256: infrastructure.sha256, applicationConfigSha256: applicationConfig.sha256, executionConfigSha256: executionConfig.sha256, compositionSha256: composition.sha256, imageManifestSha256: image.sha256, isolationSha256: sha256(Buffer.from(`${JSON.stringify(isolation)}\n`)) },
  });
  const rehearsalPath = path.join(root, 'rehearsal.json');
  const rehearsal = writeCanonical(rehearsalPath, {
    schemaVersion: 6,
    scope: 'neryth-production-like-staging-rehearsal',
    run: { id: runId },
    source: { sha: sourceSha },
    image: { manifestPath: imagePath, manifestSha256: image.sha256 },
    runtime: {
      sharedCore: { path: sharedCorePath, sha256: sharedCore.sha256 }, coreDependencies, composition,
      infrastructure: { path: infrastructurePath, sha256: infrastructure.sha256 },
      applicationConfig: { path: applicationConfigPath, sha256: applicationConfig.sha256 },
      executionConfig: { path: executionConfigPath, sha256: executionConfig.sha256 }, isolation,
      node: { ...node, version: '22.13.0' }, tools,
    },
    lifecycle: {
      executablePath: lifecycleExecutable.path, executableSha256: lifecycleExecutable.sha256,
      configPath: lifecycleConfigPath, configSha256: lifecycleConfig.sha256,
      dependencies: [],
      journalPath: path.join(stateDirectory, 'staging-transaction-journal.json'),
      cleanupEvidencePath: path.join(stateDirectory, 'staging-cleanup-evidence.json'),
    },
    target,
    adapters,
    credentialPolicy: {
      path: forbiddenSecretDigestsPath,
      sha256: forbiddenSecretDigests.sha256,
    },
    signing: {
      privateKeyPath: signingKeyPath,
      privateKeySha256: sha256(signingBytes),
      allowedSignersPath,
      allowedSignersSha256: sha256(allowedSignersBytes),
      signerIdentity: 'neryth-staging-backup',
    },
  });
  const approvalPath = path.join(root, 'approval.json');
  writeCanonical(approvalPath, {
    schemaVersion: 2,
    decision: 'STAGING_REHEARSAL_APPROVED',
    scope: 'neryth-production-like-staging',
    target: 'staging',
    sourceSha,
    runId,
    rehearsalManifestSha256: rehearsal.sha256,
    gates: contract.GATE_DEFINITIONS.map((gate) => gate.slug),
  });
  return {
    adapters,
    approvalPath,
    imagePath,
    infrastructurePath,
    rehearsalPath,
    root,
    runId,
    sourceSha,
    executionConfigPath,
    isolation,
    sharedCorePath,
    stateDirectory,
    allowedSignersPath,
    target,
    forbiddenSecretDigestsPath,
  };
}

test('execution persistent baseline must include the exact hashed Colima profile identity', (t) => {
  const item = fixture(t);
  const execution = JSON.parse(fs.readFileSync(item.executionConfigPath, 'utf8'));
  execution.persistentBaseline = execution.persistentBaseline
    .filter((entry) => entry.kind !== 'colima-profile');
  assert.throws(() => contract.validateExecutionConfig(execution, {
    runId: item.runId,
    sourceSha: item.sourceSha,
    targetSha256: execution.targetSha256,
    target: item.target,
    isolation: item.isolation,
    infrastructure: JSON.parse(fs.readFileSync(item.infrastructurePath, 'utf8')),
  }), /persistent baseline.*Colima staging profile/i);
});

test('active shared core rejects a same-byte alternate path before adapter use', (t) => {
  const item = fixture(t);
  const manifest = JSON.parse(fs.readFileSync(item.rehearsalPath, 'utf8'));
  const alternatePath = path.join(item.root, 'shared-core-copy.cjs');
  fs.copyFileSync(item.sharedCorePath, alternatePath);
  fs.chmodSync(alternatePath, 0o600);
  manifest.runtime.sharedCore.path = alternatePath;
  manifest.runtime.sharedCore.sha256 = sha256(fs.readFileSync(alternatePath));
  const manifestBinding = writeCanonical(item.rehearsalPath, manifest);
  const approval = JSON.parse(fs.readFileSync(item.approvalPath, 'utf8'));
  approval.rehearsalManifestSha256 = manifestBinding.sha256;
  writeCanonical(item.approvalPath, approval);
  assert.throws(() => contract.loadExecutionContract({
    approvalPath: item.approvalPath,
    rehearsalManifestPath: item.rehearsalPath,
    expectedSha: item.sourceSha,
    runId: item.runId,
    expectedSharedCorePath: item.sharedCorePath,
    environment: {},
  }), /exact canonical active runtime path/i);
});

function rewriteCredentialToken(item, adapterKey, inputKey, token) {
  const manifest = JSON.parse(fs.readFileSync(item.rehearsalPath, 'utf8'));
  const adapter = manifest.adapters[adapterKey];
  const config = JSON.parse(fs.readFileSync(adapter.configPath, 'utf8'));
  const credentialPath = config.inputs[inputKey].path;
  const credential = JSON.parse(fs.readFileSync(credentialPath, 'utf8'));
  credential.secretMaterialBase64 = Buffer.from(token, 'ascii').toString('base64');
  config.inputs[inputKey].sha256 = writeCanonical(credentialPath, credential).sha256;
  adapter.configSha256 = writeCanonical(adapter.configPath, config).sha256;
  const manifestBinding = writeCanonical(item.rehearsalPath, manifest);
  const approval = JSON.parse(fs.readFileSync(item.approvalPath, 'utf8'));
  approval.rehearsalManifestSha256 = manifestBinding.sha256;
  writeCanonical(item.approvalPath, approval);
}

test('approval v2 binds canonical rehearsal v6, application/execution configs, image v3, lifecycle v3 and credential policy v4', (t) => {
  const item = fixture(t);
  const result = contract.loadExecutionContract({
    approvalPath: item.approvalPath,
    rehearsalManifestPath: item.rehearsalPath,
    expectedSha: item.sourceSha,
    runId: item.runId,
    environment: {},
  });
  assert.equal(result.approval.value.schemaVersion, 2);
  assert.equal(result.manifest.value.schemaVersion, 6);
  assert.equal(result.runtime.executionConfig.value.schemaVersion, 2);
  assert.equal(result.image.path, item.imagePath);
  assert.equal(result.adapters.length, 8);
  assert.equal(result.target.environment, 'staging');
  assert.deepEqual(result.adapters[0].config.value.target, result.target);
  assert.equal(result.credentialPolicy.path, item.forbiddenSecretDigestsPath);
  assert.equal(result.runtime.applicationConfig.value.scope, contract.APPLICATION_CONFIG_SCOPE);
  assert.equal(result.adapters.flatMap((adapter) => adapter.inputs).length, 25);
});

test('legacy rehearsal manifest v5/v4/v2/v1 and adapter config v2/v1 are rejected on the execution path', (t) => {
  for (const legacy of ['manifest-v5', 'manifest-v4', 'manifest-v2', 'manifest-v1', 'config-v2', 'config-v1']) {
    const item = fixture(t);
    const manifest = JSON.parse(fs.readFileSync(item.rehearsalPath, 'utf8'));
    if (legacy.startsWith('manifest')) {
      manifest.schemaVersion = Number(legacy.at(-1));
    } else {
      const configPath = manifest.adapters.backupRestore.configPath;
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      config.schemaVersion = Number(legacy.at(-1));
      manifest.adapters.backupRestore.configSha256 = writeCanonical(configPath, config).sha256;
    }
    const manifestBinding = writeCanonical(item.rehearsalPath, manifest);
    const approval = JSON.parse(fs.readFileSync(item.approvalPath, 'utf8'));
    approval.rehearsalManifestSha256 = manifestBinding.sha256;
    writeCanonical(item.approvalPath, approval);

    assert.throws(() => contract.loadExecutionContract({
      approvalPath: item.approvalPath,
      rehearsalManifestPath: item.rehearsalPath,
      expectedSha: item.sourceSha,
      runId: item.runId,
      environment: {},
    }), /schemaVersion|schema|v6/i, legacy);
  }
});

test('manifest v6 and config v3 reject missing, extra and reordered top-level fields', (t) => {
  for (const [artifact, mutation] of [
    ['manifest', 'missing'], ['manifest', 'extra'], ['manifest', 'reordered'],
    ['config', 'missing'], ['config', 'extra'], ['config', 'reordered'],
  ]) {
    const item = fixture(t);
    const manifest = JSON.parse(fs.readFileSync(item.rehearsalPath, 'utf8'));
    if (artifact === 'manifest') {
      if (mutation === 'missing') delete manifest.credentialPolicy;
      if (mutation === 'extra') manifest.unreviewed = true;
      if (mutation === 'reordered') {
        const signing = manifest.signing;
        delete manifest.signing;
        const credentialPolicy = manifest.credentialPolicy;
        delete manifest.credentialPolicy;
        manifest.signing = signing;
        manifest.credentialPolicy = credentialPolicy;
      }
    } else {
      const configPath = manifest.adapters.backupRestore.configPath;
      let config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      if (mutation === 'missing') delete config.target;
      if (mutation === 'extra') config.unreviewed = true;
      if (mutation === 'reordered') {
        config = {
          scope: config.scope,
          schemaVersion: config.schemaVersion,
          gate: config.gate,
          target: config.target,
          inputs: config.inputs,
        };
      }
      manifest.adapters.backupRestore.configSha256 = writeCanonical(configPath, config).sha256;
    }
    const manifestBinding = writeCanonical(item.rehearsalPath, manifest);
    const approval = JSON.parse(fs.readFileSync(item.approvalPath, 'utf8'));
    approval.rehearsalManifestSha256 = manifestBinding.sha256;
    writeCanonical(item.approvalPath, approval);
    assert.throws(() => contract.loadExecutionContract({
      approvalPath: item.approvalPath,
      rehearsalManifestPath: item.rehearsalPath,
      expectedSha: item.sourceSha,
      runId: item.runId,
      environment: {},
    }), /exact ordered v6 schema|exact adapter config schema/i, `${artifact}-${mutation}`);
  }
});

test('target uses the exact ordered v3 external provider identity schema', (t) => {
  const item = fixture(t);
  assert.deepEqual(Object.keys(item.target), [
    'environment', 'hostname', 'targetIp', 'stateDirectory', 'composeProject',
    'cloudflareParentZone', 'cloudflareAccountId', 'sentryOrganization', 'sentryRegion', 'sentryProject',
    'sentryProjectId', 'externalProviders',
  ]);
  assert.doesNotThrow(() => contract.validateTarget(item.target));

  const reordered = {
    hostname: item.target.hostname,
    environment: item.target.environment,
    targetIp: item.target.targetIp,
    stateDirectory: item.target.stateDirectory,
    composeProject: item.target.composeProject,
    cloudflareParentZone: item.target.cloudflareParentZone,
    cloudflareAccountId: item.target.cloudflareAccountId,
    sentryOrganization: item.target.sentryOrganization,
    sentryRegion: item.target.sentryRegion,
    sentryProject: item.target.sentryProject,
    sentryProjectId: item.target.sentryProjectId,
    externalProviders: item.target.externalProviders,
  };
  assert.throws(() => contract.validateTarget(reordered), /exact schema/i);
});

test('target IP accepts only the exact IPv4 loopback origin string', (t) => {
  const item = fixture(t);
  assert.doesNotThrow(() => contract.validateTarget(item.target));
  for (const targetIp of [
    '186.240.150.172',
    '86.105.4.244',
    '203.0.113.77',
    '127.0.0.2',
    '::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '127.000.000.001',
  ]) {
    assert.throws(
      () => contract.validateTarget({ ...item.target, targetIp }),
      /exact loopback origin 127\.0\.0\.1/i,
      targetIp,
    );
  }
});

test('execution contract rejects every non-exact-loopback manifest target before adapter config use', (t) => {
  for (const targetIp of [
    '186.240.150.172', '86.105.4.244', '203.0.113.77', '127.0.0.2', '::1',
    '::ffff:127.0.0.1', '::ffff:7f00:1', '127.000.000.001',
  ]) {
    const item = fixture(t);
    const manifest = JSON.parse(fs.readFileSync(item.rehearsalPath, 'utf8'));
    manifest.target.targetIp = targetIp;
    const manifestBinding = writeCanonical(item.rehearsalPath, manifest);
    const approval = JSON.parse(fs.readFileSync(item.approvalPath, 'utf8'));
    approval.rehearsalManifestSha256 = manifestBinding.sha256;
    writeCanonical(item.approvalPath, approval);

    assert.throws(() => contract.loadExecutionContract({
      approvalPath: item.approvalPath,
      rehearsalManifestPath: item.rehearsalPath,
      expectedSha: item.sourceSha,
      runId: item.runId,
      environment: {},
    }), /exact loopback origin 127\.0\.0\.1/i, targetIp);
  }
});

test('hostname must be a strict staging child of the exact Cloudflare parent zone', (t) => {
  const item = fixture(t);
  for (const target of [
    { ...item.target, hostname: item.target.cloudflareParentZone },
    { ...item.target, hostname: 'api.staging.evil-example.invalid' },
    { ...item.target, cloudflareParentZone: '*.example.invalid' },
    { ...item.target, hostname: 'staging.prod.neryth.com', cloudflareParentZone: 'prod.neryth.com' },
    { ...item.target, hostname: 'staging.production.neryth.com', cloudflareParentZone: 'production.neryth.com' },
  ]) {
    assert.throws(
      () => contract.validateTarget(target),
      /hostname|parent zone|strict staging child/i,
      JSON.stringify(target),
    );
  }
});

test('production runtime bindings reject user-owned executable ancestry', (t) => {
  if (typeof process.getuid !== 'function' || process.getuid() === 0) {
    t.skip('test requires a non-root runner to exercise the production owner boundary');
    return;
  }
  const directory = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'neryth-runtime-owner-'));
  fs.chmodSync(directory, 0o700);
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const executable = path.join(directory, 'runtime.cjs');
  fs.writeFileSync(executable, `'use strict';\n`, { mode: 0o700 });
  fs.chmodSync(executable, 0o700);
  assert.throws(() => contract.readBoundFile(executable, {
    label: 'production runtime fixture', maxBytes: 1024, executable: true,
    ownerUid: 0, ancestorOwnerUid: 0,
  }), /exact trusted owner/i);
});

test('Sentry organization is canonical and the project is staging-only', (t) => {
  const item = fixture(t);
  for (const [field, value] of [
    ['sentryOrganization', 'Neryth'],
    ['sentryOrganization', 'https://sentry.io/neryth'],
    ['sentryProject', 'neryth'],
    ['sentryProject', 'neryth-production'],
  ]) {
    assert.throws(
      () => contract.validateTarget({ ...item.target, [field]: value }),
      /Sentry|staging|project|organization/i,
      `${field}=${value}`,
    );
  }
});

test('every adapter config independently repeats the exact authoritative target descriptor', (t) => {
  const item = fixture(t);
  const manifest = JSON.parse(fs.readFileSync(item.rehearsalPath, 'utf8'));
  const configPath = manifest.adapters.failedDeploy.configPath;
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  config.target.hostname = 'staging-attacker.neryth.com';
  const updatedConfig = writeCanonical(configPath, config);
  manifest.adapters.failedDeploy.configSha256 = updatedConfig.sha256;
  const updatedManifest = writeCanonical(item.rehearsalPath, manifest);
  const approval = JSON.parse(fs.readFileSync(item.approvalPath, 'utf8'));
  approval.rehearsalManifestSha256 = updatedManifest.sha256;
  writeCanonical(item.approvalPath, approval);

  assert.throws(() => contract.loadExecutionContract({
    approvalPath: item.approvalPath,
    rehearsalManifestPath: item.rehearsalPath,
    expectedSha: item.sourceSha,
    runId: item.runId,
    environment: {},
  }), /failed-deploy.*target descriptor.*rehearsal manifest/i);
});

test('every v3 provider selector participates in exact manifest-config target parity', (t) => {
  const alternateValues = {
    cloudflareParentZone: 'attacker.invalid',
    cloudflareAccountId: '9'.repeat(32),
    sentryOrganization: 'attacker-org',
    sentryRegion: 'de',
    sentryProject: 'attacker-staging',
    sentryProjectId: '4509876543210987',
    externalProviders: { ...externalProviders(), ai: { ...externalProviders().ai, projectName: 'attacker-staging' } },
  };
  for (const [field, value] of Object.entries(alternateValues)) {
    const item = fixture(t);
    const manifest = JSON.parse(fs.readFileSync(item.rehearsalPath, 'utf8'));
    const configPath = manifest.adapters.cloudflareWaf.configPath;
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    config.target[field] = value;
    if (field === 'cloudflareParentZone') config.target.hostname = 'staging-attacker.attacker.invalid';
    if (field === 'cloudflareAccountId') {
      config.target.externalProviders.storage.accountId = value;
    }
    const updatedConfig = writeCanonical(configPath, config);
    manifest.adapters.cloudflareWaf.configSha256 = updatedConfig.sha256;
    const updatedManifest = writeCanonical(item.rehearsalPath, manifest);
    const approval = JSON.parse(fs.readFileSync(item.approvalPath, 'utf8'));
    approval.rehearsalManifestSha256 = updatedManifest.sha256;
    writeCanonical(item.approvalPath, approval);

    const expectedFailure = field === 'cloudflareParentZone'
      ? /reviewed neryth\.com zone/i
      : /cloudflare-waf.*target descriptor.*rehearsal manifest/i;
    assert.throws(() => contract.loadExecutionContract({
      approvalPath: item.approvalPath,
      rehearsalManifestPath: item.rehearsalPath,
      expectedSha: item.sourceSha,
      runId: item.runId,
      environment: {},
    }), expectedFailure, field);
  }
});

test('external provider objects are exact ordered staging identities with no endpoint selector', (t) => {
  const item = fixture(t);
  assert.deepEqual(Object.keys(item.target.externalProviders), ['mail', 'ai', 'storage', 'scanner']);
  assert.deepEqual(Object.keys(item.target.externalProviders.mail), [
    'provider', 'parentUsername', 'subuser', 'subuserId', 'senderAddress',
    'testRecipientAddress', 'eventWebhookPublicKeySha256',
  ]);
  assert.deepEqual(Object.keys(item.target.externalProviders.ai), [
    'provider', 'projectId', 'projectName', 'chatModel', 'embeddingModel',
  ]);
  assert.deepEqual(Object.keys(item.target.externalProviders.storage), [
    'provider', 'accountId', 'accessKeyId', 'bucket', 'region',
  ]);
  assert.deepEqual(Object.keys(item.target.externalProviders.scanner), [
    'provider', 'imageDigest', 'definitionsDigest', 'writerContract',
  ]);
  const plusAliasTarget = structuredClone(item.target);
  plusAliasTarget.externalProviders.mail.testRecipientAddress = 'support.neryth+staging-gate@gmail.com';
  assert.doesNotThrow(() => contract.validateTarget(plusAliasTarget));

  for (const mutate of [
    (target) => { delete target.externalProviders.mail.senderAddress; },
    (target) => { target.externalProviders.ai.endpoint = 'https://api.openai.com'; },
    (target) => { target.externalProviders.storage.accountId = '9'.repeat(32); },
    (target) => { target.externalProviders.mail.subuserId = 'not-numeric'; },
    (target) => { target.externalProviders.mail.provider = 'smtp'; },
    (target) => { target.externalProviders.mail.senderAddress = 'gate@example.invalid'; },
    (target) => { target.externalProviders.mail.testRecipientAddress = 'not-an-email'; },
    (target) => { target.externalProviders.mail.testRecipientAddress = 'billing@customer.com'; },
    (target) => { target.externalProviders.ai.provider = 'other'; },
    (target) => { target.externalProviders.ai.projectId = 'project-unbound'; },
    (target) => { target.externalProviders.ai.projectName = 'neryth-production'; },
    (target) => { target.externalProviders.ai.chatModel = 'gpt-unreviewed'; },
    (target) => { target.externalProviders.ai.embeddingModel = 'embedding-unreviewed'; },
    (target) => { target.externalProviders.storage.provider = 's3'; },
    (target) => { target.externalProviders.storage.accessKeyId = 'unsafe key'; },
    (target) => { target.externalProviders.storage.bucket = 'neryth-production'; },
    (target) => { target.externalProviders.storage.region = 'us-east-1'; },
    (target) => { target.externalProviders.scanner.provider = 'remote-scanner'; },
    (target) => { target.externalProviders.scanner.imageDigest = 'latest'; },
    (target) => { target.externalProviders.scanner.definitionsDigest = target.externalProviders.scanner.imageDigest; },
    (target) => { target.externalProviders.scanner.writerContract = 'arbitrary-writer'; },
    (target) => {
      target.externalProviders = {
        ai: target.externalProviders.ai,
        mail: target.externalProviders.mail,
        storage: target.externalProviders.storage,
        scanner: target.externalProviders.scanner,
      };
    },
  ]) {
    const target = structuredClone(item.target);
    mutate(target);
    assert.throws(() => contract.validateTarget(target), /provider|account|sender|project|bucket|scanner|schema|endpoint/i);
  }
});

test('credential roles enforce provider 4096, scanner ASCII, official R2 and email correlation classes', (t) => {
  for (const [adapterKey, inputKey, token, expectedBytes] of [
    ['providerOutage', 'sendgridControlPlaneCredential', 'm'.repeat(32), 32],
    ['providerOutage', 'openaiProjectServiceAccountCredential', `sk-proj-${'A'.repeat(56)}`, 64],
    ['providerOutage', 'openaiProjectServiceAccountCredential', `sk-${'A'.repeat(4093)}`, 4096],
    ['providerOutage', 'r2SecretAccessKeyCredential', 'a'.repeat(64), 64],
    ['providerOutage', 'r2SecretAccessKeyCredential', 'QUJD'.repeat(16), 64],
    ['providerOutage', 'scannerWriterCredential', 'S'.repeat(32), 32],
    ['secretRotation', 'rotationCurrentCredential', 'J'.repeat(64), 64],
  ]) {
    assert.equal(Buffer.byteLength(token, 'ascii'), expectedBytes);
    const item = fixture(t);
    rewriteCredentialToken(item, adapterKey, inputKey, token);
    assert.doesNotThrow(() => contract.loadExecutionContract({
      approvalPath: item.approvalPath,
      rehearsalManifestPath: item.rehearsalPath,
      expectedSha: item.sourceSha,
      runId: item.runId,
      environment: {},
    }), inputKey);
  }

  for (const [inputKey, token] of [
    ['openaiProjectServiceAccountCredential', 'x'.repeat(4097)],
    ['openaiProjectServiceAccountCredential', `opaque\r\n${'x'.repeat(32)}`],
    ['openaiProjectServiceAccountCredential', `opaque\0${'x'.repeat(32)}`],
    ['openaiProjectServiceAccountCredential', 'https://api.example.invalid/secret-token-padding'],
    ['openaiProjectServiceAccountCredential', 'postgresql://user:pass@db.example.invalid/neryth'],
    ['openaiProjectServiceAccountCredential', 'production-account-secret-token-padding-1234567890'],
    ['openaiProjectServiceAccountCredential', '203.0.113.77-opaque-secret-token-padding-1234567890'],
    ['r2SecretAccessKeyCredential', 'x'.repeat(129)],
    ['r2SecretAccessKeyCredential', `opaque token ${'x'.repeat(30)}`],
    ['r2SecretAccessKeyCredential', `opaque:${'x'.repeat(32)}`],
    ['r2SecretAccessKeyCredential', `opaque@${'x'.repeat(32)}`],
    ['r2SecretAccessKeyCredential', 'https://api.example.invalid/secret-token-padding'],
    ['r2SecretAccessKeyCredential', 'postgresql://user:pass@db.example.invalid/neryth'],
    ['r2SecretAccessKeyCredential', 'production-account-secret-token-padding-1234567890'],
    ['r2SecretAccessKeyCredential', '203.0.113.77-opaque-secret-token-padding-1234567890'],
    ['r2SecretAccessKeyCredential', 'A'.repeat(31)],
  ]) {
    const item = fixture(t);
    rewriteCredentialToken(item, 'providerOutage', inputKey, token);
    assert.throws(() => contract.loadExecutionContract({
      approvalPath: item.approvalPath,
      rehearsalManifestPath: item.rehearsalPath,
      expectedSha: item.sourceSha,
      runId: item.runId,
      environment: {},
    }), /credential|secret|selector|4096|canonical|character|r2/i, `${inputKey}:${token.slice(0, 24)}`);
  }
});

test('credential policy v4 is exact, canonical, 0600 and covers all twenty-five roles in order', (t) => {
  const roles = contract.CREDENTIAL_ROLE_KEYS;
  assert.equal(roles.length, 25);
  const item = fixture(t);
  const basePolicy = JSON.parse(fs.readFileSync(item.forbiddenSecretDigestsPath, 'utf8'));
  assert.deepEqual(Object.keys(basePolicy), ['schemaVersion', 'scope', 'roles']);
  assert.deepEqual(Object.keys(basePolicy.roles), roles);

  for (const mutation of ['missing', 'extra', 'reordered', 'empty-active', 'unsorted-set', 'duplicate-in-set', 'mode']) {
    const candidate = fixture(t);
    const manifest = JSON.parse(fs.readFileSync(candidate.rehearsalPath, 'utf8'));
    const policy = JSON.parse(fs.readFileSync(candidate.forbiddenSecretDigestsPath, 'utf8'));
    if (mutation === 'missing') delete policy.roles[roles[0]];
    if (mutation === 'extra') policy.unreviewedCredential = 'f'.repeat(64);
    if (mutation === 'reordered') {
      policy.roles = Object.fromEntries([...Object.entries(policy.roles).reverse()]);
    }
    if (mutation === 'empty-active') policy.roles[roles[0]].active = [];
    if (mutation === 'unsorted-set') policy.roles[roles[0]].active = ['f'.repeat(64), '0'.repeat(64)];
    if (mutation === 'duplicate-in-set') policy.roles[roles[0]].active = ['0'.repeat(64), '0'.repeat(64)];
    if (mutation === 'mode') fs.chmodSync(candidate.forbiddenSecretDigestsPath, 0o640);
    else {
      const binding = writeCanonical(candidate.forbiddenSecretDigestsPath, policy);
      manifest.credentialPolicy.sha256 = binding.sha256;
      const manifestBinding = writeCanonical(candidate.rehearsalPath, manifest);
      const approval = JSON.parse(fs.readFileSync(candidate.approvalPath, 'utf8'));
      approval.rehearsalManifestSha256 = manifestBinding.sha256;
      writeCanonical(candidate.approvalPath, approval);
    }
    assert.throws(() => contract.loadExecutionContract({
      approvalPath: candidate.approvalPath,
      rehearsalManifestPath: candidate.rehearsalPath,
      expectedSha: candidate.sourceSha,
      runId: candidate.runId,
      environment: {},
    }), /credential policy|forbidden secret|0600|exact.*role/i, mutation);
  }
});

test('credential policy permits the same production digest across roles and epochs', (t) => {
  const item = fixture(t);
  const manifest = JSON.parse(fs.readFileSync(item.rehearsalPath, 'utf8'));
  const policy = JSON.parse(fs.readFileSync(item.forbiddenSecretDigestsPath, 'utf8'));
  const shared = policy.roles.databaseOwnerCredential.active[0];
  policy.roles.databaseOwnerCredential.overlap = [shared];
  policy.roles.migrationOwnerCredential.active = [shared];
  policy.roles.migrationOwnerCredential.previous = [];
  policy.roles.migrationOwnerCredential.overlap = [];
  const policyBinding = writeCanonical(item.forbiddenSecretDigestsPath, policy);
  manifest.credentialPolicy.sha256 = policyBinding.sha256;
  const manifestBinding = writeCanonical(item.rehearsalPath, manifest);
  const approval = JSON.parse(fs.readFileSync(item.approvalPath, 'utf8'));
  approval.rehearsalManifestSha256 = manifestBinding.sha256;
  writeCanonical(item.approvalPath, approval);
  assert.doesNotThrow(() => contract.loadExecutionContract({
    approvalPath: item.approvalPath,
    rehearsalManifestPath: item.rehearsalPath,
    expectedSha: item.sourceSha,
    runId: item.runId,
    environment: {},
  }));
});

test('decoded staging credentials must be pairwise distinct and exclude denylisted production digests', (t) => {
  for (const mutation of ['shared-compatible', 'denylisted']) {
    const item = fixture(t);
    const manifest = JSON.parse(fs.readFileSync(item.rehearsalPath, 'utf8'));
    const firstConfig = JSON.parse(fs.readFileSync(manifest.adapters.backupRestore.configPath, 'utf8'));
    const secondConfig = JSON.parse(fs.readFileSync(manifest.adapters.forwardFix.configPath, 'utf8'));
    const firstPath = firstConfig.inputs.databaseOwnerCredential.path;
    const secondPath = secondConfig.inputs.migrationOwnerCredential.path;
    const first = JSON.parse(fs.readFileSync(firstPath, 'utf8'));
    const second = JSON.parse(fs.readFileSync(secondPath, 'utf8'));
    second.secretMaterialBase64 = first.secretMaterialBase64;
    const secondBinding = writeCanonical(secondPath, second);
    secondConfig.inputs.migrationOwnerCredential.sha256 = secondBinding.sha256;
    const secondConfigBinding = writeCanonical(manifest.adapters.forwardFix.configPath, secondConfig);
    manifest.adapters.forwardFix.configSha256 = secondConfigBinding.sha256;
    if (mutation === 'denylisted') {
      const policy = JSON.parse(fs.readFileSync(item.forbiddenSecretDigestsPath, 'utf8'));
      policy.roles.databaseOwnerCredential.active = [sha256(Buffer.from(first.secretMaterialBase64, 'base64'))];
      const policyBinding = writeCanonical(item.forbiddenSecretDigestsPath, policy);
      manifest.credentialPolicy.sha256 = policyBinding.sha256;
      second.secretMaterialBase64 = Buffer.from(`RoleSecret${'9'.repeat(48)}`, 'ascii').toString('base64');
      const uniqueBinding = writeCanonical(secondPath, second);
      secondConfig.inputs.migrationOwnerCredential.sha256 = uniqueBinding.sha256;
      const uniqueConfigBinding = writeCanonical(manifest.adapters.forwardFix.configPath, secondConfig);
      manifest.adapters.forwardFix.configSha256 = uniqueConfigBinding.sha256;
    }
    const manifestBinding = writeCanonical(item.rehearsalPath, manifest);
    const approval = JSON.parse(fs.readFileSync(item.approvalPath, 'utf8'));
    approval.rehearsalManifestSha256 = manifestBinding.sha256;
    writeCanonical(item.approvalPath, approval);

    const load = () => contract.loadExecutionContract({
      approvalPath: item.approvalPath,
      rehearsalManifestPath: item.rehearsalPath,
      expectedSha: item.sourceSha,
      runId: item.runId,
      environment: {},
    });
    if (mutation === 'shared-compatible') assert.throws(load, /pairwise-distinct/i, mutation);
    else assert.throws(load, /denylist|production.*digest/i, mutation);
  }
});

test('adapter inputs reject a hidden target selector while preserving the valid credential binding', (t) => {
  const item = fixture(t);
  const manifest = JSON.parse(fs.readFileSync(item.rehearsalPath, 'utf8'));
  const configPath = manifest.adapters.secretRotation.configPath;
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  config.inputs.rotationCurrentCredential.dockerContext = 'production';
  const updatedConfig = writeCanonical(configPath, config);
  manifest.adapters.secretRotation.configSha256 = updatedConfig.sha256;
  const updatedManifest = writeCanonical(item.rehearsalPath, manifest);
  const approval = JSON.parse(fs.readFileSync(item.approvalPath, 'utf8'));
  approval.rehearsalManifestSha256 = updatedManifest.sha256;
  writeCanonical(item.approvalPath, approval);

  assert.throws(() => contract.loadExecutionContract({
    approvalPath: item.approvalPath,
    rehearsalManifestPath: item.rehearsalPath,
    expectedSha: item.sourceSha,
    runId: item.runId,
    environment: {},
  }), /second target selector.*dockerContext/i);
});

test('legacy provider, Sentry and Cloudflare credential role names are rejected', (t) => {
  for (const [adapterKey, currentKey, legacyKey] of [
    ['providerOutage', 'sendgridControlPlaneCredential', 'providerCredential'],
    ['sentry', 'sentryApiCredential', 'sentryCredential'],
    ['cloudflareWaf', 'cloudflareApiCredential', 'cloudflareCredential'],
  ]) {
    const item = fixture(t);
    const manifest = JSON.parse(fs.readFileSync(item.rehearsalPath, 'utf8'));
    const adapter = manifest.adapters[adapterKey];
    const config = JSON.parse(fs.readFileSync(adapter.configPath, 'utf8'));
    const inputs = {};
    for (const [key, binding] of Object.entries(config.inputs)) {
      inputs[key === currentKey ? legacyKey : key] = binding;
    }
    config.inputs = inputs;
    const configBinding = writeCanonical(adapter.configPath, config);
    adapter.configSha256 = configBinding.sha256;
    const manifestBinding = writeCanonical(item.rehearsalPath, manifest);
    const approval = JSON.parse(fs.readFileSync(item.approvalPath, 'utf8'));
    approval.rehearsalManifestSha256 = manifestBinding.sha256;
    writeCanonical(item.approvalPath, approval);
    assert.throws(() => contract.loadExecutionContract({
      approvalPath: item.approvalPath,
      rehearsalManifestPath: item.rehearsalPath,
      expectedSha: item.sourceSha,
      runId: item.runId,
      environment: {},
    }), /exact credential-only allowlist/i, legacyKey);
  }
});

test('credential content rejects production selectors, structured routing and non-secret shapes before adapters', (t) => {
  const mutations = [
    ['dsn', 'postgresql://prod.example.invalid/neryth'],
    ['hostname', 'prod.example.invalid.example.invalid'],
    ['ip', '86.105.4.3-opaque-token-padding-123456789'],
    ['zone', 'zone-primary-opaque-secret-token-1234567890'],
    ['account', 'prod-account-12345678901234567890'],
    ['endpoint', 'api-endpoint-production-1234567890'],
    ['extra-key', null],
    ['nested-selector', null],
    ['array-selector', null],
    ['top-level-string', null],
  ];
  for (const [mutation, token] of mutations) {
    const item = fixture(t);
    const manifest = JSON.parse(fs.readFileSync(item.rehearsalPath, 'utf8'));
    const adapter = manifest.adapters.cloudflareWaf;
    const config = JSON.parse(fs.readFileSync(adapter.configPath, 'utf8'));
    const inputKey = 'cloudflareApiCredential';
    const inputPath = config.inputs[inputKey].path;
    const targetSha256 = sha256(Buffer.from(`${JSON.stringify(manifest.target)}\n`));
    let credential = credentialSecret({
      gate: 'cloudflare-waf', input: inputKey, targetSha256, runId: item.runId, token: token || undefined,
    });
    if (mutation === 'extra-key') credential.endpoint = 'prod.example.invalid';
    if (mutation === 'nested-selector') credential.secretMaterialBase64 = { endpoint: 'prod.example.invalid' };
    if (mutation === 'array-selector') credential.secretMaterialBase64 = ['prod.example.invalid'];
    if (mutation === 'top-level-string') credential = 'postgresql://prod.example.invalid/neryth';
    const credentialBinding = writeCanonical(inputPath, credential);
    config.inputs[inputKey].sha256 = credentialBinding.sha256;
    const configBinding = writeCanonical(adapter.configPath, config);
    manifest.adapters.cloudflareWaf.configSha256 = configBinding.sha256;
    const manifestBinding = writeCanonical(item.rehearsalPath, manifest);
    const approval = JSON.parse(fs.readFileSync(item.approvalPath, 'utf8'));
    approval.rehearsalManifestSha256 = manifestBinding.sha256;
    writeCanonical(item.approvalPath, approval);

    assert.throws(() => contract.loadExecutionContract({
      approvalPath: item.approvalPath,
      rehearsalManifestPath: item.rehearsalPath,
      expectedSha: item.sourceSha,
      runId: item.runId,
      environment: {},
    }), /credential|secret|selector|schema|staging-only/i, mutation);
  }
});

test('approval v1, hash drift, extra fields and noncanonical bytes fail closed', (t) => {
  for (const mutation of ['v1', 'hash', 'extra', 'pretty']) {
    const item = fixture(t);
    const approval = JSON.parse(fs.readFileSync(item.approvalPath, 'utf8'));
    if (mutation === 'v1') approval.schemaVersion = 1;
    if (mutation === 'hash') approval.rehearsalManifestSha256 = '0'.repeat(64);
    if (mutation === 'extra') approval.unreviewed = true;
    const bytes = mutation === 'pretty'
      ? `${JSON.stringify(approval, null, 2)}\n`
      : `${JSON.stringify(approval)}\n`;
    fs.writeFileSync(item.approvalPath, bytes, { mode: 0o600 });
    assert.throws(() => contract.loadExecutionContract({
      approvalPath: item.approvalPath,
      rehearsalManifestPath: item.rehearsalPath,
      expectedSha: item.sourceSha,
      runId: item.runId,
      environment: {},
    }), /approval|canonical|schema|hash/i, mutation);
  }
});

test('ambient staging, Docker, Compose, database, provider and credential variables are rejected', () => {
  for (const name of [
    'NERYTH_STAGING_HOSTNAME', 'STAGING_TARGET', 'DOCKER_HOST', 'COMPOSE_PROJECT_NAME',
    'DATABASE_URL', 'PAYMENT_PROVIDER_KEY', 'AWS_CREDENTIAL_FILE',
  ]) {
    assert.throws(
      () => contract.rejectAmbientEnvironment({ SAFE: 'ok', [name]: 'ambient' }),
      new RegExp(name, 'i'),
      name,
    );
  }
  assert.doesNotThrow(() => contract.rejectAmbientEnvironment({ HOME: '/tmp', LANG: 'C', PATH: '/usr/bin:/bin' }));
});

test('private inputs reject symlinks, hard links, permissive modes and symlink ancestors', (t) => {
  const item = fixture(t);
  const regular = path.join(item.root, 'regular.json');
  fs.writeFileSync(regular, '{}\n', { mode: 0o600 });
  fs.chmodSync(regular, 0o600);
  const symlink = path.join(item.root, 'symlink.json');
  fs.symlinkSync(regular, symlink);
  assert.throws(() => contract.readBoundFile(symlink, { label: 'fixture', mode: 0o600 }), /symlink|canonical/i);

  const hardlink = path.join(item.root, 'hardlink.json');
  fs.linkSync(regular, hardlink);
  assert.throws(() => contract.readBoundFile(regular, { label: 'fixture', mode: 0o600 }), /one link|link count/i);

  fs.rmSync(hardlink);
  fs.chmodSync(regular, 0o640);
  assert.throws(() => contract.readBoundFile(regular, { label: 'fixture', mode: 0o600 }), /0600|mode/i);

  const realParent = path.join(item.root, 'real-parent');
  const linkedParent = path.join(item.root, 'linked-parent');
  fs.mkdirSync(realParent, { mode: 0o700 });
  fs.symlinkSync(realParent, linkedParent);
  const nested = path.join(realParent, 'nested.json');
  fs.writeFileSync(nested, '{}\n', { mode: 0o600 });
  assert.throws(
    () => contract.readBoundFile(path.join(linkedParent, 'nested.json'), { label: 'fixture', mode: 0o600 }),
    /canonical|symlink/i,
  );
});

test('bound reader rejects sparse oversize and concurrent growth with a size-bounded positional FD read', (t) => {
  const item = fixture(t);
  const sparse = path.join(item.root, 'sparse-private.bin');
  const sparseDescriptor = fs.openSync(sparse, 'wx', 0o600);
  fs.ftruncateSync(sparseDescriptor, 1024 * 1024 * 1024);
  fs.closeSync(sparseDescriptor);
  fs.chmodSync(sparse, 0o600);
  assert.equal(fs.statSync(sparse).nlink, 1);
  assert.throws(
    () => contract.readBoundFile(sparse, { label: 'sparse private fixture', maxBytes: 64, mode: 0o600 }),
    /byte bound|size/i,
  );

  const growing = path.join(item.root, 'growing-private.bin');
  fs.writeFileSync(growing, 'seed', { mode: 0o600 });
  fs.chmodSync(growing, 0o600);
  const originalReadSync = fs.readSync;
  let requestedBytes = 0;
  let grew = false;
  fs.readSync = function hostileGrowingRead(descriptor, buffer, offset, length, position) {
    requestedBytes += length;
    if (!grew) {
      grew = true;
      fs.appendFileSync(growing, Buffer.alloc(4096, 0x61));
    }
    return originalReadSync.call(fs, descriptor, buffer, offset, length, position);
  };
  try {
    assert.throws(
      () => contract.readBoundFile(growing, { label: 'growing private fixture', maxBytes: 64, mode: 0o600 }),
      /grew|byte count|changed|byte bound|size/i,
    );
  } finally {
    fs.readSync = originalReadSync;
  }
  assert.equal(grew, true);
  assert.ok(requestedBytes <= 5, `reader requested ${requestedBytes} bytes after a four-byte pre-stat`);
  assert.throws(
    () => contract.readBoundFile(growing, { label: 'unsafe maximum fixture', maxBytes: Number.MAX_SAFE_INTEGER + 1, mode: 0o600 }),
    /maxBytes|safe integer|byte bound/i,
  );
});

test('adapter executable rejects a group/world-writable non-sticky ancestor before spawn', (t) => {
  const item = fixture(t);
  const manifest = JSON.parse(fs.readFileSync(item.rehearsalPath, 'utf8'));
  const original = manifest.adapters.backupRestore.executablePath;
  const unsafeDirectory = path.join(item.root, 'unsafe-adapter-parent');
  fs.mkdirSync(unsafeDirectory, { mode: 0o777 });
  fs.chmodSync(unsafeDirectory, 0o777);
  const moved = path.join(unsafeDirectory, path.basename(original));
  fs.renameSync(original, moved);
  manifest.adapters.backupRestore.executablePath = moved;
  const manifestBinding = writeCanonical(item.rehearsalPath, manifest);
  const approval = JSON.parse(fs.readFileSync(item.approvalPath, 'utf8'));
  approval.rehearsalManifestSha256 = manifestBinding.sha256;
  writeCanonical(item.approvalPath, approval);

  assert.throws(() => contract.loadExecutionContract({
    approvalPath: item.approvalPath,
    rehearsalManifestPath: item.rehearsalPath,
    expectedSha: item.sourceSha,
    runId: item.runId,
    environment: {},
  }), /backup-restore executable ancestor.*untrusted rename|replacement/i);
});

test('adapter executables must be current-owner executable, immutable-path and non-writable by group or other', (t) => {
  const item = fixture(t);
  const manifest = JSON.parse(fs.readFileSync(item.rehearsalPath, 'utf8'));
  const executable = manifest.adapters.backupRestore.executablePath;
  fs.chmodSync(executable, 0o720);
  assert.throws(() => contract.loadExecutionContract({
    approvalPath: item.approvalPath,
    rehearsalManifestPath: item.rehearsalPath,
    expectedSha: item.sourceSha,
    runId: item.runId,
    environment: {},
  }), /executable|group|world|writable|mode/i);
});

test('production-like target aliases and the production IP are rejected from the sole manifest target', (t) => {
  for (const [field, value] of [
    ['environment', 'production'],
    ['hostname', 'app.neryth.com'],
    ['targetIp', '86.105.4.3'],
    ['composeProject', 'neryth-production'],
    ['cloudflareParentZone', 'https://example.invalid'],
    ['sentryProject', 'neryth-production'],
  ]) {
    const item = fixture(t);
    const manifest = JSON.parse(fs.readFileSync(item.rehearsalPath, 'utf8'));
    manifest.target[field] = value;
    const updated = writeCanonical(item.rehearsalPath, manifest);
    const approval = JSON.parse(fs.readFileSync(item.approvalPath, 'utf8'));
    approval.rehearsalManifestSha256 = updated.sha256;
    writeCanonical(item.approvalPath, approval);
    assert.throws(() => contract.loadExecutionContract({
      approvalPath: item.approvalPath,
      rehearsalManifestPath: item.rehearsalPath,
      expectedSha: item.sourceSha,
      runId: item.runId,
      environment: {},
    }), /staging|production|target|hostname|IP|compose|zone/i, `${field}=${value}`);
  }
});

test('v6 manifest/image bindings reject the legacy v3/v1 chain before any unsafe runtime or lifecycle tool can run', (t) => {
  const item = fixture(t);
  const manifest = JSON.parse(fs.readFileSync(item.rehearsalPath, 'utf8'));
  manifest.schemaVersion = 3;
  delete manifest.runtime;
  delete manifest.lifecycle;
  const legacyImage = writeCanonical(item.imagePath, { version: 1, sha: item.sourceSha, images: { backend: `sha256:${'a'.repeat(64)}`, frontend: `sha256:${'b'.repeat(64)}`, worker: `sha256:${'c'.repeat(64)}` } });
  manifest.image.manifestSha256 = legacyImage.sha256;
  const manifestBinding = writeCanonical(item.rehearsalPath, manifest);
  const approval = JSON.parse(fs.readFileSync(item.approvalPath, 'utf8'));
  approval.rehearsalManifestSha256 = manifestBinding.sha256;
  writeCanonical(item.approvalPath, approval);
  assert.throws(() => contract.loadExecutionContract({
    approvalPath: item.approvalPath,
    rehearsalManifestPath: item.rehearsalPath,
    expectedSha: item.sourceSha,
    runId: item.runId,
    environment: {},
  }), /v6|runtime|lifecycle|image manifest.*v2/i,
  'a v3 manifest with a v1 image list has no exact ordered runtime/lifecycle binding, no postgres/redis/clamav/fault-proxy/definitions/source-map binding, and must be rejected');
});

test('v6 credential policy v4 rejects the legacy generic bearer-secret shape before role-specific validation', (t) => {
  const item = fixture(t);
  const manifest = JSON.parse(fs.readFileSync(item.rehearsalPath, 'utf8'));
  const legacy = Object.fromEntries(contract.CREDENTIAL_ROLE_KEYS.map((role, index) => [role, sha256(Buffer.from(`legacy-${index}`))]));
  const policy = writeCanonical(item.forbiddenSecretDigestsPath, legacy);
  manifest.credentialPolicy.sha256 = policy.sha256;
  const manifestBinding = writeCanonical(item.rehearsalPath, manifest);
  const approval = JSON.parse(fs.readFileSync(item.approvalPath, 'utf8'));
  approval.rehearsalManifestSha256 = manifestBinding.sha256;
  writeCanonical(item.approvalPath, approval);
  assert.throws(() => contract.loadExecutionContract({
    approvalPath: item.approvalPath,
    rehearsalManifestPath: item.rehearsalPath,
    expectedSha: item.sourceSha,
    runId: item.runId,
    environment: {},
  }), /credential.*v4|role-specific|scanner|R2|JWT signing|active.*previous.*overlap/i,
  'generic 32-512 opaque tokens and a scalar twelve-role denylist cannot stand in for provider/scanner/R2/JWT-secret classes and active/previous/overlap digest arrays');
});
