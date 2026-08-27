import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  MobileAttachmentCompleteRequest,
  MobileAttachmentInitResponse,
  MobileMultipartIntent,
} from '@neryth/shared/mobile';
import { MobileAttachmentState, MobileEvidenceKind } from '@neryth/shared/mobile';
import type { SqlDatabase } from '@/db/types';
import { migrateVault } from '@/db/migrations';
import {
  buildEvidenceInitRequest,
  isAvailableAttachmentReceipt,
  uploadSanitizedEvidence,
  type AttachmentTransport,
} from '@/evidence/upload';
import type { EvidenceRecord } from '@/evidence/types';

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

const MIB = 1024 * 1024;
const FIRST_PART_BYTES = 5 * MIB;
const TOTAL_BYTES = FIRST_PART_BYTES + 1;
const companyId = '00000000-0000-4000-8000-000000000001';
const principalId = '00000000-0000-4000-8000-000000000002';
const facilityId = '00000000-0000-4000-8000-000000000003';
const workOrderId = '00000000-0000-4000-8000-000000000004';
const localId = '00000000-0000-4000-8000-000000000005';
const attachmentId = '00000000-0000-4000-8000-000000000006';

function evidence(byteSize = TOTAL_BYTES): EvidenceRecord {
  return {
    companyId,
    principalId,
    facilityId,
    workOrderId,
    localId,
    clientEvidenceId: localId,
    idempotencyKey: localId,
    opaqueFileName: `${localId}.bin`,
    mimeType: 'application/pdf',
    kind: 'FILE',
    displayName: 'manual.pdf',
    protectionVersion: 2,
    metadataProtection: 'PDF_EXACT_BYTES_NO_METADATA_CLEAN_CLAIM',
    plaintextSha256: 'a'.repeat(64),
    plaintextByteSize: byteSize,
    ciphertextByteSize: byteSize + 28,
    state: 'READY',
    createdAt: '2026-08-27T08:00:00.000Z',
  };
}

function rangedIntent(
  uploadId = 'stable-upload-allocation',
  expiresAt = '2099-08-27T10:00:00.000Z',
): MobileMultipartIntent {
  return {
    uploadId,
    expiresAt,
    parts: [
      {
        partNumber: 1,
        byteStart: 0,
        byteEndExclusive: FIRST_PART_BYTES,
        byteLength: FIRST_PART_BYTES,
        url: 'https://provider.example/opaque-part-one',
        headers: { 'Content-Type': 'application/octet-stream' },
      },
      {
        partNumber: 2,
        byteStart: FIRST_PART_BYTES,
        byteEndExclusive: TOTAL_BYTES,
        byteLength: 1,
        url: 'https://provider.example/opaque-part-two',
      },
    ],
  };
}

function initialized(intent = rangedIntent()): MobileAttachmentInitResponse {
  return {
    descriptor: {
      protocolVersion: 2,
      schemaVersion: 1,
      attachmentId,
      companyId,
      facilityId,
      entityType: 'WorkOrder',
      entityId: workOrderId,
      fileName: 'manual.pdf',
      evidenceKind: MobileEvidenceKind.FILE,
      mimeType: 'application/pdf',
      byteSize: TOTAL_BYTES,
      sha256: 'a'.repeat(64),
      state: MobileAttachmentState.UPLOADING,
      createdAt: '2026-08-27T08:00:00.000Z',
    },
    multipartIntent: intent,
    initializationStatus: 'READY',
    retryable: false,
  };
}

async function seedEvidence(database: SqlDatabase, record = evidence()) {
  await database.runAsync(
    `INSERT INTO evidence_metadata(company_id,principal_id,facility_id,local_id,server_id,base_version,
      server_version,tombstone,sync_state,payload_json,updated_at) VALUES (?,?,?,?,NULL,NULL,NULL,0,'LOCAL_DRAFT',?,?)`,
    record.companyId,
    record.principalId,
    record.facilityId,
    record.localId,
    JSON.stringify(record),
    record.createdAt,
  );
}

function exactSlice(plaintext: Uint8Array, part: MobileMultipartIntent['parts'][number], bytes: Uint8Array) {
  const expected = plaintext.slice(part.byteStart!, part.byteEndExclusive!);
  expect(Buffer.compare(Buffer.from(bytes), Buffer.from(expected))).toBe(0);
  expect(bytes.byteLength).toBe(part.byteLength);
}

describe('resumable multipart evidence on real SQLite', () => {
  let directory: string;
  let databasePath: string;
  let database: RealSqliteDatabase;

  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), 'neryth-multipart-'));
    databasePath = join(directory, 'vault.sqlite');
    database = new RealSqliteDatabase(databasePath);
    await migrateVault(database);
    await seedEvidence(database);
  });

  afterEach(async () => {
    await database.closeAsync();
    rmSync(directory, { recursive: true, force: true });
  });

  it('checkpoints part one, survives a part-two disconnect and resumes without re-PUT', async () => {
    const record = evidence();
    const request = buildEvidenceInitRequest({ protocolVersion: 2, schemaVersion: 1, evidence: record });
    const plaintext = Uint8Array.from({ length: TOTAL_BYTES }, (_value, index) => index % 251);
    const firstIntent = rangedIntent();
    const firstCheckpoints: string[] = [];
    const firstPuts: number[] = [];
    const firstTransport: AttachmentTransport = {
      init: async () => initialized(firstIntent),
      uploadPart: async (part, bytes) => {
        firstPuts.push(part.partNumber);
        exactSlice(plaintext, part, bytes);
        if (part.partNumber === 2) throw new Error('ATTACHMENT_UPLOAD_TRANSPORT_UNAVAILABLE');
        return 'etag-part-one';
      },
      complete: jest.fn(),
    };

    await expect(uploadSanitizedEvidence({
      transport: firstTransport,
      request,
      plaintext,
      database,
      evidence: record,
      checkpoint: async (name) => { firstCheckpoints.push(name); },
      isRuntimeCurrent: () => true,
    })).rejects.toThrow('ATTACHMENT_UPLOAD_TRANSPORT_UNAVAILABLE');
    expect(firstPuts).toEqual([1, 2]);
    expect(firstCheckpoints).toContain('attachment-part-1-durable');
    await expect(database.getAllAsync<{ part_number: number; byte_start: number; byte_length: number; etag: string }>(
      'SELECT part_number,byte_start,byte_length,etag FROM evidence_multipart_part ORDER BY part_number',
    )).resolves.toEqual([{ part_number: 1, byte_start: 0, byte_length: FIRST_PART_BYTES, etag: 'etag-part-one' }]);

    await database.closeAsync();
    database = new RealSqliteDatabase(databasePath);
    await migrateVault(database);
    const resumedPuts: number[] = [];
    const completionRequests: MobileAttachmentCompleteRequest[] = [];
    const resumedTransport: AttachmentTransport = {
      init: async () => ({
        ...initialized(firstIntent),
        multipartIntent: {
          ...firstIntent,
          parts: firstIntent.parts.map((part) => ({
            ...part,
            url: `https://provider.example/relaunched-${part.partNumber}`,
          })),
        },
      }),
      uploadPart: async (part, bytes) => {
        resumedPuts.push(part.partNumber);
        exactSlice(plaintext, part, bytes);
        return 'etag-part-two';
      },
      complete: async (completion) => {
        completionRequests.push(completion);
        return { attachmentId, state: 'AVAILABLE', scannerStatus: 'CLEAN', available: true };
      },
    };
    const receipt = await uploadSanitizedEvidence({
      transport: resumedTransport,
      request,
      plaintext,
      database,
      evidence: record,
      isRuntimeCurrent: () => true,
    });

    expect(resumedPuts).toEqual([2]);
    expect(completionRequests).toEqual([{
      attachmentId,
      uploadId: firstIntent.uploadId,
      parts: [
        { partNumber: 1, etag: 'etag-part-one' },
        { partNumber: 2, etag: 'etag-part-two' },
      ],
    }]);
    expect(isAvailableAttachmentReceipt(receipt)).toBe(true);
    const durable = await database.getFirstAsync<{ manifest_json: string; completion_json: string }>(
      `SELECT m.manifest_json,a.completion_json
       FROM evidence_multipart_manifest m JOIN evidence_upload_attempt a
       ON a.company_id=m.company_id AND a.principal_id=m.principal_id
        AND a.facility_id=m.facility_id AND a.local_id=m.local_id
       WHERE m.company_id=? AND m.principal_id=? AND m.facility_id=? AND m.local_id=?
       ORDER BY m.generation DESC LIMIT 1`,
      companyId, principalId, facilityId, localId,
    );
    expect(durable).not.toBeNull();
    expect(JSON.stringify(durable)).not.toContain('provider.example');
    expect(JSON.stringify(durable)).not.toContain('Content-Type');
    expect(JSON.stringify(durable)).not.toContain('ATTACHMENT_UPLOAD_TRANSPORT_UNAVAILABLE');
  });

  it('rejects malformed byte ranges before the first provider PUT', async () => {
    const record = evidence();
    const request = buildEvidenceInitRequest({ protocolVersion: 2, schemaVersion: 1, evidence: record });
    const malformed = rangedIntent();
    malformed.parts[1] = { ...malformed.parts[1]!, byteStart: FIRST_PART_BYTES - 1 };
    const uploadPart = jest.fn();

    await expect(uploadSanitizedEvidence({
      transport: {
        init: async () => initialized(malformed),
        uploadPart,
        complete: jest.fn(),
      },
      request,
      plaintext: new Uint8Array(TOTAL_BYTES),
      database,
      evidence: record,
      isRuntimeCurrent: () => true,
    })).rejects.toThrow();
    expect(uploadPart).not.toHaveBeenCalled();
  });

  it('makes multipart manifests and completed-part checkpoints immutable under CAS', async () => {
    const record = evidence();
    const request = buildEvidenceInitRequest({ protocolVersion: 2, schemaVersion: 1, evidence: record });
    await expect(uploadSanitizedEvidence({
      transport: {
        init: async () => initialized(),
        uploadPart: async (part) => `etag-${part.partNumber}`,
        complete: jest.fn(),
      },
      request,
      plaintext: new Uint8Array(TOTAL_BYTES),
      database,
      evidence: record,
      checkpoint: async (name) => {
        if (name === 'attachment-part-1-durable') throw new Error('SIMULATED_PROCESS_LOSS');
      },
      isRuntimeCurrent: () => true,
    })).rejects.toThrow('SIMULATED_PROCESS_LOSS');

    await expect(database.runAsync(
      `UPDATE evidence_multipart_part SET etag='replacement'
       WHERE company_id=? AND principal_id=? AND facility_id=? AND local_id=? AND generation=1 AND part_number=1`,
      companyId, principalId, facilityId, localId,
    )).rejects.toThrow('evidence multipart part is immutable');
    await expect(database.runAsync(
      `UPDATE evidence_multipart_manifest SET upload_id='replacement'
       WHERE company_id=? AND principal_id=? AND facility_id=? AND local_id=? AND generation=1`,
      companyId, principalId, facilityId, localId,
    )).rejects.toThrow('evidence multipart manifest is immutable');
    await database.runAsync(
      `UPDATE evidence_metadata SET sync_state='FROZEN'
       WHERE company_id=? AND principal_id=? AND facility_id=? AND local_id=?`,
      companyId, principalId, facilityId, localId,
    );
    await expect(database.runAsync(
      `INSERT INTO evidence_multipart_part(
        company_id,principal_id,facility_id,local_id,generation,part_number,
        byte_start,byte_end_exclusive,byte_length,etag,updated_at
       ) VALUES (?,?,?,?,1,2,?,?,?,'late-etag',?)`,
      companyId, principalId, facilityId, localId,
      FIRST_PART_BYTES, TOTAL_BYTES, 1, '2026-08-27T09:00:00.000Z',
    )).rejects.toThrow('evidence multipart authority is frozen');
  });

  it('rejects a changed live allocation but appends a fresh generation after expiry', async () => {
    const record = evidence();
    const request = buildEvidenceInitRequest({ protocolVersion: 2, schemaVersion: 1, evidence: record });
    const firstIntent = rangedIntent('first-allocation', '2026-08-27T09:01:00.000Z');
    await expect(uploadSanitizedEvidence({
      transport: {
        init: async () => initialized(firstIntent),
        uploadPart: async (part) => `old-etag-${part.partNumber}`,
        complete: jest.fn(),
      },
      request,
      plaintext: new Uint8Array(TOTAL_BYTES),
      database,
      evidence: record,
      now: () => new Date('2026-08-27T09:00:00.000Z'),
      checkpoint: async (name) => {
        if (name === 'attachment-part-1-durable') throw new Error('SIMULATED_PROCESS_LOSS');
      },
      isRuntimeCurrent: () => true,
    })).rejects.toThrow('SIMULATED_PROCESS_LOSS');

    const changedLivePut = jest.fn();
    await expect(uploadSanitizedEvidence({
      transport: {
        init: async () => initialized(rangedIntent('changed-too-soon', '2026-08-27T09:01:00.000Z')),
        uploadPart: changedLivePut,
        complete: jest.fn(),
      },
      request,
      plaintext: new Uint8Array(TOTAL_BYTES),
      database,
      evidence: record,
      now: () => new Date('2026-08-27T09:00:30.000Z'),
      isRuntimeCurrent: () => true,
    })).rejects.toThrow('ATTACHMENT_MULTIPART_ALLOCATION_CHANGED');
    expect(changedLivePut).not.toHaveBeenCalled();

    const refreshedIntent = rangedIntent('refreshed-after-expiry', '2026-08-27T10:00:00.000Z');
    const refreshedPuts: number[] = [];
    await expect(uploadSanitizedEvidence({
      transport: {
        init: async () => initialized(refreshedIntent),
        uploadPart: async (part) => {
          refreshedPuts.push(part.partNumber);
          return `fresh-etag-${part.partNumber}`;
        },
        complete: async () => ({ attachmentId, state: 'AVAILABLE', scannerStatus: 'CLEAN', available: true }),
      },
      request,
      plaintext: new Uint8Array(TOTAL_BYTES),
      database,
      evidence: record,
      now: () => new Date('2026-08-27T09:02:00.000Z'),
      isRuntimeCurrent: () => true,
    })).resolves.toMatchObject({ state: 'AVAILABLE', scannerStatus: 'CLEAN', available: true });
    expect(refreshedPuts).toEqual([1, 2]);
    await expect(database.getAllAsync<{ generation: number; upload_id: string }>(
      'SELECT generation,upload_id FROM evidence_multipart_manifest ORDER BY generation',
    )).resolves.toEqual([
      { generation: 1, upload_id: firstIntent.uploadId },
      { generation: 2, upload_id: refreshedIntent.uploadId },
    ]);
  });

  it('safely re-PUTs a part when the runtime fence wins after provider success but before checkpoint', async () => {
    const record = evidence();
    const request = buildEvidenceInitRequest({ protocolVersion: 2, schemaVersion: 1, evidence: record });
    let current = true;
    let partOnePuts = 0;
    await expect(uploadSanitizedEvidence({
      transport: {
        init: async () => initialized(),
        uploadPart: async (part) => {
          if (part.partNumber === 1) {
            partOnePuts += 1;
            current = false;
          }
          return `uncheckpointed-etag-${part.partNumber}`;
        },
        complete: jest.fn(),
      },
      request,
      plaintext: new Uint8Array(TOTAL_BYTES),
      database,
      evidence: record,
      isRuntimeCurrent: () => current,
    })).rejects.toThrow('MOBILE_RUNTIME_GENERATION_STALE');
    await expect(database.getAllAsync('SELECT * FROM evidence_multipart_part')).resolves.toEqual([]);

    current = true;
    await expect(uploadSanitizedEvidence({
      transport: {
        init: async () => initialized(),
        uploadPart: async (part) => {
          if (part.partNumber === 1) partOnePuts += 1;
          return `durable-etag-${part.partNumber}`;
        },
        complete: async () => ({ attachmentId, state: 'AVAILABLE', scannerStatus: 'CLEAN', available: true }),
      },
      request,
      plaintext: new Uint8Array(TOTAL_BYTES),
      database,
      evidence: record,
      isRuntimeCurrent: () => current,
    })).resolves.toMatchObject({ state: 'AVAILABLE' });
    expect(partOnePuts).toBe(2);
  });

  it('keeps the v1 single-part body and completion contract compatible', async () => {
    const record = evidence(4);
    const request = buildEvidenceInitRequest({ protocolVersion: 1, schemaVersion: 1, evidence: record });
    const plaintext = new Uint8Array([7, 8, 9, 10]);
    const uploadPart = jest.fn(async (_part, bytes: Uint8Array) => {
      expect(bytes).toEqual(plaintext);
      return 'legacy-etag';
    });
    const complete = jest.fn(async () => ({ attachmentId, state: 'AVAILABLE' as const, scannerStatus: 'CLEAN' as const, available: true }));
    await expect(uploadSanitizedEvidence({
      transport: {
        init: async () => ({
          descriptor: {
            protocolVersion: 1,
            schemaVersion: 1,
            attachmentId,
            companyId,
            facilityId,
            entityType: 'WorkOrder',
            entityId: workOrderId,
            fileName: 'manual.pdf',
            mimeType: 'application/pdf',
            byteSize: 4,
            sha256: 'a'.repeat(64),
            state: MobileAttachmentState.UPLOADING,
            createdAt: '2026-08-27T08:00:00.000Z',
          },
          multipartIntent: {
            uploadId: 'legacy-single-part',
            expiresAt: '2099-08-27T10:00:00.000Z',
            parts: [{ partNumber: 1, url: 'https://provider.example/legacy-part' }],
          },
          initializationStatus: 'READY',
          retryable: false,
        }),
        uploadPart,
        complete,
      },
      request,
      plaintext,
      database,
      evidence: record,
      isRuntimeCurrent: () => true,
    })).resolves.toMatchObject({ state: 'AVAILABLE' });
    expect(uploadPart).toHaveBeenCalledTimes(1);
    expect(complete).toHaveBeenCalledWith({
      attachmentId,
      uploadId: 'legacy-single-part',
      parts: [{ partNumber: 1, etag: 'legacy-etag' }],
    }, expect.any(AbortSignal));
  });
});
