'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');

const contract = require('./lib/staging-gate-contract.cjs');
const generator = require('./staging-gate-input-package.cjs');

const INPUT_LAUNCHER = fs.readFileSync(path.join(__dirname, 'staging-gate-input-package.sh'), 'utf8');

const SOURCE_SHA = 'c56f12001ba65c0189da423c6f8d3db9925529f7';
const BASELINE_SHA = '926fff0b46e306a6ffb474c4de908d664b663669';
const RUN_ID = '20260816T120000Z-input-package';

function digest(label) {
  return crypto.createHash('sha256').update(label).digest('hex');
}

function imageDigest(label) {
  return `sha256:${digest(label)}`;
}

function writePrivate(file, bytes) {
  fs.writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 });
  fs.chmodSync(file, 0o600);
  return { path: file, sha256: digest(bytes) };
}

function writeJson(file, value) {
  return writePrivate(file, contract.canonicalBytes(value));
}

function makeDirectory(parent, name) {
  const directory = path.join(parent, name);
  fs.mkdirSync(directory, { mode: 0o700 });
  fs.chmodSync(directory, 0o700);
  return directory;
}

function providerDescriptor(webhookKeyText, definitionsDigest, clamavDigest) {
  return {
    schemaVersion: 1,
    scope: generator.PROVIDER_SCOPE,
    cloudflare: {
      accountId: digest('cloudflare-account').slice(0, 32),
      parentZone: 'neryth.com',
      zoneId: digest('zone').slice(0, 32),
      dnsRecordId: digest('dns').slice(0, 32),
      tunnelId: '123e4567-e89b-42d3-a456-426614174000',
      tunnelConfigurationSha256: digest('tunnel-config'),
      rulesetId: digest('ruleset').slice(0, 32),
    },
    sentry: {
      organization: 'neryth-hostinger-production-heartbeat',
      region: 'us',
      project: 'neryth-staging',
      projectId: '4511274594598992',
      ingestHost: 'o123.ingest.sentry.io',
    },
    mail: {
      provider: 'sendgrid', parentUsername: 'support.neryth', subuser: 'neryth-staging-gate',
      subuserId: 123456789, senderAddress: 'gate@staging.neryth.com',
      testRecipientAddress: 'support+staging@neryth.com',
      eventWebhookPublicKeySha256: digest(Buffer.from(webhookKeyText)),
      eventWebhookId: '123456789',
    },
    ai: {
      provider: 'openai', projectId: `proj_${digest('project').slice(0, 24)}`,
      projectName: 'neryth-staging', chatModel: 'gpt-4o-mini', embeddingModel: 'text-embedding-3-small',
    },
    storage: {
      provider: 'cloudflare-r2', accountId: digest('cloudflare-account').slice(0, 32),
      accessKeyId: digest('r2-access').slice(0, 32), bucket: 'neryth-staging-gate', region: 'auto',
    },
    scanner: {
      provider: 'clamav', imageDigest: clamavDigest, definitionsDigest,
      writerContract: 'document-malware-scan-v1', writerUsername: 'scanner-staging-writer',
    },
    turnstile: { siteKey: 'neryth-staging-turnstile-site-key' },
    signing: { signerIdentity: 'neryth-staging-gate' },
  };
}

function sourceMapFixture(root, frontendDigest) {
  const minifiedName = '~/assets/index.js';
  const sourceMapName = `${minifiedName}.map`;
  const minified = Buffer.from('function nerythStagingProbe(){throw new Error("staging-probe")}\n');
  const map = Buffer.from(JSON.stringify({
    version: 3, file: 'index.js', sources: ['src/staging-probe.ts'],
    sourcesContent: ['export function nerythStagingProbe(){ throw new Error("staging-probe"); }'],
    names: ['nerythStagingProbe'], mappings: 'AAAA,SAASA,kBAAkB,CAAC',
  }));
  const served = digest(contract.canonicalBytes([[minifiedName, digest(minified)]]));
  const hidden = digest(contract.canonicalBytes([[sourceMapName, digest(map)]]));
  const artifactPath = path.join(root, 'producer-source-map-artifact.json');
  const artifact = writeJson(artifactPath, {
    schemaVersion: 2, sourceSha: SOURCE_SHA, servedJsSetSha256: served,
    hiddenSourceMapSetSha256: hidden,
    files: [{
      minifiedName, minifiedSha256: digest(minified), minifiedBytesBase64: minified.toString('base64'),
      sourceMapName, sourceMapSha256: digest(map), sourceMapBytesBase64: map.toString('base64'),
      probe: { minifiedLine: 1, minifiedColumn: 0, originalSource: 'src/staging-probe.ts', originalLine: 1, originalColumn: 0, originalFunction: 'nerythStagingProbe' },
    }],
  });
  const manifestPath = path.join(root, 'producer-source-map-manifest.json');
  writeJson(manifestPath, {
    schemaVersion: 3, sourceSha: SOURCE_SHA, frontendImageDigest: frontendDigest,
    servedJsSetSha256: served, hiddenSourceMapSetSha256: hidden,
    sourceMapArtifact: artifact, mapsExcludedFromImage: true,
  });
  return manifestPath;
}

function runtimeFixture(root) {
  const engineRoot = makeDirectory(root, 'engine');
  const paths = new Set([
    ...Object.values(generator.ENGINE_PATHS),
    ...generator.ENGINE_DEPENDENCIES,
    ...contract.GATE_DEFINITIONS.map(({ slug }) => `staging-adapters/${slug}.cjs`),
  ]);
  for (const relative of paths) {
    const file = path.join(engineRoot, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    for (let current = path.dirname(file); current.startsWith(engineRoot); current = path.dirname(current)) {
      fs.chmodSync(current, 0o700);
      if (current === engineRoot) break;
    }
    const executable = relative.startsWith('staging-adapters/')
      && (relative.endsWith('.cjs') && !relative.endsWith('adapter-core.cjs')
        && !relative.endsWith('direct-gates.cjs') && !relative.endsWith('gate-operations.cjs')
        && !relative.endsWith('provider-direct-gates.cjs') && !relative.endsWith('semantic-executor.cjs'));
    fs.writeFileSync(file, Buffer.from(`#!/usr/bin/env node\n'use strict';\n// ${relative}\n`), { flag: 'wx', mode: executable ? 0o700 : 0o600 });
    fs.chmodSync(file, executable ? 0o700 : 0o600);
  }
  const dockerPath = process.execPath;
  const toolPaths = Object.fromEntries(contract.TOOL_ROLE_KEYS.map((role) => [role, process.execPath]));
  const allowedSignersPath = path.join(root, 'allowed_signers');
  writePrivate(allowedSignersPath, Buffer.from('neryth-staging-gate ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFixtureOnly\n'));
  return {
    engineRoot, sourceRoot: generator.SOURCE_ROOT, allowedSignersPath,
    nodePath: process.execPath, toolPaths, dockerPath,
  };
}

function credentialMaterial(role) {
  if (role === 'r2SecretAccessKeyCredential') return Buffer.from(digest(role), 'ascii');
  if (role === 'sentryIngestCredential') return Buffer.from(digest(role).slice(0, 40), 'ascii');
  return Buffer.from(`ProviderBearer${digest(role)}`, 'ascii');
}

function completeFixture(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'neryth-staging-input-'));
  fs.chmodSync(root, 0o700);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const inputs = makeDirectory(root, 'inputs');
  const packageRoot = path.join(root, 'neryth-staging-package');
  const definitionsBytes = Buffer.from('fresh clamav definitions fixture');
  const definitionsArtifactPath = path.join(inputs, 'definitions.bin');
  const definitionsArtifact = writePrivate(definitionsArtifactPath, definitionsBytes);
  const definitionsDigest = `sha256:${definitionsArtifact.sha256}`;
  const clamavDigest = imageDigest('clamav-image');
  const keyPair = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const webhookKeyText = keyPair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  const providerPath = path.join(inputs, 'provider.json');
  writeJson(providerPath, providerDescriptor(webhookKeyText, definitionsDigest, clamavDigest));
  generator.initPackage({ outputRoot: packageRoot, runId: RUN_ID, sourceSha: SOURCE_SHA, providerDescriptorPath: providerPath }, {
    attestSourceCheckout() {},
  });
  for (const role of generator.IMPORTED_ROLES) {
    generator.importCredential({ outputRoot: packageRoot, role, secretBytes: credentialMaterial(role) });
  }
  generator.generateLocal({ outputRoot: packageRoot });

  const candidateImages = Object.fromEntries(contract.IMAGE_ROLE_KEYS.map((role) => [role, imageDigest(`candidate-${role}`)]));
  candidateImages.clamav = clamavDigest;
  const baselineImages = Object.fromEntries(contract.IMAGE_ROLE_KEYS.map((role) => [role, imageDigest(`baseline-${role}`)]));
  const provenanceReceiptPath = path.join(inputs, 'image-provenance.json');
  const provenanceReceipt = writeJson(provenanceReceiptPath, {
    schemaVersion: 2, scope: 'neryth-staging-image-provenance', sourceSha: SOURCE_SHA,
  });
  const provenanceSignaturePath = path.join(inputs, 'image-provenance.json.sig');
  const provenanceSignature = writePrivate(provenanceSignaturePath, Buffer.from('fixture image provenance signature\n'));
  const imageDescriptorPath = path.join(inputs, 'images.json');
  writeJson(imageDescriptorPath, {
    schemaVersion: 2, scope: generator.IMAGE_INPUT_SCOPE,
    provenance: {
      receiptPath: provenanceReceipt.path, receiptSha256: provenanceReceipt.sha256,
      signaturePath: provenanceSignature.path, signatureSha256: provenanceSignature.sha256,
    },
    candidateImages,
    baseline: { sourceSha: BASELINE_SHA, capturedAt: '2026-08-15T12:00:00Z', images: baselineImages },
  });
  const definitionsManifestPath = path.join(inputs, 'definitions.json');
  writeJson(definitionsManifestPath, {
    schemaVersion: 1, clamavImageDigest: clamavDigest,
    definitionsArtifactPath, definitionsArtifactSha256: definitionsArtifact.sha256,
    definitionsDigest, capturedAt: new Date(Math.floor(Date.now() / 1000) * 1000).toISOString().replace('.000Z', 'Z'),
  });
  const sourceMapManifestPath = sourceMapFixture(inputs, candidateImages.frontend);
  const runtime = runtimeFixture(root);
  const faultSource = fs.readFileSync(path.join(runtime.engineRoot, generator.ENGINE_PATHS.faultProxySource));
  const faultDockerfile = fs.readFileSync(path.join(runtime.engineRoot, generator.ENGINE_PATHS.faultProxyDockerfile));
  const dockerBytes = fs.readFileSync(runtime.dockerPath);
  const faultProxyImageManifestPath = path.join(inputs, 'fault-proxy-image.json');
  writeJson(faultProxyImageManifestPath, {
    schemaVersion: 1, scope: 'neryth-staging-fault-proxy-image', sourceSha: SOURCE_SHA,
    platform: 'linux/arm64', baseImageDigest: contract.FAULT_PROXY_ARM64_BASE_DIGEST,
    imageDigest: candidateImages.faultProxy, sourceSha256: digest(faultSource),
    dockerfileSha256: digest(faultDockerfile), dockerClientSha256: digest(dockerBytes),
    dockerContext: 'colima-neryth-staging', faultctlPath: '/neryth-faultctl', daemonPath: '/opt/neryth/fault-proxy.cjs',
  });
  const credentialPolicyPath = path.join(inputs, 'credential-policy.json');
  writeJson(credentialPolicyPath, {
    schemaVersion: 4, scope: contract.CREDENTIAL_POLICY_SCOPE,
    roles: Object.fromEntries(contract.CREDENTIAL_ROLE_KEYS.map((role) => [role, {
      active: [digest(`production-active-${role}`)], previous: [digest(`production-previous-${role}`)], overlap: [],
    }])),
  });
  const webhookPath = path.join(inputs, 'webhook-public-key.txt');
  writePrivate(webhookPath, Buffer.from(`${webhookKeyText}\n`));
  const signingKeyPath = path.join(inputs, 'signing-key');
  const syntheticPrivateKeyLabel = ['PRIVATE', 'KEY'].join(' ');
  writePrivate(signingKeyPath, Buffer.from(`-----BEGIN OPENSSH ${syntheticPrivateKeyLabel}-----\nfixture\n-----END OPENSSH ${syntheticPrivateKeyLabel}-----\n`));
  runtime.credentialPolicyPath = credentialPolicyPath;
  runtime.authorityPublicMode = 0o600;
  runtime.authorityOwnerUid = process.getuid();
  runtime.authorityAncestorOwnerUid = null;
  return {
    root, packageRoot, runtime, inputs, providerPath, imageDescriptorPath,
    definitionsManifestPath, sourceMapManifestPath, faultProxyImageManifestPath,
    credentialPolicyPath, webhookPath, signingKeyPath, candidateImages, baselineImages,
    provenanceReceiptPath, provenanceSignaturePath,
  };
}

function seal(item, overrides = {}, dependencies = {}) {
  return generator.sealPackage({
    outputRoot: item.packageRoot,
    imageDescriptorPath: item.imageDescriptorPath,
    definitionsManifestPath: item.definitionsManifestPath,
    sourceMapManifestPath: item.sourceMapManifestPath,
    faultProxyImageManifestPath: item.faultProxyImageManifestPath,
    credentialPolicyPath: item.credentialPolicyPath,
    sendgridWebhookPublicKeyPath: item.webhookPath,
    signingPrivateKeyPath: item.signingKeyPath,
    ...overrides,
  }, {
    runtime: item.runtime,
    attestSourceCheckout() {},
    verifySigningIdentity() {},
    deriveVmIdentity() { return digest('colima-vm'); },
    verifyImageProvenance(options) {
      assert.equal(options.dockerPath, item.runtime.toolPaths.docker);
      return {
        sourceSha: SOURCE_SHA,
        candidateImages: item.candidateImages,
        rollbackBaselineImages: item.baselineImages,
        rollbackBaselineSourceSha: BASELINE_SHA,
      };
    },
    ...dependencies,
  });
}

function installRealSigningFixture(item, allowedIdentity) {
  const keyPath = path.join(item.inputs, `real-signing-key-${allowedIdentity}`);
  const generated = spawnSync('/usr/bin/ssh-keygen', [
    '-q', '-t', 'ed25519', '-N', '', '-C', 'neryth-staging-test', '-f', keyPath,
  ], { encoding: 'utf8', env: { LANG: 'C', LC_ALL: 'C', PATH: '/usr/bin:/bin' } });
  assert.equal(generated.status, 0, generated.stderr);
  fs.chmodSync(keyPath, 0o600);
  const publicFields = fs.readFileSync(`${keyPath}.pub`, 'utf8').trim().split(/\s+/);
  fs.unlinkSync(item.runtime.allowedSignersPath);
  writePrivate(item.runtime.allowedSignersPath, Buffer.from(`${allowedIdentity} ${publicFields[0]} ${publicFields[1]}\n`));
  item.runtime.toolPaths.sshKeygen = '/usr/bin/ssh-keygen';
  item.signingKeyPath = keyPath;
}

test('six phases produce a full v6 chain accepted by loadExecutionContract', (t) => {
  const item = completeFixture(t);
  seal(item);
  generator.approvePackage({ outputRoot: item.packageRoot, decision: 'STAGING_REHEARSAL_APPROVED' });
  const result = generator.verifyPackage({ outputRoot: item.packageRoot }, { runtime: item.runtime });
  assert.equal(result.manifest.value.schemaVersion, 6);
  assert.equal(result.runtime.applicationConfig.value.schemaVersion, 1);
  assert.equal(result.runtime.executionConfig.value.schemaVersion, 2);
  assert.equal(result.image.value.schemaVersion, 3);
  assert.equal(result.adapters.length, 8);
  assert.equal(result.adapters.flatMap((adapter) => adapter.inputs).length, 25);
  assert.equal(result.target.hostname, `neryth-staging-${digest(RUN_ID).slice(0, 12)}.neryth.com`);
  assert.equal(result.runtime.sharedCore.path.startsWith(item.runtime.engineRoot), true);
});

test('init derives a deterministic hostname and rejects production-marked roots', (t) => {
  const item = completeFixture(t);
  const metadata = generator.readMetadata(item.packageRoot);
  assert.equal(metadata.target.hostname, `neryth-staging-${digest(RUN_ID).slice(0, 12)}.neryth.com`);
  const forbidden = path.join(item.root, 'neryth-production-staging-package');
  assert.throws(() => generator.initPackage({
    outputRoot: forbidden, runId: RUN_ID, sourceSha: SOURCE_SHA, providerDescriptorPath: item.providerPath,
  }, { attestSourceCheckout() {} }), /production marker/i);
});

test('all publication phases are no-overwrite and role order remains canonical', (t) => {
  const item = completeFixture(t);
  assert.throws(() => generator.importCredential({
    outputRoot: item.packageRoot, role: generator.IMPORTED_ROLES[0],
    secretBytes: Buffer.from('AnotherProviderBearerCredential000000000000000000'),
  }), /already exists/i);
  assert.throws(() => generator.generateLocal({ outputRoot: item.packageRoot }), /already exists/i);
  seal(item);
  assert.throws(() => seal(item), /already exists/i);
  generator.approvePackage({ outputRoot: item.packageRoot, decision: 'STAGING_REHEARSAL_APPROVED' });
  assert.throws(() => generator.approvePackage({ outputRoot: item.packageRoot, decision: 'STAGING_REHEARSAL_APPROVED' }), /already exists/i);
  const manifest = JSON.parse(fs.readFileSync(path.join(item.packageRoot, 'sealed', 'rehearsal-manifest.json')));
  assert.deepEqual(Object.keys(manifest.adapters), contract.GATE_DEFINITIONS.map(({ key }) => key));
  const policy = JSON.parse(fs.readFileSync(item.credentialPolicyPath));
  assert.deepEqual(Object.keys(policy.roles), contract.CREDENTIAL_ROLE_KEYS);
});

test('generated workload JWTs carry exact deterministic claims and distinct JTIs', (t) => {
  const item = completeFixture(t);
  const metadata = generator.readMetadata(item.packageRoot);
  const payloads = ['workloadAuthorizationCredential', 'providerWorkloadAuthorizationCredential'].map((role) => {
    const credential = JSON.parse(fs.readFileSync(generator.credentialPath(item.packageRoot, role)));
    const token = Buffer.from(credential.secretMaterialBase64, 'base64').toString('ascii');
    return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
  });
  const fixtures = {
    companyId: contract.deterministicFixtureId(RUN_ID, 'company'),
    adminUserId: contract.deterministicFixtureId(RUN_ID, 'admin'),
  };
  for (const payload of payloads) {
    assert.equal(payload.companyId, fixtures.companyId);
    assert.equal(payload.userId, fixtures.adminUserId);
    assert.equal(payload.role, 'ADMIN');
    assert.equal(payload.email.endsWith(`@${metadata.target.hostname}`), true);
    assert.equal(payload.exp - payload.iat, 900);
  }
  assert.notEqual(payloads[0].jti, payloads[1].jti);
});

test('missing provider identity, wrong source SHA and wrong artifact path fail closed', (t) => {
  const item = completeFixture(t);
  const provider = JSON.parse(fs.readFileSync(item.providerPath));
  delete provider.cloudflare.zoneId;
  const invalidProviderPath = path.join(item.inputs, 'provider-invalid.json');
  writeJson(invalidProviderPath, provider);
  assert.throws(() => generator.validateProviderDescriptor(provider), /exact ordered|Cloudflare/i);
  const image = JSON.parse(fs.readFileSync(item.imageDescriptorPath));
  image.baseline.sourceSha = SOURCE_SHA;
  assert.throws(() => generator.validateImageInput(image, SOURCE_SHA), /image input/i);
  assert.throws(() => seal(item, { sourceMapManifestPath: path.join(item.inputs, 'missing-source-map.json') }), /missing/i);
});

test('seal rejects caller-authored image digests and provenance receipt tampering', (t) => {
  const imageSwap = completeFixture(t);
  const descriptor = JSON.parse(fs.readFileSync(imageSwap.imageDescriptorPath));
  descriptor.candidateImages.backend = imageDigest('caller-substituted-backend');
  fs.writeFileSync(imageSwap.imageDescriptorPath, contract.canonicalBytes(descriptor));
  fs.chmodSync(imageSwap.imageDescriptorPath, 0o600);
  assert.throws(() => seal(imageSwap), /signed provenance authorities/i);

  const receiptSwap = completeFixture(t);
  fs.writeFileSync(receiptSwap.provenanceReceiptPath, '{"tampered":true}\n');
  fs.chmodSync(receiptSwap.provenanceReceiptPath, 0o600);
  assert.throws(() => seal(receiptSwap), /provenance receipt or signature hash/i);
});

test('local generation rolls back partial files without removing imported credentials', (t) => {
  const item = completeFixture(t);
  for (const role of generator.LOCAL_ROLES) fs.unlinkSync(generator.credentialPath(item.packageRoot, role));
  let calls = 0;
  assert.throws(() => generator.generateLocal({ outputRoot: item.packageRoot }, {
    randomBytes(size) {
      calls += 1;
      if (calls === 4) throw new Error('injected RNG failure');
      return crypto.randomBytes(size);
    },
  }), /injected RNG failure/);
  for (const role of generator.LOCAL_ROLES) assert.equal(fs.existsSync(generator.credentialPath(item.packageRoot, role)), false);
  for (const role of generator.IMPORTED_ROLES) assert.equal(fs.existsSync(generator.credentialPath(item.packageRoot, role)), true);
});

test('seal transaction removes partial output on pre-publication failure', (t) => {
  const item = completeFixture(t);
  assert.throws(() => seal(item, {}, { beforePublish() { throw new Error('injected publication failure'); } }), /injected publication failure/);
  assert.equal(fs.existsSync(path.join(item.packageRoot, 'sealed')), false);
  assert.deepEqual(fs.readdirSync(item.packageRoot).filter((name) => name.startsWith('.seal-')), []);
});

test('seal rollback refuses a same-owner directory swap and never recursively deletes replacement content', (t) => {
  const item = completeFixture(t);
  const displaced = path.join(item.packageRoot, 'displaced-sealed-transaction');
  const victimFile = path.join(item.packageRoot, 'sealed', 'do-not-delete.txt');
  assert.throws(() => seal(item, {}, {
    beforePublish({ temporaryDirectory }) {
      fs.renameSync(temporaryDirectory, displaced);
      fs.mkdirSync(temporaryDirectory, { mode: 0o700 });
      fs.chmodSync(temporaryDirectory, 0o700);
      fs.writeFileSync(victimFile, 'same-owner victim content\n', { flag: 'wx', mode: 0o600 });
      throw new Error('injected directory identity swap');
    },
  }), /rollback identity changed|rollback failed closed/i);
  assert.equal(fs.readFileSync(victimFile, 'utf8'), 'same-owner victim content\n');
  assert.equal(fs.statSync(displaced).isDirectory(), true);
});

test('import command accepts secret only on stdin and never echoes argv, env or stdin secret', (t) => {
  const item = completeFixture(t);
  const secret = 'DoNotEchoThisCredentialMaterial0123456789ABCDE';
  const result = spawnSync(process.execPath, [
    path.join(__dirname, 'staging-gate-input-package.cjs'),
    'import-credential', '--output-root', item.packageRoot, '--role', 'cloudflareApiCredential',
    '--secret', secret,
  ], {
    input: secret,
    encoding: 'utf8',
    env: { ...process.env, NERYTH_GATE_SECRET_TEST: secret },
  });
  assert.notEqual(result.status, 0);
  assert.equal(`${result.stdout}${result.stderr}`.includes(secret), false);
  assert.match(result.stderr, /exact fixed argument vector/i);
});

test('production input launcher pins Node and scrubs preload-capable ambient state', () => {
  const scripts = require('../package.json').scripts;
  assert.equal(Object.hasOwn(scripts, 'staging:input'), false);
  assert.match(INPUT_LAUNCHER, /NODE_BIN='\/opt\/neryth\/bin\/node-22\.13\.0'/);
  assert.match(INPUT_LAUNCHER, /GENERATOR="\$\{ENGINE_ROOT\}\/staging-gate-input-package\.cjs"/);
  assert.match(INPUT_LAUNCHER, /NODE_OPTIONS is forbidden/);
  assert.match(INPUT_LAUNCHER, /NODE_PATH is forbidden/);
  assert.match(INPUT_LAUNCHER, /npm Node options are forbidden/);
  assert.match(INPUT_LAUNCHER, /exec \/usr\/bin\/env -i/);
  assert.match(INPUT_LAUNCHER, /"\$NODE_BIN" "\$GENERATOR" "\$@"/);
  assert.doesNotMatch(INPUT_LAUNCHER, /\benv\s+node\b|\/usr\/bin\/env node/);
});

test('production source attestation uses installer-owned pinned tools', () => {
  assert.deepEqual(generator.PRODUCTION_TOOLS, {
    git: '/opt/neryth/bin/git',
    sshKeygen: '/opt/neryth/bin/ssh-keygen',
    docker: '/opt/neryth/bin/docker-29.6.1',
    cloudflared: '/opt/neryth/bin/cloudflared-2026.7.3',
    ps: '/opt/neryth/bin/ps',
  });
});

test('credential policy requires canonical sorted production digest lists', () => {
  const roles = Object.fromEntries(contract.CREDENTIAL_ROLE_KEYS.map((role) => [role, {
    active: [digest(`z-${role}`), digest(`a-${role}`)], previous: [], overlap: [],
  }]));
  assert.throws(() => contract.validateCredentialPolicy({
    schemaVersion: 4, scope: contract.CREDENTIAL_POLICY_SCOPE, roles,
  }), /sorted and unique/i);
});

test('seal proves the signing key against the exact allowed-signers identity', (t) => {
  const accepted = completeFixture(t);
  installRealSigningFixture(accepted, 'neryth-staging-gate');
  assert.doesNotThrow(() => seal(accepted, {}, { verifySigningIdentity: undefined }));

  const rejected = completeFixture(t);
  installRealSigningFixture(rejected, 'different-staging-signer');
  assert.throws(() => seal(rejected, {}, { verifySigningIdentity: undefined }), /does not match.*allowed-signers identity/i);
  assert.equal(fs.existsSync(path.join(rejected.packageRoot, 'sealed')), false);
});
