import { inspectSanitizedJpeg } from '@/evidence/jpeg';
import {
  cleanupOwnedEvidenceStaging,
  discardOwnedReadyEvidence,
  protectCapturedEvidence,
  readProtectedEvidence,
} from '@/evidence/pipeline';
import { MIN_FREE_STORAGE_RESERVE_BYTES, type EvidenceFile, type EvidenceFileStore } from '@/evidence/types';
import { evidenceScopeId, loadOrCreateEvidenceKey } from '@/evidence/vault';
import { prepareEvidenceCredentialPurge } from '@/evidence/lifecycle';
import {
  buildEvidenceInitRequest,
  isAvailableAttachmentReceipt,
  readEvidenceUploadRetryAt,
  scheduleEvidenceUploadRetry,
  uploadSanitizedEvidence,
} from '@/evidence/upload';
import type { SqlDatabase } from '@/db/types';

function jpeg(segment?: { marker: number; body: Uint8Array }): Uint8Array {
  const bytes = [0xff, 0xd8];
  if (segment) bytes.push(0xff, segment.marker, 0, segment.body.length + 2, ...segment.body);
  bytes.push(0xff, 0xe0, 0, 2, 0xff, 0xda, 0, 2, 0, 1, 2, 3, 0xff, 0xd9);
  return Uint8Array.from(bytes);
}

class MemoryFile implements EvidenceFile {
  data: Uint8Array | null;
  deleteFailure = false;
  constructor(public uri: string, data: Uint8Array | null = null) { this.data = data; }
  get exists() { return this.data !== null; }
  get size() { return this.data?.byteLength ?? 0; }
  async bytes() { if (!this.data) throw new Error('ENOENT'); return this.data; }
  write(bytes: Uint8Array) { this.data = new Uint8Array(bytes); }
  async move(destination: EvidenceFile) { destination.write(await this.bytes()); this.delete(); }
  delete() { if (this.deleteFailure) throw new Error('DELETE_FAILED'); this.data = null; }
}

class MemoryFiles implements EvidenceFileStore {
  entries = new Map<string, MemoryFile>();
  free = MIN_FREE_STORAGE_RESERVE_BYTES * 2;
  availableDiskSpace() { return this.free; }
  ensurePrivateDirectories() {}
  isOwnedCaptureUri(uri: string) { return /^\/(?:camera|source|encoded|reencoded|undeletable)/.test(uri); }
  get(uri: string) { const current = this.entries.get(uri) ?? new MemoryFile(uri); this.entries.set(uri, current); return current; }
  source(uri: string) { return this.get(uri); }
  staging(scope: string, name: string) { return this.get(`/NerythEvidence/${scope}/staging/${name}`); }
  committed(scope: string, name: string) { return this.get(`/NerythEvidence/${scope}/committed/${name}`); }
  listStaging(scope: string) { return [...this.entries.values()].filter((file) => file.uri.includes(`/${scope}/staging/`) && file.exists); }
}

class Database implements SqlDatabase {
  runs: { sql: string; params: unknown[] }[] = [];
  count = 0;
  stagingRows: { local_id: string; payload_json: string }[] = [];
  promotionChanges = 1;
  uploadAttempt: {
    attachment_id: string;
    upload_id: string;
    completion_json: string;
    state: string;
    retry_at: string | null;
  } | null = null;
  private deferredRun: {
    pattern: RegExp;
    started: () => void;
    release: Promise<void>;
  } | null = null;
  deferNextRun(pattern: RegExp): { started: Promise<void>; release: () => void } {
    let started!: () => void;
    let release!: () => void;
    const startedPromise = new Promise<void>((resolve) => { started = resolve; });
    const releasePromise = new Promise<void>((resolve) => { release = resolve; });
    this.deferredRun = { pattern, started, release: releasePromise };
    return { started: startedPromise, release };
  }
  async execAsync() {}
  async runAsync(sql: string, ...params: any[]) {
    if (this.deferredRun?.pattern.test(sql)) {
      const deferred = this.deferredRun;
      this.deferredRun = null;
      deferred.started();
      await deferred.release;
    }
    this.runs.push({ sql, params });
    if (sql.includes('INSERT INTO evidence_upload_attempt')) {
      this.uploadAttempt = {
        attachment_id: params[4], upload_id: params[5], completion_json: params[6],
        state: 'PARTS_UPLOADED', retry_at: null,
      };
    }
    if (this.uploadAttempt && sql.includes("state='RETRYABLE'")) {
      this.uploadAttempt.state = 'RETRYABLE';
      this.uploadAttempt.retry_at = params[0];
    }
    if (this.uploadAttempt && sql.includes("state='COMPLETE'")) {
      this.uploadAttempt.state = 'COMPLETE';
      this.uploadAttempt.retry_at = null;
    }
    const changes = sql.includes("sync_state='LOCAL_DRAFT'")
      ? this.promotionChanges : sql.includes("sync_state='FROZEN'") ? this.count : 1;
    return { changes, lastInsertRowId: 0 };
  }
  async getFirstAsync<T>(sql: string) {
    if (sql.includes('FROM evidence_upload_attempt')) return this.uploadAttempt as T;
    return { count: this.count } as T;
  }
  async getAllAsync<T>() { return this.stagingRows as T[]; }
  async withExclusiveTransactionAsync(task: (database: SqlDatabase) => Promise<void>) {
    const snapshot = {
      runs: [...this.runs],
      uploadAttempt: this.uploadAttempt && { ...this.uploadAttempt },
    };
    try {
      await task(this);
    } catch (error) {
      this.runs = snapshot.runs;
      this.uploadAttempt = snapshot.uploadAttempt;
      throw error;
    }
  }
  async closeAsync() {}
}

const scope = {
  companyId: '00000000-0000-4000-8000-000000000001',
  principalId: '00000000-0000-4000-8000-000000000002',
  facilityId: '00000000-0000-4000-8000-000000000003',
  workOrderId: '00000000-0000-4000-8000-000000000004',
};

describe('private evidence pipeline', () => {
  it('accepts a structurally valid metadata-free JPEG and hashes plaintext', () => {
    const result = inspectSanitizedJpeg(jpeg());
    expect(result.mimeType).toBe('image/jpeg');
    expect(result.sha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it.each([
    ['EXIF APP1', jpeg({ marker: 0xe1, body: new TextEncoder().encode('Exif\0\0GPSLatitude') })],
    ['IPTC APP13', jpeg({ marker: 0xed, body: new TextEncoder().encode('Photoshop 3.0 IPTC') })],
    ['XMP after scan', Uint8Array.from([...jpeg().slice(0, -2), ...new TextEncoder().encode('http://ns.adobe.com/xap'), 0xff, 0xd9])],
  ])('rejects %s metadata', (_name, bytes) => {
    expect(() => inspectSanitizedJpeg(bytes)).toThrow(expect.objectContaining({ code: 'EVIDENCE_METADATA_PRESENT' }));
  });

  it.each([
    ['spoofed magic', Uint8Array.from([0xff, 0xd8, 0, 1, 0xff, 0xd9])],
    ['truncated segment', Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 20, 0xff, 0xd9])],
  ])('rejects %s', (_name, bytes) => {
    expect(() => inspectSanitizedJpeg(bytes)).toThrow(expect.objectContaining({ code: 'EVIDENCE_FORMAT_INVALID' }));
  });

  it('re-encodes, encrypts, promotes and stores durable metadata without plaintext files', async () => {
    const files = new MemoryFiles();
    files.get('/camera/cache.jpg').data = jpeg({ marker: 0xe1, body: new TextEncoder().encode('Exif\0\0GPS') });
    files.get('/reencoded.jpg').data = jpeg();
    const database = new Database();
    const secrets = new Map<string, string>();
    const crypto = {
      randomBytes: async (length: number) => new Uint8Array(length).fill(7),
      encryptAesGcm: async ({ plaintext, nonce }: { plaintext: Uint8Array; nonce: Uint8Array }) => Uint8Array.from([...nonce, ...plaintext, ...new Uint8Array(16)]),
      decryptAesGcm: async ({ sealed }: { sealed: Uint8Array }) => sealed.slice(12, -16),
    };
    const keys = { get: async (key: string) => secrets.get(key) ?? null, set: async (key: string, value: string) => { secrets.set(key, value); } };
    const record = await protectCapturedEvidence({
      database, files, scope, sourceUri: '/camera/cache.jpg',
      keys, crypto,
      reencodeJpeg: async () => '/reencoded.jpg',
      randomId: () => '00000000-0000-4000-8000-000000000099',
      now: () => new Date('2026-08-05T00:00:00.000Z'),
    });
    expect(record.state).toBe('READY');
    expect(record.clientEvidenceId).toBe(record.localId);
    expect(record.plaintextSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(files.get('/camera/cache.jpg').exists).toBe(false);
    expect(files.get('/reencoded.jpg').exists).toBe(false);
    expect([...files.entries.values()].some((file) => file.uri.endsWith('.bin') && file.exists)).toBe(true);
    expect(database.runs.some(({ sql }) => sql.includes("sync_state='LOCAL_DRAFT'"))).toBe(true);
    await expect(readProtectedEvidence({ database, files, keys, crypto, scope, record })).resolves.toEqual(jpeg());
  });

  it('fails honestly for low storage, cache eviction and encryption failure', async () => {
    const base = () => {
      const files = new MemoryFiles();
      files.get('/source.jpg').data = jpeg();
      files.get('/encoded.jpg').data = jpeg();
      return { files, database: new Database() };
    };
    const low = base(); low.files.free = 1;
    await expect(protectCapturedEvidence({ ...low, scope, sourceUri: '/source.jpg', keys: { get: async () => null, set: async () => {} }, crypto: { randomBytes: async (n) => new Uint8Array(n), encryptAesGcm: async () => new Uint8Array(), decryptAesGcm: async () => new Uint8Array() }, reencodeJpeg: async () => '/encoded.jpg' })).rejects.toMatchObject({ code: 'EVIDENCE_LOW_STORAGE' });
    expect(low.files.get('/source.jpg').exists).toBe(false);
    const evicted = base(); evicted.files.get('/source.jpg').data = null;
    await expect(protectCapturedEvidence({ ...evicted, scope, sourceUri: '/source.jpg', keys: { get: async () => null, set: async () => {} }, crypto: { randomBytes: async (n) => new Uint8Array(n), encryptAesGcm: async () => new Uint8Array(), decryptAesGcm: async () => new Uint8Array() }, reencodeJpeg: async () => '/encoded.jpg' })).rejects.toMatchObject({ code: 'CAMERA_CACHE_MISSING' });
    const failed = base();
    let storedKey: string | null = null;
    await expect(protectCapturedEvidence({ ...failed, scope, sourceUri: '/source.jpg', keys: { get: async () => storedKey, set: async (_key, value) => { storedKey = value; } }, crypto: { randomBytes: async (n) => new Uint8Array(n), encryptAesGcm: async () => { throw new Error('native failure'); }, decryptAesGcm: async () => new Uint8Array() }, reencodeJpeg: async () => '/encoded.jpg', randomId: () => '00000000-0000-4000-8000-000000000098' })).rejects.toMatchObject({ code: 'EVIDENCE_ENCRYPTION_FAILED' });
    expect([...failed.files.entries.values()].some((file) => file.uri.endsWith('.tmp') && file.exists)).toBe(false);
  });

  it('owns the captured plaintext before re-encode and reports cleanup failure', async () => {
    const files = new MemoryFiles();
    files.get('/source.jpg').data = jpeg();
    await expect(protectCapturedEvidence({
      database: new Database(), files, scope, sourceUri: '/source.jpg',
      keys: { get: async () => null, set: async () => {} },
      crypto: { randomBytes: async (n) => new Uint8Array(n), encryptAesGcm: async () => new Uint8Array(), decryptAesGcm: async () => new Uint8Array() },
      reencodeJpeg: async () => { throw new Error('REENCODE_FAILED'); },
    })).rejects.toMatchObject({ code: 'EVIDENCE_PERSISTENCE_FAILED' });
    expect(files.get('/source.jpg').exists).toBe(false);

    files.get('/undeletable.jpg').data = jpeg();
    files.get('/undeletable.jpg').deleteFailure = true;
    await expect(protectCapturedEvidence({
      database: new Database(), files, scope, sourceUri: '/undeletable.jpg',
      keys: { get: async () => null, set: async () => {} },
      crypto: { randomBytes: async (n) => new Uint8Array(n), encryptAesGcm: async () => new Uint8Array(), decryptAesGcm: async () => new Uint8Array() },
      reencodeJpeg: async () => { throw new Error('REENCODE_FAILED'); },
    })).rejects.toMatchObject({ code: 'EVIDENCE_PLAINTEXT_CLEANUP_FAILED' });
  });

  it('fails closed when ciphertext promotion updates no manifest row', async () => {
    const files = new MemoryFiles();
    files.get('/source.jpg').data = jpeg();
    files.get('/encoded.jpg').data = jpeg();
    const database = new Database(); database.promotionChanges = 0;
    let key: string | null = null;
    await expect(protectCapturedEvidence({
      database, files, scope, sourceUri: '/source.jpg',
      keys: { get: async () => key, set: async (_name, value) => { key = value; } },
      crypto: {
        randomBytes: async (n) => new Uint8Array(n).fill(2),
        encryptAesGcm: async ({ plaintext, nonce }) => Uint8Array.from([...nonce, ...plaintext, ...new Uint8Array(16)]),
        decryptAesGcm: async () => new Uint8Array(),
      },
      reencodeJpeg: async () => '/encoded.jpg', randomId: () => '00000000-0000-4000-8000-000000000055',
    })).rejects.toMatchObject({ code: 'EVIDENCE_PERSISTENCE_FAILED' });
    expect(files.committed(evidenceScopeId(scope), '00000000-0000-4000-8000-000000000055.bin').exists).toBe(false);
  });

  it('never regenerates a missing per-principal key when evidence already exists', async () => {
    const database = new Database(); database.count = 1;
    await expect(loadOrCreateEvidenceKey({ database, scope, keys: { get: async () => null, set: async () => { throw new Error('must not write'); } }, crypto: { randomBytes: async (n) => new Uint8Array(n), encryptAesGcm: async () => new Uint8Array(), decryptAesGcm: async () => new Uint8Array() } })).rejects.toMatchObject({ code: 'EVIDENCE_KEY_MISSING' });
  });

  it('freezes pending evidence durably and refuses key purge during logout or revoke', async () => {
    const database = new Database(); database.count = 2;
    const remove = jest.fn();
    const result = await prepareEvidenceCredentialPurge({
      database, keys: { get: async () => null, set: async () => undefined, remove }, scope,
      reason: 'LOGOUT',
    });
    expect(result).toEqual({ keyPurged: false, pendingPreserved: true });
    expect(database.runs.some(({ sql, params }) => sql.includes("sync_state='FROZEN'") && params.includes('EVIDENCE_LOGOUT_PENDING_PRESERVED'))).toBe(true);
    expect(remove).not.toHaveBeenCalled();
  });

  it('serializes concurrent first-use key creation for the same principal vault', async () => {
    const database = new Database();
    const secrets = new Map<string, string>();
    let generated = 0;
    const keys = {
      get: async (key: string) => secrets.get(key) ?? null,
      set: async (key: string, value: string) => {
        await Promise.resolve();
        secrets.set(key, value);
      },
    };
    const crypto = {
      randomBytes: async (length: number) => {
        generated += 1;
        await Promise.resolve();
        return new Uint8Array(length).fill(generated);
      },
      encryptAesGcm: async () => new Uint8Array(),
      decryptAesGcm: async () => new Uint8Array(),
    };
    const [first, second] = await Promise.all([
      loadOrCreateEvidenceKey({ database, scope, keys, crypto }),
      loadOrCreateEvidenceKey({ database, scope, keys, crypto }),
    ]);
    expect(first).toEqual(second);
    expect(generated).toBe(1);
  });

  it('serializes capture manifest creation against revoke key purge', async () => {
    let evidenceCount = 0;
    const database = new Database();
    database.getFirstAsync = async <T>() => ({ count: evidenceCount }) as T;
    const baseRun = database.runAsync.bind(database);
    database.runAsync = async (sql: string, ...params: any[]) => {
      const result = await baseRun(sql, ...params);
      if (sql.includes('INSERT INTO evidence_metadata')) {
        evidenceCount = 1;
        database.count = 1;
      }
      return result;
    };
    const files = new MemoryFiles();
    files.get('/source.jpg').data = jpeg();
    files.get('/encoded.jpg').data = jpeg();
    let releaseEncryption!: () => void;
    let encryptionStarted!: () => void;
    const encryptionGate = new Promise<void>((resolve) => { releaseEncryption = resolve; });
    const encryptionStart = new Promise<void>((resolve) => { encryptionStarted = resolve; });
    const secrets = new Map<string, string>();
    const keys = {
      get: async (name: string) => secrets.get(name) ?? null,
      set: async (name: string, value: string) => { secrets.set(name, value); },
      remove: jest.fn(async (name: string) => { secrets.delete(name); }),
    };
    const capture = protectCapturedEvidence({
      database, files, keys, scope, sourceUri: '/source.jpg',
      randomId: () => '00000000-0000-4000-8000-000000000051',
      reencodeJpeg: async () => '/encoded.jpg',
      crypto: {
        randomBytes: async (length) => new Uint8Array(length).fill(4),
        encryptAesGcm: async ({ plaintext, nonce }) => {
          encryptionStarted();
          await encryptionGate;
          return Uint8Array.from([...nonce, ...plaintext, ...new Uint8Array(16)]);
        },
        decryptAesGcm: async () => new Uint8Array(),
      },
    });
    await encryptionStart;
    const revoke = prepareEvidenceCredentialPurge({ database, keys, scope, reason: 'DEVICE_REVOKED' });
    await Promise.resolve();
    expect(keys.remove).not.toHaveBeenCalled();
    releaseEncryption();
    await expect(capture).resolves.toMatchObject({ state: 'READY' });
    await expect(revoke).resolves.toEqual({ keyPurged: false, pendingPreserved: true });
    expect(keys.remove).not.toHaveBeenCalled();
    expect(database.runs.some(({ sql }) => sql.includes("sync_state='FROZEN'"))).toBe(true);
  });

  it('reuses one durable client evidence ID and idempotency key after init response loss', () => {
    const evidence = {
      ...scope,
      localId: '00000000-0000-4000-8000-000000000090',
      clientEvidenceId: '00000000-0000-4000-8000-000000000090',
      idempotencyKey: '00000000-0000-4000-8000-000000000090',
      opaqueFileName: '00000000-0000-4000-8000-000000000090.bin',
      mimeType: 'image/jpeg' as const,
      plaintextSha256: 'a'.repeat(64), plaintextByteSize: 100, ciphertextByteSize: 128,
      state: 'READY' as const, createdAt: '2026-08-05T00:00:00.000Z',
    };
    const first = buildEvidenceInitRequest({ protocolVersion: 2, schemaVersion: 1, evidence });
    const afterResponseLoss = buildEvidenceInitRequest({
      protocolVersion: 2, schemaVersion: 1, evidence: JSON.parse(JSON.stringify(evidence)),
    });
    expect(afterResponseLoss).toEqual(first);
    expect(first).toMatchObject({ clientEvidenceId: evidence.localId, idempotencyKey: evidence.localId });
  });

  it('persists scanner receipts and returns a branded receipt only after AVAILABLE', async () => {
    const descriptor = {
      protocolVersion: 2, schemaVersion: 1, attachmentId: '00000000-0000-4000-8000-000000000080',
      companyId: scope.companyId, facilityId: scope.facilityId, entityType: 'WorkOrder', entityId: scope.workOrderId,
      fileName: 'evidence.jpg', mimeType: 'image/jpeg', byteSize: 100, sha256: 'a'.repeat(64),
      state: 'UPLOADING', createdAt: '2026-08-05T00:00:00.000Z',
    } as const;
    const receipts = [
      { attachmentId: descriptor.attachmentId, state: 'PENDING_SCAN', scannerStatus: 'PENDING', available: false },
      { attachmentId: descriptor.attachmentId, state: 'AVAILABLE', scannerStatus: 'CLEAN', available: true },
    ];
    const database = new Database();
    const evidence = {
      ...scope, localId: '00000000-0000-4000-8000-000000000090',
      clientEvidenceId: '00000000-0000-4000-8000-000000000090',
      idempotencyKey: '00000000-0000-4000-8000-000000000090',
      opaqueFileName: '00000000-0000-4000-8000-000000000090.bin', mimeType: 'image/jpeg' as const,
      plaintextSha256: 'a'.repeat(64), plaintextByteSize: 100, ciphertextByteSize: 128,
      state: 'READY' as const, createdAt: '2026-08-05T00:00:00.000Z',
    };
    const result = await uploadSanitizedEvidence({
      request: {
        protocolVersion: 2, schemaVersion: 1,
        clientEvidenceId: '00000000-0000-4000-8000-000000000090',
        idempotencyKey: '00000000-0000-4000-8000-000000000090', facilityId: scope.facilityId,
        entityType: 'WorkOrder', entityId: scope.workOrderId, fileName: 'evidence.jpg', mimeType: 'image/jpeg',
        byteSize: 100, sha256: 'a'.repeat(64),
      },
      plaintext: new Uint8Array(100), maxStatusPolls: 2, waitForPoll: async () => undefined,
      database, evidence,
      transport: {
        init: async () => ({
          descriptor: descriptor as never,
          multipartIntent: { uploadId: 'upload-1', expiresAt: '2026-08-05T01:00:00.000Z', parts: [{ partNumber: 1, url: 'https://upload.example/opaque' }] },
          initializationStatus: 'READY',
          retryable: false,
        }),
        uploadPart: async () => 'etag-1',
        complete: async () => receipts.shift(),
      },
    });
    expect(database.runs.filter(({ sql }) => sql.includes('attachmentReceipt'))).toHaveLength(2);
    expect(database.runs.some(({ params }) => params.includes('PENDING_SCAN'))).toBe(true);
    expect(database.runs.some(({ params }) => params.includes('REMOTE_AVAILABLE'))).toBe(true);
    expect(isAvailableAttachmentReceipt(result)).toBe(true);
    expect(result).toMatchObject({ state: 'AVAILABLE', available: true, attachmentId: descriptor.attachmentId });
  });

  it('durably schedules another scanner poll instead of parking pending evidence', async () => {
    const attachmentId = '00000000-0000-4000-8000-000000000083';
    const evidence = {
      ...scope, localId: '00000000-0000-4000-8000-000000000093',
      clientEvidenceId: '00000000-0000-4000-8000-000000000093',
      idempotencyKey: '00000000-0000-4000-8000-000000000093',
      opaqueFileName: '00000000-0000-4000-8000-000000000093.bin', mimeType: 'image/jpeg' as const,
      plaintextSha256: 'c'.repeat(64), plaintextByteSize: 100, ciphertextByteSize: 128,
      state: 'READY' as const, createdAt: '2026-08-05T00:00:00.000Z',
    };
    const database = new Database();
    const result = await uploadSanitizedEvidence({
      request: buildEvidenceInitRequest({ protocolVersion: 2, schemaVersion: 1, evidence }),
      plaintext: new Uint8Array(100), maxStatusPolls: 1, database, evidence,
      transport: {
        init: async () => ({
          descriptor: {
            protocolVersion: 2, schemaVersion: 1, attachmentId,
            companyId: scope.companyId, facilityId: scope.facilityId, entityType: 'WorkOrder', entityId: scope.workOrderId,
            fileName: 'evidence.jpg', mimeType: 'image/jpeg', byteSize: 100, sha256: 'c'.repeat(64),
            state: 'UPLOADING', createdAt: '2026-08-05T00:00:00.000Z',
          } as never,
          multipartIntent: { uploadId: 'upload-retry', expiresAt: '2026-08-05T01:00:00.000Z', parts: [{ partNumber: 1, url: 'https://upload.example/retry' }] },
          initializationStatus: 'READY', retryable: false,
        }),
        uploadPart: async () => 'etag-retry',
        complete: async () => ({ attachmentId, state: 'PENDING_SCAN', scannerStatus: 'PENDING', available: false }),
      },
    });
    expect(result).toMatchObject({ state: 'PENDING_SCAN', available: false });
    const retryAt = await readEvidenceUploadRetryAt(database, evidence);
    expect(retryAt).not.toBeNull();
    expect(database.runs.some(({ sql, params }) => sql.includes("state='RETRYABLE'")
      && params.includes('ATTACHMENT_SCAN_PENDING'))).toBe(true);
  });

  it('rolls back retry persistence when the owning runtime is fenced during the update', async () => {
    const evidence = {
      ...scope, localId: '00000000-0000-4000-8000-000000000094',
      clientEvidenceId: '00000000-0000-4000-8000-000000000094',
      idempotencyKey: '00000000-0000-4000-8000-000000000094',
      opaqueFileName: '00000000-0000-4000-8000-000000000094.bin', mimeType: 'image/jpeg' as const,
      plaintextSha256: 'd'.repeat(64), plaintextByteSize: 100, ciphertextByteSize: 128,
      state: 'READY' as const, createdAt: '2026-08-05T00:00:00.000Z',
    };
    const database = new Database();
    database.uploadAttempt = {
      attachment_id: '00000000-0000-4000-8000-000000000084',
      upload_id: 'upload-race', completion_json: '{}', state: 'PARTS_UPLOADED', retry_at: null,
    };
    let current = true;
    const gate = database.deferNextRun(/state='RETRYABLE'/);
    const scheduling = scheduleEvidenceUploadRetry({
      database,
      evidence,
      errorCode: 'ATTACHMENT_UPLOAD_FAILED',
      now: () => new Date('2026-08-05T00:00:00.000Z'),
      isRuntimeCurrent: () => current,
    });
    await gate.started;

    current = false;
    gate.release();

    await expect(scheduling).rejects.toThrow('MOBILE_RUNTIME_GENERATION_STALE');
    expect(database.uploadAttempt).toMatchObject({ state: 'PARTS_UPLOADED', retry_at: null });
    expect(database.runs.some(({ sql }) => sql.includes("state='RETRYABLE'"))).toBe(false);
  });

  it('resumes completion after process loss without persisting or requesting provider URLs again', async () => {
    const attachmentId = '00000000-0000-4000-8000-000000000081';
    const evidence = {
      ...scope, localId: '00000000-0000-4000-8000-000000000091',
      clientEvidenceId: '00000000-0000-4000-8000-000000000091',
      idempotencyKey: '00000000-0000-4000-8000-000000000091',
      opaqueFileName: '00000000-0000-4000-8000-000000000091.bin', mimeType: 'image/jpeg' as const,
      plaintextSha256: 'b'.repeat(64), plaintextByteSize: 100, ciphertextByteSize: 128,
      state: 'READY' as const, createdAt: '2026-08-05T00:00:00.000Z',
    };
    const request = buildEvidenceInitRequest({ protocolVersion: 2, schemaVersion: 1, evidence });
    const database = new Database();
    const init = jest.fn(async () => ({
      descriptor: {
        protocolVersion: 2, schemaVersion: 1, attachmentId,
        companyId: scope.companyId, facilityId: scope.facilityId, entityType: 'WorkOrder', entityId: scope.workOrderId,
        fileName: 'evidence.jpg', mimeType: 'image/jpeg', byteSize: 100, sha256: 'b'.repeat(64),
        state: 'UPLOADING', createdAt: '2026-08-05T00:00:00.000Z',
      } as never,
      multipartIntent: {
        uploadId: 'opaque-upload-token',
        expiresAt: '2026-08-05T01:00:00.000Z',
        parts: [{ partNumber: 1, url: 'https://provider.example/secret-signed-url' }],
      },
      initializationStatus: 'READY' as const,
      retryable: false,
    }));
    const uploadPart = jest.fn(async () => 'etag-after-put');
    const firstTransport = { init, uploadPart, complete: jest.fn() };
    await expect(uploadSanitizedEvidence({
      transport: firstTransport,
      request,
      plaintext: new Uint8Array(100),
      database,
      evidence,
      checkpoint: async () => { throw new Error('SIMULATED_PROCESS_LOSS'); },
    })).rejects.toThrow('SIMULATED_PROCESS_LOSS');
    expect(database.uploadAttempt).not.toBeNull();
    expect(JSON.stringify(database.uploadAttempt)).not.toContain('provider.example');

    const resumedInit = jest.fn();
    const resumedUploadPart = jest.fn();
    const result = await uploadSanitizedEvidence({
      transport: {
        init: resumedInit,
        uploadPart: resumedUploadPart,
        complete: async () => ({ attachmentId, state: 'AVAILABLE', scannerStatus: 'CLEAN', available: true }),
      },
      request,
      plaintext: new Uint8Array(100),
      database,
      evidence,
    });
    expect(init).toHaveBeenCalledTimes(1);
    expect(uploadPart).toHaveBeenCalledTimes(1);
    expect(resumedInit).not.toHaveBeenCalled();
    expect(resumedUploadPart).not.toHaveBeenCalled();
    expect(isAvailableAttachmentReceipt(result)).toBe(true);
  });

  it('persists the recovery manifest before ciphertext and promotes only after staging is durable', async () => {
    const files = new MemoryFiles();
    files.get('/source.jpg').data = jpeg();
    files.get('/encoded.jpg').data = jpeg();
    const database = new Database();
    const events: string[] = [];
    const localId = '00000000-0000-4000-8000-000000000077';
    const scopeId = evidenceScopeId(scope);
    let storedKey: string | null = null;
    await protectCapturedEvidence({
      database, files, scope, sourceUri: '/source.jpg',
      keys: { get: async () => storedKey, set: async (_key, value) => { storedKey = value; } },
      crypto: {
        randomBytes: async (n) => new Uint8Array(n).fill(1),
        encryptAesGcm: async ({ plaintext, nonce }) => Uint8Array.from([...nonce, ...plaintext, ...new Uint8Array(16)]),
        decryptAesGcm: async () => new Uint8Array(),
      },
      reencodeJpeg: async () => '/encoded.jpg', randomId: () => localId,
      checkpoint: async (name) => {
        events.push(name);
        if (name === 'evidence-manifest-durable') {
          expect(database.runs.some(({ sql }) => sql.includes('INSERT INTO evidence_metadata'))).toBe(true);
          expect(files.staging(scopeId, `${localId}.tmp`).exists).toBe(false);
        }
        if (name === 'evidence-staging-durable') {
          expect(files.staging(scopeId, `${localId}.tmp`).exists).toBe(true);
          expect(files.committed(scopeId, `${localId}.bin`).exists).toBe(false);
        }
        if (name === 'evidence-ciphertext-promoted') {
          expect(files.staging(scopeId, `${localId}.tmp`).exists).toBe(false);
          expect(files.committed(scopeId, `${localId}.bin`).exists).toBe(true);
        }
      },
    });
    expect(events).toEqual([
      'evidence-manifest-durable', 'evidence-staging-durable', 'evidence-ciphertext-promoted',
    ]);
  });

  it('keeps failed cleanup retryable and only quarantines after owned files are absent', async () => {
    const database = new Database();
    const ownedId = '00000000-0000-4000-8000-000000000001';
    database.stagingRows = [{
      local_id: ownedId,
      payload_json: JSON.stringify({ temporaryName: `${ownedId}.tmp`, opaqueFileName: `${ownedId}.bin` }),
    }];
    const files = new MemoryFiles();
    const scopeId = evidenceScopeId(scope);
    files.staging(scopeId, `${ownedId}.tmp`).data = new Uint8Array([1]);
    files.committed(scopeId, `${ownedId}.bin`).data = new Uint8Array([1]);
    files.staging(scopeId, 'foreign.tmp').data = new Uint8Array([2]);
    files.committed(scopeId, '00000000-0000-4000-8000-000000000099.bin').data = new Uint8Array([2]);
    files.committed(scopeId, `${ownedId}.bin`).deleteFailure = true;
    const failed = await cleanupOwnedEvidenceStaging({ database, files, scope });
    expect(failed).toEqual({ removed: 1, quarantined: 0, retryable: 1 });
    expect(database.runs.some(({ sql }) => sql.includes("sync_state='RETRYABLE'") && sql.includes('cleanupDueAt'))).toBe(true);
    expect(files.committed(scopeId, `${ownedId}.bin`).exists).toBe(true);

    files.committed(scopeId, `${ownedId}.bin`).deleteFailure = false;
    const result = await cleanupOwnedEvidenceStaging({ database, files, scope });
    expect(result).toEqual({ removed: 1, quarantined: 1, retryable: 0 });
    expect(files.staging(scopeId, 'foreign.tmp').exists).toBe(true);
    expect(files.committed(scopeId, '00000000-0000-4000-8000-000000000099.bin').exists).toBe(true);
  });

  it('persists plaintext cleanup ownership and finishes it after process relaunch', async () => {
    const firstDatabase = new Database();
    const files = new MemoryFiles();
    files.get('/undeletable.jpg').data = jpeg();
    files.get('/undeletable.jpg').deleteFailure = true;
    const localId = '00000000-0000-4000-8000-000000000052';
    await expect(protectCapturedEvidence({
      database: firstDatabase, files, scope, sourceUri: '/undeletable.jpg',
      keys: { get: async () => null, set: async () => undefined },
      crypto: { randomBytes: async (n) => new Uint8Array(n), encryptAesGcm: async () => new Uint8Array(), decryptAesGcm: async () => new Uint8Array() },
      reencodeJpeg: async () => { throw new Error('REENCODE_FAILED'); }, randomId: () => localId,
    })).rejects.toMatchObject({ code: 'EVIDENCE_PLAINTEXT_CLEANUP_FAILED' });
    const journal = firstDatabase.runs.find(({ sql }) => sql.includes("VALUES (?,?,?,?,NULL,NULL,NULL,0,'RETRYABLE'"));
    expect(journal).toBeDefined();
    const persistedPayload = JSON.parse(journal!.params[4] as string);
    expect(persistedPayload).toMatchObject({ cleanupKind: 'PLAINTEXT', cleanupUris: ['/undeletable.jpg'] });

    const relaunchedDatabase = new Database();
    relaunchedDatabase.stagingRows = [{ local_id: localId, payload_json: journal!.params[4] as string }];
    files.get('/undeletable.jpg').deleteFailure = false;
    await expect(cleanupOwnedEvidenceStaging({ database: relaunchedDatabase, files, scope }))
      .resolves.toEqual({ removed: 1, quarantined: 1, retryable: 0 });
    expect(files.get('/undeletable.jpg').exists).toBe(false);
    expect(relaunchedDatabase.runs.some(({ sql, params }) => sql.includes('tombstone=?') && params[0] === 1 && params[1] === 'DELETED')).toBe(true);
  });

  it('does not delete a plaintext cleanup URI outside the controlled capture cache', async () => {
    const database = new Database();
    const localId = '00000000-0000-4000-8000-000000000053';
    database.stagingRows = [{
      local_id: localId,
      payload_json: JSON.stringify({ cleanupKind: 'PLAINTEXT', cleanupUris: ['/foreign/private.txt'], restoreSyncState: 'DELETED' }),
    }];
    const files = new MemoryFiles();
    files.get('/foreign/private.txt').data = new Uint8Array([1]);
    await expect(cleanupOwnedEvidenceStaging({ database, files, scope }))
      .resolves.toEqual({ removed: 0, quarantined: 0, retryable: 1 });
    expect(files.get('/foreign/private.txt').exists).toBe(true);
  });

  it.each(['REPLACED', 'CANCELLED'] as const)('removes an old READY ciphertext when %s and tombstones only after absence', async (reason) => {
    const database = new Database();
    const files = new MemoryFiles();
    const localId = '00000000-0000-4000-8000-000000000044';
    const record = {
      ...scope, localId, clientEvidenceId: localId, idempotencyKey: localId,
      opaqueFileName: `${localId}.bin`, mimeType: 'image/jpeg' as const, plaintextSha256: 'a'.repeat(64),
      plaintextByteSize: 100, ciphertextByteSize: 128, state: 'READY' as const, createdAt: '2026-08-05T00:00:00.000Z',
    };
    files.committed(evidenceScopeId(scope), record.opaqueFileName).data = new Uint8Array([1]);
    await expect(discardOwnedReadyEvidence({ database, files, scope, record, reason }))
      .resolves.toEqual({ state: 'DELETED' });
    expect(files.committed(evidenceScopeId(scope), record.opaqueFileName).exists).toBe(false);
    expect(database.runs.some(({ sql }) => sql.includes('tombstone=1'))).toBe(true);
  });

  it('recovers a failed READY ciphertext deletion without requiring a staging filename', async () => {
    const firstDatabase = new Database();
    const files = new MemoryFiles();
    const localId = '00000000-0000-4000-8000-000000000045';
    const record = {
      ...scope, localId, clientEvidenceId: localId, idempotencyKey: localId,
      opaqueFileName: `${localId}.bin`, mimeType: 'image/jpeg' as const, plaintextSha256: 'a'.repeat(64),
      plaintextByteSize: 100, ciphertextByteSize: 128, state: 'READY' as const, createdAt: '2026-08-05T00:00:00.000Z',
    };
    const committed = files.committed(evidenceScopeId(scope), record.opaqueFileName);
    committed.data = new Uint8Array([1]);
    committed.deleteFailure = true;
    await expect(discardOwnedReadyEvidence({ database: firstDatabase, files, scope, record, reason: 'REPLACED' }))
      .resolves.toEqual({ state: 'RETRYABLE' });
    expect(firstDatabase.runs.some(({ sql }) => sql.includes("'$.cleanupKind','READY_DELETE'"))).toBe(true);

    const relaunchedDatabase = new Database();
    relaunchedDatabase.stagingRows = [{
      local_id: localId,
      payload_json: JSON.stringify({ cleanupKind: 'READY_DELETE', opaqueFileName: record.opaqueFileName }),
    }];
    committed.deleteFailure = false;
    await expect(cleanupOwnedEvidenceStaging({ database: relaunchedDatabase, files, scope }))
      .resolves.toEqual({ removed: 1, quarantined: 1, retryable: 0 });
    expect(committed.exists).toBe(false);
    expect(relaunchedDatabase.runs.some(({ sql, params }) => sql.includes('tombstone=?') && params[0] === 1 && params[1] === 'DELETED')).toBe(true);
  });

  it('quarantines and removes controlled failures after the durable evidence manifest', async () => {
    const files = new MemoryFiles();
    files.get('/source.jpg').data = jpeg();
    files.get('/encoded.jpg').data = jpeg();
    const database = new Database();
    let storedKey: string | null = null;
    const localId = '00000000-0000-4000-8000-000000000066';
    await expect(protectCapturedEvidence({
      database, files, scope, sourceUri: '/source.jpg',
      keys: { get: async () => storedKey, set: async (_key, value) => { storedKey = value; } },
      crypto: {
        randomBytes: async (n) => new Uint8Array(n).fill(1),
        encryptAesGcm: async ({ plaintext, nonce }) => Uint8Array.from([...nonce, ...plaintext, ...new Uint8Array(16)]),
        decryptAesGcm: async () => new Uint8Array(),
      },
      reencodeJpeg: async () => '/encoded.jpg', randomId: () => localId,
      checkpoint: async (name) => {
        if (name === 'evidence-ciphertext-promoted') throw new Error('PROCESS_INTERRUPTED');
      },
    })).rejects.toMatchObject({ code: 'EVIDENCE_PERSISTENCE_FAILED' });
    expect(database.runs.some(({ sql }) => sql.includes("sync_state='QUARANTINED'"))).toBe(true);
    expect(files.staging(evidenceScopeId(scope), `${localId}.tmp`).exists).toBe(false);
    expect(files.committed(evidenceScopeId(scope), `${localId}.bin`).exists).toBe(false);
  });
});
