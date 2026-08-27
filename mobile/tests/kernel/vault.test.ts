import { migrateVault, VAULT_MIGRATIONS } from '@/db/migrations';
import { expoSqlDatabaseOpener, openOpaquePrincipalVault, openPrincipalVault } from '@/db/vault';
import type { SqlDatabase } from '@/db/types';
import { openDatabaseAsync } from 'expo-sqlite';
import { DatabaseSync } from 'node:sqlite';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

function nativeSqliteDouble() {
  const calls: string[] = [];
  const database = {
    execAsync: jest.fn(async (sql: string) => { calls.push(`exec:${sql}`); }),
    runAsync: jest.fn(async (sql: string) => {
      calls.push(`run:${sql}`);
      return { changes: 1, lastInsertRowId: 1 };
    }),
    getFirstAsync: jest.fn(async (sql: string) => { calls.push(`first:${sql}`); return null; }),
    getAllAsync: jest.fn(async (sql: string) => { calls.push(`all:${sql}`); return []; }),
    withExclusiveTransactionAsync: jest.fn(async () => {
      throw new Error('UNKEYED_EXCLUSIVE_CHILD_CONNECTION');
    }),
    closeAsync: jest.fn(async () => { calls.push('close'); }),
  };
  return { calls, database };
}

class FakeDatabase implements SqlDatabase {
  calls: string[] = [];
  journal = new Map<number, { checksum: string; state: string }>();
  scope: { company_id: string; principal_id: string; vault_id: string; schema_version: number } | null = null;
  failMaster = false;
  async execAsync(sql: string) { this.calls.push(`exec:${sql}`); }
  async runAsync(sql: string, ...params: any[]) {
    this.calls.push(`run:${sql}`);
    if (sql.includes('INSERT INTO migration_journal')) this.journal.set(params[0], { checksum: params[1], state: 'STARTED' });
    if (sql.includes("UPDATE migration_journal SET state = 'APPLIED'")) {
      const row = this.journal.get(params[1]);
      if (row && row.checksum === params[2]) row.state = 'APPLIED';
    }
    if (sql.includes('INSERT INTO vault_meta')) this.scope = { vault_id: params[0], company_id: params[1], principal_id: params[2], schema_version: params[3] };
    return { changes: 1, lastInsertRowId: 0 };
  }
  async getFirstAsync<T>(sql: string, ...params: any[]): Promise<T | null> {
    this.calls.push(`first:${sql}`);
    if (sql.includes('sqlite_master') && this.failMaster) throw new Error('file is not a database');
    if (sql.includes('sqlite_master')) return { table_count: this.scope ? 1 : 0 } as T;
    if (sql.includes('cipher_version')) return { cipher_version: '4.6.1' } as T;
    if (sql.includes('migration_journal')) return (this.journal.get(params[0]) ?? null) as T | null;
    if (sql.includes('vault_meta')) return this.scope as T | null;
    return null;
  }
  async getAllAsync<T>(sql: string): Promise<T[]> { this.calls.push(`all:${sql}`); return [{ cipher_integrity_check: 'ok' }] as T[]; }
  async withExclusiveTransactionAsync(task: (database: SqlDatabase) => Promise<void>) { this.calls.push('tx:start'); await task(this); this.calls.push('tx:commit'); }
  async closeAsync() { this.calls.push('close'); }
}

const scope = {
  companyId: '00000000-0000-4000-8000-000000000001',
  principalId: '00000000-0000-4000-8000-000000000002',
};

describe('SQLCipher vault', () => {
  it('opens a dedicated native connection and transacts on the same keyed handle', async () => {
    const native = nativeSqliteDouble();
    const openMock = openDatabaseAsync as jest.MockedFunction<typeof openDatabaseAsync>;
    openMock.mockReset();
    openMock.mockResolvedValue(native.database as never);

    const database = await expoSqlDatabaseOpener.open('encrypted.db');
    await database.execAsync('PRAGMA key = REDACTED');
    await database.withExclusiveTransactionAsync(async (transaction) => {
      await transaction.runAsync('INSERT INTO evidence(id) VALUES (?)', 'evidence-1');
    });

    expect(openMock).toHaveBeenCalledWith('encrypted.db', { useNewConnection: true });
    expect(native.database.withExclusiveTransactionAsync).not.toHaveBeenCalled();
    expect(native.calls).toEqual([
      'exec:PRAGMA key = REDACTED',
      'exec:BEGIN IMMEDIATE',
      'run:INSERT INTO evidence(id) VALUES (?)',
      'exec:COMMIT',
    ]);
  });

  it('serializes outside operations behind a same-handle transaction without self-deadlock', async () => {
    const native = nativeSqliteDouble();
    const transactionStarted = deferred();
    const releaseTransaction = deferred();
    native.database.runAsync.mockImplementation(async (sql: string) => {
      native.calls.push(`run:${sql}`);
      transactionStarted.resolve();
      await releaseTransaction.promise;
      return { changes: 1, lastInsertRowId: 1 };
    });
    const openMock = openDatabaseAsync as jest.MockedFunction<typeof openDatabaseAsync>;
    openMock.mockReset();
    openMock.mockResolvedValue(native.database as never);
    const database = await expoSqlDatabaseOpener.open('serialized.db');

    const transaction = database.withExclusiveTransactionAsync(async (handle) => {
      await handle.runAsync('UPDATE evidence SET state=?', 'COMMITTED');
    });
    await transactionStarted.promise;
    const outsideRead = database.getFirstAsync('SELECT state FROM evidence');
    await Promise.resolve();
    expect(native.calls).not.toContain('first:SELECT state FROM evidence');

    releaseTransaction.resolve();
    await transaction;
    await outsideRead;
    expect(native.calls).toEqual([
      'exec:BEGIN IMMEDIATE',
      'run:UPDATE evidence SET state=?',
      'exec:COMMIT',
      'first:SELECT state FROM evidence',
    ]);
  });

  it('queues native close behind an active transaction and rejects new work after close admission', async () => {
    const native = nativeSqliteDouble();
    const transactionStarted = deferred();
    const releaseTransaction = deferred();
    native.database.runAsync.mockImplementation(async (sql: string) => {
      native.calls.push(`run:${sql}`);
      transactionStarted.resolve();
      await releaseTransaction.promise;
      return { changes: 1, lastInsertRowId: 1 };
    });
    const openMock = openDatabaseAsync as jest.MockedFunction<typeof openDatabaseAsync>;
    openMock.mockReset();
    openMock.mockResolvedValue(native.database as never);
    const database = await expoSqlDatabaseOpener.open('close-serialized.db');

    const transaction = database.withExclusiveTransactionAsync(async (handle) => {
      await handle.runAsync('UPDATE evidence SET state=?', 'COMMITTED');
    });
    await transactionStarted.promise;
    const close = database.closeAsync();
    await expect(database.getFirstAsync('SELECT 1')).rejects.toThrow('SQLITE_CONNECTION_CLOSING');
    expect(native.calls).not.toContain('close');

    releaseTransaction.resolve();
    await transaction;
    await close;
    expect(native.calls).toEqual([
      'exec:BEGIN IMMEDIATE',
      'run:UPDATE evidence SET state=?',
      'exec:COMMIT',
      'close',
    ]);
  });

  it('rolls back a failed same-handle transaction and preserves the task failure', async () => {
    const native = nativeSqliteDouble();
    const openMock = openDatabaseAsync as jest.MockedFunction<typeof openDatabaseAsync>;
    openMock.mockReset();
    openMock.mockResolvedValue(native.database as never);
    const database = await expoSqlDatabaseOpener.open('rollback.db');
    const taskFailure = new Error('WRITE_REJECTED');

    await expect(database.withExclusiveTransactionAsync(async (transaction) => {
      await transaction.runAsync('INSERT INTO evidence(id) VALUES (?)', 'evidence-2');
      throw taskFailure;
    })).rejects.toBe(taskFailure);

    expect(native.calls).toEqual([
      'exec:BEGIN IMMEDIATE',
      'run:INSERT INTO evidence(id) VALUES (?)',
      'exec:ROLLBACK',
    ]);
  });

  it('poisons a handle after rollback failure while still allowing bounded native close', async () => {
    const native = nativeSqliteDouble();
    native.database.execAsync.mockImplementation(async (sql: string) => {
      native.calls.push(`exec:${sql}`);
      if (sql === 'ROLLBACK') throw new Error('native failure may contain sensitive SQL');
    });
    const openMock = openDatabaseAsync as jest.MockedFunction<typeof openDatabaseAsync>;
    openMock.mockReset();
    openMock.mockResolvedValue(native.database as never);
    const database = await expoSqlDatabaseOpener.open('poisoned.db');

    await expect(database.withExclusiveTransactionAsync(async () => {
      throw new Error('TASK_FAILED');
    })).rejects.toThrow('SQLITE_TRANSACTION_ROLLBACK_FAILED');
    await expect(database.getFirstAsync('SELECT 1')).rejects.toThrow('SQLITE_TRANSACTION_STATE_INDETERMINATE');
    await database.closeAsync();

    expect(native.calls).toEqual(['exec:BEGIN IMMEDIATE', 'exec:ROLLBACK', 'close']);
  });

  it('expires a retained transaction handle after its callback completes', async () => {
    const native = nativeSqliteDouble();
    const openMock = openDatabaseAsync as jest.MockedFunction<typeof openDatabaseAsync>;
    openMock.mockReset();
    openMock.mockResolvedValue(native.database as never);
    const database = await expoSqlDatabaseOpener.open('expired-transaction.db');
    let retained: SqlDatabase | undefined;

    await database.withExclusiveTransactionAsync(async (transaction) => {
      retained = transaction;
      await transaction.runAsync('INSERT INTO evidence(id) VALUES (?)', 'inside');
    });

    await expect(retained!.runAsync('INSERT INTO evidence(id) VALUES (?)', 'outside'))
      .rejects.toThrow('TRANSACTION_HANDLE_EXPIRED');
    expect(native.calls).toEqual([
      'exec:BEGIN IMMEDIATE',
      'run:INSERT INTO evidence(id) VALUES (?)',
      'exec:COMMIT',
    ]);
  });

  it('drains an unawaited transaction operation before committing', async () => {
    const native = nativeSqliteDouble();
    const operationStarted = deferred();
    const releaseOperation = deferred();
    native.database.runAsync.mockImplementation(async (sql: string) => {
      native.calls.push(`run:${sql}`);
      operationStarted.resolve();
      await releaseOperation.promise;
      return { changes: 1, lastInsertRowId: 1 };
    });
    const openMock = openDatabaseAsync as jest.MockedFunction<typeof openDatabaseAsync>;
    openMock.mockReset();
    openMock.mockResolvedValue(native.database as never);
    const database = await expoSqlDatabaseOpener.open('drain-unawaited.db');

    const transaction = database.withExclusiveTransactionAsync(async (handle) => {
      void handle.runAsync('INSERT INTO evidence(id) VALUES (?)', 'unawaited');
    });
    await operationStarted.promise;
    expect(native.calls).not.toContain('exec:COMMIT');

    releaseOperation.resolve();
    await transaction;
    expect(native.calls).toEqual([
      'exec:BEGIN IMMEDIATE',
      'run:INSERT INTO evidence(id) VALUES (?)',
      'exec:COMMIT',
    ]);
  });

  it('rolls back when an unawaited transaction operation rejects', async () => {
    const native = nativeSqliteDouble();
    const writeFailure = new Error('UNAWAITED_WRITE_FAILED');
    native.database.runAsync.mockImplementation(async (sql: string) => {
      native.calls.push(`run:${sql}`);
      throw writeFailure;
    });
    const openMock = openDatabaseAsync as jest.MockedFunction<typeof openDatabaseAsync>;
    openMock.mockReset();
    openMock.mockResolvedValue(native.database as never);
    const database = await expoSqlDatabaseOpener.open('reject-unawaited.db');

    await expect(database.withExclusiveTransactionAsync(async (handle) => {
      void handle.runAsync('INSERT INTO evidence(id) VALUES (?)', 'rejected');
    })).rejects.toBe(writeFailure);
    expect(native.calls).toEqual([
      'exec:BEGIN IMMEDIATE',
      'run:INSERT INTO evidence(id) VALUES (?)',
      'exec:ROLLBACK',
    ]);
  });

  it('rolls back even when a transaction rejects with undefined', async () => {
    const native = nativeSqliteDouble();
    native.database.runAsync.mockImplementation(async (sql: string) => {
      native.calls.push(`run:${sql}`);
      return Promise.reject(undefined);
    });
    const openMock = openDatabaseAsync as jest.MockedFunction<typeof openDatabaseAsync>;
    openMock.mockReset();
    openMock.mockResolvedValue(native.database as never);
    const database = await expoSqlDatabaseOpener.open('undefined-rejection.db');

    let rejectionObserved = false;
    try {
      await database.withExclusiveTransactionAsync(async (handle) => {
        void handle.runAsync('INSERT INTO evidence(id) VALUES (?)', 'undefined-rejection');
      });
    } catch (error) {
      rejectionObserved = true;
      expect(error).toBeUndefined();
    }
    expect(rejectionObserved).toBe(true);
    expect(native.calls).toEqual([
      'exec:BEGIN IMMEDIATE',
      'run:INSERT INTO evidence(id) VALUES (?)',
      'exec:ROLLBACK',
    ]);
  });

  it('rolls back an unawaited forbidden transaction-handle operation', async () => {
    const native = nativeSqliteDouble();
    const openMock = openDatabaseAsync as jest.MockedFunction<typeof openDatabaseAsync>;
    openMock.mockReset();
    openMock.mockResolvedValue(native.database as never);
    const database = await expoSqlDatabaseOpener.open('forbidden-handle-operation.db');

    await expect(database.withExclusiveTransactionAsync(async (handle) => {
      void handle.closeAsync();
    })).rejects.toThrow('TRANSACTION_HANDLE_CLOSE_FORBIDDEN');
    expect(native.calls).toEqual(['exec:BEGIN IMMEDIATE', 'exec:ROLLBACK']);
  });

  it('does not let a retained handle bypass a poisoned connection', async () => {
    const native = nativeSqliteDouble();
    native.database.execAsync.mockImplementation(async (sql: string) => {
      native.calls.push(`exec:${sql}`);
      if (sql === 'ROLLBACK') throw new Error('sensitive native rollback failure');
    });
    const openMock = openDatabaseAsync as jest.MockedFunction<typeof openDatabaseAsync>;
    openMock.mockReset();
    openMock.mockResolvedValue(native.database as never);
    const database = await expoSqlDatabaseOpener.open('expired-poisoned.db');
    let retained: SqlDatabase | undefined;

    await expect(database.withExclusiveTransactionAsync(async (transaction) => {
      retained = transaction;
      throw new Error('TASK_FAILED');
    })).rejects.toThrow('SQLITE_TRANSACTION_ROLLBACK_FAILED');
    await expect(retained!.getFirstAsync('SELECT secret FROM evidence'))
      .rejects.toThrow('TRANSACTION_HANDLE_EXPIRED');
    expect(native.calls).toEqual(['exec:BEGIN IMMEDIATE', 'exec:ROLLBACK']);
  });

  it('isolates two tenant principals behind unrelated opaque vault slots without scope metadata in secret names', async () => {
    const firstScope = scope;
    const secondScope = {
      companyId: '00000000-0000-4000-8000-000000000011',
      principalId: '00000000-0000-4000-8000-000000000012',
    };
    const slots = [
      '10000000-0000-4000-8000-000000000001',
      '10000000-0000-4000-8000-000000000002',
    ];
    const databases = new Map<string, FakeDatabase>();
    const secrets = new Map<string, string>();
    const secretNames: string[] = [];
    const secretStore = {
      get: async (name: string) => secrets.get(name) ?? null,
      set: async (name: string, value: string) => { secretNames.push(name); secrets.set(name, value); },
      remove: jest.fn(),
    };
    const databaseOpener = {
      exists: async () => false,
      open: async (databaseName: string) => {
        const database = new FakeDatabase();
        databases.set(databaseName, database);
        return database;
      },
    };
    const first = await openOpaquePrincipalVault({
      slot: slots[0]!, expectedScope: firstScope, secretStore, databaseOpener,
    });
    await first.lock();
    const second = await openOpaquePrincipalVault({
      slot: slots[1]!, expectedScope: secondScope, secretStore, databaseOpener,
    });
    expect(first.scope).toEqual(firstScope);
    expect(second.scope).toEqual(secondScope);
    expect(first.databaseName).not.toContain(firstScope.companyId);
    expect(second.databaseName).not.toContain(secondScope.principalId);
    expect(secretNames).toEqual(slots.map((slot) => `neryth.vault-slot.${slot}`));
    expect(secretNames.join('|')).not.toContain(firstScope.companyId);
    expect(secretNames.join('|')).not.toContain(secondScope.principalId);
    expect(databases.size).toBe(2);
    await second.lock();
  });

  it('never creates a key or opens an existing DB when its key is missing', async () => {
    const database = new FakeDatabase();
    const store = { get: jest.fn().mockResolvedValue(null), set: jest.fn(), remove: jest.fn() };
    const opener = { exists: jest.fn().mockResolvedValue(true), open: jest.fn().mockResolvedValue(database) };
    await expect(openPrincipalVault({ ...scope, secretStore: store, databaseOpener: opener })).rejects.toMatchObject({ code: 'KEY_MISSING' });
    expect(store.set).not.toHaveBeenCalled();
    expect(opener.open).not.toHaveBeenCalled();
  });

  it('rejects a foreign opaque-slot scope before running any migration against that principal vault', async () => {
    const slot = '10000000-0000-4000-8000-000000000009';
    const database = new FakeDatabase();
    database.scope = {
      vault_id: slot,
      company_id: '00000000-0000-4000-8000-000000000091',
      principal_id: '00000000-0000-4000-8000-000000000092',
      schema_version: 1,
    };
    await expect(openOpaquePrincipalVault({
      slot,
      expectedScope: scope,
      secretStore: { get: async () => 'aa'.repeat(32), set: jest.fn(), remove: jest.fn() },
      databaseOpener: { exists: async () => true, open: async () => database },
    })).rejects.toMatchObject({ code: 'VAULT_SCOPE_MISMATCH' });
    expect(database.calls.some((call) => call.includes('migration_journal'))).toBe(false);
    expect(database.calls).not.toContain('tx:start');
    expect(database.calls).toContain('close');
  });

  it('distinguishes biometric invalidation from missing and does not reset', async () => {
    const cause = new Error('User interaction is not allowed');
    const store = { get: jest.fn().mockRejectedValue(cause), set: jest.fn(), remove: jest.fn() };
    await expect(openPrincipalVault({
      ...scope, secretStore: store, databaseOpener: { exists: async () => true, open: jest.fn() },
    })).rejects.toMatchObject({
      code: 'KEY_INVALIDATED',
      message: 'The device vault key is unavailable',
    });
    expect(store.set).not.toHaveBeenCalled();
  });

  it.each([
    'BIOMETRIC_CANCELLED',
    'BIOMETRIC_TIMEOUT',
    'BIOMETRIC_LOCKED_OUT',
    'BIOMETRIC_AUTHENTICATION_FAILED',
    'BIOMETRIC_KEY_INVALIDATED',
  ])('preserves the bounded biometric result %s across the opaque vault adapter', async (code) => {
    const cause = new Error(code);
    const store = { get: jest.fn().mockRejectedValue(cause), set: jest.fn(), remove: jest.fn() };
    const opener = { exists: jest.fn().mockResolvedValue(true), open: jest.fn() };

    await expect(openOpaquePrincipalVault({
      slot: '10000000-0000-4000-8000-000000000001',
      expectedScope: scope,
      secretStore: store,
      databaseOpener: opener,
    })).rejects.toBe(cause);
    expect(store.set).not.toHaveBeenCalled();
    expect(opener.open).not.toHaveBeenCalled();
  });

  it('does not silently recreate when a key exists but the encrypted DB is missing', async () => {
    const database = new FakeDatabase();
    const store = { get: jest.fn().mockResolvedValue('ef'.repeat(32)), set: jest.fn(), remove: jest.fn() };
    const opener = { exists: jest.fn().mockResolvedValue(false), open: jest.fn().mockResolvedValue(database) };
    await expect(openPrincipalVault({ ...scope, secretStore: store, databaseOpener: opener }))
      .rejects.toMatchObject({ code: 'INTEGRITY_FAILED', recoveryState: 'CORRUPT' });
    expect(store.set).not.toHaveBeenCalled();
    expect(opener.open).not.toHaveBeenCalled();
  });

  it('uses key as the first statement then probes SQLCipher and hardens in exact order', async () => {
    const database = new FakeDatabase();
    const result = await openPrincipalVault({
      ...scope,
      secretStore: { get: async () => 'ab'.repeat(32), set: jest.fn(), remove: jest.fn() },
      databaseOpener: { exists: async () => true, open: async () => database },
    });
    expect(database.calls[0]).toBe(`exec:PRAGMA key = "x'${'ab'.repeat(32)}'"`);
    const ordered = database.calls.filter((call) => /sqlite_master|cipher_version|cipher_integrity|foreign_keys|journal_mode|synchronous|busy_timeout/.test(call));
    expect(ordered.slice(0, 7).map((call) => call.match(/sqlite_master|cipher_version|cipher_integrity_check|foreign_keys|journal_mode|synchronous|busy_timeout/)?.[0]))
      .toEqual(['sqlite_master', 'cipher_version', 'cipher_integrity_check', 'foreign_keys', 'journal_mode', 'synchronous', 'busy_timeout']);
    await result.lock();
    await expect(result.database.getFirstAsync('SELECT 1')).rejects.toThrow('STALE_VAULT_HANDLE');
  });

  it('maps a wrong key to INVALID_KEY and closes without deleting', async () => {
    const database = new FakeDatabase(); database.failMaster = true;
    await expect(openPrincipalVault({
      ...scope,
      secretStore: { get: async () => 'cd'.repeat(32), set: jest.fn(), remove: jest.fn() },
      databaseOpener: { exists: async () => true, open: async () => database },
    })).rejects.toEqual(expect.objectContaining({ code: 'INVALID_KEY' }));
    expect(database.calls).toContain('close');
  });

  it('redacts native SQLCipher failures even when the native message echoes the key pragma', async () => {
    const database = new FakeDatabase();
    database.execAsync = async (sql: string) => { throw new Error(`native failure: ${sql}`); };
    const key = 'de'.repeat(32);
    let failure: unknown;
    try {
      await openPrincipalVault({
        ...scope,
        secretStore: { get: async () => key, set: jest.fn(), remove: jest.fn() },
        databaseOpener: { exists: async () => true, open: async () => database },
      });
    } catch (error) { failure = error; }
    expect(failure).toMatchObject({ code: 'INVALID_KEY' });
    expect(JSON.stringify(failure)).not.toContain(key);
    expect((failure as Error & { cause?: unknown }).cause).toBeUndefined();
  });

  it('serializes same-principal opens and invalidates both the old vault and transaction handles', async () => {
    const firstNative = new FakeDatabase();
    const secondNative = new FakeDatabase();
    const opener = {
      exists: jest.fn(async () => true),
      open: jest.fn().mockResolvedValueOnce(firstNative).mockResolvedValueOnce(secondNative),
    };
    const secretStore = { get: async () => 'ac'.repeat(32), set: jest.fn(), remove: jest.fn() };
    const first = await openPrincipalVault({ ...scope, secretStore, databaseOpener: opener });
    let oldTransaction: SqlDatabase | null = null;
    await first.database.withExclusiveTransactionAsync(async (transaction) => { oldTransaction = transaction; });
    const second = await openPrincipalVault({ ...scope, secretStore, databaseOpener: opener });
    expect(firstNative.calls).toContain('close');
    await expect(first.database.getFirstAsync('SELECT 1')).rejects.toThrow('STALE_VAULT_HANDLE');
    await expect(oldTransaction!.getFirstAsync('SELECT 1')).rejects.toThrow('STALE_VAULT_HANDLE');
    await second.lock();
  });

  it('blocks reopen and reports lock failure until the native handle confirms close', async () => {
    const database = new FakeDatabase();
    let closeFails = true;
    database.closeAsync = async () => {
      database.calls.push('close');
      if (closeFails) throw new Error('native close failed');
    };
    const opener = { exists: jest.fn(async () => true), open: jest.fn(async () => database) };
    const secretStore = { get: async () => 'ba'.repeat(32), set: jest.fn(), remove: jest.fn() };
    const opened = await openPrincipalVault({ ...scope, secretStore, databaseOpener: opener });
    await expect(opened.lock()).rejects.toMatchObject({ code: 'CLOSE_FAILED' });
    await expect(openPrincipalVault({ ...scope, secretStore, databaseOpener: opener }))
      .rejects.toMatchObject({ code: 'CLOSE_FAILED' });
    expect(opener.open).toHaveBeenCalledTimes(1);
    closeFails = false;
    const reopened = await openPrincipalVault({ ...scope, secretStore, databaseOpener: opener });
    expect(opener.open).toHaveBeenCalledTimes(2);
    await reopened.lock();
  });

  it('resumes a durable STARTED migration after a process-kill checkpoint', async () => {
    const database = new FakeDatabase();
    await expect(migrateVault(database, async (name) => {
      if (name === 'migration-1-started') throw new Error('PROCESS_KILLED');
    })).rejects.toThrow('PROCESS_KILLED');
    expect(database.journal.get(1)?.state).toBe('STARTED');
    await migrateVault(database);
    expect([...database.journal.values()].every((row) => row.state === 'APPLIED')).toBe(true);
  });

  it('adds account authority columns and fail-closed legacy quarantine in migration 7', () => {
    const migration = VAULT_MIGRATIONS.find(({ id }) => id === 7);
    expect(migration?.id).toBe(7);
    const sql = migration?.statements.join('\n') ?? '';
    expect(sql).toContain('authorization_snapshot ADD COLUMN account_access_mode');
    expect(sql).toContain('authorization_snapshot ADD COLUMN account_access_revision');
    expect(sql).toContain('runtime_bootstrap_cache ADD COLUMN account_access_mode');
    expect(sql).toContain('runtime_bootstrap_cache ADD COLUMN account_access_revision');
    expect(sql).toContain('offline_lease ADD COLUMN account_access_revision');
    expect(sql).toContain('evidence_upload_attempt ADD COLUMN quarantined_at');
    expect(sql).toContain('evidence_upload_attempt ADD COLUMN quarantine_reason');
    expect(sql).toContain("operation_status SET state='QUARANTINED'");
    expect(sql).toContain("work_item SET sync_state='FROZEN'");
    expect(sql).toContain("sync_state<>'CACHED'");
    expect(sql).toContain("evidence_metadata SET sync_state='FROZEN'");
    expect(sql).toContain("work_submission_stage SET state='QUARANTINED'");
    expect(sql).toContain('evidence_upload_attempt_quarantine_update_guard');
    expect(sql).toContain('evidence_upload_attempt_quarantine_insert_guard');
    expect(sql).toContain('BEFORE UPDATE ON evidence_upload_attempt');
    expect(sql).not.toContain('BEFORE UPDATE OF');
    expect(sql).toContain("sync_state IN ('FROZEN','QUARANTINED')");
    expect(sql).not.toContain('DELETE FROM');
  });

  it('makes lease, operation and batch authority quarantine monotonic in migration 8', () => {
    const migration = VAULT_MIGRATIONS.find(({ id }) => id === 8);
    expect(migration?.id).toBe(8);
    const sql = migration?.statements.join('\n') ?? '';
    expect(sql).toContain('offline_lease_monotonic_quarantine_guard');
    expect(sql).toContain('WHEN OLD.quarantined_at IS NOT NULL');
    expect(sql).toContain('operation_status_monotonic_quarantine_guard');
    expect(sql).toContain("OLD.state='QUARANTINED'");
    expect(sql).toContain('sync_batch_runtime_monotonic_quarantine_guard');
    expect(sql).toContain("OLD.state IN ('QUARANTINED','FROZEN')");
  });

  it('appends authz-scoped revision-CAS facility selection as migration 9', () => {
    const migration = VAULT_MIGRATIONS.find(({ id }) => id === 9);
    expect(migration?.id).toBe(9);
    const sql = migration?.statements.join('\n') ?? '';
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS facility_selection');
    expect(sql).toContain('PRIMARY KEY (company_id, principal_id)');
    expect(sql).toContain('authz_version INTEGER NOT NULL');
    expect(sql).toContain('revision INTEGER NOT NULL');
    expect(sql).not.toMatch(/DELETE\s+FROM/i);
    expect(VAULT_MIGRATIONS.map(({ id }) => id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
  });

  it('appends immutable URL-free multipart resume checkpoints as migration 11', () => {
    const migration = VAULT_MIGRATIONS.find(({ id }) => id === 11);
    expect(migration?.id).toBe(11);
    const sql = migration?.statements.join('\n') ?? '';
    expect(sql).toContain('CREATE TABLE evidence_multipart_manifest');
    expect(sql).toContain('CREATE TABLE evidence_multipart_part');
    expect(sql).toContain('manifest_json TEXT NOT NULL');
    expect(sql).toContain('byte_start INTEGER NOT NULL');
    expect(sql).toContain('byte_end_exclusive INTEGER NOT NULL');
    expect(sql).toContain('byte_length INTEGER NOT NULL');
    expect(sql).toContain('etag TEXT NOT NULL');
    expect(sql).toContain('evidence_multipart_manifest_immutable_update_guard');
    expect(sql).toContain('evidence_multipart_part_immutable_update_guard');
    expect(sql).toContain("sync_state NOT IN ('FROZEN','QUARANTINED')");
    expect(sql).not.toMatch(/\b(?:url|headers?)\b/i);
    expect(sql).not.toMatch(/DROP\s+(?:TABLE|TRIGGER)/i);
  });

  it('appends authz-partitioned multipart recovery as migration 12 without rewriting v11', () => {
    const migration = VAULT_MIGRATIONS.find(({ id }) => id === 12);
    expect(migration?.id).toBe(12);
    const sql = migration?.statements.join('\n') ?? '';
    expect(sql).toContain('CREATE TABLE evidence_upload_attempt_v12');
    expect(sql).toContain('CREATE TABLE evidence_multipart_manifest_v12');
    expect(sql).toContain('CREATE TABLE evidence_multipart_part_v12');
    expect(sql).toMatch(/PRIMARY KEY \(company_id, principal_id, authz_version, facility_id, local_id\)/);
    expect(sql).toMatch(/PRIMARY KEY \(company_id, principal_id, authz_version, facility_id, local_id, generation\)/);
    expect(sql).toMatch(/FOREIGN KEY \(company_id, principal_id, authz_version, facility_id, local_id, generation\)/);
    expect(sql).toContain('AUTHORIZATION_MIGRATION_REQUIRED');
    expect(sql).toContain('evidence_multipart_manifest_v12_authority_insert_guard');
    expect(sql).toContain('evidence_multipart_part_v12_range_insert_guard');
    expect(sql).not.toMatch(/DROP\s+(?:TABLE|TRIGGER)/i);
    expect(sql).not.toMatch(/ALTER\s+TABLE\s+evidence_multipart_(?:manifest|part)\b/i);
    expect(sql).not.toMatch(/DELETE\s+FROM\s+evidence_multipart_(?:manifest|part)\b/i);
  });

  it('appends scoped durable sync recovery intents and immutable receipts as migration 13', () => {
    const migration = VAULT_MIGRATIONS.find(({ id }) => id === 13);
    expect(migration?.id).toBe(13);
    const sql = migration?.statements.join('\n') ?? '';
    expect(sql).toContain('CREATE TABLE sync_recovery_intent');
    expect(sql).toContain('CREATE TABLE sync_recovery_receipt');
    expect(sql).toContain('authz_version INTEGER NOT NULL');
    expect(sql).toContain('device_id TEXT NOT NULL');
    expect(sql).toContain('command_hash TEXT NOT NULL');
    expect(sql).toContain('receipt_hash TEXT PRIMARY KEY');
    expect(sql).toContain('sync_recovery_intent_active_scope_idx');
    expect(sql).toContain("WHERE state='PENDING'");
    expect(sql).toContain('sync_recovery_receipt_immutable_update_guard');
    expect(sql).toContain('sync_recovery_receipt_immutable_delete_guard');
    expect(sql).not.toMatch(/DROP\s+(?:TABLE|TRIGGER)/i);
    expect(sql).not.toMatch(/DELETE\s+FROM/i);
  });

  it('appends fully partitioned and monotonically invalidated field projections as migration 14', () => {
    const migration = VAULT_MIGRATIONS.find(({ id }) => id === 14);
    expect(migration?.id).toBe(14);
    const sql = migration?.statements.join('\n') ?? '';
    expect(sql).toContain('CREATE TABLE field_projection_cache');
    expect(sql).toContain('authz_version INTEGER NOT NULL');
    expect(sql).toContain('device_id TEXT NOT NULL');
    expect(sql).toContain('role TEXT NOT NULL');
    expect(sql).toContain('capability_fingerprint TEXT NOT NULL');
    expect(sql).toContain('projection_kind TEXT NOT NULL');
    expect(sql).toContain('query_hash TEXT NOT NULL');
    expect(sql).toContain('payload_hash TEXT NOT NULL');
    expect(sql).toMatch(/capability_fingerprint TEXT NOT NULL CHECK \(length\(capability_fingerprint\)=64 AND capability_fingerprint NOT GLOB '\*\[\^0-9a-f\]\*'\)/);
    expect(sql).toMatch(/query_hash TEXT NOT NULL CHECK \(length\(query_hash\)=64 AND query_hash NOT GLOB '\*\[\^0-9a-f\]\*'\)/);
    expect(sql).toMatch(/payload_hash TEXT NOT NULL CHECK \(length\(payload_hash\)=64 AND payload_hash NOT GLOB '\*\[\^0-9a-f\]\*'\)/);
    expect(sql).toMatch(/length\(payload_json\) BETWEEN 2 AND \d+/);
    expect(sql).toContain("length(cached_at)=24 AND strftime('%Y-%m-%dT%H:%M:%fZ',cached_at)=cached_at");
    expect(sql).toContain("length(invalidated_at)=24 AND strftime('%Y-%m-%dT%H:%M:%fZ',invalidated_at)=invalidated_at");
    expect(sql).toContain('(invalidated_at IS NULL AND invalidation_reason IS NULL)');
    expect(sql).toContain('(invalidated_at IS NOT NULL AND invalidation_reason IS NOT NULL)');
    expect(sql).toContain('field_projection_cache_monotonic_invalidation_guard');
    expect(sql).not.toMatch(/DELETE\s+FROM/i);
  });

  it('enforces migration 14 hash, payload bound, and invalidation-pair constraints in real SQLite', () => {
    const migration = VAULT_MIGRATIONS.find(({ id }) => id === 14)!;
    const insert = (overrides: Partial<Record<'capability' | 'query' | 'payload' | 'payloadHash' | 'cachedAt' | 'invalidatedAt' | 'reason', string | null>> = {}) => {
      const database = new DatabaseSync(':memory:');
      for (const statement of migration.statements) database.exec(statement);
      try {
        database.prepare(`INSERT INTO field_projection_cache(
          company_id,principal_id,authz_version,facility_id,device_id,role,
          capability_fingerprint,projection_kind,query_hash,schema_version,
          payload_json,payload_hash,cached_at,invalidated_at,invalidation_reason
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
          '00000000-0000-4000-8000-000000000001',
          '00000000-0000-4000-8000-000000000002',
          7,
          '00000000-0000-4000-8000-000000000003',
          '00000000-0000-4000-8000-000000000004',
          'TECHNICIAN',
          overrides.capability ?? 'a'.repeat(64),
          'ASSETS',
          overrides.query ?? 'b'.repeat(64),
          1,
          overrides.payload ?? '{}',
          overrides.payloadHash ?? 'c'.repeat(64),
          overrides.cachedAt ?? '2026-08-27T12:00:00.000Z',
          overrides.invalidatedAt ?? null,
          overrides.reason ?? null,
        );
      } finally {
        database.close();
      }
    };

    expect(() => insert()).not.toThrow();
    expect(() => insert({ capability: 'A'.repeat(64) })).toThrow();
    expect(() => insert({ query: 'b'.repeat(63) })).toThrow();
    expect(() => insert({ payloadHash: `${'c'.repeat(63)}g` })).toThrow();
    expect(() => insert({ payload: JSON.stringify({ value: 'x'.repeat(2_000_000) }) })).toThrow();
    expect(() => insert({ cachedAt: 'not-an-iso-timestamp' })).toThrow();
    expect(() => insert({ invalidatedAt: '2026-08-27T12:01:00.000Z' })).toThrow();
    expect(() => insert({ invalidatedAt: 'not-an-iso-timestamp', reason: 'FIELD_PROJECTION_CACHE_INVALID' })).toThrow();
    expect(() => insert({ reason: 'FIELD_PROJECTION_CACHE_INVALID' })).toThrow();
  });

  it('blocks a downgrade when a future migration journal exists', async () => {
    const database = new FakeDatabase();
    database.getFirstAsync = jest.fn(async (sql: string) =>
      sql.includes('max(migration_id)') ? { migration_id: 99 } : null) as never;
    await expect(migrateVault(database)).rejects.toMatchObject({ code: 'MIGRATION_BLOCKED', recoveryState: 'MIGRATION_BLOCKED' });
  });
});
