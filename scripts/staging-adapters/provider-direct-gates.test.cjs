'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const test = require('node:test');
const { URLSearchParams } = require('node:url');

const {
  buildDocumentProbePdf,
  cloudflareWaf,
  parseSignedUrlReceipt,
  parseSourceMapArtifact,
  providerRunMarker,
  providerOutage,
  sentryReleaseVersion,
  sentry,
} = require('./provider-direct-gates.cjs');

const EICAR_SIGNATURE = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';

const HEX40 = 'a'.repeat(40);
const HEX64 = 'b'.repeat(64);
const canonical = (value) => Buffer.from(`${JSON.stringify(value)}\n`, 'utf8');
const digest = (value) => crypto.createHash('sha256').update(value).digest('hex');
const response = (status, value, headers = {}) => ({
  status,
  headers,
  bytes: Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value)),
});
const deepClone = (value) => JSON.parse(JSON.stringify(value));

function durableJournal() {
  let sequence = 0;
  const active = new Map();
  return {
    active,
    ops: {
      registerResource: async (collection, kind, identity) => {
        const handle = Object.freeze({ id: ++sequence, collection, kind, identity });
        active.set(handle.id, handle);
        return handle;
      },
      unregisterResource: async (handle) => {
        assert.equal(active.delete(handle.id), true, 'journal handle must be removed exactly once');
      },
    },
  };
}

function temporalProofClock() {
  let milliseconds = 0;
  return {
    monotonicNow: () => milliseconds,
    sleep: async (delay) => { milliseconds += delay; },
  };
}

function baseContext() {
  return {
    args: { runId: '20260815T120000Z-provider', sourceSha: HEX40 },
    target: {
      hostname: 'staging-gate.neryth.com',
      cloudflareAccountId: '1'.repeat(32),
      cloudflareParentZone: 'neryth.com',
      sentryOrganization: 'neryth',
      sentryRegion: 'us',
      sentryProject: 'neryth-staging',
      sentryProjectId: '4501234567890123',
      externalProviders: {
        mail: {
          provider: 'sendgrid', parentUsername: 'parent', subuser: 'neryth-staging',
          subuserId: 123, senderAddress: 'sender@staging.neryth.com',
          testRecipientAddress: 'sink+staging@neryth.example', eventWebhookPublicKeySha256: HEX64,
        },
        ai: {
          provider: 'openai', projectId: `proj_${'A'.repeat(20)}`,
          projectName: 'neryth-staging', chatModel: 'gpt-4o-mini', embeddingModel: 'text-embedding-3-small',
        },
        storage: {
          provider: 'cloudflare-r2', accountId: '1'.repeat(32), accessKeyId: 'A'.repeat(32),
          bucket: 'neryth-staging-gate', region: 'auto',
        },
        scanner: {
          provider: 'clamav', imageDigest: `sha256:${'2'.repeat(64)}`,
          definitionsDigest: `sha256:${'3'.repeat(64)}`, writerContract: 'document-malware-scan-v1',
        },
      },
    },
    credentials: {
      providerWorkloadAuthorizationCredential: { secret: Buffer.from(`jwt_${'A'.repeat(40)}`) },
      providerDatabaseAppCredential: { secret: Buffer.from(`db_${'A'.repeat(40)}`) },
      sentryApiCredential: { secret: Buffer.from(`sntrys_${'A'.repeat(40)}`) },
      sentryIngestCredential: { secret: Buffer.from('1'.repeat(32)) },
      cloudflareApiCredential: { secret: Buffer.from(`cf_${'A'.repeat(40)}`) },
    },
    applicationConfig: {
      http: { apiPort: 24100 },
      fixtures: {
        companyId: '11111111-1111-5111-8111-111111111111',
        facilityId: '22222222-2222-5222-8222-222222222222',
        adminUserId: '33333333-3333-5333-8333-333333333333',
        systemId: '77777777-7777-5777-8777-777777777777',
        partId: '88888888-8888-5888-8888-888888888888',
        testDocumentId: '44444444-4444-5444-8444-444444444444',
        workOrderId: '55555555-5555-5555-8555-555555555555',
        maintenanceRecordId: '66666666-6666-5666-8666-666666666666',
      },
    },
    imageManifest: {
      baseline: {
        sourceSha: 'c'.repeat(40),
        images: { backend: `sha256:${'d'.repeat(64)}` },
      },
    },
    executionConfig: {
      runtimeMounts: { uploadsTarget: '/run/neryth-staging-uploads' },
      gateCapabilities: {
        failedDeploy: { rollbackTransactionId: 'rollback-transaction' },
      },
    },
  };
}

function sentryReleaseBody(context, releaseVersion) {
  return {
    version: releaseVersion,
    projects: [{ id: context.target.sentryProjectId, slug: context.target.sentryProject }],
  };
}

function signedUrlReceiptFixture(context = baseContext()) {
  const storageKey = `${context.executionConfig.runtimeMounts.uploadsTarget}/neryth-staging-${context.args.runId}.txt`;
  const query = new URLSearchParams({
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Content-Sha256': 'UNSIGNED-PAYLOAD',
    'X-Amz-Credential': `${context.target.externalProviders.storage.accessKeyId}/20260815/auto/s3/aws4_request`,
    'X-Amz-Date': '20260815T115000Z',
    'X-Amz-Expires': '600',
    'X-Amz-Signature': 'e'.repeat(64),
    'X-Amz-SignedHeaders': 'host',
    'x-amz-checksum-mode': 'ENABLED',
    'x-id': 'GetObject',
  });
  const url = `https://${context.target.externalProviders.storage.accountId}.r2.cloudflarestorage.com/${context.target.externalProviders.storage.bucket}/${storageKey}?${query}`;
  const urlSha256 = digest(Buffer.from(url));
  const value = {
    schemaVersion: 2,
    runId: context.args.runId,
    baselineSourceSha: context.imageManifest.baseline.sourceSha,
    baselineBackendImageDigest: context.imageManifest.baseline.images.backend,
    issuerContainer: `${context.target.composeProject}-rollback-transaction-probe`,
    route: `/api/v1/documents/${context.applicationConfig.fixtures.testDocumentId}/download`,
    fixtureDocumentId: context.applicationConfig.fixtures.testDocumentId,
    storageKeySha256: digest(Buffer.from(storageKey)),
    issuedAt: '2026-08-15T11:50:00.000Z',
    expiresAt: '2026-08-15T12:00:00.000Z',
    responseSha256: digest(canonical({ status: 302, locationSha256: urlSha256 })),
    urls: [{ url, sha256: urlSha256 }],
  };
  const capability = {
    path: '/private/tmp/signed-url-receipt.json',
    routeTemplate: '/api/v1/documents/{documentId}/download',
    responseMode: 'redirect-location-v1',
    maxTtlSeconds: 600,
  };
  return Object.freeze({ bytes: canonical(value), capability, storageKey, url, value });
}

function sourceMapFixture(sourceSha = HEX40) {
  const minifiedBytes = Buffer.from('function a(){throw new Error("probe")}a();\n', 'utf8');
  const sourceMapBytes = canonical({
    version: 3,
    file: 'index.js',
    sources: ['webpack:///src/stagingProbe.ts'],
    sourcesContent: ['export function stagingProbe(){ throw new Error("probe"); }\nstagingProbe();\n'],
    names: ['stagingProbe', 'Error'],
    mappings: 'AAAA',
  });
  const file = {
    minifiedName: '~/assets/index.js',
    minifiedSha256: digest(minifiedBytes),
    minifiedBytesBase64: minifiedBytes.toString('base64'),
    sourceMapName: '~/assets/index.js.map',
    sourceMapSha256: digest(sourceMapBytes),
    sourceMapBytesBase64: sourceMapBytes.toString('base64'),
    probe: {
      minifiedLine: 1,
      minifiedColumn: 0,
      originalSource: 'webpack:///src/stagingProbe.ts',
      originalLine: 1,
      originalColumn: 7,
      originalFunction: 'stagingProbe',
    },
  };
  const artifact = canonical({
    schemaVersion: 2,
    sourceSha,
    servedJsSetSha256: digest(canonical([[file.minifiedName, file.minifiedSha256]])),
    hiddenSourceMapSetSha256: digest(canonical([[file.sourceMapName, file.sourceMapSha256]])),
    files: [file],
  });
  return Object.freeze({ artifact, file, minifiedBytes, sourceMapBytes });
}

test('run-owned provider identities are fixed hex and Sentry releases differ across runs at one source SHA', () => {
  const first = baseContext();
  first.args = { ...first.args, runId: '20260815T120000Z-a_b' };
  const second = baseContext();
  second.args = { ...second.args, runId: '20260815T120000Z-aXb' };

  assert.match(providerRunMarker(first.args.runId), /^[0-9a-f]{32}$/);
  assert.match(providerRunMarker(second.args.runId), /^[0-9a-f]{32}$/);
  assert.notEqual(providerRunMarker(first.args.runId), providerRunMarker(second.args.runId));
  assert.match(sentryReleaseVersion(first), /^[0-9a-f]{40}-[0-9a-f]{32}$/);
  assert.match(sentryReleaseVersion(second), /^[0-9a-f]{40}-[0-9a-f]{32}$/);
  assert.notEqual(sentryReleaseVersion(first), sentryReleaseVersion(second));
});

test('document probe PDFs preserve the normalized reader-safe base and bind EICAR in a valid incremental object', () => {
  const safe = buildDocumentProbePdf('safe', '20260815T120000Z-provider');
  const infected = buildDocumentProbePdf('infected', '20260815T120000Z-provider');
  for (const bytes of [safe, infected]) {
    assert.equal(bytes.subarray(0, 5).toString('ascii'), '%PDF-');
    assert.equal(bytes.includes(Buffer.from('Neryth staging provider gate', 'ascii')), false);
    assert.match(bytes.toString('latin1'), /% Neryth staging (?:safe|infected) 20260815T120000Z-provider/);
  }
  assert.equal(safe.includes(Buffer.from(EICAR_SIGNATURE, 'ascii')), false);
  assert.equal(infected.includes(Buffer.from(EICAR_SIGNATURE, 'ascii')), true);
  const infectedText = infected.toString('latin1');
  const startXref = Number(infectedText.match(/startxref\n([0-9]+)\n%%EOF\n$/)?.[1]);
  assert.equal(infected.subarray(startXref, startXref + 4).toString('ascii'), 'xref');
  assert.match(infectedText, /20 0 obj\n<< \/Length 68 >>\nstream\nX5O!/);
  assert.match(infectedText, /\/Prev 8215/);
});

test('source-map artifact binds ordered candidate JS/map bytes and an exact symbolication probe', () => {
  const fixture = sourceMapFixture();
  const parsed = parseSourceMapArtifact(fixture.artifact, HEX40);
  assert.equal(parsed.files.length, 1);
  assert.deepEqual(parsed.files[0].minifiedBytes, fixture.minifiedBytes);
  assert.deepEqual(parsed.files[0].sourceMapBytes, fixture.sourceMapBytes);
  const tampered = JSON.parse(fixture.artifact.toString('utf8'));
  tampered.files[0].minifiedSha256 = '0'.repeat(64);
  assert.throws(() => parseSourceMapArtifact(canonical(tampered), HEX40), /hash binding/);
  const traversed = JSON.parse(fixture.artifact.toString('utf8'));
  traversed.files[0].minifiedName = '~/assets/../index.js';
  traversed.files[0].sourceMapName = '~/assets/../index.js.map';
  assert.throws(() => parseSourceMapArtifact(canonical(traversed), HEX40), /canonical assets path/);
  assert.throws(() => parseSourceMapArtifact(fixture.artifact, 'f'.repeat(40)), /source-bound v2/);
});

test('source-map artifact v2 retains exact sourceless chunks but requires a real probe elsewhere', () => {
  const fixture = sourceMapFixture();
  const mapped = JSON.parse(fixture.artifact.toString('utf8')).files[0];
  const emptyMinifiedBytes = Buffer.from('const nerythChartsVendor = {};\n', 'utf8');
  const emptySourceMapBytes = canonical({
    version: 3,
    file: 'charts-vendor.js',
    sources: [],
    sourcesContent: [],
    names: [],
    mappings: '',
  });
  const empty = {
    minifiedName: '~/assets/charts-vendor.js',
    minifiedSha256: digest(emptyMinifiedBytes),
    minifiedBytesBase64: emptyMinifiedBytes.toString('base64'),
    sourceMapName: '~/assets/charts-vendor.js.map',
    sourceMapSha256: digest(emptySourceMapBytes),
    sourceMapBytesBase64: emptySourceMapBytes.toString('base64'),
    probe: null,
  };
  const files = [empty, mapped];
  const artifact = canonical({
    schemaVersion: 2,
    sourceSha: HEX40,
    servedJsSetSha256: digest(canonical(files.map((file) => [file.minifiedName, file.minifiedSha256]))),
    hiddenSourceMapSetSha256: digest(canonical(files.map((file) => [file.sourceMapName, file.sourceMapSha256]))),
    files,
  });
  const parsed = parseSourceMapArtifact(artifact, HEX40);
  assert.equal(parsed.files[0].probe, null);
  assert.equal(parsed.files[1].probe.originalFunction, 'stagingProbe');

  const withoutProbe = JSON.parse(artifact.toString('utf8'));
  withoutProbe.files = [empty];
  withoutProbe.servedJsSetSha256 = digest(canonical([[empty.minifiedName, empty.minifiedSha256]]));
  withoutProbe.hiddenSourceMapSetSha256 = digest(canonical([[empty.sourceMapName, empty.sourceMapSha256]]));
  assert.throws(() => parseSourceMapArtifact(canonical(withoutProbe), HEX40), /at least one exact symbolication probe/);

  const fakeEmpty = JSON.parse(artifact.toString('utf8'));
  fakeEmpty.files[0].sourceMapBytesBase64 = canonical({
    version: 3,
    file: 'charts-vendor.js',
    sources: [],
    sourcesContent: [],
    names: ['fabricated'],
    mappings: '',
  }).toString('base64');
  fakeEmpty.files[0].sourceMapSha256 = digest(Buffer.from(fakeEmpty.files[0].sourceMapBytesBase64, 'base64'));
  fakeEmpty.hiddenSourceMapSetSha256 = digest(canonical(fakeEmpty.files.map((file) => [file.sourceMapName, file.sourceMapSha256])));
  assert.throws(() => parseSourceMapArtifact(canonical(fakeEmpty), HEX40), /exact sourceless empty v3 map/);
});

test('signed URL receipt is baseline-app issued, canonical, target-bound and expired', () => {
  const context = baseContext();
  context.target.composeProject = 'neryth-staging-provider';
  const fixture = signedUrlReceiptFixture(context);
  const parsed = parseSignedUrlReceipt(
    fixture.bytes, context, fixture.capability, new Date('2026-08-15T12:00:01.000Z'),
  );
  assert.equal(parsed.urls.length, 1);
  assert.equal(parsed.ttlSeconds, 600);
  assert.equal(parsed.urls[0].sha256, fixture.value.urls[0].sha256);
  for (const [field, replacement, message] of [
    ['baselineSourceSha', 'e'.repeat(40), /baseline source/],
    ['baselineBackendImageDigest', `sha256:${'e'.repeat(64)}`, /baseline backend image/],
    ['issuerContainer', 'unbound-container', /issuer container/],
    ['route', '/api/v1/documents/other/download', /download route/],
    ['storageKeySha256', 'e'.repeat(64), /storage key/],
    ['responseSha256', 'e'.repeat(64), /response readback/],
  ]) {
    assert.throws(() => parseSignedUrlReceipt(canonical({
      ...fixture.value, [field]: replacement,
    }), context, fixture.capability, new Date('2026-08-15T12:00:01.000Z')), message);
  }
  assert.throws(() => parseSignedUrlReceipt(canonical({
    ...fixture.value, schemaVersion: 1,
  }), context, fixture.capability, new Date('2026-08-15T12:00:01.000Z')), /schema v2/);
  const unsignedUrl = fixture.url.replace('AWS4-HMAC-SHA256', 'UNBOUND');
  assert.throws(() => parseSignedUrlReceipt(canonical({
    ...fixture.value,
    responseSha256: digest(canonical({ status: 302, locationSha256: digest(Buffer.from(unsignedUrl)) })),
    urls: [{ url: unsignedUrl, sha256: digest(Buffer.from(unsignedUrl)) }],
  }), context, fixture.capability, new Date('2026-08-15T12:00:01.000Z')), /SigV4/);
  assert.throws(() => parseSignedUrlReceipt(canonical({
    ...fixture.value, expiresAt: '2026-08-15T12:00:01.000Z',
  }), context, fixture.capability, new Date('2026-08-15T12:00:01.000Z')), /600 seconds/);
});

test('provider outage gate uses real product routes, four scoped faults, terminal DB readback, signed-URL expiry and zero cleanup', async () => {
  const context = baseContext();
  context.target.composeProject = 'neryth-staging-provider';
  const signedReceipt = signedUrlReceiptFixture(context);
  const signedUrl = signedReceipt.url;
  const plan = {
    gate: 'provider-outage', apiPort: 24100,
    capability: {
      faultRoutes: {
        mail: 'neryth-staging-mail', ai: 'neryth-staging-openai',
        storage: 'neryth-staging-storage', scanner: 'neryth-staging-scanner',
      },
      signedUrlReceipt: signedReceipt.capability,
    },
    fixtureIds: context.applicationConfig.fixtures,
  };
  const dockerCalls = [];
  const journal = durableJournal();
  const requestCalls = [];
  const cleanupCalls = [];
  const documentIds = ['safe-doc', 'infected-doc', 'failed-doc'];
  let uploadIndex = 0;
  let storageFault = false;
  let aiFault = false;
  const request = async (url, options = {}) => {
    requestCalls.push({ url, method: options.method || 'GET', headers: options.headers || {}, body: options.body });
    if (url === signedUrl) return response(403, '<Error>Expired</Error>');
    if (url.endsWith('/api/v1/tenant-access') && options.method === 'POST') {
      assert.equal([...journal.active.values()].some(({ kind }) => kind === 'provider-outage-fixtures'), true);
      assert.equal([...journal.active.values()].some(({ kind }) => kind === 'provider-fault-route'), true);
      return response(201, { success: true, data: { id: 'invited-user', invitation: { status: 'PENDING' } } });
    }
    if (url.includes('/api/v1/documents/upload/wo/') && options.method === 'POST') {
      if (storageFault) return response(503, { error: { code: 'STORAGE_UNAVAILABLE', message: 'Unavailable' } });
      const id = documentIds[uploadIndex++];
      return response(201, { success: true, data: { id, malwareScanStatus: 'PENDING' } });
    }
    if (url.endsWith('/api/v1/ai/chat') && options.method === 'POST') {
      return aiFault
        ? response(503, { error: { code: 'AI_CHAT_ERROR', message: 'Unavailable' } })
        : response(200, { success: true, data: { answer: 'staging recovery' } });
    }
    if (url.endsWith('/api/v1/ai/embed-document') && options.method === 'POST') {
      return response(200, { success: true, data: { status: 'queued', documentId: 'safe-doc' } });
    }
    if (url.endsWith('/api/v1/documents/safe-doc') && (!options.method || options.method === 'GET')) {
      return response(200, buildDocumentProbePdf('safe', providerRunMarker(context.args.runId)));
    }
    if (/\/api\/v1\/documents\/(?:safe|infected|failed)-doc$/.test(url) && options.method === 'DELETE') {
      return response(200, { success: true });
    }
    throw new Error(`unexpected ${options.method || 'GET'} ${url}`);
  };
  const database = async (queryId, params) => {
    if (queryId === 'provider-mail-status') {
      return { outageCount: 1, recoveryCount: 1, residualCount: 0, readbackSha256: '4'.repeat(64) };
    }
    if (queryId === 'provider-document-status') {
      if (params.documentId === 'safe-doc') return {
        malwareScanStatus: 'CLEAN', ragStatus: params.requireRagReady ? 'READY' : 'NOT_INDEXED',
        scannedSha256Matches: true, ragChunkCount: params.requireRagReady ? 1 : 0,
        storageKey: 'company-1/documents/safe-doc.pdf',
      };
      if (params.documentId === 'infected-doc') return {
        malwareScanStatus: 'INFECTED', ragStatus: 'NOT_INDEXED', scannedSha256Matches: true, ragChunkCount: 0,
        storageKey: 'company-1/documents/infected-doc.pdf',
      };
      return {
        malwareScanStatus: 'FAILED', ragStatus: 'NOT_INDEXED', scannedSha256Matches: false,
        ragChunkCount: 0, storageKey: 'company-1/documents/failed-doc.pdf',
      };
    }
    if (queryId === 'provider-cleanup') {
      cleanupCalls.push(params);
      return { residualCount: 0 };
    }
    if (queryId === 'provider-production-credential-matches') return { matchCount: 0 };
    throw new Error(`unexpected database query ${queryId}`);
  };
  const docker = async (args) => {
    dockerCalls.push(args);
    const controlIndex = args.indexOf('/neryth-faultctl');
    const action = args[controlIndex + 1];
    const route = args[controlIndex + 2];
    if (route === plan.capability.faultRoutes.storage) storageFault = action === 'set';
    if (route === plan.capability.faultRoutes.ai) aiFault = action === 'set';
    return {
      status: 0,
      stdout: canonical({
        schemaVersion: 1, route, action,
        state: action === 'set' ? 'unavailable' : 'clear',
      }),
      stderr: Buffer.alloc(0),
    };
  };
  const result = await providerOutage(plan, context, {
    ready: true,
    providerIdentity: {
      mailIdentity: { webhookSha256: '4'.repeat(64) },
      aiProjectIdentitySha256: '5'.repeat(64),
      r2IdentitySha256: '6'.repeat(64),
      scannerIdentitySha256: '7'.repeat(64),
      productionCredentialMatchCount: 0,
    },
  }, {
    ...journal.ops,
    request, database, docker,
    readArtifact: () => ({ bytes: signedReceipt.bytes, sha256: digest(signedReceipt.bytes) }),
    waitFor: async (_label, probe) => probe(),
    now: () => new Date('2026-08-15T12:00:01.000Z'),
  });
  assert.equal(result.status, 'PASS');
  assert.equal(result.observations.mailOutageCount, 1);
  assert.equal(result.observations.aiOutageCount, 1);
  assert.equal(result.observations.storageOutageCount, 1);
  assert.equal(result.observations.scannerCleanCount, 1);
  assert.equal(result.observations.scannerInfectedCount, 1);
  assert.equal(result.observations.scannerFailedCount, 1);
  assert.equal(result.observations.signedUrlPostExpiryDeniedCount, 1);
  assert.equal(result.observations.productionCredentialMatchCount, 0);
  assert.equal(dockerCalls.filter((args) => args.includes('set')).length, 4);
  assert.equal(dockerCalls.filter((args) => args.includes('clear')).length, 4);
  assert.equal(requestCalls.some((call) => call.url.endsWith('/api/v1/ai/chat')), true);
  assert.equal(requestCalls.some((call) => call.url.includes('/api/v1/documents/upload/wo/')), true);
  assert.equal(requestCalls.filter((call) => call.url.includes('/api/v1/documents/upload/wo/'))
    .every((call) => call.body.toString('latin1').includes(providerRunMarker(context.args.runId))), true);
  assert.equal(requestCalls.filter((call) => call.url.startsWith('http://127.0.0.1:'))
    .every((call) => call.headers.host === context.target.hostname), true);
  assert.deepEqual(cleanupCalls.at(-1).storageKeys, [
    'company-1/documents/safe-doc.pdf',
    'company-1/documents/infected-doc.pdf',
    'company-1/documents/failed-doc.pdf',
  ]);
  assert.equal(JSON.stringify(result).includes('X-Amz-Signature'), false);
  assert.equal(JSON.stringify(result).includes(context.credentials.providerWorkloadAuthorizationCredential.secret.toString('ascii')), false);
  assert.equal(journal.active.size, 0);
});

test('provider outage failure clears the active fault and invokes bounded fixture cleanup', async () => {
  const context = baseContext();
  context.target.composeProject = 'neryth-staging-provider';
  const signedReceipt = signedUrlReceiptFixture(context);
  const plan = {
    gate: 'provider-outage',
    capability: {
      faultRoutes: {
        mail: 'neryth-staging-mail', ai: 'neryth-staging-openai',
        storage: 'neryth-staging-storage', scanner: 'neryth-staging-scanner',
      },
      signedUrlReceipt: signedReceipt.capability,
    },
    fixtureIds: context.applicationConfig.fixtures,
  };
  const faultActions = [];
  const cleanupCalls = [];
  const journal = durableJournal();
  await assert.rejects(() => providerOutage(plan, context, {
    ready: true,
    providerIdentity: { productionCredentialMatchCount: 0 },
  }, {
    ...journal.ops,
    request: async (url, options = {}) => {
      if (url.endsWith('/api/v1/tenant-access') && options.method === 'POST') {
        assert.equal(options.headers.host, context.target.hostname);
        return response(201, { success: true, data: { id: 'invited-user' } });
      }
      throw new Error(`unexpected ${options.method || 'GET'} ${url}`);
    },
    database: async (queryId, params) => {
      assert.equal(queryId, 'provider-cleanup');
      cleanupCalls.push(params);
      return { residualCount: 0 };
    },
    docker: async (args) => {
      const controlIndex = args.indexOf('/neryth-faultctl');
      const action = args[controlIndex + 1];
      const route = args[controlIndex + 2];
      faultActions.push({ action, route });
      return {
        status: 0,
        stdout: canonical({
          schemaVersion: 1, route, action,
          state: action === 'set' ? 'unavailable' : 'clear',
        }),
        stderr: Buffer.alloc(0),
      };
    },
    waitFor: async (label, probe) => {
      if (label === 'provider failure fixture cleanup') return probe();
      throw new Error('mail readback failed');
    },
    readArtifact: () => ({ bytes: signedReceipt.bytes, sha256: digest(signedReceipt.bytes) }),
    now: () => new Date('2026-08-15T12:00:01.000Z'),
  }), /mail readback failed/);
  assert.deepEqual(faultActions, [
    { action: 'set', route: plan.capability.faultRoutes.mail },
    { action: 'clear', route: plan.capability.faultRoutes.mail },
  ]);
  assert.equal(cleanupCalls.length, 1);
  assert.equal(cleanupCalls[0].invitedUserId, 'invited-user');
  assert.deepEqual(cleanupCalls[0].storageKeys, []);
  assert.equal(journal.active.size, 0);
});

test('Sentry gate uploads exact JS/map pairs and requires symbolicated frame readback before cleanup', async () => {
  const context = baseContext();
  const releaseVersion = sentryReleaseVersion(context);
  const fixture = sourceMapFixture();
  const calls = [];
  let releaseExists = false;
  let issueExists = false;
  let sentryEventId = '';
  let nextFileId = 41;
  const uploadedFiles = new Map();
  const plan = {
    gate: 'sentry',
    project: {
      organization: context.target.sentryOrganization,
      project: context.target.sentryProject,
      projectId: context.target.sentryProjectId,
      region: context.target.sentryRegion,
    },
    capability: {
      sourceMapArtifact: { path: '/private/tmp/source-map-artifact.json', sha256: digest(fixture.artifact) },
    },
    api: {
      releases: 'https://us.sentry.io/api/0/organizations/neryth/releases/',
      project: 'https://us.sentry.io/api/0/projects/neryth/neryth-staging/',
    },
  };
  const ingestUrl = `https://o1.ingest.us.sentry.io/api/${context.target.sentryProjectId}/store/?sentry_version=7&sentry_key=${'1'.repeat(32)}`;
  const readiness = {
    ready: true,
    providerIdentity: {
      sentryIdentitySha256: HEX64,
      ingestUrl,
      ingestUrlSha256: digest(Buffer.from(ingestUrl)),
    },
  };
  const journal = durableJournal();
  const request = async (url, options = {}) => {
    calls.push({ url, method: options.method || 'GET', headers: options.headers || {}, body: options.body });
    if (url.endsWith(`/releases/${releaseVersion}/`) && (!options.method || options.method === 'GET')) {
      return releaseExists
        ? response(200, sentryReleaseBody(context, releaseVersion))
        : response(404, { detail: 'Not found' });
    }
    if (url === plan.api.releases && options.method === 'POST') {
      assert.equal([...journal.active.values()].some(({ kind }) => kind === 'sentry-release'), true);
      releaseExists = true;
      return response(201, sentryReleaseBody(context, releaseVersion));
    }
    if (url === `${plan.api.project}releases/${releaseVersion}/files/` && options.method === 'POST') {
      const body = options.body.toString('latin1');
      const name = [fixture.file.minifiedName, fixture.file.sourceMapName]
        .find((candidate) => body.includes(`\r\n\r\n${candidate}\r\n`));
      assert.ok(name, 'upload must bind one exact artifact name');
      if (name === fixture.file.minifiedName) assert.match(body, /Sourcemap:~\/assets\/index\.js\.map/);
      const id = String(nextFileId++);
      uploadedFiles.set(id, {
        name,
        bytes: name === fixture.file.minifiedName ? fixture.minifiedBytes : fixture.sourceMapBytes,
      });
      return response(201, { id, name });
    }
    const readback = url.match(/\/files\/(\d+)\/\?download=1$/);
    if (readback && (!options.method || options.method === 'GET')) {
      const uploaded = uploadedFiles.get(readback[1]);
      assert.ok(uploaded);
      return response(200, uploaded.bytes);
    }
    if (url === readiness.providerIdentity.ingestUrl && options.method === 'POST') {
      sentryEventId = JSON.parse(options.body.toString('utf8')).event_id;
      assert.equal([...journal.active.values()].some(({ kind }) => kind === 'sentry-event-issue'), true);
      issueExists = true;
      return response(200, { id: sentryEventId });
    }
    if (sentryEventId && url.endsWith(`/events/${sentryEventId}/`)) {
      return response(200, {
        eventID: sentryEventId,
        groupID: '9001',
        release: { version: releaseVersion },
        environment: 'staging',
        errors: [],
        entries: [{
          type: 'exception',
          data: {
            values: [{
              stacktrace: {
                frames: [{
                  function: fixture.file.probe.originalFunction,
                  absPath: fixture.file.probe.originalSource,
                  lineNo: fixture.file.probe.originalLine,
                  colNo: fixture.file.probe.originalColumn,
                }],
              },
              rawStacktrace: {
                frames: [{
                  function: '__neryth_minified_probe__',
                  absPath: `https://${context.target.hostname}/assets/index.js`,
                  lineNo: fixture.file.probe.minifiedLine,
                  colNo: fixture.file.probe.minifiedColumn,
                }],
              },
            }],
          },
        }],
      });
    }
    if (url === 'https://us.sentry.io/api/0/organizations/neryth/issues/9001/'
      && options.method === 'DELETE') {
      issueExists = false;
      return response(202, Buffer.alloc(0));
    }
    if (url === 'https://us.sentry.io/api/0/organizations/neryth/issues/9001/'
      && (!options.method || options.method === 'GET')) {
      return issueExists ? response(200, { id: '9001' }) : response(404, { detail: 'Not found' });
    }
    if (url.endsWith(`/releases/${releaseVersion}/`) && options.method === 'DELETE') {
      releaseExists = false;
      return response(204, Buffer.alloc(0));
    }
    throw new Error(`unexpected ${options.method || 'GET'} ${url}`);
  };
  const result = await sentry(plan, context, readiness, {
    ...journal.ops,
    request,
    readArtifact: () => ({ bytes: fixture.artifact, sha256: digest(fixture.artifact) }),
    waitFor: async (_label, probe) => probe(),
  });
  assert.equal(result.status, 'PASS');
  assert.equal(result.observations.releaseSha, HEX40);
  assert.equal(result.observations.sourceMapUploadSha256,
    JSON.parse(fixture.artifact).hiddenSourceMapSetSha256);
  assert.equal(result.observations.sourceMapReadbackSha256,
    JSON.parse(fixture.artifact).hiddenSourceMapSetSha256);
  assert.equal(result.observations.uploadedFileCount, 2);
  assert.match(result.observations.symbolicatedFrameSha256, /^[0-9a-f]{64}$/);
  assert.equal(result.observations.deliveredEventCount, 1);
  assert.equal(result.observations.issueResidualCount, 0);
  assert.equal(issueExists, false);
  assert.equal(releaseExists, false);
  assert.equal(calls.some((call) => JSON.stringify(call).includes(context.credentials.sentryApiCredential.secret.toString('ascii'))), true);
  assert.equal(JSON.stringify(result).includes(context.credentials.sentryApiCredential.secret.toString('ascii')), false);
  assert.equal(journal.active.size, 0);
});

test('Sentry gate never deletes a preexisting release and deletes a run release after downstream failure', async () => {
  const context = baseContext();
  const releaseVersion = sentryReleaseVersion(context);
  const fixture = sourceMapFixture();
  const plan = {
    gate: 'sentry',
    capability: {
      sourceMapArtifact: { path: '/private/tmp/source-map-artifact.json', sha256: digest(fixture.artifact) },
    },
    api: {
      releases: 'https://us.sentry.io/api/0/organizations/neryth/releases/',
      project: 'https://us.sentry.io/api/0/projects/neryth/neryth-staging/',
    },
  };
  const ingestUrl = `https://o1.ingest.us.sentry.io/api/${context.target.sentryProjectId}/store/?sentry_version=7&sentry_key=${'1'.repeat(32)}`;
  const readiness = {
    ready: true,
    providerIdentity: { ingestUrl, ingestUrlSha256: digest(Buffer.from(ingestUrl)) },
  };
  const journal = durableJournal();
  let deleteCount = 0;
  await assert.rejects(() => sentry(plan, context, readiness, {
    ...journal.ops,
    request: async (url, options = {}) => {
      if (url.endsWith(`/releases/${releaseVersion}/`) && (!options.method || options.method === 'GET')) {
        return response(200, sentryReleaseBody(context, releaseVersion));
      }
      if (options.method === 'DELETE') deleteCount += 1;
      throw new Error('unexpected request');
    },
    readArtifact: () => ({ bytes: fixture.artifact, sha256: digest(fixture.artifact) }),
    waitFor: async (_label, probe) => probe(),
  }), /already exists/);
  assert.equal(deleteCount, 0);

  const foreignContext = baseContext();
  foreignContext.args = { ...foreignContext.args, runId: '20260815T120000Z-provider-foreign' };
  const foreignReleaseVersion = sentryReleaseVersion(foreignContext);
  const ambiguousCreateJournal = durableJournal();
  const absenceClock = temporalProofClock();
  let currentReadCount = 0;
  await assert.rejects(() => sentry(plan, context, readiness, {
    ...ambiguousCreateJournal.ops,
    ...absenceClock,
    request: async (url, options = {}) => {
      assert.equal(url.includes(foreignReleaseVersion), false,
        'current-run cleanup must never address another run release on the same source SHA');
      if (url.endsWith(`/releases/${releaseVersion}/`) && (!options.method || options.method === 'GET')) {
        currentReadCount += 1;
        return response(404, { detail: 'Not found' });
      }
      if (url === plan.api.releases && options.method === 'POST') {
        throw new Error('ambiguous release creation transport failure');
      }
      if (options.method === 'DELETE') deleteCount += 1;
      throw new Error(`unexpected ${options.method || 'GET'} ${url}`);
    },
    readArtifact: () => ({ bytes: fixture.artifact, sha256: digest(fixture.artifact) }),
    waitFor: async (_label, probe) => probe(),
  }), /ambiguous release creation transport failure/);
  assert.equal(currentReadCount, 4,
    'ambiguous create cleanup must span three post-failure reads for the exact current release');
  assert.equal(deleteCount, 0, 'a foreign release must not be deleted after ambiguous current-run creation');
  assert.equal(ambiguousCreateJournal.active.size, 0);

  const racedReleaseJournal = durableJournal();
  let racedReleaseReadCount = 0;
  let racedReleaseDeleteCount = 0;
  await assert.rejects(() => sentry(plan, context, readiness, {
    ...racedReleaseJournal.ops,
    request: async (url, options = {}) => {
      if (url.endsWith(`/releases/${releaseVersion}/`) && (!options.method || options.method === 'GET')) {
        racedReleaseReadCount += 1;
        return racedReleaseReadCount === 1
          ? response(404, { detail: 'Not found' })
          : response(200, {
            version: releaseVersion,
            projects: [{ id: '4509999999999999', slug: 'foreign-staging' }],
          });
      }
      if (url === plan.api.releases && options.method === 'POST') {
        throw new Error('ambiguous release creation raced with a foreign project');
      }
      if (options.method === 'DELETE') racedReleaseDeleteCount += 1;
      throw new Error(`unexpected ${options.method || 'GET'} ${url}`);
    },
    readArtifact: () => ({ bytes: fixture.artifact, sha256: digest(fixture.artifact) }),
    waitFor: async (_label, probe) => probe(),
  }), /could not establish release ownership/);
  assert.equal(racedReleaseDeleteCount, 0,
    'an ambiguous create must never delete a release that appeared after the initial absence proof');
  assert.deepEqual([...racedReleaseJournal.active.values()].map(({ kind }) => kind), ['sentry-release'],
    'ambiguous ownership must remain journaled for fail-closed recovery');

  let releaseCreated = false;
  await assert.rejects(() => sentry(plan, context, readiness, {
    ...journal.ops,
    request: async (url, options = {}) => {
      if (url.endsWith(`/releases/${releaseVersion}/`) && (!options.method || options.method === 'GET')) {
        return releaseCreated
          ? response(200, sentryReleaseBody(context, releaseVersion))
          : response(404, { detail: 'Not found' });
      }
      if (url === plan.api.releases && options.method === 'POST') {
        releaseCreated = true;
        return response(201, sentryReleaseBody(context, releaseVersion));
      }
      if (url === `${plan.api.project}releases/${releaseVersion}/files/` && options.method === 'POST') {
        return response(500, { detail: 'upload failed' });
      }
      if (url.endsWith(`/releases/${releaseVersion}/`) && options.method === 'DELETE') {
        deleteCount += 1;
        releaseCreated = false;
        return response(204, Buffer.alloc(0));
      }
      throw new Error(`unexpected ${options.method || 'GET'} ${url}`);
    },
    readArtifact: () => ({ bytes: fixture.artifact, sha256: digest(fixture.artifact) }),
    waitFor: async (_label, probe) => probe(),
  }), /release file upload .* returned HTTP 500/);
  assert.equal(deleteCount, 1);
  assert.equal(releaseCreated, false);
  assert.equal(journal.active.size, 0);

  const ambiguousJournal = durableJournal();
  let ambiguousRelease = false;
  let uploadId = 70;
  const uploads = new Map();
  await assert.rejects(() => sentry(plan, context, readiness, {
    ...ambiguousJournal.ops,
    request: async (url, options = {}) => {
      if (url.endsWith(`/releases/${releaseVersion}/`) && (!options.method || options.method === 'GET')) {
        return ambiguousRelease
          ? response(200, sentryReleaseBody(context, releaseVersion))
          : response(404, { detail: 'Not found' });
      }
      if (url === plan.api.releases && options.method === 'POST') {
        ambiguousRelease = true;
        return response(201, sentryReleaseBody(context, releaseVersion));
      }
      if (url === `${plan.api.project}releases/${releaseVersion}/files/` && options.method === 'POST') {
        const body = options.body.toString('latin1');
        const name = [fixture.file.minifiedName, fixture.file.sourceMapName]
          .find((candidate) => body.includes(`\r\n\r\n${candidate}\r\n`));
        const id = String(uploadId++);
        uploads.set(id, name === fixture.file.minifiedName ? fixture.minifiedBytes : fixture.sourceMapBytes);
        return response(201, { id, name });
      }
      const readback = url.match(/\/files\/(\d+)\/\?download=1$/);
      if (readback) return response(200, uploads.get(readback[1]));
      if (url === ingestUrl && options.method === 'POST') {
        return response(500, { detail: 'ambiguous upstream failure' });
      }
      if (url.endsWith(`/releases/${releaseVersion}/`) && options.method === 'DELETE') {
        ambiguousRelease = false;
        return response(204, Buffer.alloc(0));
      }
      throw new Error(`unexpected ${options.method || 'GET'} ${url}`);
    },
    readArtifact: () => ({ bytes: fixture.artifact, sha256: digest(fixture.artifact) }),
    waitFor: async (_label, probe) => probe(),
  }), /event ingest returned HTTP 500/);
  assert.equal(ambiguousRelease, false);
  assert.deepEqual([...ambiguousJournal.active.values()].map(({ kind }) => kind), ['sentry-event-issue']);
});

test('Sentry gate resolves and deletes its durable event issue when symbolication fails after ingest', async () => {
  const context = baseContext();
  const releaseVersion = sentryReleaseVersion(context);
  const fixture = sourceMapFixture();
  const plan = {
    gate: 'sentry',
    capability: {
      sourceMapArtifact: { path: '/private/tmp/source-map-artifact.json', sha256: digest(fixture.artifact) },
    },
    api: {
      releases: 'https://us.sentry.io/api/0/organizations/neryth/releases/',
      project: 'https://us.sentry.io/api/0/projects/neryth/neryth-staging/',
    },
  };
  const ingestUrl = `https://o1.ingest.us.sentry.io/api/${context.target.sentryProjectId}/store/?sentry_version=7&sentry_key=${'1'.repeat(32)}`;
  const readiness = {
    ready: true,
    providerIdentity: { ingestUrl, ingestUrlSha256: digest(Buffer.from(ingestUrl)) },
  };
  const journal = durableJournal();
  let releaseExists = false;
  let issueExists = false;
  let eventId = null;
  let uploadId = 50;
  const uploaded = new Map();
  await assert.rejects(() => sentry(plan, context, readiness, {
    ...journal.ops,
    request: async (url, options = {}) => {
      if (url.endsWith(`/releases/${releaseVersion}/`) && (!options.method || options.method === 'GET')) {
        return releaseExists
          ? response(200, sentryReleaseBody(context, releaseVersion))
          : response(404, { detail: 'Not found' });
      }
      if (url === plan.api.releases && options.method === 'POST') {
        releaseExists = true;
        return response(201, sentryReleaseBody(context, releaseVersion));
      }
      if (url === `${plan.api.project}releases/${releaseVersion}/files/` && options.method === 'POST') {
        const body = options.body.toString('latin1');
        const name = [fixture.file.minifiedName, fixture.file.sourceMapName]
          .find((candidate) => body.includes(`\r\n\r\n${candidate}\r\n`));
        const id = String(uploadId++);
        uploaded.set(id, name === fixture.file.minifiedName ? fixture.minifiedBytes : fixture.sourceMapBytes);
        return response(201, { id, name });
      }
      const readback = url.match(/\/files\/(\d+)\/\?download=1$/);
      if (readback) return response(200, uploaded.get(readback[1]));
      if (url === ingestUrl && options.method === 'POST') {
        eventId = JSON.parse(options.body.toString('utf8')).event_id;
        issueExists = true;
        return response(200, { id: eventId });
      }
      if (eventId && url.endsWith(`/events/${eventId}/`)) {
        return response(200, {
          eventID: eventId,
          groupID: '9100',
          release: { version: releaseVersion },
          environment: 'staging',
          errors: [],
          entries: [{
            type: 'exception',
            data: { values: [{
              stacktrace: { frames: [{
                function: '__neryth_minified_probe__',
                absPath: `https://${context.target.hostname}/assets/index.js`,
                lineNo: 1,
                colNo: 0,
              }] },
              rawStacktrace: { frames: [{
                function: '__neryth_minified_probe__',
                absPath: `https://${context.target.hostname}/assets/index.js`,
                lineNo: 1,
                colNo: 0,
              }] },
            }] },
          }],
        });
      }
      if (eventId && url.endsWith(`/eventids/${eventId}/`)) {
        return issueExists ? response(200, {
          event: { eventID: eventId }, groupId: '9100',
          organizationSlug: 'neryth', projectSlug: 'neryth-staging',
        }) : response(404, { detail: 'Not found' });
      }
      if (url.endsWith('/issues/9100/') && options.method === 'DELETE') {
        issueExists = false;
        return response(202, Buffer.alloc(0));
      }
      if (url.endsWith('/issues/9100/')) {
        return issueExists ? response(200, { id: '9100' }) : response(404, { detail: 'Not found' });
      }
      if (url.endsWith(`/releases/${releaseVersion}/`) && options.method === 'DELETE') {
        releaseExists = false;
        return response(204, Buffer.alloc(0));
      }
      throw new Error(`unexpected ${options.method || 'GET'} ${url}`);
    },
    readArtifact: () => ({ bytes: fixture.artifact, sha256: digest(fixture.artifact) }),
    waitFor: async (label, probe) => {
      if (label === 'Sentry event delivery and source-map symbolication') {
        assert.equal(await probe(), null, 'an unsymbolicated raw frame must not satisfy the gate');
        throw new Error('symbolication timed out');
      }
      return probe();
    },
  }), /symbolication timed out/);
  assert.equal(issueExists, false);
  assert.equal(releaseExists, false);
  assert.equal(journal.active.size, 0);
});

test('Cloudflare WAF gate creates and removes only run-owned rules around scoped probes', async () => {
  const context = baseContext();
  const rulesetId = 'c'.repeat(32);
  const zoneId = 'a'.repeat(32);
  const baseline = {
    id: rulesetId, name: 'default', description: 'staging', kind: 'zone',
    phase: 'http_request_firewall_custom', version: '1', last_updated: '2026-08-15T11:00:00Z',
    rules: [{ id: 'base', version: '1', action: 'block', expression: '(http.host eq "blocked.example")', description: 'baseline', enabled: true }],
  };
  let current = deepClone(baseline);
  const updates = [];
  const journal = durableJournal();
  const plan = {
    gate: 'cloudflare-waf', hostname: context.target.hostname,
    accountId: context.target.cloudflareAccountId, parentZone: context.target.cloudflareParentZone,
    capability: {
      zoneId, rulesetId, dnsRecordId: 'b'.repeat(32),
      tunnelId: '123e4567-e89b-42d3-a456-426614174000',
      tunnelRouteHostname: context.target.hostname,
      wafPhase: 'http_request_firewall_custom', wafEntrypoint: 'entry_point_ruleset',
    },
    api: { ruleset: `https://api.cloudflare.com/client/v4/zones/${zoneId}/rulesets/${rulesetId}` },
  };
  const request = async (url, options = {}) => {
    if (url === plan.api.ruleset && (!options.method || options.method === 'GET')) {
      return response(200, { success: true, result: current });
    }
    const rulesUrl = `${plan.api.ruleset}/rules`;
    if (url === rulesUrl && options.method === 'POST') {
      assert.equal([...journal.active.values()].some(({ kind }) => kind === 'cloudflare-waf-rule'), true);
      const rule = { id: `${'e'.repeat(31)}${updates.length + 1}`, ...JSON.parse(options.body.toString('utf8')) };
      current.rules.push(rule);
      updates.push({ action: 'create', rule: deepClone(rule) });
      return response(200, { success: true, result: rule });
    }
    if (url.startsWith(`${rulesUrl}/`) && options.method === 'DELETE') {
      const ruleId = url.slice(`${rulesUrl}/`.length);
      current.rules = current.rules.filter((rule) => rule.id !== ruleId);
      updates.push({ action: 'delete', ruleId });
      return response(200, { success: true, result: null });
    }
    if (url === `https://${context.target.hostname}/api/health/live`) {
      const mode = options.headers['x-neryth-staging-gate-action'];
      if (mode === 'challenge') return response(403, '<html>cloudflare</html>', { server: 'cloudflare', 'cf-mitigated': 'challenge' });
      if (mode === 'block') return response(403, '<html>cloudflare</html>', { server: 'cloudflare' });
      return response(200, { status: 'ok' }, { server: 'cloudflare' });
    }
    throw new Error(`unexpected ${options.method || 'GET'} ${url}`);
  };
  const result = await cloudflareWaf(plan, context, {
    ready: true,
    providerIdentity: { tunnelRouteSha256: 'd'.repeat(64), rulesetSha256: digest(canonical(baseline)) },
  }, { ...journal.ops, request });
  assert.equal(result.status, 'PASS');
  assert.equal(result.observations.challengeCount, 1);
  assert.equal(result.observations.blockCount, 1);
  assert.equal(result.observations.allowCount, 1);
  assert.equal(result.observations.temporaryRuleCountAfter, 0);
  assert.equal(updates.filter(({ action }) => action === 'create').length, 2);
  assert.equal(updates.filter(({ action }) => action === 'delete').length, 2);
  assert.deepEqual(current.rules, baseline.rules);
  assert.equal(JSON.stringify(updates[0]).includes(context.target.hostname), true);
  assert.equal(JSON.stringify(updates[0]).includes('http.host eq \\"neryth.com\\"'), false);
  assert.equal(journal.active.size, 0);
});

test('Cloudflare WAF failure removes exact run rules without overwriting concurrent persistent changes', async () => {
  const context = baseContext();
  const rulesetId = 'c'.repeat(32);
  const zoneId = 'a'.repeat(32);
  const baselineRule = {
    id: 'base', action: 'block', expression: '(http.host eq "blocked.example")',
    description: 'baseline', enabled: true,
  };
  const concurrentRule = {
    id: 'concurrent', action: 'block', expression: '(http.host eq "other.staging.neryth.com")',
    description: 'concurrent-admin-change', enabled: true,
  };
  const current = {
    id: rulesetId, name: 'default', description: 'staging', kind: 'zone',
    phase: 'http_request_firewall_custom', rules: [baselineRule],
  };
  const deleted = [];
  const journal = durableJournal();
  let createdCount = 0;
  const plan = {
    gate: 'cloudflare-waf',
    capability: {
      rulesetId, wafPhase: 'http_request_firewall_custom', zoneId,
      tunnelRouteHostname: context.target.hostname,
    },
    api: { ruleset: `https://api.cloudflare.com/client/v4/zones/${zoneId}/rulesets/${rulesetId}` },
  };
  const rulesUrl = `${plan.api.ruleset}/rules`;
  await assert.rejects(() => cloudflareWaf(plan, context, {
    ready: true, providerIdentity: { tunnelRouteSha256: 'd'.repeat(64) },
  }, {
    ...journal.ops,
    request: async (url, options = {}) => {
      if (url === plan.api.ruleset && (!options.method || options.method === 'GET')) {
        return response(200, { success: true, result: current });
      }
      if (url === rulesUrl && options.method === 'POST') {
        const rule = { id: `${'f'.repeat(31)}${createdCount + 1}`, ...JSON.parse(options.body.toString('utf8')) };
        createdCount += 1;
        current.rules.push(rule);
        if (createdCount === 2) current.rules.push(concurrentRule);
        return response(200, { success: true, result: rule });
      }
      if (url.startsWith(`${rulesUrl}/`) && options.method === 'DELETE') {
        const id = url.slice(`${rulesUrl}/`.length);
        const index = current.rules.findIndex((rule) => rule.id === id);
        assert.notEqual(index, -1);
        current.rules.splice(index, 1);
        deleted.push(id);
        return response(200, { success: true, result: null });
      }
      throw new Error(`unexpected ${options.method || 'GET'} ${url}`);
    },
  }), /mutation readback is incomplete/);
  assert.equal(deleted.length, 2);
  assert.deepEqual(current.rules, [baselineRule, concurrentRule]);
  assert.equal(journal.active.size, 0);
});
