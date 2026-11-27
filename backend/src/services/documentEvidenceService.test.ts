import { describe, expect, it, vi } from 'vitest';
import { UserRole } from '@prisma/client';
import type { TenantPrismaClient } from '../config/tenantPrisma';

vi.mock('./tenantQuotaService', () => ({
  lockTenantQuotaBoundary: vi.fn().mockResolvedValue(undefined),
}));

import {
  createDocumentRevision,
  DocumentEvidenceError,
} from './documentEvidenceService';

const original = {
  id: 'document-1',
  title: 'Engine manual',
  description: 'Approved source',
  category: 'MANUAL',
  facilityId: 'facility-1',
  systemId: null,
  partId: null,
  maintenanceRecordId: null,
  workOrderId: null,
  revision: 2,
  revisions: [],
  system: null,
  part: null,
  maintenanceRecord: null,
  workOrder: null,
};

const input = {
  actorId: 'user-1',
  fileName: 'engine-v3.pdf',
  filePath: 'company-1/documents/engine-v3.pdf',
  fileType: 'application/pdf',
  fileSize: 512,
  contentSha256: 'a'.repeat(64),
  scanFacilityId: 'facility-1',
  uploadReservation: {
    id: 'reservation-1',
    generation: 0,
    objectKey: 'company-1/documents/engine-v3.pdf',
    byteSize: 512n,
  },
};

type DocumentRevisionTx = {
  $executeRawUnsafe: ReturnType<typeof vi.fn>;
  $queryRaw: ReturnType<typeof vi.fn>;
  document: {
    findFirst: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
  };
  user: { findFirst: ReturnType<typeof vi.fn> };
  storageDeletionOutbox: { deleteMany: ReturnType<typeof vi.fn> };
};

function tx(overrides: Partial<DocumentRevisionTx> = {}): DocumentRevisionTx {
  return {
    $executeRawUnsafe: vi.fn().mockResolvedValue(0),
    $queryRaw: vi.fn().mockResolvedValue([{ id: original.id }]),
    document: {
      findFirst: vi.fn().mockResolvedValue(original),
      create: vi.fn().mockResolvedValue({ id: 'document-2', revision: 3 }),
    },
    user: {
      findFirst: vi.fn().mockResolvedValue({
        role: UserRole.TECHNICIAN,
        facilityAssignments: [{ id: 'assignment-1' }],
      }),
    },
    storageDeletionOutbox: {
      deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    ...overrides,
  };
}

function db(client: DocumentRevisionTx): TenantPrismaClient {
  return {
    $transaction: vi.fn(async (callback: (transaction: DocumentRevisionTx) => unknown) => callback(client)),
  } as unknown as TenantPrismaClient;
}

describe('createDocumentRevision', () => {
  it('creates an immutable successor that remains blocked on malware scanning', async () => {
    const client = tx();
    const database = db(client);

    await expect(createDocumentRevision(
      database, 'company-1', original.id, input,
    )).resolves.toEqual({ id: 'document-2', revision: 3 });

    expect(client.document.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        companyId: 'company-1',
        facilityId: 'facility-1',
        uploadedById: 'user-1',
        revision: 3,
        supersedesDocumentId: 'document-1',
        malwareScanStatus: 'NOT_SCANNED',
        contentSha256: 'a'.repeat(64),
        scanFacilityId: 'facility-1',
        ragStatus: 'NOT_INDEXED',
        ragLastAttemptErrorCode: 'MALWARE_SCAN_REQUIRED',
      }),
    }));
    expect(client.$executeRawUnsafe).toHaveBeenNthCalledWith(
      1,
      "SET LOCAL lock_timeout = '10000ms'",
    );
    expect(client.$executeRawUnsafe).toHaveBeenNthCalledWith(
      2,
      "SET LOCAL statement_timeout = '30000ms'",
    );
    expect(database.$transaction).toHaveBeenCalledWith(
      expect.any(Function),
      { maxWait: 10_000, timeout: 60_000, isolationLevel: 'Serializable' },
    );
    expect(client.storageDeletionOutbox.deleteMany).toHaveBeenCalledWith({
      where: {
        id: 'reservation-1',
        companyId: 'company-1',
        objectKey: 'company-1/documents/engine-v3.pdf',
        generation: 0,
        byteSize: 512n,
      },
    });
  });

  it('rejects invalid files before opening a transaction', async () => {
    const database = db(tx());
    await expect(createDocumentRevision(database, 'company-1', original.id, {
      ...input,
      fileSize: 0,
    })).rejects.toMatchObject({
      code: 'DOCUMENT_REVISION_FILE_INVALID', status: 400,
    } satisfies Partial<DocumentEvidenceError>);
    expect(database.$transaction).not.toHaveBeenCalled();
  });

  it.each([
    ['missing locked parent', { $queryRaw: vi.fn().mockResolvedValue([]) }, 'DOCUMENT_NOT_FOUND'],
    ['missing fetched parent', { document: { findFirst: vi.fn().mockResolvedValue(null), create: vi.fn() } }, 'DOCUMENT_NOT_FOUND'],
    ['work evidence parent', { document: { findFirst: vi.fn().mockResolvedValue({ ...original, workOrderId: 'wo-1' }), create: vi.fn() } }, 'DOCUMENT_REVISION_PARENT_UNSUPPORTED'],
    ['certificate evidence parent', { document: { findFirst: vi.fn().mockResolvedValue({ ...original, certificateId: 'cert-1' }), create: vi.fn() } }, 'DOCUMENT_REVISION_PARENT_UNSUPPORTED'],
    ['stale revision parent', { document: { findFirst: vi.fn().mockResolvedValue({ ...original, revisions: [{ id: 'newer' }] }), create: vi.fn() } }, 'DOCUMENT_REVISION_ALREADY_EXISTS'],
    ['unassigned actor', { user: { findFirst: vi.fn().mockResolvedValue({ role: UserRole.TECHNICIAN, facilityAssignments: [] }) } }, 'DOCUMENT_REVISION_FACILITY_FORBIDDEN'],
  ])('rejects %s', async (_label, overrides, code) => {
    await expect(createDocumentRevision(
      db(tx(overrides as Partial<DocumentRevisionTx>)), 'company-1', original.id, input,
    )).rejects.toMatchObject({ code });
  });

  it('rejects a revision when an indirect parent moved after upload authorization', async () => {
    const moved = {
      ...original,
      facilityId: null,
      systemId: 'system-1',
      system: { id: 'system-1', name: 'Engine', facilityId: 'facility-2' },
    };
    const client = tx({
      document: {
        findFirst: vi.fn().mockResolvedValue(moved),
        create: vi.fn(),
      },
    });

    await expect(createDocumentRevision(
      db(client), 'company-1', original.id, input,
    )).rejects.toMatchObject({ code: 'DOCUMENT_REVISION_SCOPE_CHANGED' });
    expect(client.document.create).not.toHaveBeenCalled();
  });
});
