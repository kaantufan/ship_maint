import * as Crypto from 'expo-crypto';
import { File, Paths } from 'expo-file-system';
import { openDatabaseAsync, type SQLiteDatabase } from 'expo-sqlite';
import { createRandomHex, scopedSecretName, type SecureSecretStore } from '@/security/secureStore';
import { expoSecureSecretStore } from '@/security/secureStore';
import { VaultError } from './errors';
import { migrateVault, VAULT_MIGRATIONS } from './migrations';
import type { SqlDatabase, SqlDatabaseOpener, SqlValue } from './types';

function sqliteAdapter(database: SQLiteDatabase): SqlDatabase {
  return {
    execAsync: (sql) => database.execAsync(sql),
    runAsync: (sql, ...params) => database.runAsync(sql, ...(params as never[])),
    getFirstAsync: (sql, ...params) => database.getFirstAsync(sql, ...(params as never[])),
    getAllAsync: (sql, ...params) => database.getAllAsync(sql, ...(params as never[])),
    withExclusiveTransactionAsync: async (task) => {
      await database.withExclusiveTransactionAsync(async (transaction) => task(sqliteAdapter(transaction)));
    },
    closeAsync: () => database.closeAsync(),
  };
}

export const expoSqlDatabaseOpener: SqlDatabaseOpener = {
  exists: async (databaseName) => new File(Paths.document, 'SQLite', databaseName).exists,
  open: async (databaseName) => sqliteAdapter(await openDatabaseAsync(databaseName)),
};

async function vaultIdentity(companyId: string, principalId: string): Promise<string> {
  return Crypto.digestStringAsync(
    Crypto.CryptoDigestAlgorithm.SHA256,
    `neryth-vault-v1\u0000${companyId.toLowerCase()}\u0000${principalId.toLowerCase()}`,
    { encoding: Crypto.CryptoEncoding.HEX },
  );
}

async function loadVaultKey(input: {
  databaseExists: boolean;
  keyName: string;
  secretStore: SecureSecretStore;
}): Promise<{ key: string; created: boolean }> {
  let key: string | null;
  try {
    key = await input.secretStore.get(input.keyName, 'VAULT_KEY');
  } catch (cause) {
    throw new VaultError('KEY_INVALIDATED', 'The device vault key is unavailable', { cause });
  }
  if (key === null) {
    if (input.databaseExists) throw new VaultError('KEY_MISSING', 'The existing vault key is missing');
    key = await createRandomHex(32);
    try {
      await input.secretStore.set(input.keyName, key, 'VAULT_KEY');
    } catch (cause) {
      throw new VaultError('KEY_INVALIDATED', 'The device vault key could not be stored', { cause });
    }
    return { key, created: true };
  }
  if (!/^[a-f0-9]{64}$/.test(key)) throw new VaultError('KEY_INVALIDATED', 'The device vault key is invalid');
  if (!input.databaseExists) {
    throw new VaultError('INTEGRITY_FAILED', 'The vault key exists but its encrypted database is missing');
  }
  return { key, created: false };
}

async function hardenOpenedVault(database: SqlDatabase, key: string): Promise<void> {
  // key is generated/read as exactly 64 lowercase hex characters above. No
  // caller-controlled text reaches this first SQL statement.
  await database.execAsync(`PRAGMA key = "x'${key}'"`);
  try {
    await database.getFirstAsync('SELECT count(*) AS table_count FROM sqlite_master');
  } catch (cause) {
    throw new VaultError('INVALID_KEY', 'SQLCipher could not unlock the device vault', { cause });
  }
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
}

export type OpenVaultInput = {
  companyId: string;
  principalId: string;
  secretStore?: SecureSecretStore;
  databaseOpener?: SqlDatabaseOpener;
  checkpoint?: (name: string) => Promise<void>;
};

const vaultGenerations = new Map<string, number>();

function guardedDatabase(database: SqlDatabase, vaultId: string, generation: number): SqlDatabase {
  const assertCurrent = () => {
    if (vaultGenerations.get(vaultId) !== generation) throw new Error('STALE_VAULT_HANDLE');
  };
  return {
    execAsync: async (sql) => { assertCurrent(); return database.execAsync(sql); },
    runAsync: async (sql, ...params) => { assertCurrent(); return database.runAsync(sql, ...params); },
    getFirstAsync: async (sql, ...params) => { assertCurrent(); return database.getFirstAsync(sql, ...params); },
    getAllAsync: async (sql, ...params) => { assertCurrent(); return database.getAllAsync(sql, ...params); },
    withExclusiveTransactionAsync: async (task) => {
      assertCurrent();
      return database.withExclusiveTransactionAsync(async (transaction) => {
        assertCurrent();
        return task(transaction);
      });
    },
    closeAsync: async () => { assertCurrent(); return database.closeAsync(); },
  };
}

export async function openPrincipalVault(input: OpenVaultInput): Promise<{
  database: SqlDatabase;
  databaseName: string;
  vaultId: string;
  lock: () => Promise<void>;
}> {
  const secretStore = input.secretStore ?? expoSecureSecretStore;
  const databaseOpener = input.databaseOpener ?? expoSqlDatabaseOpener;
  const vaultId = await vaultIdentity(input.companyId, input.principalId);
  const databaseName = `neryth-${vaultId}.db`;
  const databaseExists = await databaseOpener.exists(databaseName);
  const keyName = await scopedSecretName('VAULT_KEY', input.companyId, input.principalId);
  const { key } = await loadVaultKey({ databaseExists, keyName, secretStore });
  const database = await databaseOpener.open(databaseName);
  try {
    await hardenOpenedVault(database, key);
    await migrateVault(database, input.checkpoint);
    const scope = await database.getFirstAsync<{ company_id: string; principal_id: string; vault_id: string; schema_version: number }>(
      'SELECT company_id, principal_id, vault_id, schema_version FROM vault_meta WHERE singleton = 1',
    );
    if (scope === null) {
      const now = new Date().toISOString();
      await database.runAsync(
        `INSERT INTO vault_meta(singleton, vault_id, company_id, principal_id, schema_version, created_at, updated_at)
         VALUES (1, ?, ?, ?, ?, ?, ?)`,
        vaultId,
        input.companyId,
        input.principalId,
        VAULT_MIGRATIONS.length,
        now,
        now,
      );
    } else if (scope.vault_id !== vaultId
      || scope.company_id !== input.companyId
      || scope.principal_id !== input.principalId) {
      throw new VaultError('VAULT_SCOPE_MISMATCH', 'The encrypted vault belongs to another principal scope');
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
    const guarded = guardedDatabase(database, vaultId, generation);
    return {
      database: guarded,
      databaseName,
      vaultId,
      lock: async () => {
        if (vaultGenerations.get(vaultId) !== generation) return;
        vaultGenerations.set(vaultId, generation + 1);
        await database.closeAsync();
      },
    };
  } catch (error) {
    await database.closeAsync().catch(() => undefined);
    throw error;
  }
}
