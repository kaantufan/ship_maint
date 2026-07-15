import Dexie, { Table } from 'dexie';
import { OfflineMutationError } from './offlinePolicy';
import { isPrincipalStorageKey, principalStorageKey, type StoragePrincipal } from '../lib/principalStorage';
import { useAuthStore } from '../store/authStore';

/**
 * These values describe records written by the pre-CP4 queue. They remain in
 * the type only so the v2 upgrade can classify them before deleting payloads.
 */
export enum OfflineActionType {
  CREATE_WORK_ORDER = 'CREATE_WORK_ORDER',
  UPDATE_WORK_ORDER_STATUS = 'UPDATE_WORK_ORDER_STATUS',
  ADD_COMMENT = 'ADD_COMMENT',
  ADD_READING = 'ADD_READING',
  CREATE_PO = 'CREATE_PO',
  UPDATE_PO_STATUS = 'UPDATE_PO_STATUS'
}

export type LegacyQuarantineReason =
  | 'LEGACY_ACTION_UNSUPPORTED'
  | 'LEGACY_OWNER_UNKNOWN';

interface LegacyOfflineActionRecord {
  id?: string | number;
  type?: string;
  // The upgrade reads only the discriminator and never returns this field.
  payload?: unknown;
  companyId?: string;
  facilityId?: string;
  createdAt?: Date;
  synced?: boolean;
  retryCount?: number;
  error?: string;
  priority?: number;
}

/**
 * Kept for source compatibility with code that imported the old type. No
 * function in this release returns an OfflineAction, and queue writes are
 * disabled, so a stale payload cannot be replayed after logout or tenant
 * switching.
 */
export interface OfflineAction extends LegacyOfflineActionRecord {
  type: OfflineActionType;
  payload: unknown;
  companyId: string;
  createdAt: Date;
  synced: boolean;
  retryCount: number;
  priority: number;
}

export interface OfflineCache {
  key: string;
  data: unknown;
  timestamp: Date;
  ttl: number;
}

export interface OfflineQuarantineSummary {
  id: LegacyQuarantineReason;
  reason: LegacyQuarantineReason;
  count: number;
  firstSeenAt: Date;
  lastSeenAt: Date;
}

export interface DeviceResetController {
  getSummary(): Promise<Record<LegacyQuarantineReason, number>>;
  clear(): Promise<void>;
}

/**
 * This proof never leaves this module.  Callers receive closures that carry
 * it, not the proof itself, and every closure re-checks the live auth state.
 * Consequently a controller obtained before login cannot be replayed after a
 * principal is authenticated.
 */
const PRE_AUTH_DEVICE_RESET_PROOF = Symbol('neryth-pre-auth-device-reset');

class PreAuthDeviceResetError extends Error {
  readonly code = 'PRE_AUTH_REQUIRED';

  constructor() {
    super('Device reset is available only before authentication.');
    this.name = 'PreAuthDeviceResetError';
  }
}

export class NerythOfflineDB extends Dexie {
  actions!: Table<OfflineAction, string | number>;
  cache!: Table<OfflineCache, string>;

  constructor(name = 'NerythOfflineDB') {
    super(name);

    // V1 stored tenant/facility/body data in durable action records. The v2
    // upgrade below classifies and deletes those records in one transaction.
    this.version(1).stores({
      actions: '++id, type, synced, createdAt, priority, companyId',
      cache: 'key, timestamp'
    });
    this.version(2).stores({
      actions: '++id, type, synced, createdAt, priority',
      cache: 'key, timestamp',
      quarantineSummaries: 'id, reason, lastSeenAt'
    }).upgrade(async (transaction) => {
      const actionTable = transaction.table('actions');
      const summaryTable = transaction.table('quarantineSummaries');
      const legacyActions = await actionTable.toArray() as LegacyOfflineActionRecord[];
      const counts = new Map<LegacyQuarantineReason, number>();

      for (const action of legacyActions) {
        const reason = action.type === OfflineActionType.CREATE_PO
          || action.type === OfflineActionType.UPDATE_PO_STATUS
          ? 'LEGACY_ACTION_UNSUPPORTED'
          : 'LEGACY_OWNER_UNKNOWN';
        counts.set(reason, (counts.get(reason) ?? 0) + 1);
      }

      const now = new Date();
      for (const [reason, count] of counts) {
        const previous = await summaryTable.get(reason) as OfflineQuarantineSummary | undefined;
        await summaryTable.put({
          id: reason,
          reason,
          count: (previous?.count ?? 0) + count,
          firstSeenAt: previous?.firstSeenAt ?? now,
          lastSeenAt: now,
        });
      }

      // Never carry V1 action payloads into CP4. Cache entries written by the
      // current principal-scoped release are safe to retain; only ownerless
      // V1 cache keys are discarded during the upgrade.
      await actionTable.clear();
      const cacheTable = transaction.table('cache');
      const legacyCacheKeys = (await cacheTable.toArray() as OfflineCache[])
        .map((entry) => entry.key)
        .filter((key) => !isPrincipalStorageKey(key));
      if (legacyCacheKeys.length > 0) await cacheTable.bulkDelete(legacyCacheKeys);
    });
  }
}

// Keep the legacy summary table out of the exported database facade. The
// WeakMap is module-private, so only the pre-auth DeviceReset controller can
// obtain a reference to the count-bearing table.
const quarantineTables = new WeakMap<NerythOfflineDB, Table<OfflineQuarantineSummary, LegacyQuarantineReason>>();

function getQuarantineTable(db: NerythOfflineDB): Table<OfflineQuarantineSummary, LegacyQuarantineReason> {
  const existing = quarantineTables.get(db);
  if (existing) return existing;
  const table = db.table<OfflineQuarantineSummary, LegacyQuarantineReason>('quarantineSummaries');
  quarantineTables.set(db, table);
  return table;
}

/** Test/diagnostic factory; production uses the singleton below. */
export function createOfflineDB(name: string): NerythOfflineDB {
  return new NerythOfflineDB(name);
}

const offlineDatabase = new NerythOfflineDB();

/**
 * Production facade. Deliberately expose only the action/cache tables needed
 * by safe browser cache compatibility code; no Dexie instance or quarantine
 * table is reachable through this export.
 */
export const offlineDB = Object.freeze({
  actions: offlineDatabase.actions,
  cache: offlineDatabase.cache,
});

function classifyLegacyAction(action: LegacyOfflineActionRecord): LegacyQuarantineReason {
  return action.type === OfflineActionType.CREATE_PO
    || action.type === OfflineActionType.UPDATE_PO_STATUS
    ? 'LEGACY_ACTION_UNSUPPORTED'
    : 'LEGACY_OWNER_UNKNOWN';
}

async function recordQuarantine(
  reason: LegacyQuarantineReason,
  count: number,
): Promise<void> {
  if (count < 1) return;
  const now = new Date();
  const quarantineSummaries = getQuarantineTable(offlineDatabase);
  const previous = await quarantineSummaries.get(reason);
  await quarantineSummaries.put({
    id: reason,
    reason,
    count: (previous?.count ?? 0) + count,
    firstSeenAt: previous?.firstSeenAt ?? now,
    lastSeenAt: now,
  });
}

/**
 * Compatibility seam for legacy mutation callers. All mutations are online
 * only; no caller-controlled tenant, facility, or payload is persisted.
 */
export async function queueOfflineAction(
  type: OfflineActionType,
  payload: unknown,
  companyId: string,
  facilityId?: string,
  priority = 0,
): Promise<string> {
  void type;
  void payload;
  void companyId;
  void facilityId;
  void priority;
  throw new OfflineMutationError();
}

/**
 * Legacy callers must not receive action records (which could contain a
 * tenant, facility, entity ID, or request body). Sync uses the private
 * quarantine helper below instead.
 */
export async function getPendingActions(_companyId?: string): Promise<OfflineAction[]> {
  return [];
}

/** Quarantine and delete every stale V1 record without returning its payload. */
export async function quarantineLegacyActions(): Promise<void> {
  const quarantineSummaries = getQuarantineTable(offlineDatabase);
  await offlineDatabase.transaction('rw', offlineDB.actions, offlineDB.cache, quarantineSummaries, async () => {
    const actions = await offlineDB.actions.toArray() as LegacyOfflineActionRecord[];
    const counts = new Map<LegacyQuarantineReason, number>();
    for (const action of actions) {
      const reason = classifyLegacyAction(action);
      counts.set(reason, (counts.get(reason) ?? 0) + 1);
    }
    for (const [reason, count] of counts) {
      await recordQuarantine(reason, count);
    }
    await offlineDB.actions.clear();
    // Keep current principal-scoped cached reads. Only ownerless legacy keys
    // can be safely classified and removed by this compatibility pass.
    const cacheEntries = await offlineDB.cache.toArray();
    const ownerlessKeys = cacheEntries
      .map((entry) => entry.key)
      .filter((key) => !isPrincipalStorageKey(key));
    if (ownerlessKeys.length > 0) await offlineDB.cache.bulkDelete(ownerlessKeys);
  });
}

export async function markActionSynced(_id: string | number): Promise<void> {
  // No mutation queue exists in CP4. Kept as a no-op compatibility shim.
}

export async function markActionFailed(
  _id: string | number,
  _error: string,
): Promise<void> {
  // Do not retain a failed request body. The next sync pass quarantines any
  // stale record that may have been created by a previous build.
}

export async function deleteAction(_id: string | number): Promise<void> {
  // Legacy payload deletion is handled transactionally by quarantine.
}

export async function clearSyncedActions(): Promise<number> {
  return 0;
}

export async function retryFailedActions(_companyId: string): Promise<OfflineAction[]> {
  return [];
}

/**
 * Browser cache entries must carry the same principal namespace as the
 * authenticated query cache. Ownerless callers are ignored, never migrated.
 */
export async function cacheData(
  key: string,
  data: unknown,
  ttlSeconds = 3600,
  principal?: StoragePrincipal | null,
): Promise<void> {
  const scopedKey = principalStorageKey(`offline-cache:${key}`, principal);
  if (!scopedKey) return;
  await offlineDB.cache.put({
    key: scopedKey,
    data,
    timestamp: new Date(),
    ttl: ttlSeconds,
  });
}

export async function getCachedData<T>(
  key: string,
  principal?: StoragePrincipal | null,
): Promise<T | null> {
  const scopedKey = principalStorageKey(`offline-cache:${key}`, principal);
  if (!scopedKey) return null;
  const cached = await offlineDB.cache.get(scopedKey);
  if (!cached) return null;

  if (Date.now() - cached.timestamp.getTime() > cached.ttl * 1000) {
    await offlineDB.cache.delete(scopedKey);
    return null;
  }
  return cached.data as T;
}

export async function invalidateCache(
  key: string,
  principal?: StoragePrincipal | null,
): Promise<void> {
  const scopedKey = principalStorageKey(`offline-cache:${key}`, principal);
  if (scopedKey) await offlineDB.cache.delete(scopedKey);
}

export async function clearExpiredCache(): Promise<number> {
  const now = Date.now();
  const allCache = await offlineDB.cache.toArray();
  const expired = allCache.filter((entry) => now - entry.timestamp.getTime() > entry.ttl * 1000);
  await offlineDB.cache.bulkDelete(expired.map((entry) => entry.key));
  return expired.length;
}

/**
 * Authenticated callers receive no queue/cache counts. This prevents a
 * principal from learning that another principal left local data behind.
 */
export async function getOfflineStats(_companyId?: string): Promise<{
  pending: number;
  failed: number;
  cached: number;
}> {
  return { pending: 0, failed: 0, cached: 0 };
}

function assertPreAuthDeviceReset(proof: symbol): void {
  if (proof !== PRE_AUTH_DEVICE_RESET_PROOF || useAuthStore.getState().isAuthenticated) {
    throw new PreAuthDeviceResetError();
  }
}

/**
 * Device-reset raw operation.  It is intentionally private; the only public
 * access is the pre-auth controller below. Aggregate counts contain no
 * tenant, user, facility, endpoint, entity ID, or request body.
 */
async function getLegacyQuarantineSummary(
  proof: symbol,
): Promise<Record<LegacyQuarantineReason, number>> {
  assertPreAuthDeviceReset(proof);
  const rows = await getQuarantineTable(offlineDatabase).toArray();
  return {
    LEGACY_ACTION_UNSUPPORTED: rows.find((row) => row.reason === 'LEGACY_ACTION_UNSUPPORTED')?.count ?? 0,
    LEGACY_OWNER_UNKNOWN: rows.find((row) => row.reason === 'LEGACY_OWNER_UNKNOWN')?.count ?? 0,
  };
}

/** Wipe all local legacy data from a pre-authenticated device-reset flow. */
async function clearLegacyQuarantineData(proof: symbol): Promise<void> {
  assertPreAuthDeviceReset(proof);
  const quarantineSummaries = getQuarantineTable(offlineDatabase);
  await offlineDatabase.transaction('rw', offlineDB.actions, offlineDB.cache, quarantineSummaries, async () => {
    await offlineDB.actions.clear();
    await offlineDB.cache.clear();
    await quarantineSummaries.clear();
  });
}

/**
 * Obtain the sole device-reset capability. Authenticated callers receive no
 * controller, and methods on a previously issued controller re-check the
 * boundary so a login racing with a click cannot expose or clear local data.
 */
export function createPreAuthDeviceResetController(): DeviceResetController | null {
  if (useAuthStore.getState().isAuthenticated) return null;

  return Object.freeze({
    getSummary: () => getLegacyQuarantineSummary(PRE_AUTH_DEVICE_RESET_PROOF),
    clear: () => clearLegacyQuarantineData(PRE_AUTH_DEVICE_RESET_PROOF),
  });
}
