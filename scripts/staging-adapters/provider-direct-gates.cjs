'use strict';

const crypto = require('node:crypto');

const {
  GuardError,
  canonicalBytes,
  invariant,
  readBoundFile,
  sha256,
} = require('../lib/staging-gate-contract.cjs');

const ZERO_CLEANUP = Object.freeze({
  journalPendingCount: 0,
  localObjectCount: 0,
  remoteObjectCount: 0,
  productFixtureCount: 0,
  liveProcessGroupCount: 0,
});
const HEX64 = /^[0-9a-f]{64}$/;
const MAX_SIGNED_URL_TTL_SECONDS = 600;
const MAX_SOURCE_MAP_ARTIFACT_BYTES = 64 * 1024 * 1024;
const MAX_SOURCE_MAP_FILES = 256;
const SENTRY_ABSENCE_PROOF_MILLISECONDS = 30_000;
const SENTRY_ABSENCE_PROOF_CHECKS = 3;
const TEMP_RULE_PREFIX = 'neryth-staging-gate:';

function hasControlCharacters(value) {
  return [...value].some((character) => {
    const code = character.codePointAt(0);
    return code <= 0x1f || code === 0x7f;
  });
}

function providerRunMarker(runId) {
  invariant(typeof runId === 'string'
    && /^[0-9]{8}T[0-9]{6}Z-[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(runId),
  'provider run ID is invalid');
  return sha256(Buffer.from(runId, 'utf8')).slice(0, 32);
}

function sentryReleaseVersion(context) {
  invariant(/^[0-9a-f]{40}$/.test(context?.args?.sourceSha),
    'Sentry source SHA is invalid');
  return `${context.args.sourceSha}-${providerRunMarker(context.args.runId)}`;
}

function exactSentryReleaseProject(project, context) {
  if (typeof project === 'string') return project === context.target.sentryProject;
  return project !== null && typeof project === 'object' && !Array.isArray(project)
    && project.slug === context.target.sentryProject
    && String(project.id) === context.target.sentryProjectId;
}

function assertOwnedSentryRelease(response, context, label) {
  const body = responseJson(response, [200], label);
  const marker = providerRunMarker(context.args.runId);
  invariant(body?.version === sentryReleaseVersion(context)
    && body.version.endsWith(`-${marker}`)
    && Array.isArray(body.projects) && body.projects.length === 1
    && exactSentryReleaseProject(body.projects[0], context),
  `${label} did not prove the exact run-owned staging project release`);
  return body;
}

function sentryReleaseJournalIdentity(context, releaseVersion) {
  return [
    context.target.sentryOrganization,
    context.target.sentryProject,
    releaseVersion,
    providerRunMarker(context.args.runId),
  ].join('/');
}

function sentryEventJournalIdentity(context, eventId) {
  return [context.target.sentryOrganization, context.target.sentryProject, eventId].join('/');
}

async function confirmSentryReleaseAbsent({
  initialResponse,
  request,
  url,
  headers,
  sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
  monotonicNow = () => Number(process.hrtime.bigint() / 1_000_000n),
}) {
  invariant(initialResponse?.status === 404,
    'Sentry release absence proof must begin with an exact 404');
  invariant(typeof request === 'function' && typeof sleep === 'function'
    && typeof monotonicNow === 'function', 'Sentry release absence proof dependencies are invalid');
  const startedAt = monotonicNow();
  invariant(Number.isFinite(startedAt), 'Sentry release absence proof clock is invalid');
  const interval = SENTRY_ABSENCE_PROOF_MILLISECONDS / (SENTRY_ABSENCE_PROOF_CHECKS - 1);
  for (let check = 1; check < SENTRY_ABSENCE_PROOF_CHECKS; check += 1) {
    await sleep(interval);
    const elapsed = monotonicNow() - startedAt;
    invariant(Number.isFinite(elapsed) && elapsed >= interval * check,
      'Sentry release absence proof did not span the required consistency window');
    const response = await request(url, { headers });
    invariant(response?.status === 404,
      'Sentry ambiguous release appeared during the consistency-window absence proof');
  }
}

function exactKeys(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).join('\0') === keys.join('\0');
}

function parseJsonBytes(bytes, label) {
  let value;
  try {
    value = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new GuardError(`${label} is not valid JSON`);
  }
  invariant(bytes.equals(canonicalBytes(value)), `${label} must be canonical JSON`);
  return value;
}

function parseIsoInstant(value, label) {
  invariant(typeof value === 'string'
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value), `${label} must be a canonical UTC instant`);
  const milliseconds = Date.parse(value);
  invariant(Number.isSafeInteger(milliseconds) && new Date(milliseconds).toISOString() === value,
    `${label} must be a real canonical UTC instant`);
  return milliseconds;
}

function parseSignedUrlReceipt(bytes, context, capability, now = new Date()) {
  invariant(Buffer.isBuffer(bytes), 'signed URL receipt must be bytes');
  invariant(now instanceof Date && Number.isFinite(now.getTime()), 'signed URL verification clock is invalid');
  invariant(exactKeys(capability, ['path', 'routeTemplate', 'responseMode', 'maxTtlSeconds'])
    && typeof capability.path === 'string' && capability.path.startsWith('/')
    && capability.routeTemplate === '/api/v1/documents/{documentId}/download'
    && capability.responseMode === 'redirect-location-v1'
    && capability.maxTtlSeconds === MAX_SIGNED_URL_TTL_SECONDS,
  'signed URL receipt capability is invalid');
  const value = parseJsonBytes(bytes, 'signed URL receipt');
  invariant(exactKeys(value, [
    'schemaVersion', 'runId', 'baselineSourceSha', 'baselineBackendImageDigest',
    'issuerContainer', 'route', 'fixtureDocumentId', 'storageKeySha256',
    'issuedAt', 'expiresAt', 'responseSha256', 'urls',
  ]) && value.schemaVersion === 2, 'signed URL receipt must use exact schema v2');
  invariant(value.runId === context?.args?.runId,
    'signed URL receipt run identity changed');
  invariant(value.baselineSourceSha === context?.imageManifest?.baseline?.sourceSha,
    'signed URL receipt baseline source changed');
  invariant(value.baselineBackendImageDigest === context?.imageManifest?.baseline?.images?.backend
    && /^sha256:[0-9a-f]{64}$/.test(value.baselineBackendImageDigest),
  'signed URL receipt baseline backend image changed');
  const rollbackTransactionId = context?.executionConfig?.gateCapabilities
    ?.failedDeploy?.rollbackTransactionId;
  invariant(typeof rollbackTransactionId === 'string' && rollbackTransactionId.length > 0
    && value.issuerContainer === `${context?.target?.composeProject}-${rollbackTransactionId}-probe`,
  'signed URL receipt issuer container changed');
  const fixtureDocumentId = context?.applicationConfig?.fixtures?.testDocumentId;
  const expectedRoute = capability.routeTemplate.replace('{documentId}', fixtureDocumentId);
  invariant(typeof fixtureDocumentId === 'string' && value.fixtureDocumentId === fixtureDocumentId
    && value.route === expectedRoute,
  'signed URL receipt download route or fixture identity changed');
  const uploadsTarget = context?.executionConfig?.runtimeMounts?.uploadsTarget;
  const expectedStorageKey = `${uploadsTarget}/neryth-staging-${context.args.runId}.txt`;
  invariant(typeof uploadsTarget === 'string' && uploadsTarget.startsWith('/')
    && HEX64.test(value.storageKeySha256)
    && sha256(Buffer.from(expectedStorageKey, 'utf8')) === value.storageKeySha256,
  'signed URL receipt storage key changed');
  const issuedAt = parseIsoInstant(value.issuedAt, 'signed URL issuedAt');
  const expiresAt = parseIsoInstant(value.expiresAt, 'signed URL expiresAt');
  const ttlSeconds = (expiresAt - issuedAt) / 1000;
  invariant(Number.isSafeInteger(ttlSeconds) && ttlSeconds > 0
    && ttlSeconds <= capability.maxTtlSeconds,
  'signed URL inventory TTL must be at most 600 seconds');
  invariant(now.getTime() >= expiresAt, 'signed URL drain has not reached the bound expiry instant');
  invariant(Array.isArray(value.urls) && value.urls.length === 1,
    'signed URL receipt must contain the exact issued URL');
  const storage = context?.target?.externalProviders?.storage;
  invariant(storage && typeof storage.accountId === 'string' && typeof storage.bucket === 'string',
    'signed URL storage identity is unavailable');
  const expectedHost = `${storage.accountId}.r2.cloudflarestorage.com`;
  const unique = new Set();
  const urls = value.urls.map((entry) => {
    invariant(exactKeys(entry, ['url', 'sha256']) && typeof entry.url === 'string'
      && HEX64.test(entry.sha256) && sha256(Buffer.from(entry.url, 'utf8')) === entry.sha256,
    'signed URL entry hash or schema is invalid');
    let parsed;
    try {
      parsed = new URL(entry.url);
    } catch {
      throw new GuardError('signed URL entry is not an absolute URL');
    }
    invariant(parsed.protocol === 'https:' && parsed.hostname === expectedHost
      && parsed.port === '' && parsed.username === '' && parsed.password === ''
      && parsed.hash === '' && parsed.pathname.startsWith(`/${storage.bucket}/`)
      && parsed.search.length > 1,
    'signed URL entry must use the exact R2 staging origin and bucket');
    let decodedPath;
    try { decodedPath = decodeURIComponent(parsed.pathname); } catch {
      throw new GuardError('signed URL entry path is not canonical percent encoding');
    }
    invariant(decodedPath === `/${storage.bucket}/${expectedStorageKey}`,
      'signed URL entry storage key does not match the baseline fixture');
    const queryKeys = [
      'X-Amz-Algorithm', 'X-Amz-Content-Sha256', 'X-Amz-Credential',
      'X-Amz-Date', 'X-Amz-Expires', 'X-Amz-Signature',
      'X-Amz-SignedHeaders', 'x-amz-checksum-mode', 'x-id',
    ];
    invariant([...parsed.searchParams.keys()].join('\0') === queryKeys.join('\0')
      && queryKeys.every((key) => parsed.searchParams.getAll(key).length === 1)
      && parsed.searchParams.get('X-Amz-Algorithm') === 'AWS4-HMAC-SHA256'
      && parsed.searchParams.get('X-Amz-Content-Sha256') === 'UNSIGNED-PAYLOAD'
      && parsed.searchParams.get('X-Amz-Credential')
        === `${storage.accessKeyId}/${value.issuedAt.slice(0, 10).replaceAll('-', '')}/auto/s3/aws4_request`
      && parsed.searchParams.get('X-Amz-Date')
        === value.issuedAt.replaceAll('-', '').replaceAll(':', '').replace('.000', '')
      && parsed.searchParams.get('X-Amz-Expires') === String(ttlSeconds)
      && /^[0-9a-f]{64}$/.test(parsed.searchParams.get('X-Amz-Signature') || '')
      && parsed.searchParams.get('X-Amz-SignedHeaders') === 'host'
      && parsed.searchParams.get('x-amz-checksum-mode') === 'ENABLED'
      && parsed.searchParams.get('x-id') === 'GetObject',
    'signed URL entry is not the exact bound R2 SigV4 response');
    invariant(!unique.has(entry.sha256), 'signed URL inventory entries must be unique');
    unique.add(entry.sha256);
    return Object.freeze({ url: entry.url, sha256: entry.sha256 });
  });
  invariant(HEX64.test(value.responseSha256)
    && value.responseSha256 === sha256(canonicalBytes({
      status: 302, locationSha256: urls[0].sha256,
    })),
  'signed URL receipt response readback changed');
  return Object.freeze({
    issuedAt,
    expiresAt,
    ttlSeconds,
    drainDurationSeconds: Math.floor((now.getTime() - issuedAt) / 1000),
    urls: Object.freeze(urls),
  });
}

function decodeCanonicalBase64(value, label) {
  invariant(typeof value === 'string' && value.length > 0 && value.length % 4 === 0
    && /^[A-Za-z0-9+/]+={0,2}$/.test(value), `${label} must be canonical base64`);
  const bytes = Buffer.from(value, 'base64');
  invariant(bytes.length > 0 && bytes.toString('base64') === value,
    `${label} must be canonical non-empty base64`);
  return bytes;
}

function sourceMapAssetName(value, suffix, label) {
  invariant(typeof value === 'string' && value.length <= 512
    && /^~\/assets\/[A-Za-z0-9._-]+(?:\.js|\.js\.map)$/.test(value)
    && value.endsWith(suffix) && value.split('/').at(-1).length <= 128,
  `${label} must be a canonical assets path ending in ${suffix}`);
  return value;
}

function sourceMapSetSha256(files, kind) {
  return sha256(canonicalBytes(files.map((file) => kind === 'served'
    ? [file.minifiedName, file.minifiedSha256]
    : [file.sourceMapName, file.sourceMapSha256])));
}

function parseSourceMapArtifact(bytes, expectedSourceSha) {
  invariant(Buffer.isBuffer(bytes) && bytes.length > 0
    && bytes.length <= MAX_SOURCE_MAP_ARTIFACT_BYTES,
  'source-map artifact must be bounded non-empty bytes');
  invariant(/^[0-9a-f]{40}$/.test(expectedSourceSha), 'source-map expected source SHA is invalid');
  const value = parseJsonBytes(bytes, 'source-map artifact');
  invariant(exactKeys(value, [
    'schemaVersion', 'sourceSha', 'servedJsSetSha256', 'hiddenSourceMapSetSha256', 'files',
  ]) && value.schemaVersion === 2 && value.sourceSha === expectedSourceSha
    && HEX64.test(value.servedJsSetSha256) && HEX64.test(value.hiddenSourceMapSetSha256)
    && Array.isArray(value.files) && value.files.length > 0
    && value.files.length <= MAX_SOURCE_MAP_FILES,
  'source-map artifact must use the exact source-bound v2 schema');
  const names = new Set();
  let decodedByteCount = 0;
  let probeCount = 0;
  const files = value.files.map((file, index) => {
    invariant(exactKeys(file, [
      'minifiedName', 'minifiedSha256', 'minifiedBytesBase64',
      'sourceMapName', 'sourceMapSha256', 'sourceMapBytesBase64', 'probe',
    ]), `source-map artifact file ${index} schema is invalid`);
    const minifiedName = sourceMapAssetName(file.minifiedName, '.js', `source-map minified file ${index}`);
    const sourceMapName = sourceMapAssetName(file.sourceMapName, '.js.map', `source-map map file ${index}`);
    invariant(sourceMapName === `${minifiedName}.map`,
      `source-map file ${index} must bind its exact minified/map pair`);
    invariant(index === 0 || value.files[index - 1].minifiedName < minifiedName,
      'source-map artifact files must be sorted and unique');
    invariant(!names.has(minifiedName) && !names.has(sourceMapName),
      'source-map artifact paths must be globally unique');
    names.add(minifiedName);
    names.add(sourceMapName);
    const minifiedBytes = decodeCanonicalBase64(file.minifiedBytesBase64,
      `source-map minified bytes ${index}`);
    const sourceMapBytes = decodeCanonicalBase64(file.sourceMapBytesBase64,
      `source-map bytes ${index}`);
    decodedByteCount += minifiedBytes.length + sourceMapBytes.length;
    invariant(decodedByteCount <= MAX_SOURCE_MAP_ARTIFACT_BYTES,
      'source-map decoded artifact bytes exceed the 64 MiB limit');
    invariant(HEX64.test(file.minifiedSha256) && sha256(minifiedBytes) === file.minifiedSha256
      && HEX64.test(file.sourceMapSha256) && sha256(sourceMapBytes) === file.sourceMapSha256,
    `source-map file ${index} hash binding is invalid`);
    let sourceMap;
    try {
      sourceMap = JSON.parse(sourceMapBytes.toString('utf8'));
    } catch {
      throw new GuardError(`source-map file ${index} is not valid JSON`);
    }
    invariant(sourceMap && sourceMap.version === 3
      && typeof sourceMap.file === 'string'
      && (sourceMap.file === minifiedName || sourceMap.file === minifiedName.slice(2)
        || sourceMap.file === minifiedName.split('/').at(-1))
      && Array.isArray(sourceMap.sources)
      && Array.isArray(sourceMap.sourcesContent)
      && sourceMap.sourcesContent.length === sourceMap.sources.length
      && Array.isArray(sourceMap.names)
      && typeof sourceMap.mappings === 'string',
    `source-map file ${index} semantic metadata is invalid`);
    const probe = file.probe;
    if (probe === null) {
      invariant(exactKeys(sourceMap, [
        'version', 'file', 'sources', 'sourcesContent', 'names', 'mappings',
      ]) && sourceMap.sources.length === 0 && sourceMap.sourcesContent.length === 0
        && sourceMap.names.length === 0 && sourceMap.mappings === '',
      `source-map file ${index} may omit its probe only for an exact sourceless empty v3 map`);
      return Object.freeze({
        minifiedName, minifiedSha256: file.minifiedSha256, minifiedBytes,
        sourceMapName, sourceMapSha256: file.sourceMapSha256, sourceMapBytes,
        probe: null,
      });
    }
    invariant(exactKeys(probe, [
      'minifiedLine', 'minifiedColumn', 'originalSource',
      'originalLine', 'originalColumn', 'originalFunction',
    ]) && Number.isSafeInteger(probe.minifiedLine) && probe.minifiedLine > 0
      && Number.isSafeInteger(probe.minifiedColumn) && probe.minifiedColumn >= 0
      && typeof probe.originalSource === 'string' && probe.originalSource.length > 0
      && probe.originalSource.length <= 1024 && !hasControlCharacters(probe.originalSource)
      && Number.isSafeInteger(probe.originalLine) && probe.originalLine > 0
      && Number.isSafeInteger(probe.originalColumn) && probe.originalColumn >= 0
      && typeof probe.originalFunction === 'string'
      && /^[A-Za-z_$][A-Za-z0-9_$.:<>-]{0,255}$/.test(probe.originalFunction),
    `source-map probe ${index} is invalid`);
    invariant(sourceMap.sources.some((source) => typeof source === 'string'
      && (source === probe.originalSource || probe.originalSource.endsWith(source)
        || source.endsWith(probe.originalSource))),
    `source-map probe ${index} source is absent from the map`);
    probeCount += 1;
    return Object.freeze({
      minifiedName, minifiedSha256: file.minifiedSha256, minifiedBytes,
      sourceMapName, sourceMapSha256: file.sourceMapSha256, sourceMapBytes,
      probe: Object.freeze({ ...probe }),
    });
  });
  invariant(probeCount > 0, 'source-map artifact must contain at least one exact symbolication probe');
  invariant(sourceMapSetSha256(files, 'served') === value.servedJsSetSha256
    && sourceMapSetSha256(files, 'hidden') === value.hiddenSourceMapSetSha256,
  'source-map artifact aggregate bindings are invalid');
  return Object.freeze({
    sourceSha: value.sourceSha,
    servedJsSetSha256: value.servedJsSetSha256,
    hiddenSourceMapSetSha256: value.hiddenSourceMapSetSha256,
    files: Object.freeze(files),
  });
}

function apiToken(context, role) {
  const secret = context?.credentials?.[role]?.secret;
  invariant(Buffer.isBuffer(secret) && secret.length > 0, `${role} is unavailable`);
  return `Bearer ${secret.toString('ascii')}`;
}

async function registerResource(ops, collection, kind, identity) {
  invariant(typeof ops.registerResource === 'function' && typeof ops.unregisterResource === 'function',
    'provider durable resource journal operations are unavailable');
  const handle = await ops.registerResource(collection, kind, identity);
  invariant(handle !== null && handle !== undefined, 'provider durable resource registration failed');
  return handle;
}

async function unregisterResource(ops, handle) {
  await ops.unregisterResource(handle);
}

function assertHttp(response, statuses, label) {
  invariant(response && Number.isSafeInteger(response.status) && statuses.includes(response.status),
    `${label} returned HTTP ${response?.status ?? 'none'}`);
  invariant(Buffer.isBuffer(response.bytes), `${label} returned unbounded bytes`);
  return response;
}

function responseJson(response, statuses, label) {
  assertHttp(response, statuses, label);
  try {
    return JSON.parse(response.bytes.toString('utf8'));
  } catch {
    throw new GuardError(`${label} returned invalid JSON`);
  }
}

function header(response, name) {
  const value = response?.headers?.[name] ?? response?.headers?.[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

function multipart(parts, boundary) {
  invariant(typeof boundary === 'string' && /^[A-Za-z0-9-]{16,70}$/.test(boundary),
    'multipart boundary is invalid');
  const chunks = [];
  for (const part of parts) {
    invariant(exactKeys(part, ['name', 'filename', 'contentType', 'bytes'])
      && /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(part.name)
      && (part.filename === null || /^[A-Za-z0-9._~-]{1,128}$/.test(part.filename))
      && typeof part.contentType === 'string' && Buffer.isBuffer(part.bytes),
    'multipart part is invalid');
    const disposition = part.filename === null
      ? `form-data; name="${part.name}"`
      : `form-data; name="${part.name}"; filename="${part.filename}"`;
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: ${disposition}\r\nContent-Type: ${part.contentType}\r\n\r\n`));
    chunks.push(part.bytes, Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return Buffer.concat(chunks);
}

function releaseUrls(plan, releaseVersion) {
  invariant(typeof plan?.api?.releases === 'string' && plan.api.releases.endsWith('/'),
    'Sentry releases API plan is invalid');
  invariant(typeof plan?.api?.project === 'string' && plan.api.project.endsWith('/'),
    'Sentry project API plan is invalid');
  invariant(/^[0-9a-f]{40}-[0-9a-f]{32}$/.test(releaseVersion),
    'Sentry run-owned release version is invalid');
  const release = new URL(`${encodeURIComponent(releaseVersion)}/`, plan.api.releases).toString();
  const projectRelease = new URL(`releases/${encodeURIComponent(releaseVersion)}/`, plan.api.project).toString();
  return Object.freeze({
    collection: plan.api.releases,
    release,
    files: new URL('files/', projectRelease).toString(),
    organization: new URL('../', plan.api.releases).toString(),
  });
}

function sourceMapFrameValue(frame, camelCase, snakeCase) {
  return frame?.[camelCase] ?? frame?.[snakeCase];
}

function exactSymbolicatedFrame(event, file) {
  if (!event || typeof event !== 'object' || !Array.isArray(event.entries)) return null;
  const errors = Array.isArray(event.errors) ? event.errors : [];
  if (errors.some((error) => /source.?map/i.test(`${error?.type ?? ''} ${error?.message ?? ''}`))) return null;
  for (const entry of event.entries) {
    if (entry?.type !== 'exception' || !Array.isArray(entry?.data?.values)) continue;
    for (const exception of entry.data.values) {
      const frames = exception?.stacktrace?.frames;
      const rawFrames = exception?.rawStacktrace?.frames;
      if (!Array.isArray(frames) || !Array.isArray(rawFrames)) continue;
      const raw = rawFrames.find((frame) => {
        const rawLocation = frame?.absPath ?? frame?.abs_path ?? frame?.filename;
        return typeof rawLocation === 'string' && rawLocation.endsWith(file.minifiedName.slice(1))
          && sourceMapFrameValue(frame, 'lineNo', 'lineno') === file.probe.minifiedLine
          && sourceMapFrameValue(frame, 'colNo', 'colno') === file.probe.minifiedColumn;
      });
      if (!raw) continue;
      const frame = frames.find((candidate) => {
        const source = candidate?.absPath ?? candidate?.abs_path ?? candidate?.filename;
        return source === file.probe.originalSource
          && sourceMapFrameValue(candidate, 'lineNo', 'lineno') === file.probe.originalLine
          && sourceMapFrameValue(candidate, 'colNo', 'colno') === file.probe.originalColumn
          && candidate?.function === file.probe.originalFunction;
      });
      if (frame) return Object.freeze({
        source: file.probe.originalSource,
        line: file.probe.originalLine,
        column: file.probe.originalColumn,
        function: file.probe.originalFunction,
      });
    }
  }
  return null;
}

async function uploadAndReadbackSentryFile({
  ops, urls, authorization, boundary, name, bytes, headers = [],
}) {
  invariant(Array.isArray(headers) && headers.every((value) => typeof value === 'string'
    && value.length > 0 && value.length <= 1024 && !/[\r\n]/.test(value)),
  'Sentry release file headers are invalid');
  const uploadBody = multipart([
    { name: 'name', filename: null, contentType: 'text/plain', bytes: Buffer.from(name) },
    ...headers.map((value) => ({
      name: 'header', filename: null, contentType: 'text/plain', bytes: Buffer.from(value),
    })),
    {
      name: 'file', filename: name.split('/').at(-1),
      contentType: name.endsWith('.map') ? 'application/json' : 'application/javascript', bytes,
    },
  ], boundary);
  const uploaded = responseJson(await ops.request(urls.files, {
    method: 'POST',
    headers: {
      authorization,
      'content-type': `multipart/form-data; boundary=${boundary}`,
      'content-length': String(uploadBody.length),
    },
    body: uploadBody,
  }), [201], `Sentry release file upload ${name}`);
  const fileId = String(uploaded?.id ?? '');
  invariant(/^[1-9][0-9]{0,19}$/.test(fileId) && uploaded?.name === name,
    `Sentry release file upload identity is invalid for ${name}`);
  const downloaded = assertHttp(await ops.request(`${urls.files}${fileId}/?download=1`, {
    headers: { authorization },
  }), [200], `Sentry release file readback ${name}`);
  invariant(downloaded.bytes.length === bytes.length && sha256(downloaded.bytes) === sha256(bytes),
    `Sentry release file readback differs for ${name}`);
  return Object.freeze({ id: fileId, name, sha256: sha256(downloaded.bytes) });
}

function canonicalRulesetPolicy(ruleset, excludedDescriptions = new Set()) {
  invariant(ruleset && typeof ruleset === 'object' && Array.isArray(ruleset.rules),
    'Cloudflare ruleset readback is invalid');
  const normalizeRule = (rule) => {
    const normalized = {
      action: rule.action,
      expression: rule.expression,
      description: rule.description ?? '',
      enabled: rule.enabled !== false,
    };
    if (rule.action_parameters !== undefined) normalized.action_parameters = rule.action_parameters;
    if (rule.logging !== undefined) normalized.logging = rule.logging;
    return normalized;
  };
  return {
    name: ruleset.name,
    description: ruleset.description ?? '',
    rules: ruleset.rules
      .filter((rule) => !excludedDescriptions.has(rule.description ?? ''))
      .map(normalizeRule),
  };
}

function rulesetHash(ruleset, excludedDescriptions) {
  return sha256(canonicalBytes(canonicalRulesetPolicy(ruleset, excludedDescriptions)));
}

function cloudflareResult(response, label) {
  const body = responseJson(response, [200], label);
  invariant(body?.success === true && body.result && typeof body.result === 'object',
    `${label} response is not a successful Cloudflare result`);
  return body.result;
}

function tempRuleCount(ruleset, runId) {
  const prefix = `${TEMP_RULE_PREFIX}${runId}:`;
  return ruleset.rules.filter((rule) => typeof rule.description === 'string'
    && rule.description.startsWith(prefix)).length;
}

function buildTemporaryRules(context) {
  const hostname = context.target.hostname;
  const runId = context.args.runId;
  const base = `(http.host eq "${hostname}" and http.request.uri.path eq "/api/health/live"`;
  return [
    {
      action: 'managed_challenge',
      expression: `${base} and http.request.headers["x-neryth-staging-gate-action"][0] eq "challenge")`,
      description: `${TEMP_RULE_PREFIX}${runId}:challenge`, enabled: true,
    },
    {
      action: 'block',
      expression: `${base} and http.request.headers["x-neryth-staging-gate-action"][0] eq "block")`,
      description: `${TEMP_RULE_PREFIX}${runId}:block`, enabled: true,
    },
  ];
}

function exactTemporaryRule(rule, expected) {
  return rule && typeof rule.id === 'string' && /^[0-9a-f]{32}$/.test(rule.id)
    && rule.action === expected.action
    && rule.expression === expected.expression
    && rule.description === expected.description
    && rule.enabled !== false;
}

async function sentry(plan, context, readiness, ops = {}) {
  invariant(plan?.gate === 'sentry' && readiness?.ready === true, 'Sentry gate is not ready');
  invariant(typeof ops.request === 'function' && typeof ops.waitFor === 'function',
    'Sentry direct operations are unavailable');
  const artifact = typeof ops.readArtifact === 'function'
    ? ops.readArtifact(plan.capability.sourceMapArtifact)
    : readBoundFile(plan.capability.sourceMapArtifact.path, {
      label: 'Sentry source-map artifact', maxBytes: MAX_SOURCE_MAP_ARTIFACT_BYTES, mode: 0o600,
    });
  invariant(Buffer.isBuffer(artifact?.bytes) && artifact.sha256 === plan.capability.sourceMapArtifact.sha256
    && sha256(artifact.bytes) === artifact.sha256, 'Sentry source-map artifact binding changed');
  const sourceMapArtifact = parseSourceMapArtifact(artifact.bytes, context.args.sourceSha);
  const ingestUrl = readiness.providerIdentity?.ingestUrl;
  invariant(typeof ingestUrl === 'string' && /^https:\/\//.test(ingestUrl)
    && readiness.providerIdentity?.ingestUrlSha256 === sha256(Buffer.from(ingestUrl, 'utf8')),
  'Sentry derived ingest URL binding is unavailable');
  const authorization = apiToken(context, 'sentryApiCredential');
  const headers = { authorization, 'content-type': 'application/json' };
  const releaseVersion = sentryReleaseVersion(context);
  const urls = releaseUrls(plan, releaseVersion);
  const releaseBody = canonicalBytes({
    version: releaseVersion,
    projects: [context.target.sentryProject],
  });
  let releaseIntent = null;
  let eventIntent = null;
  let releaseCreated = false;
  let eventAccepted = false;
  let eventId = null;
  let issueGroupId = null;
  let primaryError = null;
  let result = null;
  try {
    const absent = await ops.request(urls.release, { headers: { authorization } });
    invariant(absent.status === 404, 'Sentry run release already exists and is not run-owned');
    releaseIntent = await registerResource(ops, 'remoteObjects', 'sentry-release',
      sentryReleaseJournalIdentity(context, releaseVersion));
    const createdRelease = await ops.request(urls.collection, {
      method: 'POST', headers: { ...headers, 'content-length': String(releaseBody.length) }, body: releaseBody,
    });
    const createdReleaseBody = responseJson(createdRelease, [201], 'Sentry release creation');
    invariant(createdReleaseBody?.version === releaseVersion,
      'Sentry release creation did not return the exact run version');
    assertOwnedSentryRelease(
      await ops.request(urls.release, { headers: { authorization } }),
      context,
      'Sentry release post-create ownership readback',
    );
    releaseCreated = true;
    const boundary = `neryth-staging-${context.args.runId.replace(/[^A-Za-z0-9-]/g, '-')}`;
    const uploadedFiles = [];
    for (const file of sourceMapArtifact.files) {
      uploadedFiles.push(await uploadAndReadbackSentryFile({
        ops, urls, authorization, boundary: boundary.slice(0, 70),
        name: file.minifiedName, bytes: file.minifiedBytes,
        headers: [`Sourcemap:${file.sourceMapName}`, 'Content-Type:application/javascript'],
      }));
      uploadedFiles.push(await uploadAndReadbackSentryFile({
        ops, urls, authorization, boundary: boundary.slice(0, 70),
        name: file.sourceMapName, bytes: file.sourceMapBytes,
        headers: ['Content-Type:application/json'],
      }));
    }
    invariant(uploadedFiles.length === sourceMapArtifact.files.length * 2,
      'Sentry release file upload inventory is incomplete');

    eventId = crypto.createHash('sha256')
      .update(`${context.args.runId}\0${context.args.sourceSha}`)
      .digest('hex')
      .slice(0, 32);
    const environment = 'staging';
    const probeFile = sourceMapArtifact.files.find((file) => file.probe !== null);
    invariant(probeFile, 'Sentry source-map artifact has no symbolication probe');
    const servedPath = probeFile.minifiedName.slice(1);
    const servedUrl = `https://${context.target.hostname}${servedPath}`;
    const eventBody = canonicalBytes({
      event_id: eventId,
      message: `neryth-staging-source-map-probe-${context.args.runId}`,
      level: 'error',
      release: releaseVersion,
      environment,
      platform: 'javascript',
      fingerprint: [`neryth-staging-source-map-probe-${context.args.runId}`],
      exception: {
        values: [{
          type: 'NerythStagingSourceMapProbe',
          value: `source-map-probe-${context.args.runId}`,
          stacktrace: {
            frames: [{
              filename: servedPath,
              abs_path: servedUrl,
              function: '__neryth_minified_probe__',
              lineno: probeFile.probe.minifiedLine,
              colno: probeFile.probe.minifiedColumn,
              in_app: true,
            }],
          },
        }],
      },
      tags: { neryth_staging_gate: context.args.runId },
    });
    eventIntent = await registerResource(ops, 'remoteObjects', 'sentry-event-issue',
      sentryEventJournalIdentity(context, eventId));
    const accepted = responseJson(await ops.request(ingestUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': String(eventBody.length) },
      body: eventBody,
    }), [200], 'Sentry event ingest');
    invariant(accepted?.id === eventId, 'Sentry ingest did not acknowledge the exact event ID');
    eventAccepted = true;
    const eventUrl = new URL(`events/${eventId}/`, plan.api.project).toString();
    const delivered = await ops.waitFor('Sentry event delivery and source-map symbolication', async () => {
      const response = await ops.request(eventUrl, { headers: { authorization } });
      if (response.status === 404) return null;
      const body = responseJson(response, [200], 'Sentry event readback');
      const releaseVersion = typeof body?.release === 'string' ? body.release : body?.release?.version;
      if (body?.eventID !== eventId || releaseVersion !== sentryReleaseVersion(context)
        || body?.environment !== environment) return null;
      invariant(/^[1-9][0-9]{0,19}$/.test(String(body?.groupID ?? '')),
        'Sentry delivered event omitted its issue group ID');
      const frame = exactSymbolicatedFrame(body, probeFile);
      return frame ? Object.freeze({ body, frame }) : null;
    });
    invariant(delivered, 'Sentry event did not become observably symbolicated');
    issueGroupId = String(delivered.body.groupID);
    const sourceMapReadbackSha256 = sourceMapSetSha256(sourceMapArtifact.files.map((file) => ({
      sourceMapName: file.sourceMapName,
      sourceMapSha256: uploadedFiles.find((uploaded) => uploaded.name === file.sourceMapName)?.sha256,
    })), 'hidden');
    invariant(sourceMapReadbackSha256 === sourceMapArtifact.hiddenSourceMapSetSha256,
      'Sentry source-map readback aggregate differs from the bound artifact');
    result = {
      status: 'PASS',
      observations: {
        sentryProjectSha256: sha256(canonicalBytes({
          organization: context.target.sentryOrganization,
          project: context.target.sentryProject,
          projectId: context.target.sentryProjectId,
          region: context.target.sentryRegion,
        })),
        releaseSha: context.args.sourceSha,
        environmentSha256: sha256(Buffer.from(environment)),
        deliveredEventSha256: sha256(canonicalBytes({ eventId, release: sentryReleaseVersion(context), environment })),
        sourceMapUploadSha256: sourceMapArtifact.hiddenSourceMapSetSha256,
        sourceMapReadbackSha256,
        uploadedFileCount: uploadedFiles.length,
        symbolicatedFrameSha256: sha256(canonicalBytes(delivered.frame)),
        deliveredEventCount: 1,
        issueResidualCount: 0,
        productionProjectMatchCount: 0,
      },
      cleanup: { ...ZERO_CLEANUP },
    };
  } catch (error) {
    primaryError = error;
  } finally {
    if (eventIntent) {
      try {
        if (!eventAccepted && issueGroupId === null) {
          // The transport may have failed after accepting the request. Keep the
          // durable event intent for the lifecycle recovery pass; a single
          // immediate 404 is not proof that the asynchronous event cannot appear.
        } else if (issueGroupId === null) {
          const resolved = await ops.waitFor('Sentry event issue resolution for cleanup', async () => {
            const response = await ops.request(`${urls.organization}eventids/${eventId}/`, {
              headers: { authorization },
            });
            if (response.status === 404) return null;
            const body = responseJson(response, [200], 'Sentry event issue resolution');
            return body?.event?.eventID === eventId
              && body?.organizationSlug === context.target.sentryOrganization
              && body?.projectSlug === context.target.sentryProject
              && /^[1-9][0-9]{0,19}$/.test(String(body?.groupId ?? '')) ? body : null;
          });
          issueGroupId = String(resolved.groupId);
        }
        if (issueGroupId !== null) {
          const issueUrl = `${urls.organization}issues/${issueGroupId}/`;
          assertHttp(await ops.request(issueUrl, {
            method: 'DELETE', headers: { authorization },
          }), [202], 'Sentry event issue cleanup');
          await ops.waitFor('Sentry event issue cleanup readback', async () => {
            const response = await ops.request(issueUrl, { headers: { authorization } });
            if (response.status === 404) return true;
            assertHttp(response, [200], 'Sentry event issue cleanup readback');
            return null;
          });
        }
        if (eventAccepted || issueGroupId !== null) {
          await unregisterResource(ops, eventIntent);
          eventIntent = null;
        }
      } catch (cleanupError) {
        primaryError = cleanupError;
      }
    }
    if (releaseIntent) {
      try {
        let absenceProven = false;
        const current = await ops.request(urls.release, { headers: { authorization } });
        if (current.status === 404 && !releaseCreated) {
          await confirmSentryReleaseAbsent({
            initialResponse: current,
            request: ops.request,
            url: urls.release,
            headers: { authorization },
            sleep: ops.sleep,
            monotonicNow: ops.monotonicNow,
          });
          absenceProven = true;
        } else if (current.status !== 404) {
          invariant(releaseCreated,
            'Sentry run release cleanup could not establish release ownership');
          assertOwnedSentryRelease(current, context, 'Sentry run release cleanup readback');
          assertHttp(await ops.request(urls.release, {
            method: 'DELETE', headers: { authorization },
          }), [204], 'Sentry release cleanup');
        }
        if (!absenceProven) {
          const absent = await ops.request(urls.release, { headers: { authorization } });
          invariant(absent.status === 404, 'Sentry release remained after cleanup');
        }
        await unregisterResource(ops, releaseIntent);
      } catch (cleanupError) {
        primaryError = cleanupError;
      }
    }
  }
  if (primaryError) throw primaryError;
  return result;
}

async function cloudflareWaf(plan, context, readiness, ops = {}) {
  invariant(plan?.gate === 'cloudflare-waf' && readiness?.ready === true,
    'Cloudflare WAF gate is not ready');
  invariant(typeof ops.request === 'function', 'Cloudflare direct request operation is unavailable');
  const authorization = apiToken(context, 'cloudflareApiCredential');
  const getRuleset = async () => {
    const response = await ops.request(plan.api.ruleset, { headers: { authorization } });
    const value = cloudflareResult(response, 'Cloudflare WAF ruleset');
    invariant(value.id === plan.capability.rulesetId
      && value.phase === plan.capability.wafPhase
      && value.kind === 'zone', 'Cloudflare WAF ruleset identity changed');
    return value;
  };
  const rulesUrl = `${plan.api.ruleset.replace(/\/$/, '')}/rules`;
  const createRule = async (rule) => {
    const body = canonicalBytes(rule);
    const response = await ops.request(rulesUrl, {
      method: 'POST',
      headers: {
        authorization,
        'content-type': 'application/json',
        'content-length': String(body.length),
      },
      body,
    });
    const created = cloudflareResult(response, `Cloudflare ${rule.action} rule creation`);
    invariant(exactTemporaryRule(created, rule),
      `Cloudflare ${rule.action} rule creation returned a different rule`);
    return created.id;
  };
  const deleteRule = async (ruleId) => {
    const response = await ops.request(`${rulesUrl}/${ruleId}`, {
      method: 'DELETE', headers: { authorization },
    });
    const body = responseJson(response, [200], 'Cloudflare WAF rule cleanup');
    invariant(body?.success === true, 'Cloudflare WAF rule cleanup was not acknowledged');
  };

  const expectedRules = buildTemporaryRules(context);
  const expectedByDescription = new Map(expectedRules.map((rule) => [rule.description, rule]));
  const expectedDescriptions = new Set(expectedByDescription.keys());
  const baselineRead = await getRuleset();
  invariant(tempRuleCount(baselineRead, context.args.runId) === 0,
    'Cloudflare run-owned WAF rules already exist');
  const baselineHash = rulesetHash(baselineRead);
  const productionHashBefore = baselineHash;
  const createdRuleIds = new Set();
  const ruleIntents = new Map();
  let mutatedHash = null;
  let probeCounts = null;
  let primaryError = null;
  try {
    for (const rule of expectedRules) {
      const intent = await registerResource(
        ops, 'remoteObjects', 'cloudflare-waf-rule', `${plan.capability.rulesetId}/${rule.description}`,
      );
      ruleIntents.set(rule.description, intent);
      createdRuleIds.add(await createRule(rule));
    }
    const mutatedRead = await getRuleset();
    mutatedHash = rulesetHash(mutatedRead);
    invariant(mutatedHash !== baselineHash
      && tempRuleCount(mutatedRead, context.args.runId) === expectedRules.length
      && rulesetHash(mutatedRead, expectedDescriptions) === baselineHash
      && expectedRules.every((expected) => mutatedRead.rules.some((rule) => exactTemporaryRule(rule, expected))),
    'Cloudflare WAF mutation readback is incomplete');
    const probe = async (action) => ops.request(`https://${context.target.hostname}/api/health/live`, {
      headers: {
        'x-neryth-staging-gate': context.args.runId,
        'x-neryth-staging-gate-action': action,
      },
    });
    const challenged = await probe('challenge');
    invariant(challenged.status === 403 && header(challenged, 'server') === 'cloudflare'
      && header(challenged, 'cf-mitigated') === 'challenge',
    'Cloudflare managed challenge was not observed');
    const blocked = await probe('block');
    invariant(blocked.status === 403 && header(blocked, 'server') === 'cloudflare'
      && header(blocked, 'cf-mitigated') !== 'challenge',
    'Cloudflare block was not observed');
    const allowed = await probe('allow');
    invariant(allowed.status >= 200 && allowed.status < 300,
      'Cloudflare unaffected staging request was not allowed');
    probeCounts = Object.freeze({ challengeCount: 1, blockCount: 1, allowCount: 1 });
  } catch (error) {
    primaryError = error;
  } finally {
    try {
      const current = await getRuleset();
      for (const rule of current.rules) {
        const expected = expectedByDescription.get(rule.description ?? '');
        if (!expected) continue;
        invariant(exactTemporaryRule(rule, expected),
          'Cloudflare run-owned rule identity changed; cleanup is unsafe');
        createdRuleIds.add(rule.id);
      }
      for (const ruleId of [...createdRuleIds].reverse()) await deleteRule(ruleId);
      const restored = await getRuleset();
      invariant(tempRuleCount(restored, context.args.runId) === 0,
        'Cloudflare run-owned WAF rules remain after cleanup');
      for (const intent of [...ruleIntents.values()].reverse()) await unregisterResource(ops, intent);
      invariant(rulesetHash(restored) === baselineHash,
        'Cloudflare persistent WAF policy changed outside the run');
    } catch (cleanupError) {
      if (!primaryError) primaryError = cleanupError;
    }
  }
  if (primaryError) throw primaryError;
  invariant(mutatedHash && probeCounts, 'Cloudflare WAF gate did not complete its probes');
  return {
    status: 'PASS',
    observations: {
      baselineRulesetSha256: baselineHash,
      mutatedRulesetSha256: mutatedHash,
      restoredRulesetSha256: baselineHash,
      productionRulesetBeforeSha256: productionHashBefore,
      productionRulesetAfterSha256: productionHashBefore,
      tunnelRouteSha256: readiness.providerIdentity.tunnelRouteSha256,
      ...probeCounts,
      temporaryRuleCountAfter: 0,
    },
    cleanup: { ...ZERO_CLEANUP },
  };
}

function productHeaders(context, extra = {}) {
  return {
    authorization: apiToken(context, 'providerWorkloadAuthorizationCredential'),
    host: context.target.hostname,
    'x-facility-id': context.applicationConfig.fixtures.facilityId,
    ...extra,
  };
}

function productUrl(context, pathname) {
  invariant(typeof pathname === 'string' && pathname.startsWith('/api/v1/'),
    'provider product route must be an exact v1 API path');
  return `http://127.0.0.1:${context.applicationConfig.http.apiPort}${pathname}`;
}

async function setFault(context, ops, route, enabled) {
  invariant(typeof ops.docker === 'function', 'provider fault control is unavailable');
  invariant(typeof route === 'string' && /^neryth-staging-[a-z0-9][a-z0-9_-]{2,95}$/.test(route),
    'provider fault route is invalid');
  const command = enabled
    ? ['container', 'exec', `${context.target.composeProject}-faultProxy`, '/neryth-faultctl', 'set', route, 'unavailable']
    : ['container', 'exec', `${context.target.composeProject}-faultProxy`, '/neryth-faultctl', 'clear', route];
  const result = await ops.docker(command);
  invariant(result && result.status === 0 && Buffer.isBuffer(result.stdout),
    'provider fault control failed closed');
  const readback = parseJsonBytes(result.stdout, 'provider fault control readback');
  invariant(exactKeys(readback, ['schemaVersion', 'route', 'action', 'state'])
    && readback.schemaVersion === 1 && readback.route === route
    && readback.action === (enabled ? 'set' : 'clear')
    && readback.state === (enabled ? 'unavailable' : 'clear'),
  'provider fault control readback did not match the requested transition');
}

const EICAR_SIGNATURE = Buffer.from(
  'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*',
  'ascii',
);

const DOCUMENT_PROBE_PDF_BASE64 = [
  'JVBERi0xLjcKJbXtrvsKNCAwIG9iago8PCAvTGVuZ3RoIDUgMCBSCiAgIC9GaWx0ZXIgL0ZsYXRlRGVjb2RlCj4+CnN0cmVhbQp4',
  'nDNUMABCXUMgYW5ppJCcy1XIZQAWK0pX0E80UEgv5nIK4TI0gqozUjAHo5BcLv00XQNdAwVDhZA0rmgNv9SiypIMheKSxPTMvHSF',
  'gqL8ssyU1CKF9MSSVM3YEC8u1xCuQC4AZqcb2gplbmRzdHJlYW0KZW5kb2JqCjUgMCBvYmoKICAgMTA0CmVuZG9iagozIDAgb2Jq',
  'Cjw8CiAgIC9FeHRHU3RhdGUgPDwKICAgICAgL2EwIDw8IC9DQSAxIC9jYSAxID4+CiAgID4+CiAgIC9Gb250IDw8CiAgICAgIC9m',
  'LTAtMCA3IDAgUgogICA+Pgo+PgplbmRvYmoKOCAwIG9iago8PCAvVHlwZSAvT2JqU3RtCiAgIC9MZW5ndGggOSAwIFIKICAgL04g',
  'MQogICAvRmlyc3QgNAogICAvRmlsdGVyIC9GbGF0ZURlY29kZQo+PgpzdHJlYW0KeJwzUzDgiuaK5QIABjgBXQplbmRzdHJlYW0K',
  'ZW5kb2JqCjkgMCBvYmoKICAgMTYKZW5kb2JqCjExIDAgb2JqCjw8IC9MZW5ndGggMTIgMCBSCiAgIC9GaWx0ZXIgL0ZsYXRlRGVj',
  'b2RlCiAgIC9MZW5ndGgxIDk5MzYKPj4Kc3RyZWFtCnic3VoLdJTVtd7nf88jk5nJvB+Z+TOZmUzeD/IiIRlCnkAQEpUECSSBQECo',
  'gCGKFRoVCkREEYUIXCs+eIoMIcIEBCkXBFtbH22xKrbYorVes7yP2lohM3f//wQEL3Wx1nX1rnX/k3POPvuc//z7fGfvffaZFSAA',
  'oIQeoME9a2Hbog9y/mU7QPwFAGrarO4ud1/S2A8A9KUA9Lo5i+YubDi9zw9gPAugemzugmVz5rxz3xic4UV8Z1RnR9vs7TX8lwBi',
  'E/IKOpGhTOID2H4M28mdC7vuHXcrm47tAWxXLrhrVhvAQ69g+yts1y5su3eRsEq9HCApiG33oiUdi07pF/diuxWA+QFQUIH1W+wx',
  'lJaHcWFoTAuDkBUGBrOgDQO8hVlqI02fRxprHmsaa8V5OIJvAdyedgRnYrHOzsnTiTo/5gpmffjyH9hjX48LM/WXDuIoCrYBsKn4',
  'LQXi0x00FJIijuKJmfhJDWmiWJ5QVJhsDZr1HMdTvEATSuAEJa1UEk6gaKnvZZaxqXlBGqVUgFWlfkbsXmRJS5v0l9L64dJJ2r9K',
  'lU5fXFycBeXlpeWlSDKrM9NWLz+dkw0tpCUhj+jydB6Cf9v+jfrk2O+H449To9ljl6YxO74ex7xw6Q6UD7cGaqPvMzamDhyQDF6i',
  'Di7bLDxl2+miWQ0VzxqMGn280RBUBw1CwEYmqA7RZ8hr9Bn7b4X3FOdcv/V8av7UozqjO6OnpgusmBy/xeRMLuZ43iQ6HbzSaVJ5',
  '+c2OnY7DjncdjNcU73WwVqWa12n88U4/a/MnZ/J+q9Xn/7W4o0VeXf3wRVxc/dCvh4txRdIC9cVZLbjEofIhpEqHS7VDyM3JHrcs',
  'WA0ehqVZiiUsw7l8Oq1em6A1aBlO7U2yJ/vADU4fSXQqzLwPVEaNj8RpPDYRWSwWgkXpgzgtFpCGD9GWpqVJOS01LfUBsrgFFre0',
  'gMmMySgmkrzcwoLCPA3hOZ7zJIFOC3nE5/d5kjjcy4FzRQV67eUv2Mc2P3JrtuEAf0tOw7KxDWcjnxHLH4hLlTJ+3/27WOJhau68',
  'bcqC8c8+d7qloKZkQ+Zkh5Z4CEcoUhHxLa1+8GAvOY9bAgTWohI9ztSADm4J+vy0L66QrmEYjaClNAqdQu0XWB44nVKwJZBMbUAH',
  'Vn1CmFQdFNtXXFERRPETRK2+/NTwKQlFIoMGqBbGMlyNyWzMJCi9UedZu9f4/J2sxam1a9c8PsBkDRZspejjNLV/yXCfpMvGSB39',
  'KeqHBazws+APeo1rLDstNM+ZuSJ9rb5JP5e/h76HX2fog81sn3GzabN5F+wyaWthgrHG/LqRqWRfY6nV7A7YQXayu8xscgprMZpN',
  'BDijWhXvFDRW3mo12c1mGwtkv9lo2a9+1GS12X8tzpVWY0WduGgZLi7GP+ukqo7KTyx6Wefrh4tzrVmW8tJSSffJhIZlQb3RCCbT',
  'Qr3ZbGEJWagHsKBJaJefkisBa9KyOCd7MWlBC8njaIqncDd9/nxpgwsKy0ghySM0LZ7xPdResa1nmy+QmJWqzc3SsmWaSNcbxEWY',
  'rLmRDZHPX4rMGeCE5+M40SI8kcxMutxHPyjtmzn6BaVgpyFWDS/HZSpPaEiYlAe9jKnYTHMapc6Gq6QJFwCjxhhPu2iKvmyyWm2X',
  'xbnLR7S/pfiUrOTySiELTRvtfEg7fDEnOyFPl2f06AxmkySsUYP758vXefLzdh3au9dnzIlLNLjG+VdM27CBnRb5zcbhqqIEFaHW',
  'K4QH5lKnN8p6tRINfog9CSZoDKajlQpm3iz4GX/CUn6pICTEUQlGAJ2T441qZVxAabMQYwBMVrMlTDjUroprHVD9EKDfGSrXIfhX',
  'dEtXUFiQl4smo/PoRsnmgdTKgWDe1Af/3JgxmJizetGhAfbk8PkpYvFzzU8PT6Ge6y5s2nJu+CzIfrMi+i59iJkAmZBFMoOPFin6',
  '2E36pwx9xr5ULiXZ6y8Qq8Wa5Br/7clT/XOS5/qWqZfFLdN0e7qSu7xdvh2Ju9ITaDR1NoPJTACb0W52WIwZhsyUeNU8wect8FLe',
  'pDglk5Zgec3hTOAZZ+aWNFUWr9BoKR6yxCyby2Ky+M1lKT7en2LL0bj82jLwZ1qzc/qv+qehvwwXS6sfLtYiFfPAWCIKkpNCL4Xu',
  'yVy8WHZQE0kG5TN6bT5R4xJB4eNFQqeDiGcDUk498uwGi0jc8UkiiEmaOMGvFInPq1CSDEYELoBFos4hEqsJC9lNaUvRR8kFSbvy',
  'PAAtkr83yXqRj7BnSa4pf5S8E7wn5qaMqDYuInkzg6zy5AvBW7lrdt8Y/92Prh3b9cHgf945jtrD+sqemjOvKmXSPScr5r33uy/O',
  '8OQwmTwte+rUO6qS0bMnpdY90PfK+mmdY3JrJgWrU60Jzqz0qicefeu9Z6i/41nSED3P1KCviIcSKIUPg0Wp2USpVdnVDn9erXae',
  'Yr6WLxb0agVtz+WTFU6t2lmSRmUGSg6XUCW5qV69lmcFhz/J7AiT3qDH7HTxfmeminLmq0r50lKHgQ+k7kq2ldkDjvHx/iLrmLJX',
  'yGbEc5Bsgiu7MyRtzsXhUzEnMSQlPDikPWnBbcocyhySXKHOHDtCUtCQkoBYvaQgXgRLol0Ek9sgEjEJCikRbE6zSIyiOYa+fEYg',
  '3g88IB2wySbpUBhDNCSe4KlgJKj7+aMQazwjPJKPlczA8I2t+n3+mMmOKihMIJolk2Y2bxI7cxe25zSSgTKj+qH7HikRlbvYvz13',
  'rHup2atO1KWm+1pSTYrCX97/5LEjm3vfnJZet2OD0cFp4hxZc8kCId2SMb1xYmrja1tra/uGNzuSaHqVmqvwBGvnv7zmyecTyEXp',
  'fB8TKZH9twsy0K4OB+sLDHVCnaJJaFasUe+273Lu9u9IG7SrggJtSgpoTimTEHaGCzitSr1TGZ/JZ2ayDjrTlJkRYG3Zao0/rszn',
  'd1izsleLSyquoh6ziYtf6r7BvXxIPqpjQKd7UmyJKl2yV+vzJPp8kGLDQqfSiBCvUcd5nUk+4rcHfBCv1oswAnYM7hjegCdxfp7O',
  'wHMiam+erOyFBTKiydJpDDLwRoPMzifU/TPy8neULoq8vu9zzeE4/5iH3gz66IK+5S9FLhH+CKl8/kfHq70b7z95S3rkbaaizDNu',
  '9eXcN7rf3/pCrb/08ds/bJj8N+IkcSQzsv1E/8wtLx/bP2sllSH7KPShpGQkjiwIOviPGXSsHK1UoG/HszzA02AVFHu+8ZanhktP',
  'xdy5FKjVD8me3CP58pWH8WFSL51jj71xZW56CPfKCjaYEcw5zJ3hKIYzcH5DN9fFswY1ZbBondLhb1EpbbzNBuqAwuYgmZaAFax2',
  'x7fcdCyU0o+EiOVD37hqciUQuMZXo95qCLbIyr0T93RenJx+2Jm9IhgYX5RhHyA7may+GQ0/mfqs5LPbS2fHmSryF88bfhOFRbm7',
  'I7cxXiQ1kARdwfTdwk4zlSK4HToN5zTy8ZzG6VAlaSi/xZaszNRmioGkeKsnebV4rOWqqBdHjhRZcXTFIyGew2QH1uZjfGCnfIQ1',
  'YUGsGh/QZs6HHpDE9ANakmXHF1MBVA2SZ5RPIr1OK8VraHo6D/XaTm/1kaNVXiwjmfsLgnf88FDkcNeWZQ3ZJQPLfvVOz/QDR2dv',
  'uX/qDvrA+rqU0sifI8ORZzfNzE+sG/5QsqOS6HuMyEwCtRwJPRbM6xM2aZ8yvcDsEnZod5vCwlnhXeZjzZ8N6tEC57TwaqdeJYU2',
  'Rsofb7Mr/EaMacJEcVBccuUkuWZ30F5iZgJmxqdKUGBUqsO18mak2DiklAa1D4gWC8GES6c18vpHEJCOgGR9/siJizagxwiVQh+W',
  'j5bBUxdWZU888sKmTc+dI4mXI3/7MHKZ6P/EdZH4HZtmPHG5f+9F+v3I55G/4HpfImmX0aEFMRIDFS76MyYLUKeDmRXkNKFgLnRS',
  'nfRcbjWzht0JuyihBmqpKmY8+2NmLXuGOcsKdSl3p0i3FlymHL1hVBaOLhrAAN3NhMlDh2l6oZ4iFIt0MJHjpBCNsBxDE8JSNEcD',
  'xzJKQQqS9lNHiGRpKw+S/ZwVg0BL/fCFC8MjEaAUeZgx7JNcub6Yr8fobtLFej5WpU2YsizopQJ6mmYggFcs9luTUwy9X4o1r8x7',
  'bWx5ZWaW16bhX062dBVoWZygwMjQQ86TRJJ2OrLgRGQpk4VBX+eltxEhCoqi78txlQqccE8wt1BTo5mq2cnstrNewUDFO7UgOJ18',
  'gpJymlVsZoIUs+ttLpXfZk10XeNGY9e6ixdBNgKMrHQxK7BZHAolEGJR+UDhwAKslA+UdmHEBmQPqY8d/7IKSN5Suv3lS/4R8kfp',
  '8/76+Pbl23fct2Y36W3MHrPv2fIX7zoY+fqL35GZn777+s//9a2fUYWjEidQzq/LnpzVRDK+/oxMlSNGGqRbvhoYahLWiaBFjgZ+',
  'BFHSSNrIvWQFeZx6jTrv9rmz3aPdL4pJ0ah0/4ZnSANpxf7lI/0J2F98tf8fPwS/cZ5sIdvI05ieGUmvYTpLpCCR/863/3cPualR',
  'CrnU4q5Lv35wkp2MPGpEJg4kXyEAi3W8zGW+Zyn/XzzsCdDiGZrC9oANLcgFEH0P8/tSHbkt+gl7BrSRhdH/oEtw8KCUqUh5KZyA',
  'R2Ar7EfUdyGdAjOgD14n8zEAnA4DgO4NI5weRDwME+ENEo2+DXPgeRzfBSfhSTiAO5QCC8GIveuJN3oftoNIt8PK6LOQDEXwYzgG',
  'xTjrehiK7o4exN4GuA32wF58/+fEQx1gEqIvRS/i/k7BOVdiz9vRidH9oId0qIDJyF0Jx4mXfj/aiadECUq3DX4C2+Gn8Dl5kAxE',
  'O6Pd0beiH6HuWMABjZiWkwHyEb2f+XF0W/SzaASRSIFU/GorbITncP79mE4QIFXkTtJFNpInqSD1IDXArGLNkWHEIQA1mGrhLliD',
  'CAzCKfhP+Dv5grLQWrqLPh3Nj/4XaugEXKW0kg7oxrQa03pc01HCkWwyjkxGK32CPEl+RaVSt1FN1D3UvdQn9CR6Or2M/hVzN9PP',
  'rmP7OFXky+jR6Jnob8CMXu4OWAIrcHUn4S34C3xN8FZLHMRLSkgFmYGph2ylBsl2MkhNJifIW9Qe8nvyR/IFuUSxlJoyUmlUF7WR',
  '2kudpH5Jz6OfpJ+if09/yZSxFLud/Zjz8h9E2iNrI7+MlkQ/in4lW5SIO1MBk2AmtOFqF8Eo9ELrYR+m/bhrp+A0vC6nPxIHDMFX',
  'iAIQPbGRXFKPaRK5hcwh89CnHMF0XJblrxRuBKWgdJSZclCNVDu1kOqhfkP10HY6lR5PT6P3YzpLn6Mv0ZcYlklgjPLtZh2zkNmC',
  'aQezi+ln3mSL2TJ2Ens728OuZdfRs9i32XPcCm491899wf07n8JP5O/i1+HuvI46+9PrzIAhySh9LvwAZpFK0g6bcDe2kzboRe2a',
  'TdagjIsgJdpCr6BrqGzUhuPwQ9TWLbAc1tLTYXv0t/QeeBc1ZQHO1QM7mQpwsptxdx6EbNSib9JG3PVn4EW0i72IE8bXkdtkuxPZ',
  '4+APBlIDKX6fN9mTJLpdiU6H3Wa1SBfFBAyf4tQqpULg8eikKQLpVZ7qVnfI1xpifJ7a2gyp7WlDRts1jNaQG1nV148JuVvlYe7r',
  'RwZx5JxvjQzGRgavjiRadymUZqS7qzzu0C8qPe4wmTalCelHKj3N7tCQTNfL9GMyHYe0KOIL7ipLZ6U7RFrdVaHq7s7eqtZKnG4w',
  'iBAoM9IlxxIElTRxCMa1Le+0YCWNqArZPJVVIaunUu6jvVVts0OTpzRVVdpFsRl5yGpowm9kpM+T5ISH1bM9sx8OB6G9VaLapjeF',
  '6LbmENUqzaVLC5k9lSHzfR9bvmleoarWXdMZorzVbR291QjBw7WxZqvUaluHrQmNbpyWWtXcFCKrRoSQZJxfGRO3w1MlsVrnu0MK',
  'T4Wns3d+K4ILDU39tqCtytNW2RyCyU391qBVbmSkD1pWlIi4+sGMsRljpbpEtKyI1X96KMZ/54RKHnfqAtYTGq4CQKQveepQzpB7',
  'lvwRDwpbJBUdRdA7qwiH4dNMcJnzUJ5xIQp1hvaGWG9dW6in8YoYnZUx4VrnV/YrrDZpDa0VzTi+tVc7Gj+D47Ued++XgFvoGfr8',
  'ek7bCIfzar8EiZQ2+qquYP8VulsGRvqcxdMp7W931UjbY6m6hoFtCRpJ5pAhlDthcpMYcjcjIwxp6RPCoJjcdICQ9c1hEl0Vhkrn',
  'IMYC9MwZ2J0uqdq8Svw+NjLSkZEqIpWZ7q7GiaslXXH3unvrZve6q92dqEyMV66xo6O3OQsRbGxCnOBW/GKw2X6V7GhuHo3zZEnz',
  'MPI8vc04w/yRGebLM+AEwzgoO30CLtM3uWlKU6in0h4KVjbjLqD6npjcFDqBG9fcjKNyrkqK9fJ5lhGZc1HmnFQk8mKzNOIcOEVz',
  'b2+s5RFDJ3p77b2SjcXaYQLfZgRHGGGQJ0BEw6RnstzV4xHtMuaiR0SxmiVMR6FKX9GoMOR/N8IF1yJciNIWyAgXfU8IF98MwqNv',
  'CuGSGyNcijKXSAiP+echXHYdwuXfjXDwWoTHorRBGeGK7wnhcTeDcOVNIVx1Y4SrUeYqCeGafx7CtdchXPfdCI+/FuEJKO14GeGJ',
  '3xPC9TeD8KSbQviWGyM8GWW+RUJ4yj8P4YbrEG78boRvvRbh21DaW2WEb/+eEJ56Mwg33RTCzTdGeBrK3CwhfMdVhIP2EFyLcM+3',
  'AIXvHfLp10He8t2Qz7gW8pko/gwZ8tbvCfK2m4G8/aYgn3VjyGejzLMkyDv+DyGfcw3kV36HOHvBsnxmfOmXoBPk9sz6R+X6dxcy',
  'z33Vcdmv2iD8HaTfI8jIG1hygUgAQE2wf0i14X/8oqFj9VCBd+ttzN1QS+2BtQyAkSoGM7ZXYi39WFGBdAPmMeQMrJT4mLsxl2Cf',
  'CuuikbnwzkEsANSLADTymNl4q8ch7POxzGNb+Arj7FrM2FZNR7kw8I7LBtBMl/7nQ5ZOh3c5BdwJPF7FtJjm4pufqh5DQQiqXho5',
  'AiwZhJlp5FVyFMrw0hfA640eX+xIe5W8ghfC6znHYPR1HHiVHIZ6GAOFeK++Mgi1E26ROfYRziDeocdcN9GRb00NeGlEoWanhcmh',
  'mPbE/oWkDnM55nzMaWljLdBDdsBjmJ/BTMM88jAsw7wW81OYmavUbsyD5OF+RggeIcvARsYHVYzrVoPVZVGqXO+ECTfwtOs9yx+P',
  'EivEwUfE2h8HirFK8gz5CcwGF3kBvOQ+vPinkC0HAwtcrdi1GxZh7sFMyyUhu/sTc13HSTp4GYLv+CCRIYdcf8rJcH2cE6ZIv+uk',
  'P8xg9dNEbAXjXSecT7tedc51Hce8N9a1JxCW3tntXODamBgmW/pdjzvDBDs2xKqlTnz1kGthYJNrdo7cP3FTmNrb7yrG/tuDKldB',
  'kejKd150ZfnDAsF2hnOiKzXnF65kpzzMjZN6gzqXw7nRNRq7Ep1V/tGYj5I9ZCukkq393vGuI0jicg/WBYo2hckPD9am5HjD5L5g',
  'QW3KpkCt3xuY6PIGqv1+pG8/y6/k7+DH8rl8Gt69fbzI23mDoBe0gkZQC0pBEPgwebG/3MUdJXuhHGHZe1DgBDZMXkImc5Tsk5n7',
  'DguMQAkgGMLRCwOScRnCZO+AVqKQOMTJFBcm+w7GWPuCLkaiGLlDS0klFbNKiggUjMcryyNhDlaZusst5foyXXF15T8qWq8r0/7x',
  'YyHO0CZ0HaE9zma8sSARdTZf7fyOF2NP11IsOirk3+kPdi+aP0e+gXmqOjC3hh7uxhtxT7vbfWD+opHrpa+1fVanVLd1hBZ5OipD',
  '8z2V7gPdc27QPUfq7vZUHoA5Vbc2HZgT7Kjs7w52y5fPg+0VS1qu+9baq99aUnGDySqkyZZI32pvuUF3i9TdLn2rRfpWi/St9mC7',
  '/C1pnVXzGivu7kLtxAMAnXxKY6huyrSmkLutuTJMdkinwlKA/wYoRZbpCmVuZHN0cmVhbQplbmRvYmoKMTIgMCBvYmoKICAgNjAx',
  'MQplbmRvYmoKMTMgMCBvYmoKPDwgL0xlbmd0aCAxNCAwIFIKICAgL0ZpbHRlciAvRmxhdGVEZWNvZGUKPj4Kc3RyZWFtCnicXZG5',
  'bsMwDIZ3PQXHdAh8JJUTwDBQpIuHHqjbB3AkKjVQy4LsDH77kmKQAh1sfiJ/EjyyU/vc+mGB7D1OpsMF3OBtxHm6RoNwxsvgVVGC',
  'Hcxye6W/GfugMkru1nnBsfVuUnUN2QcF5yWusHmy0xkfFABkb9FiHPwFNl+nTlzdNYQfHNEvkKumAYuOyr304bUfEbKUvG0txYdl',
  '3VLan+JzDQhlehfSkpkszqE3GHt/QVXneQO1c41Cb//FCi0pZ2e++6jqPZI0z8moWj8mJqPqqkxMhvgofGTeC+9ZfxD9gbjME5Mh',
  'zU40O9YUoimYK+GKWWpqrqmlB809VFKn4jraid+xX4tfs196IMMD3ibhUfkm9x2aa4y0vnS4tDfe2ODxftswBc5K3y8UUJMeCmVu',
  'ZHN0cmVhbQplbmRvYmoKMTQgMCBvYmoKICAgMzAyCmVuZG9iagoxNSAwIG9iago8PCAvVHlwZSAvRm9udERlc2NyaXB0b3IKICAg',
  'L0ZvbnROYW1lIC9XS01ERlQrSGVsdmV0aWNhCiAgIC9Gb250RmFtaWx5IChIZWx2ZXRpY2EpCiAgIC9GbGFncyAzMgogICAvRm9u',
  'dEJCb3ggWyAtOTUwIC00ODAgMTQ0NSAxMTIxIF0KICAgL0l0YWxpY0FuZ2xlIDAKICAgL0FzY2VudCA3NzAKICAgL0Rlc2NlbnQg',
  'LTIyOQogICAvQ2FwSGVpZ2h0IDExMjEKICAgL1N0ZW1WIDgwCiAgIC9TdGVtSCA4MAogICAvRm9udEZpbGUyIDExIDAgUgo+Pgpl',
  'bmRvYmoKNyAwIG9iago8PCAvVHlwZSAvRm9udAogICAvU3VidHlwZSAvVHJ1ZVR5cGUKICAgL0Jhc2VGb250IC9XS01ERlQrSGVs',
  'dmV0aWNhCiAgIC9GaXJzdENoYXIgMzIKICAgL0xhc3RDaGFyIDEyMQogICAvRm9udERlc2NyaXB0b3IgMTUgMCBSCiAgIC9FbmNv',
  'ZGluZyAvV2luQW5zaUVuY29kaW5nCiAgIC9XaWR0aHMgWyAyNzcuODMyMDMxIDAgMCAwIDAgMCAwIDAgMCAwIDAgMCAwIDAgMCAw',
  'IDAgMCAwIDAgMCAwIDAgMCAwIDAgMCAwIDAgMCAwIDAgMCAwIDAgMCAwIDAgMCAwIDAgMCAwIDAgMCAwIDcyMi4xNjc5NjkgMCAw',
  'IDAgMCAwIDAgMCAwIDAgMCAwIDAgMCAwIDAgMCAwIDAgNTU2LjE1MjM0NCAwIDAgNTU2LjE1MjM0NCA1NTYuMTUyMzQ0IDAgNTU2',
  'LjE1MjM0NCA1NTYuMTUyMzQ0IDIyMi4xNjc5NjkgMCAwIDAgMCA1NTYuMTUyMzQ0IDU1Ni4xNTIzNDQgNTU2LjE1MjM0NCAwIDMz',
  'My4wMDc4MTIgNTAwIDI3Ny44MzIwMzEgMCA1MDAgMCAwIDUwMCBdCiAgICAvVG9Vbmljb2RlIDEzIDAgUgo+PgplbmRvYmoKMTAg',
  'MCBvYmoKPDwgL1R5cGUgL09ialN0bQogICAvTGVuZ3RoIDE4IDAgUgogICAvTiA0CiAgIC9GaXJzdCAyMwogICAvRmlsdGVyIC9G',
  'bGF0ZURlY29kZQo+PgpzdHJlYW0KeJxVkVFrgzAUhd/zK87LmGVQk1htV6QPVShjDKTd29hDiMEKw0gSx/rvl2h1jDzdj3NzzuEy',
  'UMIypJRwsJQRtkWy3ZA8R/x+6xXiSjTKEgDxa1tbfICD4ozPERV66BwYORzGjcroepDKIJKiNRpszXbrDaKrc73dx/FIGyP6ayvt',
  'WptmtZq+MUq4VnelcApRueeUZ3THUsoY58kTTR4pXc0mf7Hw4K3DfiWMCjlCshG8qboVR/3j41L/MsaxfeZL6M55ucVm0Z+MHnrk',
  'eRjCPHmMdEYXT43obB+85G3GL3BmUPNUeFWpvlupzqdjgD5z4Gdl9WCkskgWz4tflG6Kbv0V/tUrhBNfurm38xe4l/OiXyi6btcK',
  'ZW5kc3RyZWFtCmVuZG9iagoxOCAwIG9iagogICAyNzgKZW5kb2JqCjE5IDAgb2JqCjw8IC9UeXBlIC9YUmVmCiAgIC9MZW5ndGgg',
  'NzgKICAgL0ZpbHRlciAvRmxhdGVEZWNvZGUKICAgL1NpemUgMjAKICAgL1cgWzEgMiAyXQogICAvUm9vdCAxNyAwIFIKICAgL0lu',
  'Zm8gMTYgMCBSCj4+CnN0cmVhbQp4nGNgYPj/n4mBi4EBRDAxMtxiYGBk4AcRR0BiHECWTCGQYHQHESeBhFwpiHUPSEjuBBEXgYS0',
  'H4hIhZjCCCKYGRUYgGIK4gwMAEi4CgcKZW5kc3RyZWFtCmVuZG9iagpzdGFydHhyZWYKODIxNQolJUVPRgo=',
].join('');
const DOCUMENT_PROBE_PDF = Buffer.from(DOCUMENT_PROBE_PDF_BASE64, 'base64');
invariant(DOCUMENT_PROBE_PDF.length === 8462
  && sha256(DOCUMENT_PROBE_PDF) === '84e8a9bbf8f036fb2802b72117b53cd842037421de7806a28b938951353b45b9',
'provider document probe PDF base is corrupt');
const DOCUMENT_PROBE_PREVIOUS_XREF = 8215;
const DOCUMENT_PROBE_ROOT_OBJECT = 17;
const DOCUMENT_PROBE_NEXT_OBJECT = 20;

function buildDocumentProbePdf(kind, runId) {
  invariant(['safe', 'infected', 'failed', 'storage-outage'].includes(kind),
    'provider document probe kind is invalid');
  invariant(typeof runId === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{7,95}$/.test(runId),
    'provider document probe run ID is invalid');
  const marker = Buffer.from(`\n% Neryth staging ${kind} ${runId}\n`, 'ascii');
  if (kind !== 'infected') {
    return Buffer.concat([DOCUMENT_PROBE_PDF, marker]);
  }
  const objectOffset = DOCUMENT_PROBE_PDF.length + marker.length;
  const objectPrefix = Buffer.from(
    `${DOCUMENT_PROBE_NEXT_OBJECT} 0 obj\n<< /Length ${EICAR_SIGNATURE.length} >>\nstream\n`,
    'ascii',
  );
  const objectSuffix = Buffer.from('\nendstream\nendobj\n', 'ascii');
  const xrefOffset = objectOffset + objectPrefix.length
    + EICAR_SIGNATURE.length + objectSuffix.length;
  const incrementalXref = Buffer.from(
    `xref\n${DOCUMENT_PROBE_NEXT_OBJECT} 1\n`
      + `${String(objectOffset).padStart(10, '0')} 00000 n \n`
      + 'trailer\n'
      + `<< /Size ${DOCUMENT_PROBE_NEXT_OBJECT + 1} /Root ${DOCUMENT_PROBE_ROOT_OBJECT} 0 R `
      + `/Prev ${DOCUMENT_PROBE_PREVIOUS_XREF} >>\n`
      + `startxref\n${xrefOffset}\n%%EOF\n`,
    'ascii',
  );
  return Buffer.concat([
    DOCUMENT_PROBE_PDF,
    marker,
    objectPrefix,
    EICAR_SIGNATURE,
    objectSuffix,
    incrementalXref,
  ]);
}

function documentBody(context, kind) {
  const runMarker = providerRunMarker(context.args.runId);
  const boundary = `neryth-staging-${runMarker}-${kind}`.slice(0, 70);
  const bytes = buildDocumentProbePdf(kind, runMarker);
  const body = multipart([{
    name: 'file', filename: `neryth-staging-${runMarker}-${kind}.pdf`.slice(0, 128),
    contentType: 'application/pdf', bytes,
  }], boundary);
  return Object.freeze({
    body,
    bytes,
    headers: {
      'content-type': `multipart/form-data; boundary=${boundary}`,
      'content-length': String(body.length),
    },
  });
}

async function uploadDocument(plan, context, ops, kind, statuses = [201]) {
  const upload = documentBody(context, kind);
  const response = await ops.request(productUrl(
    context,
    `/api/v1/documents/upload/wo/${encodeURIComponent(plan.fixtureIds.workOrderId)}`,
  ), {
    method: 'POST', headers: productHeaders(context, upload.headers), body: upload.body,
  });
  if (!statuses.includes(201)) {
    assertHttp(response, statuses, `${kind} document outage upload`);
    const failure = responseJson(response, statuses, `${kind} document outage upload`);
    invariant(failure?.error && typeof failure.error.code === 'string',
      `${kind} document outage did not return a canonical API error`);
    return Object.freeze({ response, bytes: upload.bytes, id: null });
  }
  const created = responseJson(response, statuses, `${kind} document upload`);
  const id = created?.data?.id;
  invariant(typeof id === 'string' && id.length > 0 && id.length <= 128,
    `${kind} document upload omitted its ID`);
  return Object.freeze({ response, bytes: upload.bytes, id });
}

async function documentState(ops, context, documentId, requireRagReady = false) {
  invariant(typeof ops.database === 'function', 'provider database readback is unavailable');
  const state = await ops.database('provider-document-status', {
    companyId: context.applicationConfig.fixtures.companyId,
    facilityId: context.applicationConfig.fixtures.facilityId,
    documentId,
    requireRagReady,
  });
  invariant(state && typeof state === 'object', 'provider document readback is invalid');
  invariant(typeof state.storageKey === 'string' && state.storageKey.length > 0
    && state.storageKey.length <= 1024 && !hasControlCharacters(state.storageKey),
  'provider document storage key readback is invalid');
  return state;
}

async function deleteProviderDocuments(ops, context, documentIds) {
  for (const documentId of [...documentIds].reverse()) {
    assertHttp(await ops.request(productUrl(context,
      `/api/v1/documents/${encodeURIComponent(documentId)}`), {
      method: 'DELETE', headers: productHeaders(context),
    }), [200, 202, 204, 404], 'provider document cleanup');
  }
}

async function providerOutage(plan, context, readiness, ops = {}) {
  invariant(plan?.gate === 'provider-outage' && readiness?.ready === true,
    'provider outage gate is not ready');
  for (const name of [
    'request', 'database', 'docker', 'waitFor', 'readArtifact', 'now',
    'registerResource', 'unregisterResource',
  ]) {
    invariant(typeof ops[name] === 'function', `provider ${name} operation is unavailable`);
  }
  const signedBinding = ops.readArtifact(plan.capability.signedUrlReceipt);
  invariant(Buffer.isBuffer(signedBinding?.bytes)
    && HEX64.test(signedBinding.sha256)
    && sha256(signedBinding.bytes) === signedBinding.sha256,
  'signed URL receipt readback changed');
  const signedInventory = parseSignedUrlReceipt(
    signedBinding.bytes, context, plan.capability.signedUrlReceipt, ops.now(),
  );
  const faults = plan.capability.faultRoutes;
  const activeFaults = [];
  const documentIds = [];
  const storageKeys = [];
  let invitedUserId = null;
  let conversationId = null;
  let primaryError = null;
  let result = null;
  let fixtureIntent = null;
  const enableFault = async (route) => {
    const intent = await registerResource(ops, 'remoteObjects', 'provider-fault-route', route);
    activeFaults.push({ route, intent });
    await setFault(context, ops, route, true);
  };
  const disableFault = async () => {
    const current = activeFaults.at(-1);
    invariant(current, 'provider fault cleanup stack is empty');
    await setFault(context, ops, current.route, false);
    await unregisterResource(ops, current.intent);
    activeFaults.pop();
  };
  try {
    fixtureIntent = await registerResource(
      ops, 'productFixtures', 'provider-outage-fixtures', context.args.runId,
    );
    await enableFault(faults.mail);
    const invitationBody = canonicalBytes({
      name: `Neryth Staging ${context.args.runId}`.slice(0, 100),
      email: context.target.externalProviders.mail.testRecipientAddress,
      accessRole: 'VIEWER',
      facilityIds: [context.applicationConfig.fixtures.facilityId],
      partIds: [],
    });
    const invitation = responseJson(await ops.request(productUrl(context, '/api/v1/tenant-access'), {
      method: 'POST',
      headers: productHeaders(context, {
        'content-type': 'application/json', 'content-length': String(invitationBody.length),
      }),
      body: invitationBody,
    }), [201], 'tenant-access invitation submission');
    invitedUserId = invitation?.data?.id;
    invariant(typeof invitedUserId === 'string' && invitedUserId.length > 0,
      'tenant-access invitation omitted its run-owned user ID');
    const mailOutage = await ops.waitFor('SendGrid invitation outage', async () => {
      const state = await ops.database('provider-mail-status', {
        companyId: context.applicationConfig.fixtures.companyId,
        recipientId: invitedUserId,
        email: context.target.externalProviders.mail.testRecipientAddress,
      });
      return state?.outageCount > 0 ? state : null;
    });
    await disableFault();
    const mailRecovered = await ops.waitFor('SendGrid invitation recovery', async () => {
      const state = await ops.database('provider-mail-status', {
        companyId: context.applicationConfig.fixtures.companyId,
        recipientId: invitedUserId,
        email: context.target.externalProviders.mail.testRecipientAddress,
      });
      return state?.recoveryCount > 0 ? state : null;
    });

    await enableFault(faults.storage);
    await uploadDocument(plan, context, ops, 'storage-outage', [500, 502, 503, 504]);
    await disableFault();
    const safe = await uploadDocument(plan, context, ops, 'safe');
    documentIds.push(safe.id);
    const cleanState = await ops.waitFor('clean scanner verdict', async () => {
      const state = await documentState(ops, context, safe.id);
      return state.malwareScanStatus === 'CLEAN' && state.scannedSha256Matches === true ? state : null;
    });
    storageKeys.push(cleanState.storageKey);
    const cleanReadback = assertHttp(await ops.request(productUrl(context,
      `/api/v1/documents/${encodeURIComponent(safe.id)}`), {
      headers: productHeaders(context),
    }), [200], 'clean document content readback');
    invariant(sha256(cleanReadback.bytes) === sha256(safe.bytes),
      'clean document content readback differs from the uploaded bytes');

    const infected = await uploadDocument(plan, context, ops, 'infected');
    documentIds.push(infected.id);
    const infectedState = await ops.waitFor('infected scanner verdict', async () => {
      const state = await documentState(ops, context, infected.id);
      return state.malwareScanStatus === 'INFECTED' && state.ragStatus === 'NOT_INDEXED'
        && state.ragChunkCount === 0 ? state : null;
    });
    storageKeys.push(infectedState.storageKey);

    await enableFault(faults.scanner);
    const failed = await uploadDocument(plan, context, ops, 'failed');
    documentIds.push(failed.id);
    const failedState = await ops.waitFor('failed scanner verdict', async () => {
      const state = await documentState(ops, context, failed.id);
      return state.malwareScanStatus === 'FAILED' && state.ragStatus === 'NOT_INDEXED'
        && state.ragChunkCount === 0 ? state : null;
    });
    storageKeys.push(failedState.storageKey);
    await disableFault();

    await enableFault(faults.ai);
    const chatBody = canonicalBytes({
      message: `Neryth staging outage ${providerRunMarker(context.args.runId)}`,
      chatbotType: 'HELP',
      language: 'en',
    });
    const aiUnavailable = await ops.request(productUrl(context, '/api/v1/ai/chat'), {
      method: 'POST', headers: productHeaders(context, {
        'content-type': 'application/json', 'content-length': String(chatBody.length),
      }), body: chatBody,
    });
    responseJson(aiUnavailable, [500, 502, 503, 504], 'OpenAI outage readback');
    await disableFault();
    const aiRecovered = responseJson(await ops.request(productUrl(context, '/api/v1/ai/chat'), {
      method: 'POST', headers: productHeaders(context, {
        'content-type': 'application/json', 'content-length': String(chatBody.length),
      }), body: chatBody,
    }), [200], 'OpenAI chat recovery');
    invariant(typeof aiRecovered?.data?.answer === 'string' && aiRecovered.data.answer.length > 0,
      'OpenAI chat recovery omitted an answer');
    if (typeof aiRecovered.data.conversationId === 'string') conversationId = aiRecovered.data.conversationId;
    const embedBody = canonicalBytes({ documentId: safe.id });
    responseJson(await ops.request(productUrl(context, '/api/v1/ai/embed-document'), {
      method: 'POST', headers: productHeaders(context, {
        'content-type': 'application/json', 'content-length': String(embedBody.length),
      }), body: embedBody,
    }), [200], 'OpenAI embedding recovery');
    const ragReady = await ops.waitFor('OpenAI embedding terminal readback', async () => {
      const state = await documentState(ops, context, safe.id, true);
      return state.ragStatus === 'READY' && state.ragChunkCount > 0 ? state : null;
    });

    const signedResults = [];
    for (const entry of signedInventory.urls) {
      const denied = await ops.request(entry.url);
      invariant([401, 403, 404, 410].includes(denied.status),
        'preexisting signed URL remained usable after the bounded drain');
      signedResults.push({ sha256: entry.sha256, status: denied.status });
    }

    await deleteProviderDocuments(ops, context, documentIds);
    const cleanup = await ops.waitFor('provider fixture cleanup', async () => {
      const value = await ops.database('provider-cleanup', {
        companyId: context.applicationConfig.fixtures.companyId,
        facilityId: context.applicationConfig.fixtures.facilityId,
        invitedUserId,
        email: context.target.externalProviders.mail.testRecipientAddress,
        documentIds,
        storageKeys,
        conversationId,
      });
      return value?.residualCount === 0 ? value : null;
    });
    const productionCredentialMatchCount = readiness.providerIdentity?.productionCredentialMatchCount;
    invariant(productionCredentialMatchCount === 0,
      'provider credentials match a forbidden production credential digest');
    const mailRouteReadbackSha256 = readiness.providerIdentity?.mailIdentity?.webhookSha256;
    invariant(HEX64.test(mailRouteReadbackSha256),
      'SendGrid staging route identity readback is unavailable');
    await unregisterResource(ops, fixtureIntent);
    fixtureIntent = null;
    result = {
      status: 'PASS',
      observations: {
        mailIdentitySha256: sha256(canonicalBytes(context.target.externalProviders.mail)),
        mailRouteReadbackSha256,
        mailRestoredRouteReadbackSha256: mailRouteReadbackSha256,
        mailOutageCount: mailOutage.outageCount,
        mailRecoveryCount: mailRecovered.recoveryCount,
        mailResidualCount: cleanup.residualCount,
        aiIdentitySha256: sha256(canonicalBytes(context.target.externalProviders.ai)),
        aiChatReadbackSha256: sha256(canonicalBytes({ answer: aiRecovered.data.answer })),
        aiEmbeddingReadbackSha256: sha256(canonicalBytes({
          documentId: safe.id, ragStatus: ragReady.ragStatus, ragChunkCount: ragReady.ragChunkCount,
        })),
        aiOutageCount: 1,
        aiRecoveryCount: 1,
        aiResidualCount: cleanup.residualCount,
        storageIdentitySha256: sha256(canonicalBytes(context.target.externalProviders.storage)),
        storageReadbackSha256: sha256(cleanReadback.bytes),
        storageOutageCount: 1,
        storageRecoveryCount: 1,
        storageResidualCount: cleanup.residualCount,
        preexistingSignedUrlCount: signedInventory.urls.length,
        signedUrlMaxTtlSeconds: signedInventory.ttlSeconds,
        signedUrlDrainDurationSeconds: signedInventory.drainDurationSeconds,
        signedUrlExpiredCount: signedResults.length,
        signedUrlPostExpiryDeniedCount: signedResults.length,
        signedUrlExpiryReadbackSha256: sha256(canonicalBytes(signedResults)),
        scannerIdentitySha256: sha256(canonicalBytes(context.target.externalProviders.scanner)),
        scannerImageDigest: context.target.externalProviders.scanner.imageDigest,
        scannerDefinitionsDigest: context.target.externalProviders.scanner.definitionsDigest,
        scannerCleanCount: cleanState.malwareScanStatus === 'CLEAN' ? 1 : 0,
        scannerInfectedCount: infectedState.malwareScanStatus === 'INFECTED' ? 1 : 0,
        scannerFailedCount: failedState.malwareScanStatus === 'FAILED' ? 1 : 0,
        scannerRagExcludedCount: [infectedState, failedState]
          .filter((state) => state.ragStatus === 'NOT_INDEXED' && state.ragChunkCount === 0).length,
        scannerResidualCount: cleanup.residualCount,
        productionCredentialMatchCount,
      },
      cleanup: { ...ZERO_CLEANUP },
    };
  } catch (error) {
    primaryError = error;
  } finally {
    for (const item of activeFaults.reverse()) {
      try {
        await setFault(context, ops, item.route, false);
        await unregisterResource(ops, item.intent);
      } catch (cleanupError) {
        if (!primaryError) primaryError = cleanupError;
      }
    }
    if (!result && (documentIds.length > 0 || invitedUserId)) {
      try {
        await deleteProviderDocuments(ops, context, documentIds);
        const cleanup = await ops.waitFor('provider failure fixture cleanup', async () => {
          const value = await ops.database('provider-cleanup', {
            companyId: context.applicationConfig.fixtures.companyId,
            facilityId: context.applicationConfig.fixtures.facilityId,
            invitedUserId,
            email: context.target.externalProviders.mail.testRecipientAddress,
            documentIds,
            storageKeys,
            conversationId,
          });
          return value?.residualCount === 0 ? value : null;
        });
        invariant(cleanup?.residualCount === 0, 'provider failure cleanup left residual fixtures');
        if (fixtureIntent) {
          await unregisterResource(ops, fixtureIntent);
          fixtureIntent = null;
        }
      } catch (cleanupError) {
        if (!primaryError) primaryError = cleanupError;
      }
    }
  }
  if (primaryError) throw primaryError;
  return result;
}

module.exports = {
  MAX_SIGNED_URL_TTL_SECONDS,
  SENTRY_ABSENCE_PROOF_MILLISECONDS,
  ZERO_CLEANUP,
  buildDocumentProbePdf,
  buildTemporaryRules,
  canonicalRulesetPolicy,
  cloudflareWaf,
  multipart,
  parseSignedUrlReceipt,
  parseSourceMapArtifact,
  providerRunMarker,
  assertOwnedSentryRelease,
  confirmSentryReleaseAbsent,
  sentryEventJournalIdentity,
  sentryReleaseJournalIdentity,
  providerOutage,
  sentryReleaseVersion,
  releaseUrls,
  rulesetHash,
  sentry,
};
