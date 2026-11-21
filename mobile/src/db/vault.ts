import * as Crypto from 'expo-crypto';
import { File, Paths } from 'expo-file-system';
import { openDatabaseAsync, type SQLiteDatabase } from 'expo-sqlite';
import { createRandomHex, scopedSecretName, type SecureSecretStore } from '@/security/secureStore';
import { expoSecureSecretStore } from '@/security/secureStore';
import { VaultError } from './errors';
import { migrateVault, VAULT_MIGRATIONS } from './migrations';
import type { SqlDatabase, SqlDatabaseOpener, SqlValue } from './types';

function sqliteAdapter(database: SQLiteDatabase): SqlDatabase {
  let queueTail = Promise.resolve();
  let poisoned = false;
  let closeState: 'OPEN' | 'CLOSING' | 'CLOSED' = 'OPEN';

  const append = <T>(task: () => Promise<T>): Promise<T> => {
    const scheduled = queueTail.then(task);
    queueTail = scheduled.then(() => undefined, () => undefined);
    return scheduled;
  };
  const assertUsable = () => {
    if (poisoned) throw new Error('SQLITE_TRANSACTION_STATE_INDETERMINATE');
    if (closeState !== 'OPEN') throw new Error(`SQLITE_CONNECTION_${closeState}`);
  };
  const enqueue = <T>(task: () => Promise<T>): Promise<T> => {
    try {
      assertUsable();
    } catch (error) {
      return Promise.reject(error);
    }
    return append(async () => {
      // Operations admitted before close may finish ahead of the queued close,
      // but a failed rollback invalidates every operation already waiting.
      if (poisoned) throw new Error('SQLITE_TRANSACTION_STATE_INDETERMINATE');
      if (closeState === 'CLOSED') throw new Error('SQLITE_CONNECTION_CLOSED');
      return task();
    });
  };
  const transactionAdapter = () => {
    let active = true;
    const operations: Promise<unknown>[] = [];
    const track = <T>(operation: () => Promise<T>): Promise<T> => {
      if (!active) return Promise.reject(new Error('TRANSACTION_HANDLE_EXPIRED'));
      if (poisoned) return Promise.reject(new Error('SQLITE_TRANSACTION_STATE_INDETERMINATE'));
      let pending: Promise<T>;
      try {
        pending = operation();
      } catch (error) {
        pending = Promise.reject(error);
      }
      operations.push(pending);
      return pending;
    };
    const adapter: SqlDatabase = {
      execAsync: (sql) => track(() => database.execAsync(sql)),
      runAsync: (sql, ...params) => track(() => database.runAsync(sql, ...(params as never[]))),
      getFirstAsync: (sql, ...params) => track(() => database.getFirstAsync(sql, ...(params as never[]))),
      getAllAsync: (sql, ...params) => track(() => database.getAllAsync(sql, ...(params as never[]))),
      withExclusiveTransactionAsync: () => track(() => Promise.reject(
        new Error('NESTED_SQLITE_TRANSACTION_FORBIDDEN'),
      )),
      closeAsync: () => track(() => Promise.reject(
        new Error('TRANSACTION_HANDLE_CLOSE_FORBIDDEN'),
      )),
    };
    return {
      adapter,
      expire: () => { active = false; },
      settle: async (): Promise<{ failed: false } | { failed: true; error: unknown }> => {
        const outcomes = await Promise.allSettled(operations);
        const rejected = outcomes.find((outcome) => outcome.status === 'rejected');
        return rejected?.status === 'rejected'
          ? { failed: true, error: rejected.reason }
          : { failed: false };
      },
    };
  };

  return {
    execAsync: (sql) => enqueue(() => database.execAsync(sql)),
    runAsync: (sql, ...params) => enqueue(() => database.runAsync(sql, ...(params as never[]))),
    getFirstAsync: (sql, ...params) => enqueue(() => database.getFirstAsync(sql, ...(params as never[]))),
    getAllAsync: (sql, ...params) => enqueue(() => database.getAllAsync(sql, ...(params as never[]))),
    withExclusiveTransactionAsync: (task) => enqueue(async () => {
      await database.execAsync('BEGIN IMMEDIATE');
      const transaction = transactionAdapter();
      let taskFailed = false;
      let taskError: unknown;
      try {
        await task(transaction.adapter);
      } catch (error) {
        taskFailed = true;
        taskError = error;
      } finally {
        transaction.expire();
      }
      const operationOutcome = await transaction.settle();
      if (taskFailed || operationOutcome.failed) {
        try {
          await database.execAsync('ROLLBACK');
        } catch {
          poisoned = true;
          throw new Error('SQLITE_TRANSACTION_ROLLBACK_FAILED');
        }
        if (taskFailed) throw taskError;
        if (operationOutcome.failed) throw operationOutcome.error;
        throw new Error('SQLITE_TRANSACTION_FAILURE_UNAVAILABLE');
      }
      try {
        await database.execAsync('COMMIT');
      } catch {
        poisoned = true;
        throw new Error('SQLITE_TRANSACTION_COMMIT_FAILED');
      }
    }),
    closeAsync: async () => {
      if (closeState === 'CLOSED') return;
      if (closeState === 'CLOSING') throw new Error('SQLITE_CONNECTION_CLOSING');
      closeState = 'CLOSING';
      try {
        await append(() => database.closeAsync());
        closeState = 'CLOSED';
      } catch (error) {
        closeState = 'OPEN';
        throw error;
      }
    },
  };
}

export const expoSqlDatabaseOpener: SqlDatabaseOpener = {
  exists: async (databaseName) => new File(Paths.document, 'SQLite', databaseName).exists,
  // The encrypted vault owns one native connection for its entire lifetime.
  // Expo's cached connection and exclusive transaction helper can otherwise
  // create an unkeyed sibling handle for the same SQLCipher database.
  open: async (databaseName) => sqliteAdapter(await openDatabaseAsync(databaseName, { useNewConnection: true })),
};

async function vaultIdentity(companyId: string, principalId: string): Promise<string> {
  return Crypto.digestStringAsync(
    Crypto.CryptoDigestAlgorithm.SHA256,
    `neryth-vault-v1\u0000${companyId.toLowerCase()}\u0000${principalId.toLowerCase()}`,
    { encoding: Crypto.CryptoEncoding.HEX },
  );
}

const BOUNDED_BIOMETRIC_VAULT_ERRORS = new Set([
  'BIOMETRIC_CANCELLED',
  'BIOMETRIC_TIMEOUT',
  'BIOMETRIC_LOCKED_OUT',
  'BIOMETRIC_AUTHENTICATION_FAILED',
  'BIOMETRIC_KEY_INVALIDATED',
]);

function isBoundedBiometricVaultError(error: unknown): error is Error {
  return error instanceof Error && BOUNDED_BIOMETRIC_VAULT_ERRORS.has(error.message);
}

async function loadVaultKey(input: {
  databaseExists: boolean;
  keyName: string;
  secretStore: SecureSecretStore;
}): Promise<{ key: string; created: boolean }> {
  let key: string | null;
  try {
    key = await input.secretStore.get(input.keyName, 'VAULT_KEY');
  } catch (error) {
    if (isBoundedBiometricVaultError(error)) throw error;
    throw new VaultError('KEY_INVALIDATED', 'The device vault key is unavailable');
  }
  if (key === null) {
    if (input.databaseExists) throw new VaultError('KEY_MISSING', 'The existing vault key is missing');
    key = await createRandomHex(32);
    try {
      await input.secretStore.set(input.keyName, key, 'VAULT_KEY');
    } catch {
      throw new VaultError('KEY_INVALIDATED', 'The device vault key could not be stored');
    }
    return { key, created: true };
  }
  if (!/^[a-f0-9]{64}$/.test(key)) throw new VaultError('KEY_INVALIDATED', 'The device vault key is invalid');
  if (!input.databaseExists) {
    // Distinct from INTEGRITY_FAILED: the file is absent (for example after an
    // uninstall, which keeps the keychain), so no local data exists to protect.
    throw new VaultError('DATABASE_MISSING', 'The vault key exists but its encrypted database is missing');
  }
  return { key, created: false };
}

async function hardenOpenedVault(database: SqlDatabase, key: string): Promise<void> {
  try {
    // key is generated/read as exactly 64 lowercase hex characters above. No
    // caller-controlled text reaches this first SQL statement.
    await database.execAsync(`PRAGMA key = "x'${key}'"`);
    await database.getFirstAsync('SELECT count(*) AS table_count FROM sqlite_master');
    const cipher = await database.getFirstAsync<Record<string, SqlValue>>('PRAGMA cipher_version');
    const cipherVersion = cipher && Object.values(cipher)[0];
    if (typeof cipherVersion !== 'string' || cipherVersion.trim() === '') {
      throw new VaultError('SQLCIPHER_UNAVAILABLE', 'SQLCipher is unavailable in this native build');
    }
    const integrity = await database.getAllAsync<Record<string, SqlValue>>('PRAGMA cipher_integrity_check');
    if (integrity.length > 0 && integrity.some((row) => Object.values(row)[0] !== 'ok')) {
      throw new VaultError('INTEGRITY_FAILED', 'The encrypted vault failed its integrity check');
    }
    await database.execAsync('PRAGMA foreign_keys = ON');
    await database.execAsync('PRAGMA journal_mode = WAL');
    await database.execAsync('PRAGMA synchronous = FULL');
    await database.execAsync('PRAGMA busy_timeout = 5000');
  } catch (error) {
    if (error instanceof VaultError) throw error;
    // Never retain the native error as `cause`: SQLCipher errors may echo the
    // complete PRAGMA key statement.
    throw new VaultError('INVALID_KEY', 'SQLCipher could not unlock the device vault');
  }
}

export type OpenVaultInput = {
  companyId: string;
  principalId: string;
  secretStore?: SecureSecretStore;
  vaultOpeningAuthority?: VaultOpeningAuthority;
  databaseOpener?: SqlDatabaseOpener;
  checkpoint?: (name: string) => Promise<void>;
};

export type PrincipalVaultSession = {
  database: SqlDatabase;
  databaseName: string;
  vaultId: string;
  scope: { companyId: string; principalId: string };
  lock: () => Promise<void>;
};

const VAULT_OPENING_AUTHORITY_TOKEN = {};

/** Opaque identity shared by the vault opener and its security consumer. */
export class VaultOpeningAuthority {
  private readonly nominalBrand!: void;

  private constructor(token: typeof VAULT_OPENING_AUTHORITY_TOKEN) {
    if (token !== VAULT_OPENING_AUTHORITY_TOKEN) throw new Error('VAULT_OPENING_AUTHORITY_INVALID');
  }

  static create(token: typeof VAULT_OPENING_AUTHORITY_TOKEN): VaultOpeningAuthority {
    return new VaultOpeningAuthority(token);
  }
}

export function createVaultOpeningAuthority(): VaultOpeningAuthority {
  return VaultOpeningAuthority.create(VAULT_OPENING_AUTHORITY_TOKEN);
}

// The object returned by the real open path is the only acceptable vault
// authority for security-layer adoption.  The brand and one-shot consumption
// state never leave this module.
const openedPrincipalVaultSessions = new WeakSet<object>();
const openedPrincipalVaultSessionMetadata = new WeakMap<object, {
  secretStore: SecureSecretStore;
  vaultOpeningAuthority?: VaultOpeningAuthority;
}>();
const consumedOpenedPrincipalVaultSessions = new WeakSet<object>();

export function isOpenedPrincipalVaultSession(value: unknown): value is PrincipalVaultSession {
  return typeof value === 'object' && value !== null
    && openedPrincipalVaultSessions.has(value);
}

export function consumeOpenedPrincipalVaultSession(value: unknown, expected: {
  expectedSecretStore: SecureSecretStore;
  expectedAuthority: VaultOpeningAuthority;
}): PrincipalVaultSession {
  if (!isOpenedPrincipalVaultSession(value)) {
    throw new Error('VAULT_SESSION_PROOF_REQUIRED');
  }
  if (consumedOpenedPrincipalVaultSessions.has(value)) {
    throw new Error('VAULT_SESSION_PROOF_REPLAY');
  }
  const metadata = openedPrincipalVaultSessionMetadata.get(value);
  if (!metadata
    || metadata.secretStore !== expected.expectedSecretStore
    || metadata.vaultOpeningAuthority !== expected.expectedAuthority) {
    throw new Error('VAULT_SESSION_OWNER_MISMATCH');
  }
  consumedOpenedPrincipalVaultSessions.add(value);
  return value;
}

const vaultGenerations = new Map<string, number>();
type ActiveVault = { database: SqlDatabase; generation: number; closeState: 'OPEN' | 'CLOSE_FAILED' };
const activeVaults = new Map<string, ActiveVault>();
const confirmedClosedDatabases = new WeakSet<object>();
const vaultMutexTails = new Map<string, Promise<void>>();

async function withVaultMutex<T>(vaultId: string, task: () => Promise<T>): Promise<T> {
  const prior = vaultMutexTails.get(vaultId) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => { release = resolve; });
  const tail = prior.then(() => current);
  vaultMutexTails.set(vaultId, tail);
  await prior;
  try {
    return await task();
  } finally {
    release();
    if (vaultMutexTails.get(vaultId) === tail) vaultMutexTails.delete(vaultId);
  }
}

async function confirmNativeVaultClose(vaultId: string, active: ActiveVault): Promise<void> {
  vaultGenerations.set(vaultId, Math.max(vaultGenerations.get(vaultId) ?? 0, active.generation + 1));
  try {
    await active.database.closeAsync();
  } catch {
    active.closeState = 'CLOSE_FAILED';
    activeVaults.set(vaultId, active);
    throw new VaultError('CLOSE_FAILED', 'The encrypted vault native handle could not be closed');
  }
  confirmedClosedDatabases.add(active.database as object);
  if (activeVaults.get(vaultId)?.database === active.database) activeVaults.delete(vaultId);
}

function guardedDatabase(database: SqlDatabase, vaultId: string, generation: number, closable = true): SqlDatabase {
  const assertCurrent = () => {
    if (vaultGenerations.get(vaultId) !== generation) throw new Error('STALE_VAULT_HANDLE');
  };
  const guarded = async <T>(task: () => Promise<T>): Promise<T> => {
    assertCurrent();
    const result = await task();
    assertCurrent();
    return result;
  };
  return {
    execAsync: (sql) => guarded(() => database.execAsync(sql)),
    runAsync: (sql, ...params) => guarded(() => database.runAsync(sql, ...params)),
    getFirstAsync: (sql, ...params) => guarded(() => database.getFirstAsync(sql, ...params)),
    getAllAsync: (sql, ...params) => guarded(() => database.getAllAsync(sql, ...params)),
    withExclusiveTransactionAsync: async (task) => {
      assertCurrent();
      return database.withExclusiveTransactionAsync(async (transaction) => {
        assertCurrent();
        await task(guardedDatabase(transaction, vaultId, generation, false));
        assertCurrent();
      });
    },
    closeAsync: async () => {
      if (!closable) throw new Error('TRANSACTION_HANDLE_CLOSE_FORBIDDEN');
      return guarded(() => database.closeAsync());
    },
  };
}

async function openResolvedVault(input: {
  vaultId: string;
  databaseName: string;
  keyName: string;
  expectedScope?: { companyId: string; principalId: string };
  secretStore: SecureSecretStore;
  databaseOpener: SqlDatabaseOpener;
  vaultOpeningAuthority?: VaultOpeningAuthority;
  checkpoint?: (name: string) => Promise<void>;
}): Promise<PrincipalVaultSession> {
  const { vaultId, databaseName, secretStore, databaseOpener } = input;
  return withVaultMutex(vaultId, async () => {
    const previous = activeVaults.get(vaultId);
    if (previous) {
      await confirmNativeVaultClose(vaultId, previous);
    }
    const databaseExists = await databaseOpener.exists(databaseName);
    if (!databaseExists && !input.expectedScope) {
      throw new VaultError('KEY_MISSING', 'The active encrypted vault is unavailable');
    }
    const { key } = await loadVaultKey({ databaseExists, keyName: input.keyName, secretStore });
    let database: SqlDatabase;
    try {
      database = await databaseOpener.open(databaseName);
      confirmedClosedDatabases.delete(database as object);
    } catch {
      throw new VaultError('INTEGRITY_FAILED', 'The encrypted vault could not be opened');
    }
    try {
      await hardenOpenedVault(database, key);
      const metaTable = await database.getFirstAsync<{ table_count: number }>(
        "SELECT count(*) AS table_count FROM sqlite_master WHERE type='table' AND name='vault_meta'",
      );
      let scope = (metaTable?.table_count ?? 0) > 0
        ? await database.getFirstAsync<{
          company_id: string;
          principal_id: string;
          vault_id: string;
          schema_version: number;
        }>('SELECT company_id, principal_id, vault_id, schema_version FROM vault_meta WHERE singleton = 1')
        : null;
      if (scope && (scope.vault_id !== vaultId
        || (input.expectedScope && (scope.company_id !== input.expectedScope.companyId
          || scope.principal_id !== input.expectedScope.principalId)))) {
        // Scope must be verified before migrations. Candidate scanning may open
        // another principal's opaque slot, but it must never mutate that vault.
        throw new VaultError('VAULT_SCOPE_MISMATCH', 'The encrypted vault belongs to another principal scope');
      }
      await migrateVault(database, input.checkpoint);
      scope ??= await database.getFirstAsync<{
        company_id: string;
        principal_id: string;
        vault_id: string;
        schema_version: number;
      }>('SELECT company_id, principal_id, vault_id, schema_version FROM vault_meta WHERE singleton = 1');
      if (scope === null) {
        if (!input.expectedScope) throw new VaultError('VAULT_SCOPE_MISMATCH', 'The active vault scope is unavailable');
        const now = new Date().toISOString();
        await database.runAsync(
          `INSERT INTO vault_meta(singleton, vault_id, company_id, principal_id, schema_version, created_at, updated_at)
           VALUES (1, ?, ?, ?, ?, ?, ?)`,
          vaultId, input.expectedScope.companyId, input.expectedScope.principalId, VAULT_MIGRATIONS.length, now, now,
        );
      } else if (scope.schema_version > VAULT_MIGRATIONS.length) {
        throw new VaultError('MIGRATION_BLOCKED', 'The vault schema is newer than this application');
      } else if (scope.schema_version < VAULT_MIGRATIONS.length) {
        await database.runAsync(
          'UPDATE vault_meta SET schema_version=?, updated_at=? WHERE singleton=1 AND schema_version=?',
          VAULT_MIGRATIONS.length, new Date().toISOString(), scope.schema_version,
        );
      }
      const generation = (vaultGenerations.get(vaultId) ?? 0) + 1;
      vaultGenerations.set(vaultId, generation);
      const active: ActiveVault = { database, generation, closeState: 'OPEN' };
      activeVaults.set(vaultId, active);
      let closed = false;
      const session: PrincipalVaultSession = {
        database: guardedDatabase(database, vaultId, generation, false), databaseName, vaultId,
        scope: scope
          ? { companyId: scope.company_id, principalId: scope.principal_id }
          : input.expectedScope!,
        lock: async () => withVaultMutex(vaultId, async () => {
          if (closed) return;
          if (confirmedClosedDatabases.has(database as object)) {
            closed = true;
            return;
          }
          const current = activeVaults.get(vaultId);
          if (!current || current.database !== database) {
            throw new VaultError('CLOSE_FAILED', 'The encrypted vault close state is indeterminate');
          }
          await confirmNativeVaultClose(vaultId, current);
          closed = true;
        }),
      };
      openedPrincipalVaultSessions.add(session);
      openedPrincipalVaultSessionMetadata.set(session, {
        secretStore,
        ...(input.vaultOpeningAuthority ? { vaultOpeningAuthority: input.vaultOpeningAuthority } : {}),
      });
      return session;
    } catch (error) {
      try {
        await database.closeAsync();
        confirmedClosedDatabases.add(database as object);
      } catch {
        const generation = (vaultGenerations.get(vaultId) ?? 0) + 1;
        vaultGenerations.set(vaultId, generation);
        activeVaults.set(vaultId, { database, generation, closeState: 'CLOSE_FAILED' });
        throw new VaultError('CLOSE_FAILED', 'The failed vault open left an unclosed native handle');
      }
      throw error;
    }
  });
}

export async function openPrincipalVault(input: OpenVaultInput): Promise<PrincipalVaultSession> {
  const secretStore = input.secretStore ?? expoSecureSecretStore;
  const databaseOpener = input.databaseOpener ?? expoSqlDatabaseOpener;
  const vaultId = await vaultIdentity(input.companyId, input.principalId);
  return openResolvedVault({
    vaultId,
    databaseName: `neryth-${vaultId}.db`,
    keyName: await scopedSecretName('VAULT_KEY', input.companyId, input.principalId),
    expectedScope: { companyId: input.companyId, principalId: input.principalId },
    secretStore,
    ...(input.vaultOpeningAuthority ? { vaultOpeningAuthority: input.vaultOpeningAuthority } : {}),
    databaseOpener,
    ...(input.checkpoint ? { checkpoint: input.checkpoint } : {}),
  });
}

export async function openOpaquePrincipalVault(input: {
  slot: string;
  expectedScope?: { companyId: string; principalId: string };
  secretStore?: SecureSecretStore;
  vaultOpeningAuthority?: VaultOpeningAuthority;
  databaseOpener?: SqlDatabaseOpener;
  checkpoint?: (name: string) => Promise<void>;
}): Promise<PrincipalVaultSession> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.slot)) {
    throw new VaultError('VAULT_SCOPE_MISMATCH', 'The opaque vault slot is invalid');
  }
  return openResolvedVault({
    vaultId: input.slot,
    databaseName: `neryth-slot-${input.slot}.db`,
    keyName: `neryth.vault-slot.${input.slot}`,
    ...(input.expectedScope ? { expectedScope: input.expectedScope } : {}),
    secretStore: input.secretStore ?? expoSecureSecretStore,
    ...(input.vaultOpeningAuthority ? { vaultOpeningAuthority: input.vaultOpeningAuthority } : {}),
    databaseOpener: input.databaseOpener ?? expoSqlDatabaseOpener,
    ...(input.checkpoint ? { checkpoint: input.checkpoint } : {}),
  });
}
