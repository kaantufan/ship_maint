import { createHash } from 'node:crypto';
import type { EvidenceDiagnostic } from '@/evidence/diagnostics';
import { inspectSanitizedJpeg } from '@/evidence/jpeg';
import {
  cleanupOwnedEvidenceStaging,
  discardOwnedReadyEvidence,
  protectCapturedEvidence,
  protectOwnedEvidence,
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
import type { MobileAttachmentCompleteResponse } from '@neryth/shared/mobile';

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
  multipartManifest: {
    generation: number;
    attachment_id: string;
    upload_id: string;
    protocol_version: number;
    expires_at: string;
    byte_size: number;
    part_count: number;
    manifest_json: string;
  } | null = null;
  multipartParts: {
    part_number: number;
    byte_start: number;
    byte_end_exclusive: number;
    byte_length: number;
    etag: string;
  }[] = [];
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
    let explicitChanges: number | null = null;
    if (sql.includes('INSERT INTO evidence_multipart_manifest')) {
      this.multipartManifest = {
        generation: params[5], attachment_id: params[6], upload_id: params[7], protocol_version: params[8],
        expires_at: params[9], byte_size: params[10], part_count: params[11], manifest_json: params[12],
      };
    }
    if (sql.includes('INSERT INTO evidence_multipart_part')) {
      const existing = this.multipartParts.find(({ part_number }) => part_number === params[6]);
      if (existing) explicitChanges = 0;
      else {
        this.multipartParts.push({
          part_number: params[6], byte_start: params[7], byte_end_exclusive: params[8],
          byte_length: params[9], etag: params[10],
        });
        explicitChanges = 1;
      }
    }
    if (sql.includes('INSERT INTO evidence_upload_attempt')) {
      this.uploadAttempt = {
        attachment_id: params[5], upload_id: params[6], completion_json: params[7],
        state: 'PARTS_UPLOADED', retry_at: null,
      };
    }
    if (this.uploadAttempt && sql.includes("state='RETRYABLE'")) {
      this.uploadAttempt.state = 'RETRYABLE';
      this.uploadAttempt.retry_at = params[0];
    }
    if (this.uploadAttempt && sql.includes("state='COMPLETING'")) {
      this.uploadAttempt.state = 'COMPLETING';
    }
    if (this.uploadAttempt && sql.includes("state='COMPLETE'")) {
      this.uploadAttempt.state = 'COMPLETE';
      this.uploadAttempt.retry_at = null;
    }
    const changes = sql.includes("sync_state='LOCAL_DRAFT'")
      ? this.promotionChanges : sql.includes("sync_state='FROZEN'") ? this.count : 1;
    return { changes: explicitChanges ?? changes, lastInsertRowId: 0 };
  }
  async getFirstAsync<T>(sql: string) {
    if (sql.includes('FROM evidence_upload_attempt')) {
      return (this.uploadAttempt ? { ...this.uploadAttempt, quarantined_at: null } : null) as T;
    }
    if (sql.includes('FROM evidence_multipart_manifest')) return this.multipartManifest as T;
    if (sql.includes('FROM evidence_multipart_part')) return (this.multipartParts[0] ?? null) as T;
    return { count: this.count } as T;
  }
  async getAllAsync<T>(sql?: string) {
    if (sql?.includes('FROM evidence_multipart_part')) return this.multipartParts as T[];
    return this.stagingRows as T[];
  }
  async withExclusiveTransactionAsync(task: (database: SqlDatabase) => Promise<void>) {
    const snapshot = {
      runs: [...this.runs],
      uploadAttempt: this.uploadAttempt && { ...this.uploadAttempt },
      multipartManifest: this.multipartManifest && { ...this.multipartManifest },
      multipartParts: this.multipartParts.map((part) => ({ ...part })),
    };
    try {
      await task(this);
    } catch (error) {
      this.runs = snapshot.runs;
      this.uploadAttempt = snapshot.uploadAttempt;
      this.multipartManifest = snapshot.multipartManifest;
      this.multipartParts = snapshot.multipartParts;
      throw error;
    }
  }
  async closeAsync() {}
}

const scope = {
  companyId: '00000000-0000-4000-8000-000000000001',
  principalId: '00000000-0000-4000-8000-000000000002',
  authzVersion: 7,
  facilityId: '00000000-0000-4000-8000-000000000003',
  workOrderId: '00000000-0000-4000-8000-000000000004',
};

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolver) => { resolve = resolver; });
  return { promise, resolve };
}

function uploadFixture(localSuffix: string, hashCharacter: string) {
  const localId = `00000000-0000-4000-8000-${localSuffix}`;
  const attachmentId = `00000000-0000-4000-8000-${String(Number(localSuffix) + 100).padStart(12, '0')}`;
  const evidence = {
    ...scope,
    localId,
    clientEvidenceId: localId,
    idempotencyKey: localId,
    opaqueFileName: `${localId}.bin`,
    mimeType: 'image/jpeg' as const,
    plaintextSha256: hashCharacter.repeat(64),
    plaintextByteSize: 100,
    ciphertextByteSize: 128,
    state: 'READY' as const,
    createdAt: '2026-08-05T00:00:00.000Z',
  };
  const descriptor = {
    protocolVersion: 2,
    schemaVersion: 1,
    attachmentId,
    companyId: scope.companyId,
    facilityId: scope.facilityId,
    entityType: 'WorkOrder',
    entityId: scope.workOrderId,
    fileName: 'evidence.jpg',
    mimeType: 'image/jpeg',
    byteSize: 100,
    sha256: hashCharacter.repeat(64),
    state: 'UPLOADING',
    createdAt: '2026-08-05T00:00:00.000Z',
  } as const;
  return {
    attachmentId,
    evidence,
    descriptor,
    request: buildEvidenceInitRequest({ protocolVersion: 2, schemaVersion: 1, evidence }),
  };
}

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

  it.each([1, 2] as const)('removes re-encoder metadata before v%s hashing, encryption and durable readback', async (version) => {
    const files = new MemoryFiles();
    const clean = jpeg();
    const metadata = new TextEncoder().encode('Exif\0\0GPSLatitude');
    const iptc = new TextEncoder().encode('Photoshop 3.0 IPTC');
    const encoded = Uint8Array.from([
      ...clean.slice(0, 2), 0xff, 0xe1, 0, metadata.length + 2, ...metadata,
      0xff, 0xed, 0, iptc.length + 2, ...iptc, ...clean.slice(2),
    ]);
    files.get('/camera/cache.jpg').data = jpeg();
    files.get('/reencoded.jpg').data = encoded;
    const database = new Database();
    const keys = { get: async () => 'a'.repeat(64), set: async () => {} };
    const expectedHash = createHash('sha256').update(clean).digest('hex');
    const crypto = {
      randomBytes: async (length: number) => new Uint8Array(length).fill(7),
      encryptAesGcm: jest.fn(async ({ plaintext, nonce, additionalData }: {
        plaintext: Uint8Array; nonce: Uint8Array; additionalData: Uint8Array;
      }) => {
        expect(plaintext).toEqual(clean);
        expect(JSON.parse(new TextDecoder().decode(additionalData))).toMatchObject({
          version, sha256: expectedHash,
          ...(version === 2 ? { plaintextByteSize: clean.length, kind: 'PHOTO' } : {}),
        });
        return Uint8Array.from([...nonce, ...plaintext, ...new Uint8Array(16)]);
      }),
      decryptAesGcm: async ({ sealed }: { sealed: Uint8Array }) => sealed.slice(12, -16),
    };
    const input = {
      database, files, keys, crypto, scope, sourceUri: '/camera/cache.jpg',
      reencodeJpeg: async () => '/reencoded.jpg',
      randomId: () => '00000000-0000-4000-8000-000000000099',
    };
    const record = version === 1 ? await protectCapturedEvidence(input)
      : await protectOwnedEvidence({ ...input, kind: 'PHOTO', mimeType: 'image/jpeg', displayName: 'evidence.jpg' });
    expect(record).toMatchObject({ state: 'READY', plaintextSha256: expectedHash, plaintextByteSize: clean.length });
    expect(crypto.encryptAesGcm).toHaveBeenCalledTimes(1);
    await expect(readProtectedEvidence({ database, files, keys, crypto, scope, record })).resolves.toEqual(clean);
    expect(files.get('/camera/cache.jpg').exists).toBe(false);
    expect(files.get('/reencoded.jpg').exists).toBe(false);
    expect(encoded).toContain(0xe1);
  });

  it('cleans plaintext and never encrypts a truncated metadata segment', async () => {
    const files = new MemoryFiles();
    files.get('/camera/cache.jpg').data = jpeg();
    files.get('/reencoded.jpg').data = Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff, 0xff, 0xd9]);
    const database = new Database();
    const encryptAesGcm = jest.fn(async () => new Uint8Array(100));
    await expect(protectCapturedEvidence({
      database, files, scope, sourceUri: '/camera/cache.jpg',
      reencodeJpeg: async () => '/reencoded.jpg',
      keys: { get: async () => 'a'.repeat(64), set: async () => {} },
      crypto: { randomBytes: async (length) => new Uint8Array(length), encryptAesGcm, decryptAesGcm: async () => new Uint8Array() },
      randomId: () => '00000000-0000-4000-8000-000000000099',
    })).rejects.toMatchObject({ code: 'EVIDENCE_FORMAT_INVALID' });
    expect(encryptAesGcm).not.toHaveBeenCalled();
    expect(database.runs.some(({ sql }) => sql.includes('INSERT INTO evidence_metadata'))).toBe(false);
    expect(files.get('/camera/cache.jpg').exists).toBe(false);
    expect(files.get('/reencoded.jpg').exists).toBe(false);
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
    expect(first).toMatchObject({
      clientEvidenceId: evidence.localId,
      idempotencyKey: evidence.localId,
      evidenceKind: 'PHOTO',
    });
    const legacyV1 = buildEvidenceInitRequest({ protocolVersion: 1, schemaVersion: 1, evidence });
    expect(legacyV1).not.toHaveProperty('evidenceKind');

    const fileRequest = buildEvidenceInitRequest({
      protocolVersion: 2,
      schemaVersion: 1,
      evidence: {
        ...evidence,
        kind: 'FILE',
        displayName: 'engine manual.pdf',
        protectionVersion: 2,
        metadataProtection: 'PDF_EXACT_BYTES_NO_METADATA_CLEAN_CLAIM',
        mimeType: 'application/pdf',
      },
    });
    expect(fileRequest).toMatchObject({
      evidenceKind: 'FILE', mimeType: 'application/pdf', fileName: 'engine manual.pdf',
    });

    const signatureRequest = buildEvidenceInitRequest({
      protocolVersion: 2,
      schemaVersion: 1,
      evidence: {
        ...evidence,
        kind: 'SIGNATURE',
        displayName: 'operator supplied.svg',
        protectionVersion: 2,
        metadataProtection: 'SIGNATURE_PNG_ANCILLARY_STRIPPED',
        mimeType: 'image/png',
      },
    });
    expect(signatureRequest.fileName).toBe('signature.png');
  });

  it('rejects a v2 descriptor whose evidence kind does not exactly match the protected item', async () => {
    const attachmentId = '00000000-0000-4000-8000-000000000089';
    const localId = '00000000-0000-4000-8000-000000000099';
    const evidence = {
      ...scope, localId, clientEvidenceId: localId, idempotencyKey: localId,
      opaqueFileName: `${localId}.bin`, kind: 'FILE' as const, displayName: 'manual.pdf',
      protectionVersion: 2 as const, metadataProtection: 'PDF_EXACT_BYTES_NO_METADATA_CLEAN_CLAIM' as const,
      mimeType: 'application/pdf' as const, plaintextSha256: '9'.repeat(64),
      plaintextByteSize: 100, ciphertextByteSize: 128, state: 'READY' as const,
      createdAt: '2026-08-05T00:00:00.000Z',
    };
    const uploadPart = jest.fn();
    await expect(uploadSanitizedEvidence({
      request: buildEvidenceInitRequest({ protocolVersion: 2, schemaVersion: 1, evidence }),
      plaintext: new Uint8Array(100), database: new Database(), evidence, isRuntimeCurrent: () => true,
      transport: {
        init: async () => ({
          descriptor: {
            protocolVersion: 2, schemaVersion: 1, attachmentId,
            companyId: scope.companyId, facilityId: scope.facilityId,
            entityType: 'WorkOrder', entityId: scope.workOrderId,
            fileName: 'signature.png', evidenceKind: 'SIGNATURE', mimeType: 'image/png',
            byteSize: 100, sha256: '9'.repeat(64), state: 'UPLOADING',
            createdAt: '2026-08-05T00:00:00.000Z',
          } as never,
          multipartIntent: {
            uploadId: 'upload-kind-mismatch', expiresAt: '2099-08-05T01:00:00.000Z',
            parts: [{
              partNumber: 1,
              byteStart: 0,
              byteEndExclusive: 100,
              byteLength: 100,
              url: 'https://upload.example/kind-mismatch',
            }],
          },
          initializationStatus: 'READY', retryable: false,
        }),
        uploadPart,
        complete: jest.fn(),
      },
    })).rejects.toThrow('ATTACHMENT_DESCRIPTOR_SCOPE_MISMATCH');
    expect(uploadPart).not.toHaveBeenCalled();
  });

  it('persists scanner receipts and returns a branded receipt only after AVAILABLE', async () => {
    const descriptor = {
      protocolVersion: 2, schemaVersion: 1, attachmentId: '00000000-0000-4000-8000-000000000080',
      companyId: scope.companyId, facilityId: scope.facilityId, entityType: 'WorkOrder', entityId: scope.workOrderId,
      fileName: 'evidence.jpg', mimeType: 'image/jpeg', byteSize: 100, sha256: 'a'.repeat(64),
      state: 'UPLOADING', createdAt: '2026-08-05T00:00:00.000Z',
    } as const;
    const receipts: MobileAttachmentCompleteResponse[] = [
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
      database, evidence, isRuntimeCurrent: () => true,
      transport: {
        init: async () => ({
          descriptor: descriptor as never,
          multipartIntent: { uploadId: 'upload-1', expiresAt: '2099-08-05T01:00:00.000Z', parts: [{ partNumber: 1, byteStart: 0, byteEndExclusive: 100, byteLength: 100, url: 'https://upload.example/opaque' }] },
          initializationStatus: 'READY',
          retryable: false,
        }),
        uploadPart: async () => 'etag-1',
        complete: async () => receipts.shift()!,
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
      plaintext: new Uint8Array(100), maxStatusPolls: 1, database, evidence, isRuntimeCurrent: () => true,
      transport: {
        init: async () => ({
          descriptor: {
            protocolVersion: 2, schemaVersion: 1, attachmentId,
            companyId: scope.companyId, facilityId: scope.facilityId, entityType: 'WorkOrder', entityId: scope.workOrderId,
            fileName: 'evidence.jpg', mimeType: 'image/jpeg', byteSize: 100, sha256: 'c'.repeat(64),
            state: 'UPLOADING', createdAt: '2026-08-05T00:00:00.000Z',
          } as never,
          multipartIntent: { uploadId: 'upload-retry', expiresAt: '2099-08-05T01:00:00.000Z', parts: [{ partNumber: 1, byteStart: 0, byteEndExclusive: 100, byteLength: 100, url: 'https://upload.example/retry' }] },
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

  it('does not persist an upload attempt when the runtime is fenced during initialization', async () => {
    const fixture = uploadFixture('000000000101', '1');
    const database = new Database();
    const initStarted = deferred<void>();
    const initResult = deferred<{
      descriptor: never;
      multipartIntent: {
        uploadId: string;
        expiresAt: string;
        parts: { partNumber: number; byteStart: number; byteEndExclusive: number; byteLength: number; url: string }[];
      };
      initializationStatus: 'READY';
      retryable: false;
    }>();
    const checkpoint = jest.fn(async () => undefined);
    let current = true;
    const uploadPart = jest.fn(async () => 'etag-must-not-run');
    const complete = jest.fn();
    const uploading = uploadSanitizedEvidence({
      transport: {
        init: async () => {
          initStarted.resolve();
          return initResult.promise;
        },
        uploadPart,
        complete,
      },
      request: fixture.request,
      plaintext: new Uint8Array(100),
      database,
      evidence: fixture.evidence,
      checkpoint,
      isRuntimeCurrent: () => current,
    });
    const rejection = expect(uploading).rejects.toThrow('MOBILE_RUNTIME_GENERATION_STALE');
    await initStarted.promise;

    current = false;
    initResult.resolve({
      descriptor: fixture.descriptor as never,
      multipartIntent: {
        uploadId: 'upload-delayed-init',
        expiresAt: '2099-08-05T01:00:00.000Z',
        parts: [{ partNumber: 1, byteStart: 0, byteEndExclusive: 100, byteLength: 100, url: 'https://provider.example/init' }],
      },
      initializationStatus: 'READY',
      retryable: false,
    });

    await rejection;
    expect(database.runs).toHaveLength(0);
    expect(database.uploadAttempt).toBeNull();
    expect(uploadPart).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
    expect(checkpoint).not.toHaveBeenCalled();
  });

  it('applies one total timeout signal across attachment initialization and later requests', async () => {
    const fixture = uploadFixture('000000000105', '5');
    const database = new Database();
    let initSignal: AbortSignal | undefined;
    const uploading = uploadSanitizedEvidence({
      transport: {
        init: async (_request, signal) => {
          initSignal = signal;
          return new Promise<never>(() => undefined);
        },
        uploadPart: jest.fn(),
        complete: jest.fn(),
      },
      request: fixture.request,
      plaintext: new Uint8Array(100),
      database,
      evidence: fixture.evidence,
      isRuntimeCurrent: () => true,
      totalTimeoutMs: 20,
    });

    await expect(uploading).rejects.toThrow('ATTACHMENT_UPLOAD_TIMEOUT');
    expect(initSignal?.aborted).toBe(true);
    expect(database.runs).toHaveLength(0);
  });

  it('does not persist an upload attempt or checkpoint when fenced during provider upload', async () => {
    const fixture = uploadFixture('000000000102', '2');
    const database = new Database();
    const partStarted = deferred<void>();
    const partResult = deferred<string>();
    const checkpoint = jest.fn(async () => undefined);
    let current = true;
    const complete = jest.fn();
    const uploading = uploadSanitizedEvidence({
      transport: {
        init: async () => ({
          descriptor: fixture.descriptor as never,
          multipartIntent: {
            uploadId: 'upload-delayed-part',
            expiresAt: '2099-08-05T01:00:00.000Z',
            parts: [{ partNumber: 1, byteStart: 0, byteEndExclusive: 100, byteLength: 100, url: 'https://provider.example/part' }],
          },
          initializationStatus: 'READY',
          retryable: false,
        }),
        uploadPart: async () => {
          partStarted.resolve();
          return partResult.promise;
        },
        complete,
      },
      request: fixture.request,
      plaintext: new Uint8Array(100),
      database,
      evidence: fixture.evidence,
      checkpoint,
      isRuntimeCurrent: () => current,
    });
    const rejection = expect(uploading).rejects.toThrow('MOBILE_RUNTIME_GENERATION_STALE');
    await partStarted.promise;

    current = false;
    partResult.resolve('etag-after-fence');

    await rejection;
    expect(database.runs).toHaveLength(1);
    expect(database.runs[0]?.sql).toContain('INSERT INTO evidence_multipart_manifest');
    expect(database.multipartParts).toHaveLength(0);
    expect(database.uploadAttempt).toBeNull();
    expect(complete).not.toHaveBeenCalled();
    expect(checkpoint).not.toHaveBeenCalled();
  });

  it('does not persist a late completion receipt or COMPLETE state after fencing', async () => {
    const fixture = uploadFixture('000000000103', '3');
    const database = new Database();
    const completion = {
      attachmentId: fixture.attachmentId,
      uploadId: 'upload-delayed-complete',
      parts: [{ partNumber: 1, etag: 'etag-before-relaunch' }],
    };
    database.uploadAttempt = {
      attachment_id: fixture.attachmentId,
      upload_id: completion.uploadId,
      completion_json: JSON.stringify(completion),
      state: 'PARTS_UPLOADED',
      retry_at: null,
    };
    const completeStarted = deferred<void>();
    const completeResult = deferred<MobileAttachmentCompleteResponse>();
    const checkpoint = jest.fn(async () => undefined);
    let current = true;
    const uploading = uploadSanitizedEvidence({
      transport: {
        init: jest.fn(),
        uploadPart: jest.fn(),
        complete: async () => {
          completeStarted.resolve();
          return completeResult.promise;
        },
      },
      request: fixture.request,
      plaintext: new Uint8Array(100),
      database,
      evidence: fixture.evidence,
      checkpoint,
      isRuntimeCurrent: () => current,
    });
    const rejection = expect(uploading).rejects.toThrow('MOBILE_RUNTIME_GENERATION_STALE');
    await completeStarted.promise;
    const writesBeforeFence = database.runs.length;
    expect(database.uploadAttempt.state).toBe('COMPLETING');

    current = false;
    completeResult.resolve({
      attachmentId: fixture.attachmentId,
      state: 'AVAILABLE',
      scannerStatus: 'CLEAN',
      available: true,
    });

    await rejection;
    expect(database.runs).toHaveLength(writesBeforeFence);
    expect(database.runs.some(({ sql }) => sql.includes('attachmentReceipt'))).toBe(false);
    expect(database.runs.some(({ sql }) => sql.includes("state='COMPLETE'"))).toBe(false);
    expect(database.uploadAttempt).toMatchObject({ state: 'COMPLETING' });
    expect(checkpoint).not.toHaveBeenCalled();
  });

  it('rolls back receipt persistence when the runtime is fenced inside the terminal transaction', async () => {
    const fixture = uploadFixture('000000000104', '4');
    const database = new Database();
    const completion = {
      attachmentId: fixture.attachmentId,
      uploadId: 'upload-terminal-transaction',
      parts: [{ partNumber: 1, etag: 'etag-terminal' }],
    };
    database.uploadAttempt = {
      attachment_id: fixture.attachmentId,
      upload_id: completion.uploadId,
      completion_json: JSON.stringify(completion),
      state: 'PARTS_UPLOADED',
      retry_at: null,
    };
    let current = true;
    const receiptWrite = database.deferNextRun(/attachmentReceipt/);
    const uploading = uploadSanitizedEvidence({
      transport: {
        init: jest.fn(),
        uploadPart: jest.fn(),
        complete: async () => ({
          attachmentId: fixture.attachmentId,
          state: 'AVAILABLE',
          scannerStatus: 'CLEAN',
          available: true,
        }),
      },
      request: fixture.request,
      plaintext: new Uint8Array(100),
      database,
      evidence: fixture.evidence,
      isRuntimeCurrent: () => current,
    });
    const rejection = expect(uploading).rejects.toThrow('MOBILE_RUNTIME_GENERATION_STALE');
    await receiptWrite.started;
    const writesBeforeFence = database.runs.length;

    current = false;
    receiptWrite.release();

    await rejection;
    expect(database.runs).toHaveLength(writesBeforeFence);
    expect(database.runs.some(({ sql }) => sql.includes('attachmentReceipt'))).toBe(false);
    expect(database.runs.some(({ sql }) => sql.includes("state='COMPLETE'"))).toBe(false);
    expect(database.uploadAttempt).toMatchObject({ state: 'COMPLETING' });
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
        expiresAt: '2099-08-05T01:00:00.000Z',
        parts: [{ partNumber: 1, byteStart: 0, byteEndExclusive: 100, byteLength: 100, url: 'https://provider.example/secret-signed-url' }],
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
      isRuntimeCurrent: () => true,
      checkpoint: async () => { throw new Error('SIMULATED_PROCESS_LOSS'); },
    })).rejects.toThrow('SIMULATED_PROCESS_LOSS');
    expect(database.uploadAttempt).toBeNull();
    expect(database.multipartParts).toEqual([expect.objectContaining({ part_number: 1, etag: 'etag-after-put' })]);
    expect(JSON.stringify(database.multipartManifest)).not.toContain('provider.example');

    const resumedInit = jest.fn(async () => ({
      descriptor: {
        protocolVersion: 2, schemaVersion: 1, attachmentId,
        companyId: scope.companyId, facilityId: scope.facilityId, entityType: 'WorkOrder', entityId: scope.workOrderId,
        fileName: 'evidence.jpg', mimeType: 'image/jpeg', byteSize: 100, sha256: 'b'.repeat(64),
        state: 'UPLOADING', createdAt: '2026-08-05T00:00:00.000Z',
      } as never,
      multipartIntent: {
        uploadId: 'opaque-upload-token',
        expiresAt: '2099-08-05T01:00:00.000Z',
        parts: [{
          partNumber: 1, byteStart: 0, byteEndExclusive: 100, byteLength: 100,
          url: 'https://provider.example/fresh-signed-url',
        }],
      },
      initializationStatus: 'READY' as const,
      retryable: false,
    }));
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
      isRuntimeCurrent: () => true,
    });
    expect(init).toHaveBeenCalledTimes(1);
    expect(uploadPart).toHaveBeenCalledTimes(1);
    expect(resumedInit).toHaveBeenCalledTimes(1);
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
    const journal = firstDatabase.runs.find(({ sql }) => sql.includes('VALUES (?,?,?,?,NULL,NULL,NULL,0,?,?,?)'));
    expect(journal).toBeDefined();
    expect(journal!.params[4]).toBe('RETRYABLE');
    const persistedPayload = JSON.parse(journal!.params[5] as string);
    expect(persistedPayload).toMatchObject({ cleanupKind: 'PLAINTEXT', cleanupUris: ['/undeletable.jpg'] });

    const relaunchedDatabase = new Database();
    relaunchedDatabase.stagingRows = [{ local_id: localId, payload_json: journal!.params[5] as string }];
    files.get('/undeletable.jpg').deleteFailure = false;
    await expect(cleanupOwnedEvidenceStaging({ database: relaunchedDatabase, files, scope }))
      .resolves.toEqual({ removed: 1, quarantined: 1, retryable: 0 });
    expect(files.get('/undeletable.jpg').exists).toBe(false);
    expect(relaunchedDatabase.runs.some(({ sql, params }) => sql.includes('tombstone=?') && params[0] === 1 && params[1] === 'DELETED')).toBe(true);
  });

  it('journals a post-fence plaintext cleanup as quarantined instead of retryable', async () => {
    const database = new Database();
    const files = new MemoryFiles();
    files.get('/undeletable.jpg').data = jpeg();
    files.get('/undeletable.jpg').deleteFailure = true;
    let runtimeCurrent = true;
    const localId = '00000000-0000-4000-8000-000000000054';

    await expect(protectCapturedEvidence({
      database,
      files,
      scope,
      sourceUri: '/undeletable.jpg',
      keys: { get: async () => null, set: async () => undefined },
      crypto: {
        randomBytes: async (n) => new Uint8Array(n),
        encryptAesGcm: async () => new Uint8Array(),
        decryptAesGcm: async () => new Uint8Array(),
      },
      reencodeJpeg: async () => {
        runtimeCurrent = false;
        throw new Error('AUTHORITY_FENCED');
      },
      randomId: () => localId,
      isRuntimeCurrent: () => runtimeCurrent,
    })).rejects.toMatchObject({ code: 'EVIDENCE_PLAINTEXT_CLEANUP_FAILED' });

    const journal = database.runs.find(({ sql }) => sql.includes('VALUES (?,?,?,?,NULL,NULL,NULL,0,?,?,?)'));
    expect(journal?.params[4]).toBe('QUARANTINED');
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


describe('bounded evidence stage diagnostics', () => {
  it.each(['REENCODE', 'INSPECT', 'ENCRYPT'] as const)('identifies %s rejection without leaking payload and still deletes plaintext', async (stage) => {
    const events: EvidenceDiagnostic[] = [];
    const files = new MemoryFiles();
    files.get('/camera/cache.jpg').data = jpeg();
    files.get('/reencoded.jpg').data = stage === 'INSPECT'
      ? jpeg({ marker: 0xfe, body: new TextEncoder().encode('Exif\0\0private-image') }) : jpeg();
    const failure = new Error('private-native-path-and-token');
    const input = {
      database: new Database(), files, scope, sourceUri: '/camera/cache.jpg',
      diagnostic: (event: EvidenceDiagnostic) => { events.push(event); },
      keys: { get: async () => 'a'.repeat(64), set: async () => {} },
      crypto: {
        randomBytes: async (length: number) => new Uint8Array(length),
        encryptAesGcm: async () => { throw failure; },
        decryptAesGcm: async () => new Uint8Array(),
      },
      reencodeJpeg: async () => { if (stage === 'REENCODE') throw failure; return '/reencoded.jpg'; },
      randomId: () => '00000000-0000-4000-8000-000000000099',
    };
    await expect(protectCapturedEvidence(input)).rejects.toBeInstanceOf(Error);
    expect(events).toContainEqual({ stage, status: 'FAIL', code: stage === 'INSPECT'
      ? 'EVIDENCE_METADATA_PRESENT' : stage === 'ENCRYPT' ? 'EVIDENCE_ENCRYPTION_FAILED' : 'NATIVE_UNKNOWN' });
    expect(events.at(-1)).toEqual({ stage: 'CLEANUP', status: 'PASS', code: null });
    expect(files.get('/camera/cache.jpg').exists).toBe(false);
    if (stage !== 'REENCODE') expect(files.get('/reencoded.jpg').exists).toBe(false);
    expect(JSON.stringify(events)).not.toMatch(/private|camera|cache|reencoded|token|00000000/);
  });

  it('does not let a failed diagnostic sink prevent ciphertext persistence or cleanup', async () => {
    const files = new MemoryFiles();
    files.get('/camera/cache.jpg').data = jpeg();
    files.get('/reencoded.jpg').data = jpeg();
    const record = await protectCapturedEvidence({
      database: new Database(), files, scope, sourceUri: '/camera/cache.jpg',
      diagnostic: () => { throw new Error('journal unavailable'); },
      keys: { get: async () => 'a'.repeat(64), set: async () => {} },
      crypto: {
        randomBytes: async (length) => new Uint8Array(length),
        encryptAesGcm: async ({ plaintext }) => new Uint8Array(plaintext.length + 28),
        decryptAesGcm: async () => new Uint8Array(),
      },
      reencodeJpeg: async () => '/reencoded.jpg',
      randomId: () => '00000000-0000-4000-8000-000000000099',
    });
    expect(record.state).toBe('READY');
    expect(files.get('/camera/cache.jpg').exists).toBe(false);
    expect(files.get('/reencoded.jpg').exists).toBe(false);
  });
});
