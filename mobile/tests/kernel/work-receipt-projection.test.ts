import { DatabaseSync } from 'node:sqlite';
import type { SqlDatabase } from '@/db/types';
import { readWorkReceiptState } from '@/features/work-execution/repository';

describe('durable work receipt operation outcomes', () => {
  let sqlite: DatabaseSync;
  let database: SqlDatabase;
  beforeEach(() => {
    sqlite = new DatabaseSync(':memory:');
    sqlite.exec(`
      CREATE TABLE sync_batch (batch_id TEXT PRIMARY KEY, operation_count INTEGER);
      CREATE TABLE sync_batch_runtime (batch_id TEXT PRIMARY KEY, state TEXT);
      CREATE TABLE sync_change_convergence (batch_id TEXT PRIMARY KEY, state TEXT);
      CREATE TABLE operation_envelope (op_id TEXT PRIMARY KEY, batch_id TEXT);
      CREATE TABLE operation_status (op_id TEXT PRIMARY KEY, state TEXT);
    `);
    database = {
      getFirstAsync: async (sql: string, ...params: string[]) => sqlite.prepare(sql).get(...params) ?? null,
    } as unknown as SqlDatabase;
  });
  afterEach(() => sqlite.close());
  function batch(states: readonly (string | null)[], convergence = 'CONVERGED', runtime = 'TERMINAL') {
    sqlite.prepare('INSERT INTO sync_batch VALUES (?,?)').run('target', states.length);
    sqlite.prepare('INSERT INTO sync_batch_runtime VALUES (?,?)').run('target', runtime);
    sqlite.prepare('INSERT INTO sync_change_convergence VALUES (?,?)').run('target', convergence);
    states.forEach((state, index) => {
      sqlite.prepare('INSERT INTO operation_envelope VALUES (?,?)').run(`op-${index}`, 'target');
      if (state !== null) sqlite.prepare('INSERT INTO operation_status VALUES (?,?)').run(`op-${index}`, state);
    });
  }
  it.each([
    [['CONFLICT', 'REJECTED', 'REJECTED'], 'CONFLICT'],
    [['APPLIED', 'REJECTED'], 'REJECTED'],
    [['CONFLICT', 'QUARANTINED', 'REJECTED'], 'QUARANTINED'],
    [['APPLIED', 'APPLIED'], 'APPLIED'],
    [['APPLIED', null], 'QUARANTINED'],
    [['APPLIED', 'UNKNOWN'], 'QUARANTINED'],
    [[], 'QUARANTINED'],
  ] as const)('projects %j as %s after change convergence', async (states, expected) => {
    batch(states);
    await expect(readWorkReceiptState({ database, batchId: 'target' })).resolves.toBe(expected);
  });
  it('does not publish applied while change convergence is pending', async () => {
    batch(['APPLIED'], 'PENDING');
    await expect(readWorkReceiptState({ database, batchId: 'target' })).resolves.toBe('ACCEPTED');
  });
  it('fails closed when a sealed operation is missing', async () => {
    batch(['APPLIED']);
    sqlite.exec('UPDATE sync_batch SET operation_count=2');
    await expect(readWorkReceiptState({ database, batchId: 'target' })).resolves.toBe('QUARANTINED');
  });
  it('does not borrow applied operations from another batch', async () => {
    batch(['REJECTED']);
    sqlite.exec("INSERT INTO operation_envelope VALUES ('foreign', 'another'); INSERT INTO operation_status VALUES ('foreign','APPLIED')");
    await expect(readWorkReceiptState({ database, batchId: 'target' })).resolves.toBe('REJECTED');
  });
});
