import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  MobileSyncRecoveryCommand,
  MobileSyncRecoveryCommandResponse,
} from '@neryth/shared/mobile';

import { migrateVault } from '@/db/migrations';
import type { SqlDatabase } from '@/db/types';
import {
  SyncRecoveryJournalError,
  acquireSyncRecoveryIntent,
  completeSyncRecoveryIntent,
  executeDurableSyncRecovery,
  listSyncRecoveryReceipts,
  type SyncRecoveryScope,
} from '@/sync/recoveryJournal';

class RealSqliteDatabase implements SqlDatabase {
  readonly connection: DatabaseSync;

  constructor(path: string) {
    this.connection = new DatabaseSync(path);
    this.connection.exec('PRAGMA foreign_keys=ON');
  }

  async execAsync(sql: string) { this.connection.exec(sql); }
  async runAsync(sql: string, ...params: any[]) {
    const result = this.connection.prepare(sql).run(...params);
    return { changes: Number(result.changes), lastInsertRowId: Number(result.lastInsertRowid) };
  }
  async getFirstAsync<T>(sql: string, ...params: any[]) {
    return (this.connection.prepare(sql).get(...params) ?? null) as T | null;
  }
  async getAllAsync<T>(sql: string, ...params: any[]) {
    return this.connection.prepare(sql).all(...params) as T[];
  }
  async withExclusiveTransactionAsync(task: (database: SqlDatabase) => Promise<void>) {
    this.connection.exec('BEGIN IMMEDIATE');
    try {
      await task(this);
      this.connection.exec('COMMIT');
    } catch (error) {
      this.connection.exec('ROLLBACK');
      throw error;
    }
  }
  async closeAsync() { this.connection.close(); }
}

const scope: SyncRecoveryScope = {
  companyId: '00000000-0000-4000-8000-000000000001',
  principalId: '00000000-0000-4000-8000-000000000002',
  authzVersion: 7,
  facilityId: '00000000-0000-4000-8000-000000000003',
  deviceId: '00000000-0000-4000-8000-000000000004',
};
const operationId = '00000000-0000-4000-8000-000000000005';

function command(input: Partial<MobileSyncRecoveryCommand> = {}): MobileSyncRecoveryCommand {
  return {
    protocolVersion: 2,
    schemaVersion: 1,
    facilityId: scope.facilityId,
    operationId,
    action: 'DEFER',
    expectedState: 'RETRYABLE',
    expectedBaseVersion: '7',
    idempotencyKey: 'recovery-00000000-0000-4000-8000-000000000006',
    deferUntil: '2026-08-28T08:00:00.000Z',
    ...input,
  } as MobileSyncRecoveryCommand;
}

function retryCommand(input: Partial<MobileSyncRecoveryCommand> = {}): MobileSyncRecoveryCommand {
  return {
    protocolVersion: 2,
    schemaVersion: 1,
    facilityId: scope.facilityId,
    operationId,
    action: 'RETRY',
    expectedState: 'RETRYABLE',
    expectedBaseVersion: '7',
    idempotencyKey: 'recovery-00000000-0000-4000-8000-000000000006',
    ...input,
  } as MobileSyncRecoveryCommand;
}

function response(input: Partial<MobileSyncRecoveryCommandResponse> = {}): MobileSyncRecoveryCommandResponse {
  return {
    operationId,
    action: 'DEFER',
    outcome: 'DEFERRED',
    state: 'RETRYABLE',
    baseVersion: '7',
    availableAt: '2026-08-28T08:00:00.000Z',
    processedAt: '2026-08-27T08:00:00.000Z',
    terminal: false,
    replayed: false,
    ...input,
  };
}

describe('durable sync recovery journal', () => {
  let directory: string;
  let path: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'neryth-sync-recovery-'));
    path = join(directory, 'vault.sqlite');
  });

  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  it('persists before dispatch and reuses the exact command after ambiguous loss and process relaunch', async () => {
    const firstDatabase = new RealSqliteDatabase(path);
    await migrateVault(firstDatabase);
    let firstWire: MobileSyncRecoveryCommand | null = null;
    await expect(executeDurableSyncRecovery({
      database: firstDatabase,
      scope,
      candidateCommand: command(),
      intentId: '10000000-0000-4000-8000-000000000001',
      now: () => '2026-08-27T08:00:00.000Z',
      dispatch: async (wire) => {
        firstWire = wire;
        await expect(firstDatabase.getFirstAsync<{ state: string }>(
          'SELECT state FROM sync_recovery_intent WHERE idempotency_key=?', wire.idempotencyKey,
        )).resolves.toEqual({ state: 'PENDING' });
        throw new Error('AMBIGUOUS_TRANSPORT_LOSS');
      },
    })).rejects.toThrow('AMBIGUOUS_TRANSPORT_LOSS');
    expect(firstWire).toEqual(command());
    await firstDatabase.closeAsync();

    const relaunchedDatabase = new RealSqliteDatabase(path);
    await migrateVault(relaunchedDatabase);
    const replayDispatch = jest.fn(async (_command: MobileSyncRecoveryCommand) => response({ replayed: true }));
    await executeDurableSyncRecovery({
      database: relaunchedDatabase,
      scope,
      candidateCommand: command({
        idempotencyKey: 'recovery-00000000-0000-4000-8000-000000000099',
        deferUntil: '2026-08-29T08:00:00.000Z',
      }),
      intentId: '10000000-0000-4000-8000-000000000099',
      now: () => '2026-08-27T09:00:01.000Z',
      dispatch: replayDispatch,
    });

    expect(replayDispatch).toHaveBeenCalledWith(firstWire);
    expect(await listSyncRecoveryReceipts(relaunchedDatabase, scope)).toHaveLength(1);
    await relaunchedDatabase.closeAsync();
  });

  it('fails closed when one idempotency key is bound to different command content', async () => {
    const database = new RealSqliteDatabase(path);
    await migrateVault(database);
    await acquireSyncRecoveryIntent({
      database,
      scope,
      command: retryCommand(),
      intentId: '10000000-0000-4000-8000-000000000002',
      now: '2026-08-27T08:00:00.000Z',
    });

    await expect(acquireSyncRecoveryIntent({
      database,
      scope,
      command: retryCommand({
        operationId: '00000000-0000-4000-8000-000000000007',
      }),
      intentId: '10000000-0000-4000-8000-000000000003',
      now: '2026-08-27T08:00:01.000Z',
    })).rejects.toMatchObject({ code: 'RECOVERY_IDEMPOTENCY_MISMATCH' });
    await database.closeAsync();
  });

  it('stores exact replay once while preserving repeated valid command receipts as distinct records', async () => {
    const database = new RealSqliteDatabase(path);
    await migrateVault(database);
    const first = await acquireSyncRecoveryIntent({
      database, scope, command: command(),
      intentId: '10000000-0000-4000-8000-000000000004', now: '2026-08-27T08:00:00.000Z',
    });
    const firstReceipt = await completeSyncRecoveryIntent({
      database, scope, intent: first, response: response(), receivedAt: '2026-08-27T08:00:01.000Z',
    });
    await expect(completeSyncRecoveryIntent({
      database, scope, intent: first, response: response(), receivedAt: '2026-08-27T08:00:02.000Z',
    })).resolves.toEqual(firstReceipt);

    const second = await acquireSyncRecoveryIntent({
      database,
      scope,
      command: command({ idempotencyKey: 'recovery-00000000-0000-4000-8000-000000000008' }),
      intentId: '10000000-0000-4000-8000-000000000005',
      now: '2026-08-27T08:01:00.000Z',
    });
    await completeSyncRecoveryIntent({
      database,
      scope,
      intent: second,
      response: response({ processedAt: '2026-08-27T08:01:01.000Z' }),
      receivedAt: '2026-08-27T08:01:02.000Z',
    });

    const receipts = await listSyncRecoveryReceipts(database, scope);
    expect(receipts).toHaveLength(2);
    expect(new Set(receipts.map(({ receiptHash }) => receiptHash)).size).toBe(2);
    await expect(database.getFirstAsync<{ state: string; completion_receipt_hash: string }>(
      'SELECT state,completion_receipt_hash FROM sync_recovery_intent WHERE intent_id=?',
      first.intentId,
    )).resolves.toEqual({ state: 'COMPLETED', completion_receipt_hash: firstReceipt.receiptHash });

    const invalid = await acquireSyncRecoveryIntent({
      database,
      scope,
      command: command({ idempotencyKey: 'recovery-00000000-0000-4000-8000-000000000010' }),
      intentId: '10000000-0000-4000-8000-000000000011',
      now: '2026-08-27T08:02:00.000Z',
    });
    await expect(completeSyncRecoveryIntent({
      database,
      scope,
      intent: invalid,
      response: response({ availableAt: '2026-08-28T08:00:01.000Z' }),
      receivedAt: '2026-08-27T08:02:01.000Z',
    })).rejects.toMatchObject({ code: 'RECOVERY_RECEIPT_MISMATCH' });
    await expect(listSyncRecoveryReceipts(database, scope)).resolves.toHaveLength(2);
    await database.closeAsync();
  });

  it('rolls back the receipt when terminalizing its intent fails in the same transaction', async () => {
    const database = new RealSqliteDatabase(path);
    await migrateVault(database);
    const intent = await acquireSyncRecoveryIntent({
      database, scope, command: command(),
      intentId: '10000000-0000-4000-8000-000000000010', now: '2026-08-27T08:00:00.000Z',
    });
    const failingDatabase: SqlDatabase = {
      ...database,
      execAsync: database.execAsync.bind(database),
      getFirstAsync: database.getFirstAsync.bind(database),
      getAllAsync: database.getAllAsync.bind(database),
      closeAsync: database.closeAsync.bind(database),
      runAsync: database.runAsync.bind(database),
      withExclusiveTransactionAsync: async (task) => database.withExclusiveTransactionAsync(async (transaction) => {
        await task({
          ...transaction,
          execAsync: transaction.execAsync.bind(transaction),
          getFirstAsync: transaction.getFirstAsync.bind(transaction),
          getAllAsync: transaction.getAllAsync.bind(transaction),
          closeAsync: transaction.closeAsync.bind(transaction),
          withExclusiveTransactionAsync: transaction.withExclusiveTransactionAsync.bind(transaction),
          runAsync: async (sql, ...params) => {
            if (sql.includes('UPDATE sync_recovery_intent') && sql.includes("state='COMPLETED'")) {
              throw new Error('injected terminalization failure');
            }
            return transaction.runAsync(sql, ...params);
          },
        });
      }),
    };

    await expect(completeSyncRecoveryIntent({
      database: failingDatabase,
      scope,
      intent,
      response: response(),
      receivedAt: '2026-08-27T08:00:01.000Z',
    })).rejects.toMatchObject({ code: 'RECOVERY_JOURNAL_UNAVAILABLE' });
    await expect(listSyncRecoveryReceipts(database, scope)).resolves.toEqual([]);
    await expect(database.getFirstAsync<{ state: string; completion_receipt_hash: null }>(
      'SELECT state,completion_receipt_hash FROM sync_recovery_intent WHERE intent_id=?', intent.intentId,
    )).resolves.toEqual({ state: 'PENDING', completion_receipt_hash: null });
    await database.closeAsync();
  });

  it('filters immutable receipts by company, principal, authz, facility and device', async () => {
    const database = new RealSqliteDatabase(path);
    await migrateVault(database);
    const intent = await acquireSyncRecoveryIntent({
      database, scope, command: command(),
      intentId: '10000000-0000-4000-8000-000000000006', now: '2026-08-27T08:00:00.000Z',
    });
    await completeSyncRecoveryIntent({
      database, scope, intent, response: response(), receivedAt: '2026-08-27T08:00:01.000Z',
    });

    expect(await listSyncRecoveryReceipts(database, scope)).toHaveLength(1);
    for (const foreignScope of [
      { ...scope, companyId: '20000000-0000-4000-8000-000000000001' },
      { ...scope, principalId: '20000000-0000-4000-8000-000000000002' },
      { ...scope, authzVersion: 8 },
      { ...scope, facilityId: '20000000-0000-4000-8000-000000000003' },
      { ...scope, deviceId: '20000000-0000-4000-8000-000000000004' },
    ]) {
      await expect(listSyncRecoveryReceipts(database, foreignScope)).resolves.toEqual([]);
    }
    await expect(database.runAsync(
      `UPDATE sync_recovery_receipt SET received_at='2099-01-01T00:00:00.000Z'`,
    )).rejects.toThrow();
    await expect(database.runAsync('DELETE FROM sync_recovery_receipt')).rejects.toThrow();
    await database.closeAsync();
  });

  it('quarantines corrupt pending content without exposing it or dispatching', async () => {
    const database = new RealSqliteDatabase(path);
    await migrateVault(database);
    await acquireSyncRecoveryIntent({
      database, scope, command: command(),
      intentId: '10000000-0000-4000-8000-000000000007', now: '2026-08-27T08:00:00.000Z',
    });
    database.connection.exec('DROP TRIGGER sync_recovery_intent_binding_update_guard');
    database.connection.prepare('UPDATE sync_recovery_intent SET command_json=?').run('{"hostile":"secret"}');
    const dispatch = jest.fn();

    await expect(executeDurableSyncRecovery({
      database,
      scope,
      candidateCommand: command({ idempotencyKey: 'recovery-00000000-0000-4000-8000-000000000009' }),
      intentId: '10000000-0000-4000-8000-000000000008',
      now: () => '2026-08-27T08:01:00.000Z',
      dispatch,
    })).rejects.toMatchObject({ code: 'RECOVERY_JOURNAL_CORRUPT' });
    expect(dispatch).not.toHaveBeenCalled();
    await expect(database.getFirstAsync<{ state: string; quarantine_reason: string }>(
      'SELECT state,quarantine_reason FROM sync_recovery_intent WHERE intent_id=?',
      '10000000-0000-4000-8000-000000000007',
    )).resolves.toEqual({ state: 'QUARANTINED', quarantine_reason: 'RECOVERY_JOURNAL_CORRUPT' });
    await database.closeAsync();
  });

  it('maps low-storage persistence failure to one redacted code before dispatch', async () => {
    const database = new RealSqliteDatabase(path);
    await migrateVault(database);
    const lowStorageDatabase: SqlDatabase = {
      ...database,
      execAsync: database.execAsync.bind(database),
      getFirstAsync: database.getFirstAsync.bind(database),
      getAllAsync: database.getAllAsync.bind(database),
      closeAsync: database.closeAsync.bind(database),
      runAsync: database.runAsync.bind(database),
      withExclusiveTransactionAsync: async (task) => database.withExclusiveTransactionAsync(async (transaction) => {
        await task({
          ...transaction,
          execAsync: transaction.execAsync.bind(transaction),
          getFirstAsync: transaction.getFirstAsync.bind(transaction),
          getAllAsync: transaction.getAllAsync.bind(transaction),
          closeAsync: transaction.closeAsync.bind(transaction),
          withExclusiveTransactionAsync: transaction.withExclusiveTransactionAsync.bind(transaction),
          runAsync: async (sql, ...params) => {
            if (sql.includes('INSERT INTO sync_recovery_intent')) {
              const error = new Error('database or disk is full: /private/secret/path');
              Object.assign(error, { code: 'SQLITE_FULL' });
              throw error;
            }
            return transaction.runAsync(sql, ...params);
          },
        });
      }),
    };
    const dispatch = jest.fn();

    await expect(executeDurableSyncRecovery({
      database: lowStorageDatabase,
      scope,
      candidateCommand: command(),
      intentId: '10000000-0000-4000-8000-000000000009',
      now: () => '2026-08-27T08:00:00.000Z',
      dispatch,
    })).rejects.toEqual(new SyncRecoveryJournalError('RECOVERY_STORAGE_UNAVAILABLE'));
    expect(dispatch).not.toHaveBeenCalled();
    await database.closeAsync();
  });
});
