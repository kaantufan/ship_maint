import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockReq, createMockRes } from '../__tests__/helpers';

const mocks = vi.hoisted(() => ({
    getTenantPrisma: vi.fn(),
    reserveStorageUploadsForWrite: vi.fn(),
}));

vi.mock('../config/tenantPrisma', () => ({
    getTenantPrisma: mocks.getTenantPrisma,
}));
vi.mock('../services/manualFileValidation', () => ({
    assertValidManualFile: vi.fn(),
    InvalidManualFileError: class InvalidManualFileError extends Error {},
    isAllowedManualDeclaration: vi.fn(() => true),
}));
vi.mock('../services/storageDeletionOutboxService', () => ({
    enforceStorageReferenceWriteDeadline: vi.fn(),
    processStorageDeletion: vi.fn(),
    queueStorageDeletion: vi.fn(),
    reserveStorageUploadsForWrite: mocks.reserveStorageUploadsForWrite,
    retireStorageUploadReservation: vi.fn(),
    STORAGE_REFERENCE_WRITE_TRANSACTION_OPTIONS: {},
    writeReservedStorageUpload: vi.fn(),
}));

import router from './manuals';

type Layer = {
    route?: {
        path: string;
        methods: Record<string, boolean>;
        stack: Array<{ handle: Function }>;
    };
};

function postHandler(routePath: string): Function {
    const route = (router as unknown as { stack: Layer[] }).stack.find(
        (layer) => layer.route?.path === routePath && layer.route.methods.post,
    )?.route;
    const found = route?.stack.at(-1)?.handle;
    if (!found) throw new Error(`Missing POST ${routePath}`);
    return found;
}

describe('manual upload subscription storage boundary', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.getTenantPrisma.mockReturnValue({});
        mocks.reserveStorageUploadsForWrite.mockRejectedValue({
            code: 'SUBSCRIPTION_STORAGE_LIMIT_REACHED',
        });
    });

    it('returns the bounded 413 contract before writing an over-limit upload', async () => {
        const req = createMockReq({
            body: { title: 'Safety manual', category: 'GENERAL' },
        });
        req.user = { id: 'user-1', companyId: 'company-1', role: 'ADMIN' } as never;
        req.file = {
            originalname: 'manual.pdf',
            mimetype: 'application/pdf',
            size: 8,
            buffer: Buffer.from('%PDF-1.7'),
        } as Express.Multer.File;
        const res = createMockRes();

        await postHandler('/')(req, res);

        expect(res.statusCode).toBe(413);
        expect(res.body).toEqual({
            error: {
                code: 'SUBSCRIPTION_STORAGE_LIMIT_REACHED',
                message: 'The subscription storage allowance would be exceeded.',
            },
        });
    });
});

describe('manual library list', () => {
    it('leaves work-order attachments out of the library', async () => {
        const findMany = vi.fn().mockResolvedValue([]);
        mocks.getTenantPrisma.mockReturnValue({ document: { findMany } });
        const route = (router as unknown as { stack: Layer[] }).stack.find(
            (layer) => layer.route?.path === '/' && layer.route.methods.get,
        )?.route;
        const req = createMockReq({ query: {} });
        req.user = { id: 'user-1', companyId: 'company-1', role: 'ADMIN' } as never;
        const res = createMockRes();

        await route!.stack.at(-1)!.handle(req, res);

        expect(res.statusCode).toBe(200);
        expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ workOrderId: null, maintenanceRecordId: null }),
        }));
    });
});
