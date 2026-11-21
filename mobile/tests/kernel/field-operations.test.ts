import {
  canCreateRequest,
  canMutateWork,
  canReadAssets,
  canReadInbox,
  canReadWork,
  canRecoverSyncOperation,
  canReviewWork,
  MobileFieldOperationsRuntime,
  MobileFieldRuntimeError,
  type MobileFieldContext,
} from '@/runtime/fieldOperations';
import { VAULT_MIGRATIONS } from '@/db/migrations';
import type { SqlDatabase } from '@/db/types';
import { MobilePushPlatform } from '@neryth/shared/mobile';
import { DatabaseSync } from 'node:sqlite';

const facilityId = '00000000-0000-4000-8000-000000000003';
const accountRevision = 'a'.repeat(64);
const authorizationRevision = 'wire-revision-a';
const baseContext = (): MobileFieldContext => ({
  online: true,
  phase: 'READY',
  accountAccessMode: 'FULL',
  accountAccessRevision: accountRevision,
  authorizationRevision,
  writeAuthority: 'FULL',
  deviceId: '00000000-0000-4000-8000-000000000004',
  principal: {
    companyId: '00000000-0000-4000-8000-000000000001',
    principalId: '00000000-0000-4000-8000-000000000002',
    role: 'TECHNICIAN',
    authzVersion: 7,
  },
  facility: {
    id: facilityId,
    name: 'Vessel A',
    manifest: {
      protocolVersion: 2,
      schemaVersion: 1,
      companyId: '00000000-0000-4000-8000-000000000001',
      facilityId,
      sector: 'MARITIME',
      capabilities: { 'maintenance.read': true, 'work-orders.read': true, 'work-orders.write': true },
      terminology: {},
      authzVersion: 7,
      issuedAt: '2026-08-05T09:00:00.000Z',
    },
  },
  killSwitches: {
    mobileAccessDisabled: false,
    offlineWritesDisabled: false,
    pushRegistrationDisabled: false,
    pushDeliveryDisabled: false,
    fieldOperationsDisabled: false,
    realtimeDisabled: false,
  },
});

test.each([
  ['REQUESTER', false, false, false, false, true],
  ['VIEWER', true, true, false, false, true],
  ['TECHNICIAN', true, true, true, false, true],
  ['MANAGER', true, true, true, true, true],
  ['ADMIN', true, true, true, true, true],
  ['SUPER_ADMIN', true, true, true, true, true],
] as const)(
  'enforces the %s field role matrix before transport',
  (role, assets, work, mutate, review, inbox) => {
    const context: MobileFieldContext = {
      ...baseContext(), principal: { ...baseContext().principal!, role },
    };
    expect(canReadAssets(context)).toBe(assets);
    expect(canReadWork(context)).toBe(work);
    expect(canMutateWork(context)).toBe(mutate);
    expect(canReviewWork(context)).toBe(review);
    expect(canReadInbox(context)).toBe(inbox);
    expect(canRecoverSyncOperation(context)).toBe(!['REQUESTER', 'VIEWER'].includes(role));
    expect(canCreateRequest(context)).toBe(role !== 'VIEWER');
  },
);

test.each([
  'DEFAULT', 'MARITIME', 'AVIATION', 'MANUFACTURING', 'FACILITY_MANAGEMENT',
  'TRANSPORTATION', 'ENERGY', 'TELECOMMUNICATIONS', 'AGRICULTURE', 'CONSTRUCTION',
  'WATER_WASTEWATER',
])('derives access from the authoritative capability manifest for %s facilities', (sector) => {
  const enabled = baseContext();
  enabled.facility = { ...enabled.facility!, manifest: { ...enabled.facility!.manifest, sector } };
  expect(canReadAssets(enabled)).toBe(true);
  expect(canReadWork(enabled)).toBe(true);
  const disabled: MobileFieldContext = {
    ...enabled,
    facility: {
      ...enabled.facility!,
      manifest: { ...enabled.facility!.manifest, capabilities: {} },
    },
  };
  expect(canReadAssets(disabled)).toBe(false);
  expect(canReadWork(disabled)).toBe(false);
  expect(canMutateWork(disabled)).toBe(false);
});

test.each([
  ['REQUESTER', false], ['VIEWER', false], ['TECHNICIAN', false], ['MANAGER', false],
  ['ADMIN', true], ['SUPER_ADMIN', true],
] as const)('gates the admin operational projection for %s', async (role, allowed) => {
  const context: MobileFieldContext = {
    ...baseContext(), principal: { ...baseContext().principal!, role },
  };
  const api = { operationalProjection: jest.fn(async () => ({ facilityId, workByStatus: {}, pendingApprovals: 0, syncAttention: 0, outOfStockItems: 0 })) };
  const runtime = new MobileFieldOperationsRuntime({ getApi: () => api as never, getContext: () => context });
  if (allowed) await expect(runtime.operationalProjection()).resolves.toEqual(expect.objectContaining({ facilityId }));
  else await expect(runtime.operationalProjection()).rejects.toEqual(expect.objectContaining({ code: 'MOBILE_FIELD_FORBIDDEN' }));
  expect(api.operationalProjection).toHaveBeenCalledTimes(allowed ? 1 : 0);
});

test('denies requester asset access and viewer mutations before transport', async () => {
  let context = baseContext();
  const api = { searchAssets: jest.fn(), createRequest: jest.fn() };
  const runtime = new MobileFieldOperationsRuntime({ getApi: () => api as never, getContext: () => context });
  context = { ...context, principal: { ...context.principal!, role: 'REQUESTER' } };
  await expect(runtime.searchAssets()).rejects.toEqual(expect.objectContaining({ code: 'MOBILE_FIELD_FORBIDDEN' }));
  context = { ...context, principal: { ...context.principal!, role: 'VIEWER' } };
  await expect(runtime.createRequest({
    requestId: '00000000-0000-4000-8000-000000000010', title: 'Leak', description: 'Pump leak', priority: 'HIGH', assetId: null,
  })).rejects.toEqual(expect.objectContaining({ code: 'MOBILE_FIELD_FORBIDDEN' }));
  expect(api.searchAssets).not.toHaveBeenCalled();
  expect(api.createRequest).not.toHaveBeenCalled();
});

test('allows requester inbox reads without granting work-order detail access', async () => {
  const context: MobileFieldContext = {
    ...baseContext(),
    principal: { ...baseContext().principal!, role: 'REQUESTER' },
  };
  const api = { inbox: jest.fn(async () => ({ items: [] })), getWorkOrder: jest.fn() };
  const runtime = new MobileFieldOperationsRuntime({ getApi: () => api as never, getContext: () => context });
  expect(canReadInbox(context)).toBe(true);
  await expect(runtime.inbox()).resolves.toEqual({ items: [] });
  await expect(runtime.getWorkOrder('00000000-0000-4000-8000-000000000010'))
    .rejects.toEqual(expect.objectContaining({ code: 'MOBILE_FIELD_FORBIDDEN' }));
  expect(api.inbox).toHaveBeenCalledTimes(1);
  expect(api.getWorkOrder).not.toHaveBeenCalled();
});

test('keeps online field commands available when only offline writes are disabled', async () => {
  const context: MobileFieldContext = {
    ...baseContext(),
    killSwitches: { ...baseContext().killSwitches!, offlineWritesDisabled: true },
  };
  const api = { commandWorkOrder: jest.fn(async () => ({ workOrder: {} })) };
  const runtime = new MobileFieldOperationsRuntime({ getApi: () => api as never, getContext: () => context });
  await expect(runtime.commandWorkOrder('00000000-0000-4000-8000-000000000010', {
    command: 'RESUME', expectedVersion: 7,
  })).resolves.toEqual({ workOrder: {} });
  expect(api.commandWorkOrder).toHaveBeenCalledTimes(1);
});

test('sends a normalized supervisor correction with an exact idempotency receipt', async () => {
  const context: MobileFieldContext = {
    ...baseContext(),
    principal: { ...baseContext().principal!, role: 'MANAGER' },
  };
  const workOrderId = '00000000-0000-4000-8000-000000000010';
  const command = {
    command: 'REQUEST_CORRECTION' as const,
    expectedVersion: 7,
    idempotencyKey: '00000000-0000-4000-8000-000000000011',
    reviewComment: '  Evidence is incomplete  ',
  };
  const receipt = {
    review: {
      workOrderId,
      recordId: '00000000-0000-4000-8000-000000000012',
      command: 'REQUEST_CORRECTION' as const,
      status: 'REJECTED' as const,
      expectedVersion: 7,
      reviewedAt: '2026-08-27T08:00:00.000Z',
    },
    replayed: false,
  };
  const api = { commandWorkOrder: jest.fn(async () => receipt) };
  const runtime = new MobileFieldOperationsRuntime({ getApi: () => api as never, getContext: () => context });

  await expect(runtime.commandWorkOrder(workOrderId, command)).resolves.toEqual(receipt);
  expect(api.commandWorkOrder).toHaveBeenCalledWith(workOrderId, {
    protocolVersion: 2,
    schemaVersion: 1,
    facilityId,
    ...command,
    reviewComment: 'Evidence is incomplete',
  }, undefined);
});

test.each(['REQUESTER', 'VIEWER', 'TECHNICIAN'] as const)(
  'keeps deny-by-default review authorization ahead of transport for %s',
  async (role) => {
    const context: MobileFieldContext = {
      ...baseContext(),
      principal: { ...baseContext().principal!, role },
    };
    const api = { commandWorkOrder: jest.fn() };
    const runtime = new MobileFieldOperationsRuntime({ getApi: () => api as never, getContext: () => context });

    await expect(runtime.commandWorkOrder('00000000-0000-4000-8000-000000000010', {
      command: 'APPROVE', expectedVersion: 7,
      idempotencyKey: '00000000-0000-4000-8000-000000000011',
    })).rejects.toEqual(new MobileFieldRuntimeError('MOBILE_FIELD_FORBIDDEN'));
    expect(api.commandWorkOrder).not.toHaveBeenCalled();
  },
);

test.each([
  ['offline', { online: false }, 'MOBILE_FIELD_ONLINE_REQUIRED'],
  ['offline-ready', { phase: 'OFFLINE_READY' }, 'MOBILE_WRITE_AUTHORITY_REQUIRED'],
  ['read-only', { accountAccessMode: 'READ_ONLY' as const }, 'MOBILE_WRITE_AUTHORITY_REQUIRED'],
  ['stale authority', { writeAuthority: 'FROZEN' as const }, 'MOBILE_WRITE_AUTHORITY_REQUIRED'],
] as const)('fails closed for %s supervisor approval before transport', async (_state, override, code) => {
  const context: MobileFieldContext = {
    ...baseContext(),
    ...override,
    principal: { ...baseContext().principal!, role: 'MANAGER' },
  };
  const api = { commandWorkOrder: jest.fn() };
  const runtime = new MobileFieldOperationsRuntime({ getApi: () => api as never, getContext: () => context });

  await expect(runtime.commandWorkOrder('00000000-0000-4000-8000-000000000010', {
    command: 'APPROVE',
    expectedVersion: 7,
    idempotencyKey: '00000000-0000-4000-8000-000000000011',
  })).rejects.toEqual(new MobileFieldRuntimeError(code));
  expect(api.commandWorkOrder).not.toHaveBeenCalled();
});

test.each([
  ['an allowed role', {}, 'TECHNICIAN', null],
  ['offline', { online: false }, 'TECHNICIAN', 'MOBILE_FIELD_ONLINE_REQUIRED'],
  ['read-only', { accountAccessMode: 'READ_ONLY' as const }, 'TECHNICIAN', 'MOBILE_WRITE_AUTHORITY_REQUIRED'],
  ['a requester', {}, 'REQUESTER', 'MOBILE_FIELD_FORBIDDEN'],
] as const)('asks the assistant for %s with the context facility and fails closed before transport otherwise', async (_state, override, role, code) => {
  const context: MobileFieldContext = {
    ...baseContext(),
    ...override,
    principal: { ...baseContext().principal!, role },
  };
  const answer = { answer: 'Use the manual.', code: null, conversationId: '00000000-0000-4000-8000-000000000020', sources: [] };
  const api = { aiChat: jest.fn(async () => answer) };
  const runtime = new MobileFieldOperationsRuntime({ getApi: () => api as never, getContext: () => context });
  const input = { message: 'How do I reset it?', chatbotType: 'MANUAL' as const, language: 'tr' };

  if (code === null) {
    await expect(runtime.askAssistant(input)).resolves.toEqual(answer);
    expect(api.aiChat).toHaveBeenCalledWith({ ...input, facilityId }, undefined);
  } else {
    await expect(runtime.askAssistant(input)).rejects.toEqual(new MobileFieldRuntimeError(code));
    expect(api.aiChat).not.toHaveBeenCalled();
  }
});

test('rejects stale capability and malformed correction-comment bypasses before transport', async () => {
  let context: MobileFieldContext = {
    ...baseContext(),
    principal: { ...baseContext().principal!, role: 'MANAGER' },
    facility: {
      ...baseContext().facility!,
      manifest: { ...baseContext().facility!.manifest, capabilities: { 'work-orders.read': true } },
    },
  };
  const api = { commandWorkOrder: jest.fn() };
  const runtime = new MobileFieldOperationsRuntime({ getApi: () => api as never, getContext: () => context });
  const base = {
    command: 'REQUEST_CORRECTION' as const,
    expectedVersion: 7,
    idempotencyKey: '00000000-0000-4000-8000-000000000011',
  };

  await expect(runtime.commandWorkOrder('00000000-0000-4000-8000-000000000010', {
    ...base, reviewComment: 'Evidence is incomplete',
  })).rejects.toEqual(new MobileFieldRuntimeError('MOBILE_FIELD_FORBIDDEN'));
  context = {
    ...baseContext(),
    principal: { ...baseContext().principal!, role: 'MANAGER' },
  };
  await expect(runtime.commandWorkOrder('00000000-0000-4000-8000-000000000010', {
    ...base, reviewComment: ' '.repeat(1_001),
  })).rejects.toEqual(new MobileFieldRuntimeError('MOBILE_REVIEW_COMMENT_INVALID'));
  expect(api.commandWorkOrder).not.toHaveBeenCalled();
});

test('returns the exact same in-flight promise and wire request for a duplicate supervisor tap', async () => {
  const context: MobileFieldContext = {
    ...baseContext(),
    principal: { ...baseContext().principal!, role: 'MANAGER' },
  };
  const workOrderId = '00000000-0000-4000-8000-000000000010';
  const command = {
    command: 'APPROVE' as const,
    expectedVersion: 7,
    idempotencyKey: '00000000-0000-4000-8000-000000000011',
  };
  let resolve!: (value: unknown) => void;
  const deferred = new Promise((done) => { resolve = done; });
  const api = { commandWorkOrder: jest.fn(() => deferred) };
  const runtime = new MobileFieldOperationsRuntime({ getApi: () => api as never, getContext: () => context });

  const first = runtime.commandWorkOrder(workOrderId, command);
  const second = runtime.commandWorkOrder(workOrderId, command);
  expect(second).toBe(first);
  await Promise.resolve();
  expect(api.commandWorkOrder).toHaveBeenCalledTimes(1);

  const receipt = {
    review: {
      workOrderId,
      recordId: '00000000-0000-4000-8000-000000000012',
      command: 'APPROVE', status: 'APPROVED', expectedVersion: 7,
      reviewedAt: '2026-08-27T08:00:00.000Z',
    },
    replayed: false,
  };
  resolve(receipt);
  await expect(first).resolves.toEqual(receipt);
});

test('rejects a late supervisor receipt after authorization changes', async () => {
  let context: MobileFieldContext = {
    ...baseContext(),
    principal: { ...baseContext().principal!, role: 'MANAGER' },
  };
  const workOrderId = '00000000-0000-4000-8000-000000000010';
  let resolve!: (value: unknown) => void;
  const deferred = new Promise((done) => { resolve = done; });
  const api = { commandWorkOrder: jest.fn(() => deferred) };
  const runtime = new MobileFieldOperationsRuntime({ getApi: () => api as never, getContext: () => context });
  const result = runtime.commandWorkOrder(workOrderId, {
    command: 'APPROVE', expectedVersion: 7,
    idempotencyKey: '00000000-0000-4000-8000-000000000011',
  });

  context = { ...context, principal: { ...context.principal!, authzVersion: 8 } };
  resolve({
    review: {
      workOrderId,
      recordId: '00000000-0000-4000-8000-000000000012',
      command: 'APPROVE', status: 'APPROVED', expectedVersion: 7,
      reviewedAt: '2026-08-27T08:00:00.000Z',
    },
    replayed: false,
  });
  await expect(result).rejects.toEqual(new MobileFieldRuntimeError('MOBILE_AUTHORIZATION_CHANGED'));
});

test('rejects a conflicting same-key supervisor command and an unbound receipt', async () => {
  const context: MobileFieldContext = {
    ...baseContext(),
    principal: { ...baseContext().principal!, role: 'MANAGER' },
  };
  const workOrderId = '00000000-0000-4000-8000-000000000010';
  const idempotencyKey = '00000000-0000-4000-8000-000000000011';
  let resolve!: (value: unknown) => void;
  const deferred = new Promise((done) => { resolve = done; });
  const api = { commandWorkOrder: jest.fn(() => deferred) };
  const runtime = new MobileFieldOperationsRuntime({ getApi: () => api as never, getContext: () => context });

  const first = runtime.commandWorkOrder(workOrderId, {
    command: 'APPROVE', expectedVersion: 7, idempotencyKey,
  });
  await expect(runtime.commandWorkOrder(workOrderId, {
    command: 'REQUEST_CORRECTION', expectedVersion: 7, idempotencyKey, reviewComment: 'Wrong evidence',
  })).rejects.toEqual(new MobileFieldRuntimeError('IDEMPOTENCY_MISMATCH'));
  await Promise.resolve();
  expect(api.commandWorkOrder).toHaveBeenCalledTimes(1);

  resolve({
    review: {
      workOrderId: '00000000-0000-4000-8000-000000000099',
      recordId: '00000000-0000-4000-8000-000000000012',
      command: 'APPROVE', status: 'APPROVED', expectedVersion: 7,
      reviewedAt: '2026-08-27T08:00:00.000Z',
    },
    replayed: false,
  });
  await expect(first).rejects.toEqual(new MobileFieldRuntimeError('MOBILE_WORK_REVIEW_RECEIPT_INVALID'));
});

test('submits only an online scope-free recovery intent and rejects a late authorization result', async () => {
  let context = baseContext();
  let resolve!: (value: { operationId: string }) => void;
  const pending = new Promise<{ operationId: string }>((done) => { resolve = done; });
  const api = { recoverSyncOperation: jest.fn(() => pending) };
  const runtime = new MobileFieldOperationsRuntime({ getApi: () => api as never, getContext: () => context });
  const operationId = '00000000-0000-4000-8000-000000000010';
  const result = runtime.recoverSyncOperation({
    operationId,
    action: 'RETRY',
    expectedState: 'RETRYABLE',
    expectedBaseVersion: '7',
    idempotencyKey: 'recovery-runtime-0001',
  });
  expect(api.recoverSyncOperation).toHaveBeenCalledWith({
    protocolVersion: 2,
    schemaVersion: 1,
    facilityId,
    operationId,
    action: 'RETRY',
    expectedState: 'RETRYABLE',
    expectedBaseVersion: '7',
    idempotencyKey: 'recovery-runtime-0001',
  }, undefined);
  context = { ...context, principal: { ...context.principal!, authzVersion: 8 } };
  resolve({ operationId });
  await expect(result).rejects.toEqual(expect.objectContaining({ code: 'MOBILE_AUTHORIZATION_CHANGED' }));
});

test('rejects an in-flight result when authorization changes', async () => {
  let context = baseContext();
  let resolve!: (value: { assets: [] }) => void;
  const pending = new Promise<{ assets: [] }>((done) => { resolve = done; });
  const api = { searchAssets: jest.fn(() => pending) };
  const runtime = new MobileFieldOperationsRuntime({ getApi: () => api as never, getContext: () => context });
  const result = runtime.searchAssets();
  context = { ...context, principal: { ...context.principal!, authzVersion: 8 } };
  resolve({ assets: [] });
  await expect(result).rejects.toEqual(expect.objectContaining({ code: 'MOBILE_AUTHORIZATION_CHANGED' }));
});

test('normalizes asset search before both transport and projection partitioning', async () => {
  let context = baseContext();
  const connection = new DatabaseSync(':memory:');
  for (const statement of VAULT_MIGRATIONS.find(({ id }) => id === 14)!.statements) connection.exec(statement);
  const database: SqlDatabase = {
    execAsync: async (sql) => { connection.exec(sql); },
    runAsync: async (sql, ...params) => {
      const result = connection.prepare(sql).run(...params);
      return { changes: Number(result.changes), lastInsertRowId: Number(result.lastInsertRowid) };
    },
    getFirstAsync: async <T,>(sql: string, ...params: any[]) =>
      (connection.prepare(sql).get(...params) ?? null) as T | null,
    getAllAsync: async <T,>(sql: string, ...params: any[]) => connection.prepare(sql).all(...params) as T[],
    withExclusiveTransactionAsync: async (task) => task(database),
    closeAsync: async () => { connection.close(); },
  };
  const api = { searchAssets: jest.fn(async () => ({ assets: [] })) };
  const runtime = new MobileFieldOperationsRuntime({
    getApi: () => api as never,
    getContext: () => context,
    captureProjectionStorage: () => ({ database, identity: database }),
    isProjectionStorageCurrent: (identity) => identity === database,
  });

  await expect(runtime.searchAssetsProjection(' pump ', 20)).resolves.toEqual(expect.objectContaining({ state: 'FRESH' }));
  expect(api.searchAssets).toHaveBeenCalledWith(facilityId, 'pump', 20, undefined);
  context = { ...context, online: false, phase: 'OFFLINE_READY' };
  await expect(runtime.searchAssetsProjection('pump', 20)).resolves.toEqual(expect.objectContaining({ state: 'STALE' }));
  expect(connection.prepare('SELECT count(*) AS count FROM field_projection_cache').get()).toEqual({ count: 1 });
  await database.closeAsync();
});

test('registers the complete projection resolve lifecycle with the runtime closure tracker', async () => {
  const context = baseContext();
  let releaseFetch!: (value: { assets: [] }) => void;
  const deferredFetch = new Promise<{ assets: [] }>((resolve) => { releaseFetch = resolve; });
  const api = { searchAssets: jest.fn(() => deferredFetch) };
  const trackedFlights = new Set<Promise<unknown>>();
  let trackedPromise: Promise<unknown> | null = null;
  let settlementCount = 0;
  const trackFlight = jest.fn((operation: () => Promise<unknown>) => {
    let tracked!: Promise<unknown>;
    tracked = Promise.resolve().then(operation).finally(() => {
      settlementCount += 1;
      trackedFlights.delete(tracked);
    });
    trackedPromise = tracked;
    trackedFlights.add(tracked);
    return tracked;
  }) as unknown as (<T>(operation: () => Promise<T>) => Promise<T>);
  const runtime = new MobileFieldOperationsRuntime({
    getApi: () => api as never,
    getContext: () => context,
    trackFlight,
  });

  const projection = runtime.searchAssetsProjection('pump');
  let settled = false;
  void projection.then(() => { settled = true; });
  await Promise.resolve();

  expect(trackFlight).toHaveBeenCalledTimes(1);
  expect(projection).toBe(trackedPromise);
  expect(api.searchAssets).toHaveBeenCalledTimes(1);
  expect(trackedFlights.size).toBe(1);
  expect(settlementCount).toBe(0);
  expect(settled).toBe(false);

  releaseFetch({ assets: [] });
  await expect(projection).resolves.toEqual(expect.objectContaining({ state: 'FRESH' }));
  expect(settled).toBe(true);
  expect(trackedFlights.size).toBe(0);
  expect(settlementCount).toBe(1);
  await Promise.resolve();
  expect(settlementCount).toBe(1);
});

test('never labels an offline online-only request as queued', async () => {
  const context = { ...baseContext(), online: false };
  const runtime = new MobileFieldOperationsRuntime({ getApi: () => ({} as never), getContext: () => context });
  await expect(runtime.createRequest({
    requestId: '00000000-0000-4000-8000-000000000010', title: 'Leak', description: 'Pump leak', priority: 'HIGH', assetId: null,
  })).rejects.toEqual(new MobileFieldRuntimeError('MOBILE_FIELD_ONLINE_REQUIRED'));
});

test('all public network operations reject preflight failures as promises before transport', async () => {
  const context: MobileFieldContext = {
    ...baseContext(),
    online: false,
    principal: { ...baseContext().principal!, role: 'ADMIN' },
  };
  const api = {
    listRequests: jest.fn(), getRequest: jest.fn(), createRequest: jest.fn(), searchAssets: jest.fn(),
    getAsset: jest.fn(), authorizeQr: jest.fn(), getWorkOrder: jest.fn(), commandWorkOrder: jest.fn(),
    inbox: jest.fn(), recoverSyncOperation: jest.fn(), operationalProjection: jest.fn(),
    authorizeDeepLink: jest.fn(), registerPushToken: jest.fn(),
  };
  const runtime = new MobileFieldOperationsRuntime({ getApi: () => api as never, getContext: () => context });
  const recordId = '00000000-0000-4000-8000-000000000010';
  const operations: (() => Promise<unknown>)[] = [
    () => runtime.listRequests(),
    () => runtime.getRequest(recordId),
    () => runtime.createRequest({ requestId: recordId, title: 'Leak', description: 'Pump leak', priority: 'HIGH', assetId: null }),
    () => runtime.searchAssets(),
    () => runtime.getAsset(recordId),
    () => runtime.authorizeQr('neryth://asset/10'),
    () => runtime.getWorkOrder(recordId),
    () => runtime.commandWorkOrder(recordId, { command: 'RESUME', expectedVersion: 1 }),
    () => runtime.inbox(),
    () => runtime.recoverSyncOperation({
      operationId: recordId,
      action: 'RETRY',
      expectedState: 'RETRYABLE',
      expectedBaseVersion: '1',
      idempotencyKey: 'recovery-preflight-0001',
    }),
    () => runtime.operationalProjection(),
    () => runtime.authorizeDeepLink({ target: 'INBOX' }),
    () => runtime.registerPush({
      platform: MobilePushPlatform.FCM,
      token: 'a'.repeat(32),
      registeredAt: '2026-08-05T09:00:00.000Z',
    }),
  ];

  for (const invoke of operations) {
    const operation = invoke();
    expect(operation).toBeInstanceOf(Promise);
    await expect(operation).rejects.toEqual(new MobileFieldRuntimeError('MOBILE_FIELD_ONLINE_REQUIRED'));
  }
  for (const transport of Object.values(api)) expect(transport).not.toHaveBeenCalled();
});

test.each(['VIEWER', 'TECHNICIAN'] as const)(
  'rejects a %s work-order projection carrying forbidden costs',
  async (role) => {
    const context: MobileFieldContext = {
      ...baseContext(),
      principal: { ...baseContext().principal!, role },
    };
    const api = {
      getWorkOrder: jest.fn(async () => ({
        workOrder: { costs: { labor: 10, parts: 20, other: 0, total: 30 } },
        timer: null,
        inventoryItems: [],
      })),
    };
    const runtime = new MobileFieldOperationsRuntime({ getApi: () => api as never, getContext: () => context });

    await expect(runtime.getWorkOrder('00000000-0000-4000-8000-000000000010'))
      .rejects.toEqual(new MobileFieldRuntimeError('MOBILE_FIELD_PROJECTION_FORBIDDEN'));
    expect(api.getWorkOrder).toHaveBeenCalledTimes(1);
  },
);
