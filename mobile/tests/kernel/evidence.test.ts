import { inspectSanitizedJpeg } from '@/evidence/jpeg';
import { cleanupOwnedEvidenceStaging, protectCapturedEvidence, readProtectedEvidence } from '@/evidence/pipeline';
import { MIN_FREE_STORAGE_RESERVE_BYTES, type EvidenceFile, type EvidenceFileStore } from '@/evidence/types';
import { evidenceScopeId, loadOrCreateEvidenceKey } from '@/evidence/vault';
import { buildEvidenceInitRequest } from '@/evidence/upload';
import type { SqlDatabase } from '@/db/types';

function jpeg(segment?: { marker: number; body: Uint8Array }): Uint8Array {
  const bytes = [0xff, 0xd8];
  if (segment) bytes.push(0xff, segment.marker, 0, segment.body.length + 2, ...segment.body);
  bytes.push(0xff, 0xe0, 0, 2, 0xff, 0xda, 0, 2, 0, 1, 2, 3, 0xff, 0xd9);
  return Uint8Array.from(bytes);
}

class MemoryFile implements EvidenceFile {
  data: Uint8Array | null;
  constructor(public uri: string, data: Uint8Array | null = null) { this.data = data; }
  get exists() { return this.data !== null; }
  get size() { return this.data?.byteLength ?? 0; }
  async bytes() { if (!this.data) throw new Error('ENOENT'); return this.data; }
  write(bytes: Uint8Array) { this.data = new Uint8Array(bytes); }
  async move(destination: EvidenceFile) { destination.write(await this.bytes()); this.delete(); }
  delete() { this.data = null; }
}

class MemoryFiles implements EvidenceFileStore {
  entries = new Map<string, MemoryFile>();
  free = MIN_FREE_STORAGE_RESERVE_BYTES * 2;
  availableDiskSpace() { return this.free; }
  ensurePrivateDirectories() {}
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
  async execAsync() {}
  async runAsync(sql: string, ...params: any[]) { this.runs.push({ sql, params }); return { changes: 1, lastInsertRowId: 0 }; }
  async getFirstAsync<T>() { return { count: this.count } as T; }
  async getAllAsync<T>() { return this.stagingRows as T[]; }
  async withExclusiveTransactionAsync(task: (database: SqlDatabase) => Promise<void>) { await task(this); }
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
    const evicted = base(); evicted.files.get('/source.jpg').data = null;
    await expect(protectCapturedEvidence({ ...evicted, scope, sourceUri: '/source.jpg', keys: { get: async () => null, set: async () => {} }, crypto: { randomBytes: async (n) => new Uint8Array(n), encryptAesGcm: async () => new Uint8Array(), decryptAesGcm: async () => new Uint8Array() }, reencodeJpeg: async () => '/encoded.jpg' })).rejects.toMatchObject({ code: 'CAMERA_CACHE_MISSING' });
    const failed = base();
    let storedKey: string | null = null;
    await expect(protectCapturedEvidence({ ...failed, scope, sourceUri: '/source.jpg', keys: { get: async () => storedKey, set: async (_key, value) => { storedKey = value; } }, crypto: { randomBytes: async (n) => new Uint8Array(n), encryptAesGcm: async () => { throw new Error('native failure'); }, decryptAesGcm: async () => new Uint8Array() }, reencodeJpeg: async () => '/encoded.jpg', randomId: () => '00000000-0000-4000-8000-000000000098' })).rejects.toMatchObject({ code: 'EVIDENCE_ENCRYPTION_FAILED' });
    expect([...failed.files.entries.values()].some((file) => file.uri.endsWith('.tmp') && file.exists)).toBe(false);
  });

  it('never regenerates a missing per-principal key when evidence already exists', async () => {
    const database = new Database(); database.count = 1;
    await expect(loadOrCreateEvidenceKey({ database, scope, keys: { get: async () => null, set: async () => { throw new Error('must not write'); } }, crypto: { randomBytes: async (n) => new Uint8Array(n), encryptAesGcm: async () => new Uint8Array(), decryptAesGcm: async () => new Uint8Array() } })).rejects.toMatchObject({ code: 'EVIDENCE_KEY_MISSING' });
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

  it('cleans only exact staging and promoted ciphertext owned by scoped crash manifests', async () => {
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
    const result = await cleanupOwnedEvidenceStaging({ database, files, scope });
    expect(result).toEqual({ removed: 2, quarantined: 1 });
    expect(files.staging(scopeId, 'foreign.tmp').exists).toBe(true);
    expect(files.committed(scopeId, '00000000-0000-4000-8000-000000000099.bin').exists).toBe(true);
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
