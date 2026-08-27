import { DatabaseSync } from 'node:sqlite';
import type { SqlDatabase } from '@/db/types';
import { migrateVault } from '@/db/migrations';
import {
  cleanupOwnedEvidenceStaging,
  discardOwnedReadyEvidence,
  protectCapturedEvidence,
} from '@/evidence/pipeline';
import type { EvidenceFile, EvidenceFileStore, EvidenceRecord } from '@/evidence/types';

class RealSqliteDatabase implements SqlDatabase {
  private readonly connection = new DatabaseSync(':memory:');
  afterRun: ((sql: string) => void) | null = null;

  async execAsync(sql: string) { this.connection.exec(sql); }
  async runAsync(sql: string, ...params: any[]) {
    const result = this.connection.prepare(sql).run(...params);
    this.afterRun?.(sql);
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
  forceEvidenceState(localId: string, state: 'FROZEN' | 'QUARANTINED') {
    this.connection.prepare('UPDATE evidence_metadata SET sync_state=? WHERE local_id=?').run(state, localId);
  }
  async closeAsync() { this.connection.close(); }
}

class RaceFile implements EvidenceFile {
  data = new Uint8Array([1]);
  constructor(public readonly uri: string, private readonly onDelete: () => void) {}
  get exists() { return this.data.byteLength > 0; }
  get size() { return this.data.byteLength; }
  async bytes() { return this.data; }
  write(bytes: Uint8Array) { this.data = new Uint8Array(bytes); }
  async move(destination: EvidenceFile) { destination.write(this.data); this.data = new Uint8Array(); }
  delete() { this.onDelete(); throw new Error('DELETE_DEFERRED'); }
}

class RaceFiles implements EvidenceFileStore {
  constructor(private readonly file: EvidenceFile) {}
  availableDiskSpace() { return Number.MAX_SAFE_INTEGER; }
  ensurePrivateDirectories() {}
  isOwnedCaptureUri() { return true; }
  source() { return this.file; }
  staging() { return this.file; }
  committed() { return this.file; }
  listStaging() { return []; }
}

const scope = {
  companyId: '00000000-0000-4000-8000-000000000001',
  principalId: '00000000-0000-4000-8000-000000000002',
  authzVersion: 7,
  facilityId: '00000000-0000-4000-8000-000000000003',
  workOrderId: '00000000-0000-4000-8000-000000000004',
};

function record(localId: string): EvidenceRecord {
  return {
    ...scope,
    localId,
    clientEvidenceId: localId,
    idempotencyKey: localId,
    opaqueFileName: `${localId}.bin`,
    mimeType: 'image/jpeg',
    plaintextSha256: 'a'.repeat(64),
    plaintextByteSize: 1,
    ciphertextByteSize: 1,
    state: 'READY',
    createdAt: '2026-08-26T00:00:00.000Z',
  };
}

async function insertEvidence(database: SqlDatabase, evidence: EvidenceRecord, state: string, payload: unknown) {
  await database.runAsync(
    `INSERT INTO evidence_metadata(company_id,principal_id,facility_id,local_id,tombstone,sync_state,payload_json,updated_at)
     VALUES (?,?,?,?,0,?,?,?)`,
    evidence.companyId,
    evidence.principalId,
    evidence.facilityId,
    evidence.localId,
    state,
    JSON.stringify(payload),
    evidence.createdAt,
  );
}

describe('evidence authority monotonicity on real SQLite', () => {
  it('never turns a concurrently frozen direct discard into an active retry', async () => {
    const database = new RealSqliteDatabase();
    await migrateVault(database);
    const evidence = record('00000000-0000-4000-8000-000000000011');
    await insertEvidence(database, evidence, 'LOCAL_DRAFT', evidence);
    let current = true;
    const files = new RaceFiles(new RaceFile('/owned.bin', () => {
      database.forceEvidenceState(evidence.localId, 'FROZEN');
      current = false;
    }));

    await expect(discardOwnedReadyEvidence({
      database,
      files,
      scope,
      record: evidence,
      reason: 'CANCELLED',
      isRuntimeCurrent: () => current,
    })).rejects.toThrow('MOBILE_RUNTIME_GENERATION_STALE');
    await expect(database.getFirstAsync<{ sync_state: string }>(
      'SELECT sync_state FROM evidence_metadata WHERE local_id=?',
      evidence.localId,
    )).resolves.toEqual({ sync_state: 'FROZEN' });
    await database.closeAsync();
  });

  it('never resurrects quarantined cleanup ownership as RETRYABLE after a fence', async () => {
    const database = new RealSqliteDatabase();
    await migrateVault(database);
    const evidence = record('00000000-0000-4000-8000-000000000012');
    await insertEvidence(database, evidence, 'RETRYABLE', {
      ...evidence,
      cleanupKind: 'READY_DELETE',
      opaqueFileName: evidence.opaqueFileName,
    });
    let current = true;
    const files = new RaceFiles(new RaceFile('/owned.bin', () => {
      database.forceEvidenceState(evidence.localId, 'QUARANTINED');
      current = false;
    }));

    await expect(cleanupOwnedEvidenceStaging({
      database,
      files,
      scope,
      isRuntimeCurrent: () => current,
    })).rejects.toThrow('MOBILE_RUNTIME_GENERATION_STALE');
    await expect(database.getFirstAsync<{ sync_state: string }>(
      'SELECT sync_state FROM evidence_metadata WHERE local_id=?',
      evidence.localId,
    )).resolves.toEqual({ sync_state: 'QUARANTINED' });
    await database.closeAsync();
  });

  it('never turns a frozen plaintext cleanup record into RETRYABLE through the cleanup UPSERT', async () => {
    const database = new RealSqliteDatabase();
    await migrateVault(database);
    const evidence = record('00000000-0000-4000-8000-000000000013');
    await insertEvidence(database, evidence, 'FROZEN', evidence);
    const files = new RaceFiles(new RaceFile('/owned-capture.jpg', () => undefined));

    await expect(protectCapturedEvidence({
      database,
      files,
      keys: {} as never,
      crypto: {} as never,
      reencodeJpeg: async (uri) => uri,
      sourceUri: '/owned-capture.jpg',
      scope,
      randomId: () => evidence.localId,
      isRuntimeCurrent: () => true,
    })).rejects.toThrow('EVIDENCE_PLAINTEXT_CLEANUP_FAILED');
    await expect(database.getFirstAsync<{ sync_state: string }>(
      'SELECT sync_state FROM evidence_metadata WHERE local_id=?',
      evidence.localId,
    )).resolves.toEqual({ sync_state: 'QUARANTINED' });
    await database.closeAsync();
  });

  it('rolls back a RETRYABLE plaintext cleanup write when authority changes inside its transaction', async () => {
    const database = new RealSqliteDatabase();
    await migrateVault(database);
    const localId = '00000000-0000-4000-8000-000000000014';
    let current = true;
    let fencedInsideTransaction = false;
    database.afterRun = (sql) => {
      if (!fencedInsideTransaction && sql.includes('ON CONFLICT(company_id,principal_id,facility_id,local_id)')) {
        fencedInsideTransaction = true;
        current = false;
      }
    };
    const files = new RaceFiles(new RaceFile('/owned-capture.jpg', () => undefined));

    await expect(protectCapturedEvidence({
      database,
      files,
      keys: {} as never,
      crypto: {} as never,
      reencodeJpeg: async (uri) => uri,
      sourceUri: '/owned-capture.jpg',
      scope,
      randomId: () => localId,
      isRuntimeCurrent: () => current,
    })).rejects.toThrow('EVIDENCE_PLAINTEXT_CLEANUP_FAILED');
    expect(fencedInsideTransaction).toBe(true);
    await expect(database.getFirstAsync<{ sync_state: string }>(
      'SELECT sync_state FROM evidence_metadata WHERE local_id=?',
      localId,
    )).resolves.toEqual({ sync_state: 'QUARANTINED' });
    await database.closeAsync();
  });
});
