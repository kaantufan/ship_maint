import { createHash } from 'node:crypto';
import {
  MAX_EVIDENCE_ITEMS,
  MAX_EVIDENCE_BYTES,
  MIN_FREE_STORAGE_RESERVE_BYTES,
  type EvidenceFile,
  type EvidenceFileStore,
  type EvidenceRecord,
} from '@/evidence/types';
import {
  discardOwnedReadyEvidence,
  inspectEvidencePlaintext,
  normalizeEvidenceRecord,
  protectCapturedEvidence,
  protectOwnedEvidence,
  readProtectedEvidence,
} from '@/evidence/pipeline';
import {
  canonicalEvidenceDisplayName,
  collectBoundedEvidenceBytes,
  deleteOwnedPlaintextWithRetry,
  importPdfDocumentToOwnedCache,
  sanitizeEvidenceDisplayName,
  sweepOwnedTransientPlaintext,
} from '@/evidence/document';
import {
  persistCanonicalSignatureCapture,
  sanitizeSignaturePng,
  validateSignatureStrokes,
} from '@/evidence/signature';
import { evidenceScopeId } from '@/evidence/vault';
import type { SqlDatabase } from '@/db/types';

const scope = {
  companyId: '00000000-0000-4000-8000-000000000001',
  principalId: '00000000-0000-4000-8000-000000000002',
  authzVersion: 7,
  facilityId: '00000000-0000-4000-8000-000000000003',
  workOrderId: '00000000-0000-4000-8000-000000000004',
};

const pdf = (suffix = '') => new TextEncoder().encode(`%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF${suffix}`);
const jpeg = () => Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 2, 0xff, 0xda, 0, 2, 1, 2, 0xff, 0xd9]);

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = new TextEncoder().encode(type);
  const output = new Uint8Array(12 + data.byteLength);
  const view = new DataView(output.buffer);
  view.setUint32(0, data.byteLength);
  output.set(typeBytes, 4);
  output.set(data, 8);
  view.setUint32(8 + data.byteLength, crc32(Uint8Array.from([...typeBytes, ...data])));
  return output;
}

function signaturePng(withMetadata = false): Uint8Array {
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, 1);
  view.setUint32(4, 1);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Uint8Array.from([
    137, 80, 78, 71, 13, 10, 26, 10,
    ...pngChunk('IHDR', ihdr),
    ...(withMetadata ? pngChunk('tEXt', new TextEncoder().encode('Author\0Operator')) : []),
    ...pngChunk('IDAT', Uint8Array.from([0x78, 0x9c, 0x63, 0, 0, 0, 2, 0, 1])),
    ...pngChunk('IEND', new Uint8Array()),
  ]);
}

class MemoryFile implements EvidenceFile {
  deleteFailure = false;
  constructor(public uri: string, public data: Uint8Array | null = null) {}
  get exists() { return this.data !== null; }
  get size() { return this.data?.byteLength ?? 0; }
  async bytes() { if (!this.data) throw new Error('ENOENT'); return new Uint8Array(this.data); }
  write(bytes: Uint8Array) { this.data = new Uint8Array(bytes); }
  async move(destination: EvidenceFile) { destination.write(await this.bytes()); this.delete(); }
  delete() { if (this.deleteFailure) throw new Error('DELETE_FAILED'); this.data = null; }
}

class MemoryFiles implements EvidenceFileStore {
  entries = new Map<string, MemoryFile>();
  availableDiskSpace() { return MIN_FREE_STORAGE_RESERVE_BYTES * 4; }
  ensurePrivateDirectories() {}
  isOwnedCaptureUri(uri: string) { return uri.startsWith('/owned/'); }
  file(uri: string) { const value = this.entries.get(uri) ?? new MemoryFile(uri); this.entries.set(uri, value); return value; }
  source(uri: string) { return this.file(uri); }
  staging(scopeId: string, name: string) { return this.file(`/private/${scopeId}/staging/${name}`); }
  committed(scopeId: string, name: string) { return this.file(`/private/${scopeId}/committed/${name}`); }
  listStaging(scopeId: string) { return [...this.entries.values()].filter((file) => file.uri.includes(`/${scopeId}/staging/`)); }
}

class Database implements SqlDatabase {
  runs: { sql: string; params: unknown[] }[] = [];
  evidenceCount = 0;
  async execAsync() {}
  async runAsync(sql: string, ...params: any[]) {
    this.runs.push({ sql, params });
    if (sql.includes('INSERT INTO evidence_metadata')) this.evidenceCount += 1;
    return { changes: 1, lastInsertRowId: 0 };
  }
  async getFirstAsync<T>(sql: string) {
    return { count: sql.includes("json_extract(payload_json,'$.workOrderId')") ? this.evidenceCount : 0 } as T;
  }
  async getAllAsync<T>() { return [] as T[]; }
  async withExclusiveTransactionAsync(task: (database: SqlDatabase) => Promise<void>) { await task(this); }
  async closeAsync() {}
}

function cryptoFixture(aadLog: string[]) {
  return {
    randomBytes: async (length: number) => new Uint8Array(length).fill(9),
    encryptAesGcm: async ({ plaintext, nonce, additionalData }: { plaintext: Uint8Array; nonce: Uint8Array; additionalData: Uint8Array }) => {
      aadLog.push(new TextDecoder().decode(additionalData));
      return Uint8Array.from([...nonce, ...plaintext, ...new Uint8Array(16)]);
    },
    decryptAesGcm: async ({ sealed, additionalData }: { sealed: Uint8Array; additionalData: Uint8Array }) => {
      aadLog.push(new TextDecoder().decode(additionalData));
      return sealed.slice(12, -16);
    },
  };
}

describe('multi-evidence v2 core', () => {
  it('exposes a hard model limit of ten evidence items', () => {
    expect(MAX_EVIDENCE_ITEMS).toBe(10);
  });

  it('normalizes display names without controls, bidi controls, separators, or UTF-8 overflow', () => {
    const value = sanitizeEvidenceDisplayName(`  réport:/..\\\u202E\u0000${'🚢'.repeat(100)}.pdf  `, 'document.pdf');
    expect(value).toBe(value.normalize('NFC'));
    expect(value).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069/:\\]/u);
    expect(new TextEncoder().encode(value).byteLength).toBeLessThanOrEqual(255);
  });

  it('uses kind-correct canonical filenames with an exact PDF extension', () => {
    expect(canonicalEvidenceDisplayName('PHOTO', 'ignored.png')).toBe('evidence.jpg');
    expect(canonicalEvidenceDisplayName('SIGNATURE', 'ignored.jpg')).toBe('signature.png');
    expect(canonicalEvidenceDisplayName('FILE', 'manual/engine\u202E.PDF')).toBe('manual engine.pdf');
    expect(new TextEncoder().encode(canonicalEvidenceDisplayName('FILE', `${'\u{1f6a2}'.repeat(100)}.pdf`)).byteLength)
      .toBeLessThanOrEqual(255);
  });

  it.each([
    ['PHOTO', 'image/jpeg', pdf()],
    ['FILE', 'application/pdf', jpeg()],
    ['SIGNATURE', 'image/png', jpeg()],
  ] as const)('rejects %s evidence when %s magic does not match', (kind, mimeType, bytes) => {
    expect(() => inspectEvidencePlaintext({ kind, mimeType, bytes })).toThrow(
      expect.objectContaining({ code: 'EVIDENCE_FORMAT_INVALID' }),
    );
  });

  it('keeps PDF bytes exact and makes no metadata-clean claim', () => {
    const bytes = pdf('\n');
    const result = inspectEvidencePlaintext({ kind: 'FILE', mimeType: 'application/pdf', bytes });
    expect(result.byteSize).toBe(bytes.byteLength);
    expect(result.sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
    expect(result.metadataProtection).toBe('PDF_EXACT_BYTES_NO_METADATA_CLEAN_CLAIM');
  });

  it('strips signature ancillary chunks and rejects malformed strokes', () => {
    const canonical = sanitizeSignaturePng(signaturePng(true));
    expect(new TextDecoder().decode(canonical)).not.toContain('Author');
    expect(() => inspectEvidencePlaintext({ kind: 'SIGNATURE', mimeType: 'image/png', bytes: canonical })).not.toThrow();
    expect(() => validateSignatureStrokes([{ points: [{ x: Number.NaN, y: 0.5 }] }])).toThrow(
      expect.objectContaining({ code: 'EVIDENCE_FORMAT_INVALID' }),
    );
  });

  it('copies a picker URI immediately, cleans the picker copy, and returns only an owned URI', async () => {
    const events: string[] = [];
    const result = await importPdfDocumentToOwnedCache({
      asset: {
        uri: 'content://provider/private/7', name: 'manual/engine.pdf', mimeType: 'application/pdf', size: pdf().byteLength,
      },
      allocateOwnedUri: () => '/owned/import/7.pdf',
      copyImmediately: async (source, destination) => { events.push(`copy:${source}->${destination}`); },
      readOwnedBytes: async (uri) => { events.push(`read:${uri}`); return pdf(); },
      isOwnedUri: (uri) => uri.startsWith('/owned/'),
      cleanupPickerCopy: async (uri) => { events.push(`cleanup:${uri}`); },
      deleteOwnedUri: async () => { throw new Error('must not clean successful import'); },
    });
    expect(events).toEqual([
      'copy:content://provider/private/7->/owned/import/7.pdf',
      'read:/owned/import/7.pdf',
      'cleanup:content://provider/private/7',
    ]);
    expect(result).toMatchObject({ ownedUri: '/owned/import/7.pdf', displayName: 'manual engine.pdf', mimeType: 'application/pdf' });
    expect(JSON.stringify(result)).not.toContain('content://');
  });

  it('snapshots validated picker metadata before the asynchronous copy boundary', async () => {
    const asset = {
      uri: 'content://provider/stable', name: 'stable.pdf', mimeType: 'application/pdf', size: pdf().byteLength,
    };
    const result = await importPdfDocumentToOwnedCache({
      asset,
      allocateOwnedUri: () => '/owned/import/stable.pdf',
      copyImmediately: async (_source, _destination, declaredByteSize) => {
        expect(declaredByteSize).toBe(pdf().byteLength);
        asset.size = MAX_EVIDENCE_BYTES + 1;
        asset.name = 'mutated.exe';
      },
      readOwnedBytes: async () => pdf(),
      isOwnedUri: (uri) => uri.startsWith('/owned/'),
      cleanupPickerCopy: async () => undefined,
      deleteOwnedUri: async () => undefined,
    });
    expect(result.displayName).toBe('stable.pdf');
  });

  it.each([
    ['missing', undefined],
    ['zero', 0],
    ['not finite', Number.NaN],
    ['fractional', 1.5],
    ['oversize', MAX_EVIDENCE_BYTES + 1],
  ])('rejects %s picker size before allocating or copying', async (_case, size) => {
    const allocateOwnedUri = jest.fn(() => '/owned/import/rejected.pdf');
    const copyImmediately = jest.fn(async () => undefined);
    await expect(importPdfDocumentToOwnedCache({
      asset: {
        uri: 'content://provider/rejected', name: 'manual.pdf', mimeType: 'application/pdf',
        ...(size === undefined ? {} : { size }),
      },
      allocateOwnedUri,
      copyImmediately,
      readOwnedBytes: async () => pdf(),
      isOwnedUri: () => true,
      cleanupPickerCopy: jest.fn(async () => undefined),
      deleteOwnedUri: jest.fn(async () => undefined),
    })).rejects.toMatchObject({ code: size !== undefined && size > MAX_EVIDENCE_BYTES ? 'EVIDENCE_OVERSIZE' : 'EVIDENCE_FORMAT_INVALID' });
    expect(allocateOwnedUri).not.toHaveBeenCalled();
    expect(copyImmediately).not.toHaveBeenCalled();
  });

  it('bounds streamed source bytes against both the declared size and hard cap', async () => {
    const forged = async function* () {
      yield new Uint8Array(4);
      yield new Uint8Array(4);
    };
    await expect(collectBoundedEvidenceBytes(forged(), 4, MAX_EVIDENCE_BYTES))
      .rejects.toMatchObject({ code: 'EVIDENCE_FORMAT_INVALID' });
    const oversize = async function* () {
      yield new Uint8Array(MAX_EVIDENCE_BYTES);
      yield new Uint8Array(1);
    };
    await expect(collectBoundedEvidenceBytes(oversize(), MAX_EVIDENCE_BYTES, MAX_EVIDENCE_BYTES))
      .rejects.toMatchObject({ code: 'EVIDENCE_OVERSIZE' });
  });

  it.each(['copy', 'inspect', 'picker-cleanup'] as const)('removes partial plaintext after %s failure', async (failure) => {
    const events: string[] = [];
    await expect(importPdfDocumentToOwnedCache({
      asset: { uri: 'content://provider/failure', name: 'manual.pdf', mimeType: 'application/pdf', size: pdf().byteLength },
      allocateOwnedUri: () => '/owned/import/failure.pdf',
      copyImmediately: async () => {
        events.push('copy');
        if (failure === 'copy') throw new Error('/private/provider/path must not leak');
      },
      readOwnedBytes: async () => failure === 'inspect' ? jpeg() : pdf(),
      isOwnedUri: (uri) => uri.startsWith('/owned/'),
      cleanupPickerCopy: async () => {
        events.push('cleanup-source');
        if (failure === 'picker-cleanup') throw new Error('/private/cache/path must not leak');
      },
      deleteOwnedUri: async () => { events.push('delete-destination'); },
    })).rejects.toMatchObject({ message: expect.not.stringContaining('/private/') });
    expect(events).toContain('cleanup-source');
    expect(events).toContain('delete-destination');
  });

  it('cleans a picker-owned source when destination allocation fails', async () => {
    const cleanupPickerCopy = jest.fn(async () => undefined);
    await expect(importPdfDocumentToOwnedCache({
      asset: { uri: '/owned/picker/manual.pdf', name: 'manual.pdf', mimeType: 'application/pdf', size: pdf().byteLength },
      allocateOwnedUri: () => { throw new Error('/owned/transient/private'); },
      copyImmediately: jest.fn(async () => undefined),
      readOwnedBytes: async () => pdf(),
      isOwnedUri: (uri) => uri.startsWith('/owned/'),
      cleanupPickerCopy,
      deleteOwnedUri: jest.fn(async () => undefined),
    })).rejects.toMatchObject({ code: 'EVIDENCE_PERSISTENCE_FAILED', message: 'EVIDENCE_PERSISTENCE_FAILED' });
    expect(cleanupPickerCopy).toHaveBeenCalledWith('/owned/picker/manual.pdf');
  });

  it('retries picker plaintext deletion with a fixed bound', () => {
    const pickerCopy = {
      exists: true,
      delete: jest.fn(() => {
        if (pickerCopy.delete.mock.calls.length === 1) throw new Error('DELETE_FAILED');
        pickerCopy.exists = false;
      }),
    };
    expect(deleteOwnedPlaintextWithRetry(pickerCopy)).toEqual({ absent: true, removed: true });
    expect(pickerCopy.delete).toHaveBeenCalledTimes(2);
  });

  it('retries safe transient orphan cleanup on relaunch and never touches foreign names', async () => {
    const attempts = new Map<string, number>();
    const orphan = {
      name: '00000000-0000-4000-8000-000000000099.pdf',
      exists: true,
      delete: jest.fn(() => {
        const attempt = (attempts.get('orphan') ?? 0) + 1;
        attempts.set('orphan', attempt);
        if (attempt === 1) throw new Error('transient delete failed');
        orphan.exists = false;
      }),
    };
    const foreign = { name: 'operator-manual.pdf', exists: true, delete: jest.fn() };
    expect(sweepOwnedTransientPlaintext([orphan, foreign])).toEqual({ removed: 1, remaining: 0, ignored: 1 });
    expect(orphan.delete).toHaveBeenCalledTimes(2);
    expect(foreign.delete).not.toHaveBeenCalled();
  });

  it('removes the canonical signature output if rendered-source deletion fails', async () => {
    const deleteDestination = jest.fn(async () => undefined);
    await expect(persistCanonicalSignatureCapture({
      renderedUri: '/owned/transient/source.png',
      destinationUri: '/owned/transient/canonical.png',
      isOwnedUri: () => true,
      readRenderedBytes: async () => signaturePng(true),
      writeDestination: async () => undefined,
      verifyDestination: async () => true,
      deleteRenderedSource: async () => { throw new Error('/owned/transient/source.png'); },
      deleteDestination,
    })).rejects.toMatchObject({ code: 'EVIDENCE_PLAINTEXT_CLEANUP_FAILED' });
    expect(deleteDestination).toHaveBeenCalledWith('/owned/transient/canonical.png');
  });

  it.each(['inspection', 'write'] as const)('cleans both signature plaintext paths after %s failure', async (failure) => {
    const deleteRenderedSource = jest.fn(async () => undefined);
    const deleteDestination = jest.fn(async () => undefined);
    await expect(persistCanonicalSignatureCapture({
      renderedUri: '/owned/transient/source.png',
      destinationUri: '/owned/transient/canonical.png',
      isOwnedUri: () => true,
      readRenderedBytes: async () => failure === 'inspection' ? jpeg() : signaturePng(true),
      writeDestination: async () => { if (failure === 'write') throw new Error('/owned/transient/canonical.png'); },
      verifyDestination: async () => true,
      deleteRenderedSource,
      deleteDestination,
    })).rejects.toMatchObject({ message: expect.not.stringContaining('/owned/') });
    expect(deleteRenderedSource).toHaveBeenCalledWith('/owned/transient/source.png');
    expect(deleteDestination).toHaveBeenCalledWith('/owned/transient/canonical.png');
  });

  it('protects distinct PDF and signature identities, relaunches from owned ciphertext, and binds v2 AAD', async () => {
    const files = new MemoryFiles();
    files.file('/owned/manual.pdf').data = pdf();
    files.file('/owned/signature.png').data = signaturePng();
    const database = new Database();
    const secrets = new Map<string, string>();
    const keys = { get: async (name: string) => secrets.get(name) ?? null, set: async (name: string, value: string) => { secrets.set(name, value); } };
    const aad: string[] = [];
    const ids = ['00000000-0000-4000-8000-000000000011', '00000000-0000-4000-8000-000000000012'];
    const common = { database, files, keys, crypto: cryptoFixture(aad), scope, randomId: () => ids.shift()! };
    const document = await protectOwnedEvidence({
      ...common, sourceUri: '/owned/manual.pdf', kind: 'FILE', mimeType: 'application/pdf', displayName: 'engine manual.pdf',
    });
    const signature = await protectOwnedEvidence({
      ...common, sourceUri: '/owned/signature.png', kind: 'SIGNATURE', mimeType: 'image/png', displayName: 'approval.png',
    });
    expect(document.localId).not.toBe(signature.localId);
    expect(document.idempotencyKey).not.toBe(signature.idempotencyKey);
    expect(document).toMatchObject({ kind: 'FILE', protectionVersion: 2, opaqueFileName: `${document.localId}.bin` });
    expect(signature).toMatchObject({ kind: 'SIGNATURE', protectionVersion: 2, opaqueFileName: `${signature.localId}.bin` });
    expect(aad.map((value) => JSON.parse(value))).toEqual(expect.arrayContaining([
      expect.objectContaining({ version: 2, kind: 'FILE', mimeType: 'application/pdf', plaintextByteSize: pdf().byteLength }),
      expect.objectContaining({ version: 2, kind: 'SIGNATURE', mimeType: 'image/png' }),
    ]));
    expect(files.file('/owned/manual.pdf').exists).toBe(false);
    expect(files.file('/owned/signature.png').exists).toBe(false);

    const relaunchedAad: string[] = [];
    await expect(readProtectedEvidence({ database: new Database(), files, keys, crypto: cryptoFixture(relaunchedAad), scope, record: document }))
      .resolves.toEqual(pdf());
    expect(JSON.parse(relaunchedAad[0]!)).toMatchObject({ version: 2, kind: 'FILE', displayName: 'engine manual.pdf' });
  });

  it.each([
    ['FILE', 'application/pdf', '/owned/stale-document.pdf', pdf()],
    ['SIGNATURE', 'image/png', '/owned/stale-signature.png', signaturePng()],
  ] as const)('cleans an owned %s plaintext when the runtime is stale before protection starts', async (
    kind, mimeType, sourceUri, bytes,
  ) => {
    const files = new MemoryFiles();
    files.file(sourceUri).data = bytes;

    await expect(protectOwnedEvidence({
      database: new Database(),
      files,
      keys: { get: async () => null, set: async () => undefined },
      crypto: cryptoFixture([]),
      scope,
      sourceUri,
      kind,
      mimeType,
      displayName: kind === 'FILE' ? 'manual.pdf' : 'signature.png',
      isRuntimeCurrent: () => false,
    })).rejects.toThrow('MOBILE_RUNTIME_GENERATION_STALE');

    expect(files.file(sourceUri).exists).toBe(false);
  });

  it('cleans owned plaintext when evidence identifier allocation is malformed', async () => {
    const files = new MemoryFiles();
    const sourceUri = '/owned/malformed-id-document.pdf';
    files.file(sourceUri).data = pdf();

    await expect(protectOwnedEvidence({
      database: new Database(),
      files,
      keys: { get: async () => null, set: async () => undefined },
      crypto: cryptoFixture([]),
      scope,
      sourceUri,
      kind: 'FILE',
      mimeType: 'application/pdf',
      displayName: 'manual.pdf',
      randomId: () => 'not-a-uuid',
    })).rejects.toMatchObject({ code: 'EVIDENCE_PERSISTENCE_FAILED' });

    expect(files.file(sourceUri).exists).toBe(false);
  });

  it('preserves the public single-photo writer as a legacy v1 envelope until integration migrates its repository', async () => {
    const files = new MemoryFiles();
    files.file('/owned/camera.jpg').data = jpeg();
    files.file('/owned/reencoded.jpg').data = jpeg();
    const aad: string[] = [];
    let storedKey: string | null = null;
    const record = await protectCapturedEvidence({
      database: new Database(), files, scope, sourceUri: '/owned/camera.jpg',
      keys: { get: async () => storedKey, set: async (_name, value) => { storedKey = value; } },
      crypto: cryptoFixture(aad),
      reencodeJpeg: async () => '/owned/reencoded.jpg',
      randomId: () => '00000000-0000-4000-8000-000000000013',
    });
    expect(record).not.toHaveProperty('kind');
    expect(record).not.toHaveProperty('protectionVersion');
    expect(JSON.parse(aad[0]!)).toMatchObject({ version: 1 });
  });

  it('atomically admits only one of concurrent tenth and eleventh items in one work scope', async () => {
    const files = new MemoryFiles();
    files.file('/owned/tenth.pdf').data = pdf();
    files.file('/owned/eleventh.pdf').data = pdf();
    const database = new Database();
    database.evidenceCount = MAX_EVIDENCE_ITEMS - 1;
    const keys = { get: async () => '01'.repeat(32), set: async () => undefined };
    const ids = ['00000000-0000-4000-8000-000000000071', '00000000-0000-4000-8000-000000000072'];
    const attempts = await Promise.allSettled([
      protectOwnedEvidence({
        database, files, keys, crypto: cryptoFixture([]), scope, sourceUri: '/owned/tenth.pdf',
        kind: 'FILE', mimeType: 'application/pdf', displayName: 'tenth.pdf', randomId: () => ids.shift()!,
      }),
      protectOwnedEvidence({
        database, files, keys, crypto: cryptoFixture([]), scope, sourceUri: '/owned/eleventh.pdf',
        kind: 'FILE', mimeType: 'application/pdf', displayName: 'eleventh.pdf', randomId: () => ids.shift()!,
      }),
    ]);
    expect(attempts.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    expect(attempts.filter(({ status }) => status === 'rejected')).toEqual([
      expect.objectContaining({ reason: expect.objectContaining({ code: 'EVIDENCE_LIMIT_REACHED' }) }),
    ]);
    expect(database.evidenceCount).toBe(MAX_EVIDENCE_ITEMS);
  });

  it('reads a field-missing legacy record using v1 AAD without relabeling the record', async () => {
    const files = new MemoryFiles();
    const localId = '00000000-0000-4000-8000-000000000021';
    const bytes = jpeg();
    const record: EvidenceRecord = {
      ...scope, localId, clientEvidenceId: localId, idempotencyKey: localId,
      opaqueFileName: `${localId}.bin`, mimeType: 'image/jpeg', plaintextSha256: createHash('sha256').update(bytes).digest('hex'),
      plaintextByteSize: bytes.byteLength, ciphertextByteSize: bytes.byteLength + 28,
      state: 'READY', createdAt: '2026-08-05T00:00:00.000Z',
    };
    files.committed(evidenceScopeId(scope), record.opaqueFileName).data = Uint8Array.from([
      ...new Uint8Array(12), ...bytes, ...new Uint8Array(16),
    ]);
    const aad: string[] = [];
    await expect(readProtectedEvidence({
      database: new Database(), files,
      keys: { get: async () => '01'.repeat(32), set: async () => undefined },
      crypto: cryptoFixture(aad), scope, record,
    })).resolves.toEqual(bytes);
    expect(JSON.parse(aad[0]!)).toMatchObject({ version: 1 });
    expect(record).not.toHaveProperty('kind');
    expect(normalizeEvidenceRecord(record)).toMatchObject({ kind: 'PHOTO', displayName: 'evidence.jpg', protectionVersion: 1 });
  });

  it('fails closed on partial migration fields, wrong scope, and isolated replacement removal', async () => {
    const partial = {
      ...scope, localId: '00000000-0000-4000-8000-000000000031', clientEvidenceId: '00000000-0000-4000-8000-000000000031',
      idempotencyKey: '00000000-0000-4000-8000-000000000031', opaqueFileName: '00000000-0000-4000-8000-000000000031.bin',
      mimeType: 'image/jpeg' as const, plaintextSha256: 'a'.repeat(64), plaintextByteSize: 1, ciphertextByteSize: 29,
      state: 'READY' as const, createdAt: '2026-08-05T00:00:00.000Z', kind: 'PHOTO' as const,
    };
    expect(() => normalizeEvidenceRecord(partial)).toThrow(expect.objectContaining({ code: 'EVIDENCE_FORMAT_INVALID' }));

    const files = new MemoryFiles();
    const first = { ...partial, displayName: 'one.jpg', protectionVersion: 2 as const };
    const second = {
      ...first, localId: '00000000-0000-4000-8000-000000000032', clientEvidenceId: '00000000-0000-4000-8000-000000000032',
      idempotencyKey: '00000000-0000-4000-8000-000000000032', opaqueFileName: '00000000-0000-4000-8000-000000000032.bin',
    };
    files.committed(evidenceScopeId(scope), first.opaqueFileName).data = new Uint8Array([1]);
    files.committed(evidenceScopeId(scope), second.opaqueFileName).data = new Uint8Array([2]);
    await expect(readProtectedEvidence({
      database: new Database(), files,
      keys: { get: async () => '01'.repeat(32), set: async () => undefined },
      crypto: cryptoFixture([]), scope: { ...scope, facilityId: '00000000-0000-4000-8000-000000000099' }, record: first,
    })).rejects.toMatchObject({ code: 'EVIDENCE_PERSISTENCE_FAILED' });
    await discardOwnedReadyEvidence({ database: new Database(), files, scope, record: first, reason: 'REPLACED' });
    expect(files.committed(evidenceScopeId(scope), first.opaqueFileName).exists).toBe(false);
    expect(files.committed(evidenceScopeId(scope), second.opaqueFileName).exists).toBe(true);
  });
});
