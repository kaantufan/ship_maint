#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import { Transform } from 'node:stream';
import { clearImmediate, setImmediate } from 'node:timers';
import { pathToFileURL } from 'node:url';

const OBJECT_PATH_PATTERN = /^\/mobile-private\/[0-9a-f]{64}$/;
const UPLOAD_ID_PATTERN = /^[0-9a-f]{64}$/;
const NONCE_PATTERN = /^[0-9a-f]{32,64}$/;
const MAX_PROXY_BODY_BYTES = 1024 * 1024;
const MAX_HEADER_BYTES = 16 * 1024;
const IDLE_TIMEOUT_MS = 15_000;
const PROXY_LEDGER_EVENT = 'mobile_e2e_proxy_request';
const HARNESS_PROVENANCE_EVENT = 'mobile_e2e_harness_provenance';
const PROXY_LEDGER_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
const PROXY_LEDGER_PATHS = new Set(['/api/v1/mobile/field/my-work']);
const MAX_LEDGER_PATHNAME_BYTES = 512;
const MAX_LEDGER_DURATION_MS = 2_147_483_647;
const MAX_LEDGER_RESPONSE_BYTES = 2_147_483_647;
const MAX_LEDGER_PENDING_WRITES = 256;
const MAX_PROVENANCE_BODY_BYTES = 1024;
const MAX_PROVENANCE_PENDING_WRITES = 32;
const PROVENANCE_WRITE_TIMEOUT_MS = 1_000;
const HARNESS_PROVENANCE_PATH = '/__neryth_e2e/provenance';
const HARNESS_PROVENANCE_ACTORS = new Set(['verifier', 'native-maestro']);
const HARNESS_PROVENANCE_PHASES = new Set([
  'protocol-verification',
  'offline',
  'relaunch',
  'reconnect',
  'account',
  'multi-work',
  'multipart-checkpoint',
  'multipart-conflict',
  'approval',
  'device-delivery',
  'accessibility',
]);
const HARNESS_PROVENANCE_STATES = new Set(['start', 'complete', 'failed']);
const HARNESS_PROVENANCE_ACTOR_PHASES = new Map([
  ['verifier', new Set(['protocol-verification'])],
  ['native-maestro', new Set([
    'offline', 'relaunch', 'reconnect', 'account', 'multi-work',
    'multipart-checkpoint', 'multipart-conflict', 'approval', 'device-delivery', 'accessibility',
  ])],
]);
const MONOTONIC_ORIGIN = process.hrtime.bigint();
let ledgerSequence = 0;

export const MOBILE_E2E_PROVENANCE_PATH = HARNESS_PROVENANCE_PATH;
export const MOBILE_E2E_PROVENANCE_ACTORS = Object.freeze([...HARNESS_PROVENANCE_ACTORS]);
export const MOBILE_E2E_PROVENANCE_PHASES = Object.freeze([...HARNESS_PROVENANCE_PHASES]);
export const MOBILE_E2E_PROVENANCE_STATES = Object.freeze([...HARNESS_PROVENANCE_STATES]);

function normalizedLedgerMethod(method) {
  const normalized = typeof method === 'string' ? method.toUpperCase() : '';
  return PROXY_LEDGER_METHODS.has(normalized) ? normalized : 'OTHER';
}

function ledgerPathname(requestUrl) {
  if (typeof requestUrl !== 'string' || requestUrl.length === 0) return '/[invalid-path]';
  // Fragments are not valid in an origin-form request-target. Reject them
  // rather than treating a raw target containing one as the canonical route.
  if (requestUrl.includes('#')) return '/[other]';
  const separator = requestUrl.indexOf('?');
  const rawPath = requestUrl.slice(0, separator < 0 ? requestUrl.length : separator);
  if (Buffer.byteLength(rawPath, 'utf8') > MAX_LEDGER_PATHNAME_BYTES) return '/[path-too-long]';
  // Node's request.url is origin-form. Do not run it through URL normalization:
  // dot segments, encoded separators, backslashes and authority-form URLs must not
  // become a disclosed canonical route while the upstream still receives the raw URL.
  if (!/^[!-~]*$/.test(rawPath) || !rawPath.startsWith('/')
      || rawPath.includes('\\') || rawPath.includes('%')) return '/[other]';
  return PROXY_LEDGER_PATHS.has(rawPath) ? rawPath : '/[other]';
}

function boundedLedgerStatus(statusCode) {
  return Number.isSafeInteger(statusCode) && statusCode >= 100 && statusCode <= 599 ? statusCode : 502;
}

function boundedLedgerDuration(durationMs) {
  return Number.isSafeInteger(durationMs) && durationMs >= 0
    ? Math.min(durationMs, MAX_LEDGER_DURATION_MS)
    : 0;
}

function boundedLedgerResponseBytes(responseBytes) {
  return Number.isSafeInteger(responseBytes) && responseBytes >= 0 && responseBytes <= MAX_LEDGER_RESPONSE_BYTES
    ? responseBytes
    : undefined;
}

const proxyLedgerOutputStates = new WeakMap();
const provenanceLedgerOutputStates = new WeakMap();

function outputIsUnavailable(output) {
  return output.destroyed === true || output.closed === true || output.writableEnded === true
    || output.writableFinished === true || output.writableAborted === true;
}

function detachProxyLedgerOutputState(output, state) {
  if (!state.active) return;
  state.active = false;
  for (const entry of state.pending) {
    entry.released = true;
    if (entry.releaseTimer !== undefined) clearImmediate(entry.releaseTimer);
  }
  state.pending.clear();
  if (typeof output.removeListener === 'function') {
    try { output.removeListener('error', state.onError); } catch { /* failing evidence output is non-fatal */ }
    try { output.removeListener('close', state.onClose); } catch { /* failing evidence output is non-fatal */ }
    if (state.drainListenerAttached) {
      try { output.removeListener('drain', state.onDrain); } catch { /* failing evidence output is non-fatal */ }
      state.drainListenerAttached = false;
    }
  }
  if (proxyLedgerOutputStates.get(output) === state) proxyLedgerOutputStates.delete(output);
}

function createProxyLedgerOutputState(output) {
  if ((typeof output !== 'object' && typeof output !== 'function') || output === null) return undefined;
  const state = {
    active: true,
    output,
    pending: new Set(),
    blocked: false,
    drainListenerAttached: false,
    onError: undefined,
    onClose: undefined,
    onDrain: undefined,
  };
  state.onError = () => detachProxyLedgerOutputState(output, state);
  state.onClose = () => detachProxyLedgerOutputState(output, state);
  state.onDrain = () => {
    state.drainListenerAttached = false;
    state.blocked = false;
    if (state.pending.size === 0) detachProxyLedgerOutputState(output, state);
  };
  proxyLedgerOutputStates.set(output, state);
  if (typeof output.once !== 'function' || typeof output.removeListener !== 'function') return state;
  try {
    output.once('error', state.onError);
    output.once('close', state.onClose);
    return state;
  } catch {
    detachProxyLedgerOutputState(output, state);
    return undefined;
  }
}

function retainProxyLedgerOutputWrite(output) {
  let state = proxyLedgerOutputStates.get(output);
  if (!state?.active) state = createProxyLedgerOutputState(output);
  if (!state) return undefined;
  const entry = { state, released: false, releaseTimer: undefined, releaseTurnsRemaining: 0 };
  state.pending.add(entry);
  return entry;
}

function releaseProxyLedgerOutputWrite(entry) {
  if (!entry || entry.released) return;
  entry.released = true;
  if (entry.releaseTimer !== undefined) {
    clearImmediate(entry.releaseTimer);
    entry.releaseTimer = undefined;
  }
  const { state } = entry;
  if (!state.active) return;
  if (entry.failed) {
    detachProxyLedgerOutputState(state.output, state);
    return;
  }
  state.pending.delete(entry);
  if (state.pending.size === 0 && !state.blocked) {
    detachProxyLedgerOutputState(state.output, state);
  }
}

function scheduleProxyLedgerOutputWriteRelease(entry, graceTurns = 0) {
  if (!entry || entry.released) return;
  entry.releaseTurnsRemaining = Math.max(entry.releaseTurnsRemaining, graceTurns);
  if (entry.releaseTimer !== undefined) return;
  const release = () => {
    entry.releaseTimer = undefined;
    if (entry.released) return;
    if (entry.releaseTurnsRemaining > 0) {
      entry.releaseTurnsRemaining -= 1;
      entry.releaseTimer = setImmediate(release);
      return;
    }
    releaseProxyLedgerOutputWrite(entry);
  };
  entry.releaseTimer = setImmediate(release);
}

function markProxyLedgerOutputBlocked(state) {
  state.blocked = true;
  if (state.drainListenerAttached || typeof state.output.once !== 'function') return;
  try {
    state.output.once('drain', state.onDrain);
    state.drainListenerAttached = true;
  } catch {
    // If drain observation is unavailable, remain blocked. Dropping later
    // ledger entries is safer than allowing an opaque Writable to grow.
  }
}

function writeGatewayLine(output, value) {
  let entry;
  try {
    if (typeof output?.write !== 'function') return false;
    if (outputIsUnavailable(output)) {
      const state = proxyLedgerOutputStates.get(output);
      if (state?.active) detachProxyLedgerOutputState(output, state);
      return false;
    }
    const currentState = proxyLedgerOutputStates.get(output);
    if (currentState?.active && (currentState.blocked || currentState.pending.size >= MAX_LEDGER_PENDING_WRITES)) return false;
    entry = retainProxyLedgerOutputWrite(output);
    if (!entry) return false;
    // Do not await or queue stdout: evidence logging must never add backpressure to the proxy.
    const accepted = output.write(`${JSON.stringify(value)}\n`, (error) => {
      // Keep the listener through one turn so an error emitted immediately before or after
      // the write callback remains handled. A callback-only failure still gets bounded cleanup.
      entry.failed = Boolean(error);
      scheduleProxyLedgerOutputWriteRelease(entry, error ? 1 : 0);
    });
    if (accepted === false && entry.state.active) markProxyLedgerOutputBlocked(entry.state);
    return true;
  } catch {
    // A closed or failing evidence pipe must not change request handling semantics.
    // The callback may never arrive after a synchronous write failure; defer cleanup one turn
    // so an error emitted by the write itself is still observed by the temporary listener.
    if (entry) entry.failed = true;
    scheduleProxyLedgerOutputWriteRelease(entry, 1);
    return false;
  }
}

function provenanceUnavailableError() {
  return Object.assign(new Error('Harness provenance logger is unavailable'), { statusCode: 503 });
}

function removeOutputListener(output, eventName, listener) {
  try {
    if (typeof output.removeListener === 'function') {
      output.removeListener(eventName, listener);
    } else if (typeof output.off === 'function') {
      output.off(eventName, listener);
    }
  } catch {
    // Evidence cleanup is best effort; never expose stream errors to callers.
  }
}

function addOutputListener(output, eventName, listener) {
  if (typeof output.on === 'function') {
    output.on(eventName, listener);
    return true;
  }
  if (typeof output.once === 'function') {
    output.once(eventName, listener);
    return true;
  }
  return false;
}

function strictOutputCanManageListeners(output) {
  return (typeof output.on === 'function' || typeof output.once === 'function')
    && (typeof output.removeListener === 'function' || typeof output.off === 'function');
}

function detachProvenanceLedgerOutputState(state) {
  if (!state?.active) return;
  state.active = false;
  if (state.cleanupTimer !== undefined) {
    clearImmediate(state.cleanupTimer);
    state.cleanupTimer = undefined;
  }
  const { output } = state;
  if (state.errorListenerAttached) removeOutputListener(output, 'error', state.onError);
  if (state.closeListenerAttached) removeOutputListener(output, 'close', state.onClose);
  if (state.drainListenerAttached) removeOutputListener(output, 'drain', state.onDrain);
  state.errorListenerAttached = false;
  state.closeListenerAttached = false;
  state.drainListenerAttached = false;
  if (provenanceLedgerOutputStates.get(output) === state) provenanceLedgerOutputStates.delete(output);
}

function scheduleProvenanceLedgerOutputStateCleanup(state, graceTurns = 2) {
  if (!state?.active || state.pending.size > 0 || state.cleanupTimer !== undefined) return;
  let turnsRemaining = Math.max(1, graceTurns);
  const cleanup = () => {
    state.cleanupTimer = undefined;
    if (!state.active || state.pending.size > 0) return;
    if (turnsRemaining > 0) {
      turnsRemaining -= 1;
      state.cleanupTimer = setImmediate(cleanup);
      return;
    }
    detachProvenanceLedgerOutputState(state);
  };
  state.cleanupTimer = setImmediate(cleanup);
}

function createProvenanceLedgerOutputState(output) {
  if ((typeof output !== 'object' && typeof output !== 'function') || output === null) return undefined;
  const state = {
    active: true,
    output,
    pending: new Set(),
    faulted: false,
    cleanupTimer: undefined,
    errorListenerAttached: false,
    closeListenerAttached: false,
    drainListenerAttached: false,
    onError: undefined,
    onClose: undefined,
    onDrain: undefined,
  };
  state.onError = () => failProvenanceLedgerOutputState(state);
  state.onClose = () => failProvenanceLedgerOutputState(state);
  state.onDrain = () => {
    state.drainListenerAttached = false;
    removeOutputListener(output, 'drain', state.onDrain);
    for (const operation of state.pending) {
      operation.drained = true;
      maybeCompleteProvenanceWrite(operation);
    }
  };
  provenanceLedgerOutputStates.set(output, state);
  try {
    // A normal Writable supports removeListener. If a custom output does not
    // expose listeners, callback-only success remains supported, while stream
    // failures are observed whenever the event API is available.
    if (strictOutputCanManageListeners(output)) {
      state.errorListenerAttached = addOutputListener(output, 'error', state.onError);
      state.closeListenerAttached = addOutputListener(output, 'close', state.onClose);
    }
  } catch {
    detachProvenanceLedgerOutputState(state);
    return undefined;
  }
  return state;
}

function settleProvenanceWriteFailure(operation) {
  if (!operation || operation.settled) return;
  operation.settled = true;
  if (operation.timer !== undefined) {
    clearTimeout(operation.timer);
    operation.timer = undefined;
  }
  if (operation.settlementTimer !== undefined) {
    clearImmediate(operation.settlementTimer);
    operation.settlementTimer = undefined;
  }
  const { state } = operation;
  state.pending.delete(operation);
  operation.reject(provenanceUnavailableError());
  scheduleProvenanceLedgerOutputStateCleanup(state, 2);
}

function settleProvenanceWriteSuccess(operation) {
  if (!operation || operation.settled) return;
  try {
    if (outputIsUnavailable(operation.state.output)) {
      failProvenanceLedgerOutputState(operation.state);
      return;
    }
  } catch {
    failProvenanceLedgerOutputState(operation.state);
    return;
  }
  operation.settled = true;
  if (operation.timer !== undefined) {
    clearTimeout(operation.timer);
    operation.timer = undefined;
  }
  if (operation.settlementTimer !== undefined) {
    clearImmediate(operation.settlementTimer);
    operation.settlementTimer = undefined;
  }
  const { state } = operation;
  state.pending.delete(operation);
  operation.resolve();
  scheduleProvenanceLedgerOutputStateCleanup(state, 2);
}

function failProvenanceLedgerOutputState(state) {
  if (!state?.active) return;
  state.faulted = true;
  for (const operation of [...state.pending]) settleProvenanceWriteFailure(operation);
  scheduleProvenanceLedgerOutputStateCleanup(state, 2);
}

function maybeCompleteProvenanceWrite(operation) {
  if (!operation || operation.settled || operation.settlementTimer !== undefined
      || !operation.writeReturned || !operation.callbackDone || (operation.needsDrain && !operation.drained)) return;
  try {
    if (outputIsUnavailable(operation.state.output)) {
      failProvenanceLedgerOutputState(operation.state);
      return;
    }
  } catch {
    failProvenanceLedgerOutputState(operation.state);
    return;
  }
  // Keep error/close listeners alive for two turns after the callback. This
  // handles streams that report a callback failure and emit EPIPE/close just
  // after it, before the endpoint is allowed to answer 204.
  let turnsRemaining = 2;
  const settle = () => {
    operation.settlementTimer = undefined;
    if (operation.settled) return;
    if (turnsRemaining > 0) {
      turnsRemaining -= 1;
      operation.settlementTimer = setImmediate(settle);
      return;
    }
    settleProvenanceWriteSuccess(operation);
  };
  operation.settlementTimer = setImmediate(settle);
}

function writeProvenanceGatewayLine(output, value) {
  return new Promise((resolve, reject) => {
    let state;
    let operation;
    try {
      if (typeof output?.write !== 'function') throw provenanceUnavailableError();
      if (outputIsUnavailable(output)) throw provenanceUnavailableError();
      state = provenanceLedgerOutputStates.get(output);
      if (!state?.active) state = createProvenanceLedgerOutputState(output);
      if (!state || state.faulted || state.pending.size >= MAX_PROVENANCE_PENDING_WRITES) {
        throw provenanceUnavailableError();
      }
      operation = {
        state,
        callbackDone: false,
        writeReturned: false,
        needsDrain: false,
        drained: false,
        settled: false,
        timer: undefined,
        settlementTimer: undefined,
        resolve,
        reject,
      };
      state.pending.add(operation);
      operation.timer = setTimeout(() => failProvenanceLedgerOutputState(state), PROVENANCE_WRITE_TIMEOUT_MS);
      if (!state.drainListenerAttached && strictOutputCanManageListeners(output)) {
        state.drainListenerAttached = addOutputListener(output, 'drain', state.onDrain);
        if (!state.drainListenerAttached) {
          failProvenanceLedgerOutputState(state);
          return;
        }
      }
      const accepted = output.write(`${JSON.stringify(value)}\n`, (error) => {
        if (operation.settled || operation.callbackDone) return;
        operation.callbackDone = true;
        if (error) {
          failProvenanceLedgerOutputState(state);
          return;
        }
        try {
          if (outputIsUnavailable(output)) {
            failProvenanceLedgerOutputState(state);
            return;
          }
        } catch {
          failProvenanceLedgerOutputState(state);
          return;
        }
        maybeCompleteProvenanceWrite(operation);
      });
      operation.needsDrain = accepted === false;
      operation.writeReturned = true;
      if (operation.needsDrain && !operation.drained && !state.drainListenerAttached) {
        if (!strictOutputCanManageListeners(output)) {
          failProvenanceLedgerOutputState(state);
          return;
        }
        state.drainListenerAttached = addOutputListener(output, 'drain', state.onDrain);
        if (!state.drainListenerAttached) {
          failProvenanceLedgerOutputState(state);
          return;
        }
      }
      if (operation.needsDrain && operation.drained === false && state.drainListenerAttached === false) {
        failProvenanceLedgerOutputState(state);
        return;
      }
      maybeCompleteProvenanceWrite(operation);
    } catch {
      if (state && operation && !operation.settled) failProvenanceLedgerOutputState(state);
      else reject(provenanceUnavailableError());
    }
  });
}

function nextLedgerSequence() {
  if (ledgerSequence < Number.MAX_SAFE_INTEGER) ledgerSequence += 1;
  return ledgerSequence;
}

function ledgerTimestamps() {
  let monotonicMs = 0;
  try {
    const elapsed = process.hrtime.bigint() - MONOTONIC_ORIGIN;
    monotonicMs = Number(elapsed / 1_000_000n);
    if (!Number.isSafeInteger(monotonicMs) || monotonicMs < 0) monotonicMs = 0;
  } catch {
    // A monotonic clock failure must not affect proxy handling or evidence output.
  }
  let wallTime = '1970-01-01T00:00:00.000Z';
  try {
    const candidate = new Date().toISOString();
    if (/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.\d{3}Z$/.test(candidate)) {
      wallTime = candidate;
    }
  } catch {
    // Keep the event shape bounded even if a hostile test replaces Date globally.
  }
  return { monotonicMs, wallTime };
}

function addLedgerTimestamps(event) {
  return { ...event, ...ledgerTimestamps() };
}

function exactObjectKeys(value, expected) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === expected.length
    && expected.every((key) => Object.prototype.hasOwnProperty.call(value, key));
}

export function validateHarnessProvenanceMarker(value) {
  const expectedKeys = ['actor', 'phase', 'state'];
  if (!exactObjectKeys(value, expectedKeys)
      || typeof value.actor !== 'string' || typeof value.phase !== 'string' || typeof value.state !== 'string'
      || !HARNESS_PROVENANCE_ACTORS.has(value.actor)
      || !HARNESS_PROVENANCE_PHASES.has(value.phase)
      || !HARNESS_PROVENANCE_STATES.has(value.state)
      || !HARNESS_PROVENANCE_ACTOR_PHASES.get(value.actor)?.has(value.phase)) {
    throw Object.assign(new Error('Harness provenance marker is invalid'), { statusCode: 400 });
  }
  return { actor: value.actor, phase: value.phase, state: value.state };
}

export function isHarnessProvenancePath(requestUrl) {
  if (typeof requestUrl !== 'string' || requestUrl.length === 0 || requestUrl.includes('#')) return false;
  const separator = requestUrl.indexOf('?');
  const rawPath = requestUrl.slice(0, separator < 0 ? requestUrl.length : separator);
  return rawPath === HARNESS_PROVENANCE_PATH;
}

function boundedProvenanceContentLength(value) {
  if (value === undefined) return true;
  return typeof value === 'string' && /^(0|[1-9][0-9]*)$/.test(value)
    && Number.isSafeInteger(Number(value)) && Number(value) <= MAX_PROVENANCE_BODY_BYTES;
}

function provenanceResponse(response, statusCode, code, message) {
  if (response.writableEnded || response.destroyed) return;
  response.writeHead(statusCode, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  response.end(JSON.stringify({ error: { code, message } }));
}

export function createProxyRequestLedger(output = process.stdout) {
  return ({ method, requestUrl, statusCode, durationMs, responseBytes }) => {
    const event = addLedgerTimestamps({
      event: PROXY_LEDGER_EVENT,
      sequence: nextLedgerSequence(),
      method: normalizedLedgerMethod(method),
      pathname: ledgerPathname(requestUrl),
      status: boundedLedgerStatus(statusCode),
      durationMs: boundedLedgerDuration(durationMs),
    });
    const boundedResponseBytes = boundedLedgerResponseBytes(responseBytes);
    if (boundedResponseBytes !== undefined) event.responseBytes = boundedResponseBytes;
    writeGatewayLine(output, event);
    return event;
  };
}

export function createHarnessProvenanceLedger(output = process.stdout) {
  return (marker) => {
    const normalized = validateHarnessProvenanceMarker(marker);
    const event = addLedgerTimestamps({
      event: HARNESS_PROVENANCE_EVENT,
      sequence: nextLedgerSequence(),
      ...normalized,
    });
    return writeProvenanceGatewayLine(output, event).then(() => event);
  };
}

function safeEqual(left, right) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function allocationManifestHash(byteSize, partSize, partCount) {
  return crypto.createHash('sha256').update([
    'mobile-multipart-manifest-v2', String(byteSize), String(partSize), String(partCount),
  ].join('\u0000')).digest('hex');
}

export function uploadCapability({ secret, runNonce, pathname, uploadId, partNumber, expiresAtSeconds }) {
  return crypto.createHmac('sha256', secret).update([
    'PUT', runNonce, pathname, uploadId, String(partNumber), String(expiresAtSeconds),
  ].join('\u0000')).digest('base64url');
}

function assertPrivatePath(filePath, expectedMode, kind) {
  if (!path.isAbsolute(filePath)) throw new Error(`${kind} must be absolute`);
  const stat = fs.lstatSync(filePath);
  if (stat.isSymbolicLink() || (stat.mode & 0o777) !== expectedMode
      || (kind.endsWith('directory') ? !stat.isDirectory() : !stat.isFile())) {
    throw new Error(`${kind} ownership or mode is invalid`);
  }
  if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) {
    throw new Error(`${kind} must be owned by the current user`);
  }
  return fs.realpathSync(filePath);
}

function safeChild(root, candidate) {
  const resolved = path.resolve(candidate);
  const relative = path.relative(root, resolved);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error('Upload path escaped run storage');
  }
  return resolved;
}

function allocationFor(root, uploadId) {
  if (!UPLOAD_ID_PATTERN.test(uploadId)) throw new Error('Upload ID is invalid');
  const filePath = safeChild(root, path.join(root, 'uploads', uploadId, 'allocation.json'));
  const stat = fs.lstatSync(filePath);
  if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o777) !== 0o600) {
    throw new Error('Upload allocation is unsafe');
  }
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

export function validateUploadRequest({ method, requestUrl, headers, config, nowSeconds = Math.floor(Date.now() / 1000) }) {
  if (method !== 'PUT') throw Object.assign(new Error('Method not allowed'), { statusCode: 405 });
  const url = new URL(requestUrl, config.uploadOrigin);
  if (!OBJECT_PATH_PATTERN.test(url.pathname)) throw Object.assign(new Error('Object path is invalid'), { statusCode: 404 });
  const uploadId = url.searchParams.get('upload') || '';
  const partRaw = url.searchParams.get('part') || '';
  const expiresRaw = url.searchParams.get('expires') || '';
  const capability = url.searchParams.get('cap') || '';
  if (url.searchParams.size !== 4 || !UPLOAD_ID_PATTERN.test(uploadId)
      || !/^[1-9][0-9]{0,4}$/.test(partRaw) || !/^[1-9][0-9]{0,11}$/.test(expiresRaw)
      || !/^[A-Za-z0-9_-]{43}$/.test(capability)) {
    throw Object.assign(new Error('Upload capability is malformed'), { statusCode: 403 });
  }
  const partNumber = Number(partRaw);
  const expiresAtSeconds = Number(expiresRaw);
  if (!Number.isSafeInteger(partNumber) || partNumber > 10_000 || expiresAtSeconds < nowSeconds || expiresAtSeconds > nowSeconds + 24 * 60 * 60) {
    throw Object.assign(new Error('Upload capability expired'), { statusCode: 403 });
  }
  const expected = uploadCapability({
    secret: config.secret,
    runNonce: config.runNonce,
    pathname: url.pathname,
    uploadId,
    partNumber,
    expiresAtSeconds,
  });
  if (!safeEqual(expected, capability)) throw Object.assign(new Error('Upload capability is invalid'), { statusCode: 403 });
  const allocation = allocationFor(config.storageRoot, uploadId);
  const expectedParts = Math.ceil(allocation.byteSize / allocation.partSize);
  const contentType = String(headers['content-type'] || '').toLowerCase();
  if (allocation.schemaVersion !== 2 || allocation.runNonce !== config.runNonce
      || allocation.uploadId !== uploadId || `/${allocation.objectKey}` !== url.pathname
      || allocation.expiresAt !== new Date(expiresAtSeconds * 1000).toISOString()
      || allocation.partCount !== expectedParts
      || allocation.manifestHash !== allocationManifestHash(allocation.byteSize, allocation.partSize, expectedParts)
      || partNumber > expectedParts || contentType !== allocation.mimeType) {
    throw Object.assign(new Error('Upload allocation does not match capability'), { statusCode: 403 });
  }
  const remaining = allocation.byteSize - ((partNumber - 1) * allocation.partSize);
  const byteLength = Math.min(allocation.partSize, remaining);
  const byteStart = (partNumber - 1) * allocation.partSize;
  const byteEndExclusive = byteStart + byteLength;
  const expectedContentRange = `bytes ${byteStart}-${byteEndExclusive - 1}/${allocation.byteSize}`;
  if (String(headers['content-length'] || '') !== String(byteLength)
      || String(headers['content-range'] || '') !== expectedContentRange) {
    throw Object.assign(new Error('Upload byte range does not match allocation'), { statusCode: 409 });
  }
  return { uploadId, partNumber, byteStart, byteEndExclusive, byteLength };
}

async function receiveUpload(request, response, config) {
  request.setTimeout(IDLE_TIMEOUT_MS, () => request.destroy(new Error('Disposable upload timed out')));
  let validated;
  try {
    validated = validateUploadRequest({ method: request.method, requestUrl: request.url, headers: request.headers, config });
  } catch (error) {
    request.resume();
    response.writeHead(error.statusCode || 400, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    response.end(JSON.stringify({ error: { code: 'MOBILE_E2E_UPLOAD_REJECTED', message: 'Disposable upload was rejected' } }));
    return;
  }
  const uploadDirectory = safeChild(config.storageRoot, path.join(config.storageRoot, 'uploads', validated.uploadId));
  const directoryStat = fs.lstatSync(uploadDirectory);
  if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()) throw new Error('Upload directory is unsafe');
  const finalPath = safeChild(config.storageRoot, path.join(uploadDirectory, `part-${validated.partNumber}.bin`));
  const temporaryPath = safeChild(config.storageRoot, path.join(uploadDirectory, `.part-${validated.partNumber}.${crypto.randomBytes(12).toString('hex')}.tmp`));
  const descriptor = fs.openSync(temporaryPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  const hash = crypto.createHash('sha256');
  let bytes = 0;
  let failed = false;
  try {
    for await (const chunk of request) {
      const buffer = Buffer.from(chunk);
      bytes += buffer.byteLength;
      if (bytes > validated.byteLength) {
        failed = true;
        break;
      }
      hash.update(buffer);
      fs.writeSync(descriptor, buffer);
    }
    if (failed || bytes !== validated.byteLength) {
      request.destroy();
      response.writeHead(409, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      response.end(JSON.stringify({ error: { code: 'MOBILE_E2E_UPLOAD_SIZE_MISMATCH', message: 'Disposable upload size did not match allocation' } }));
      return;
    }
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
    if (failed || bytes !== validated.byteLength) {
      try { fs.unlinkSync(temporaryPath); } catch { /* run cleanup owns any residual */ }
    }
  }
  const etag = `"${hash.digest('hex')}"`;
  try {
    const existing = fs.lstatSync(finalPath);
    if (!existing.isFile() || existing.isSymbolicLink()) throw new Error('Existing upload part is unsafe');
    const observed = `"${crypto.createHash('sha256').update(fs.readFileSync(finalPath)).digest('hex')}"`;
    fs.unlinkSync(temporaryPath);
    if (!safeEqual(observed, etag)) {
      response.writeHead(409, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      response.end(JSON.stringify({ error: { code: 'MOBILE_E2E_UPLOAD_REPLAY_MISMATCH', message: 'Disposable upload replay did not match' } }));
      return;
    }
  } catch (error) {
    if (error.code === 'ENOENT') fs.renameSync(temporaryPath, finalPath);
    else throw error;
  }
  response.writeHead(200, { etag, 'cache-control': 'no-store', 'content-length': '0' });
  response.end();
}

export function normalizedForwardHeaders(headers, backendPort, publicHostname) {
  const forwarded = {};
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    if (value === undefined || lower === 'host' || lower === 'forwarded' || lower.startsWith('x-forwarded-')
        || lower.startsWith('proxy-')) continue;
    forwarded[lower] = value;
  }
  return {
    ...forwarded,
    host: `127.0.0.1:${backendPort}`,
    'x-forwarded-proto': 'https',
    'x-forwarded-host': publicHostname,
    'x-forwarded-for': '127.0.0.1',
  };
}

export function isAllowedUpgradePath(requestUrl) {
  try {
    const pathname = new URL(requestUrl, 'https://mobile-e2e.invalid').pathname;
    return pathname === '/ws' || pathname === '/ws/';
  } catch {
    return false;
  }
}

export function proxyBodyLengthAllowed(value) {
  if (value === undefined) return true;
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]*)$/.test(value)) return false;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed <= MAX_PROXY_BODY_BYTES;
}

async function receiveHarnessProvenance(request, response, recordHarnessProvenance, config) {
  request.setTimeout(IDLE_TIMEOUT_MS, () => request.destroy(new Error('Disposable provenance timed out')));
  if (request.url !== HARNESS_PROVENANCE_PATH) {
    request.resume();
    provenanceResponse(response, 400, 'MOBILE_E2E_PROVENANCE_PATH_INVALID', 'Disposable provenance path is invalid');
    return;
  }
  const controlSecret = request.headers['x-neryth-e2e-control-secret'];
  if (typeof controlSecret !== 'string' || typeof config?.secret !== 'string'
      || !safeEqual(controlSecret, config.secret)) {
    request.resume();
    provenanceResponse(response, 403, 'MOBILE_E2E_PROVENANCE_UNAUTHORIZED', 'Disposable provenance authorization is invalid');
    return;
  }
  if (request.method !== 'POST') {
    request.resume();
    provenanceResponse(response, 405, 'MOBILE_E2E_PROVENANCE_METHOD_NOT_ALLOWED', 'Disposable provenance method is not allowed');
    return;
  }
  const contentType = request.headers['content-type'];
  if (typeof contentType !== 'string' || contentType.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
    request.resume();
    provenanceResponse(response, 415, 'MOBILE_E2E_PROVENANCE_CONTENT_TYPE_INVALID', 'Disposable provenance content type is invalid');
    return;
  }
  if (!boundedProvenanceContentLength(request.headers['content-length'])) {
    request.resume();
    provenanceResponse(response, 413, 'MOBILE_E2E_PROVENANCE_BODY_TOO_LARGE', 'Disposable provenance body exceeded the gateway limit');
    return;
  }

  const chunks = [];
  let received = 0;
  let oversized = false;
  try {
    for await (const chunk of request) {
      const buffer = Buffer.from(chunk);
      received += buffer.byteLength;
      if (received <= MAX_PROVENANCE_BODY_BYTES) chunks.push(buffer);
      else oversized = true;
    }
  } catch {
    provenanceResponse(response, 400, 'MOBILE_E2E_PROVENANCE_BODY_INVALID', 'Disposable provenance body is invalid');
    return;
  }
  if (oversized) {
    provenanceResponse(response, 413, 'MOBILE_E2E_PROVENANCE_BODY_TOO_LARGE', 'Disposable provenance body exceeded the gateway limit');
    return;
  }

  let marker;
  try {
    marker = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    provenanceResponse(response, 400, 'MOBILE_E2E_PROVENANCE_BODY_INVALID', 'Disposable provenance body is invalid');
    return;
  }
  try {
    await recordHarnessProvenance(marker);
  } catch (error) {
    if (error?.statusCode === 400) {
      provenanceResponse(response, 400, 'MOBILE_E2E_PROVENANCE_MARKER_INVALID', 'Disposable provenance marker is invalid');
    } else {
      provenanceResponse(response, 503, 'MOBILE_E2E_PROVENANCE_UNAVAILABLE', 'Disposable provenance is unavailable');
    }
    return;
  }
  if (!response.writableEnded && !response.destroyed) {
    response.writeHead(204, { 'cache-control': 'no-store', 'content-length': '0' });
    response.end();
  }
}

function proxyHttp(request, response, config, recordProxyRequest) {
  const startedAt = process.hrtime.bigint();
  let upstream;
  let upstreamResponse;
  let ledgerStatus;
  let upstreamStatus;
  let responseBytes = 0;
  let responseBytesAvailable = false;
  let responseBytesOverflowed = false;
  let ledgerRecorded = false;
  const elapsedMilliseconds = () => {
    try {
      const elapsed = process.hrtime.bigint() - startedAt;
      return Number(elapsed / 1_000_000n);
    } catch {
      return 0;
    }
  };
  const recordFailure = (statusCode) => {
    if (ledgerStatus === undefined) ledgerStatus = statusCode;
  };
  const abortUpstream = () => {
    try { upstreamResponse?.destroy(); } catch { /* upstream teardown is best effort */ }
    try { upstream?.destroy(); } catch { /* upstream teardown is best effort */ }
  };
  const recordCompletion = () => {
    if (ledgerRecorded) return;
    ledgerRecorded = true;
    try {
      recordProxyRequest({
        method: request.method,
        requestUrl: request.url,
        statusCode: ledgerStatus ?? upstreamStatus ?? (response.headersSent ? response.statusCode : undefined),
        durationMs: elapsedMilliseconds(),
        responseBytes: responseBytesAvailable && !responseBytesOverflowed ? responseBytes : undefined,
      });
    } catch {
      // Evidence logging must remain fail-safe even if a test or pipe supplies a bad logger.
    }
  };
  response.once('finish', recordCompletion);
  response.once('close', () => {
    if (!response.writableFinished) {
      recordFailure(499);
      abortUpstream();
      recordCompletion();
    }
  });
  response.once('error', () => {
    recordFailure(502);
    abortUpstream();
    recordCompletion();
  });

  const headers = normalizedForwardHeaders(request.headers, config.backendPort, config.hostname);
  if (!proxyBodyLengthAllowed(request.headers['content-length'])) {
    recordFailure(413);
    request.resume();
    response.writeHead(413, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    response.end(JSON.stringify({ error: { code: 'MOBILE_E2E_BODY_TOO_LARGE', message: 'Disposable request body exceeded the gateway limit' } }));
    return;
  }
  upstream = http.request({ hostname: '127.0.0.1', port: config.backendPort, method: request.method, path: request.url, headers }, (nextUpstreamResponse) => {
    upstreamResponse = nextUpstreamResponse;
    upstreamStatus = boundedLedgerStatus(upstreamResponse.statusCode);
    responseBytesAvailable = true;
    if (response.destroyed || response.writableEnded) {
      abortUpstream();
      return;
    }
    response.writeHead(upstreamResponse.statusCode || 502, upstreamResponse.headers);
    const responseByteCounter = new Transform({
      transform(chunk, _encoding, callback) {
        if (!responseBytesOverflowed) {
          const chunkBytes = chunk?.byteLength;
          if (!Number.isSafeInteger(chunkBytes) || chunkBytes < 0
              || chunkBytes > MAX_LEDGER_RESPONSE_BYTES - responseBytes) {
            responseBytesOverflowed = true;
          } else {
            responseBytes += chunkBytes;
          }
        }
        callback(null, chunk);
      },
    });
    responseByteCounter.once('error', () => {
      recordFailure(502);
      abortUpstream();
      if (!response.writableEnded) response.destroy();
    });
    upstreamResponse.once('aborted', () => {
      recordFailure(502);
      abortUpstream();
      if (!response.writableEnded) response.destroy();
    });
    upstreamResponse.once('error', () => {
      recordFailure(502);
      abortUpstream();
      if (!response.writableEnded) response.destroy();
    });
    upstreamResponse.pipe(responseByteCounter).pipe(response);
  });
  upstream.on('error', () => {
    if (response.destroyed || response.writableEnded) return;
    recordFailure(502);
    if (!response.headersSent) response.writeHead(502, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    response.end(JSON.stringify({ error: { code: 'MOBILE_E2E_UPSTREAM_UNAVAILABLE', message: 'Disposable backend is unavailable' } }));
  });
  request.once('aborted', () => {
    recordFailure(499);
    abortUpstream();
    if (!response.writableEnded && !response.destroyed) response.destroy();
    recordCompletion();
  });
  upstream.setTimeout(IDLE_TIMEOUT_MS, () => upstream.destroy(new Error('Disposable upstream timed out')));
  let received = 0;
  const limiter = new Transform({
    transform(chunk, _encoding, callback) {
      received += chunk.length;
      callback(received > MAX_PROXY_BODY_BYTES ? new Error('BODY_LIMIT') : null, chunk);
    },
  });
  limiter.on('error', () => {
    recordFailure(413);
    upstream.destroy();
    // The limiter has detached from the request; keep consuming bytes without
    // buffering so the client can receive the bounded response and the socket
    // cannot remain open until the request timeout.
    request.resume();
    if (response.writableEnded) return;
    if (!response.headersSent) response.writeHead(413, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    response.end(JSON.stringify({ error: { code: 'MOBILE_E2E_BODY_TOO_LARGE', message: 'Disposable request body exceeded the gateway limit' } }));
  });
  request.pipe(limiter).pipe(upstream);
}

function proxyUpgrade(request, socket, head, config) {
  // Node hands upgraded sockets to us without HTTP's error handling. Even a
  // rejected upgrade can reset while its response is closing; contain that reset.
  socket.on('error', () => socket.destroy());
  if (!isAllowedUpgradePath(request.url || '') || head.length > MAX_HEADER_BYTES) {
    socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    return;
  }
  const upstream = net.connect(config.backendPort, '127.0.0.1');
  upstream.on('connect', () => {
    const normalized = normalizedForwardHeaders(request.headers, config.backendPort, config.hostname);
    const headers = Object.entries(normalized)
      .filter(([, value]) => value !== undefined)
      .map(([name, value]) => `${name}: ${Array.isArray(value) ? value.join(', ') : value}`)
      .join('\r\n');
    upstream.write(`${request.method} ${request.url} HTTP/${request.httpVersion}\r\n${headers}\r\n\r\n`);
    if (head.length) upstream.write(head);
    socket.pipe(upstream).pipe(socket);
  });
  upstream.setTimeout(IDLE_TIMEOUT_MS, () => upstream.destroy());
  socket.setTimeout(IDLE_TIMEOUT_MS, () => socket.destroy());
  upstream.on('error', () => socket.destroy());
  socket.on('error', () => upstream.destroy());
}

export function loadGatewayConfig(environment = process.env) {
  const runNonce = environment.NERYTH_MOBILE_E2E_RUN_NONCE || '';
  const hostname = (environment.NERYTH_MOBILE_E2E_UPLOAD_HOSTNAME || '').toLowerCase().replace(/\.$/, '');
  const port = Number(environment.NERYTH_MOBILE_E2E_GATEWAY_PORT);
  const backendPort = Number(environment.NERYTH_MOBILE_E2E_BACKEND_PORT);
  if (environment.NODE_ENV !== 'development' || environment.ALLOW_AUDIT_FIXTURE !== 'NERYTH_DISPOSABLE_AUDIT'
      || environment.NERYTH_MOBILE_E2E_MODE !== 'NERYTH_DISPOSABLE_MOBILE_E2E'
      || !NONCE_PATTERN.test(runNonce) || !hostname.endsWith('.local')
      || !Number.isInteger(port) || port < 1024 || port > 65535
      || !Number.isInteger(backendPort) || backendPort < 1024 || backendPort > 65535) {
    throw new Error('Disposable HTTPS gateway configuration is incomplete or unsafe');
  }
  const storageRoot = assertPrivatePath(environment.NERYTH_MOBILE_E2E_STORAGE_ROOT || '', 0o700, 'storage directory');
  const secretFile = assertPrivatePath(environment.NERYTH_MOBILE_E2E_CAPABILITY_SECRET_FILE || '', 0o600, 'capability secret file');
  const certFile = assertPrivatePath(environment.NERYTH_MOBILE_E2E_TLS_CERT_FILE || '', 0o600, 'TLS certificate file');
  const keyFile = assertPrivatePath(environment.NERYTH_MOBILE_E2E_TLS_KEY_FILE || '', 0o600, 'TLS key file');
  const secret = fs.readFileSync(secretFile, 'utf8').trim();
  if (Buffer.byteLength(secret, 'utf8') < 32) throw new Error('Disposable HTTPS gateway secret is too short');
  return {
    runNonce, hostname, port, backendPort, storageRoot, secret, certFile, keyFile,
    uploadOrigin: `https://${hostname}:${port}/`,
  };
}

export function startGateway(config, { output = process.stdout } = {}) {
  const recordProxyRequest = createProxyRequestLedger(output);
  const recordHarnessProvenance = createHarnessProvenanceLedger(output);
  const server = https.createServer({
    cert: fs.readFileSync(config.certFile), key: fs.readFileSync(config.keyFile), maxHeaderSize: MAX_HEADER_BYTES,
  }, (request, response) => {
    if (isHarnessProvenancePath(request.url || '')) {
      void receiveHarnessProvenance(request, response, recordHarnessProvenance, config).catch(() => {
        provenanceResponse(response, 400, 'MOBILE_E2E_PROVENANCE_BODY_INVALID', 'Disposable provenance body is invalid');
      });
      return;
    }
    const pathname = new URL(request.url || '/', config.uploadOrigin).pathname;
    if (OBJECT_PATH_PATTERN.test(pathname)) {
      void receiveUpload(request, response, config).catch(() => {
        if (!response.headersSent) response.writeHead(500, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        response.end(JSON.stringify({ error: { code: 'MOBILE_E2E_UPLOAD_FAILED', message: 'Disposable upload failed' } }));
      });
      return;
    }
    proxyHttp(request, response, config, recordProxyRequest);
  });
  server.on('upgrade', (request, socket, head) => proxyUpgrade(request, socket, head, config));
  server.headersTimeout = 10_000;
  server.requestTimeout = 20_000;
  server.keepAliveTimeout = 5_000;
  server.setTimeout(IDLE_TIMEOUT_MS, (socket) => socket.destroy());
  server.listen(config.port, '127.0.0.1', () => writeGatewayLine(output, {
    ready: true, port: server.address().port,
  }));
  return server;
}

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) startGateway(loadGatewayConfig());
