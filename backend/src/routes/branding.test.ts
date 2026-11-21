import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Request } from 'express';

const {
    mockPrisma,
    mockStorage,
    mockQueueStorageDeletion,
    mockProcessStorageDeletion,
    mockReserveStorageUpload,
    mockRetireStorageUploadReservation,
    mockWriteReservedStorageUpload,
    mockValidateBrandingAsset,
} = vi.hoisted(() => ({
    mockPrisma: {
        company: { findUnique: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
        $queryRaw: vi.fn(),
        $transaction: vi.fn(),
    },
    mockStorage: {
        getSignedUrl: vi.fn(),
        upload: vi.fn(),
        delete: vi.fn(),
    },
    mockQueueStorageDeletion: vi.fn(),
    mockProcessStorageDeletion: vi.fn(),
    mockReserveStorageUpload: vi.fn().mockResolvedValue([{
        id: 'reservation-1',
        generation: 0,
        objectKey: 'tenant-1/branding/logo-new.png',
        byteSize: 13n,
    }]),
    mockRetireStorageUploadReservation: vi.fn().mockResolvedValue(undefined),
    mockWriteReservedStorageUpload: vi.fn().mockResolvedValue(undefined),
    mockValidateBrandingAsset: vi.fn(),
}));

vi.mock('../config/database', () => ({ prisma: mockPrisma }));
vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: vi.fn(() => mockPrisma) }));
vi.mock('../middleware/auth', () => ({ authenticate: (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock('../middleware/requireRole', () => ({ requireRole: () => (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock('../services/storageService', () => ({ getStorageService: () => mockStorage }));
vi.mock('../services/storageDeletionOutboxService', () => ({
    enforceStorageReferenceWriteDeadline: vi.fn().mockResolvedValue(undefined),
    STORAGE_REFERENCE_WRITE_TRANSACTION_OPTIONS: { maxWait: 10_000, timeout: 60_000 },
    queueStorageDeletion: mockQueueStorageDeletion,
    processStorageDeletion: mockProcessStorageDeletion,
    reserveStorageUploadsForWrite: mockReserveStorageUpload,
    retireStorageUploadReservation: mockRetireStorageUploadReservation,
    writeReservedStorageUpload: mockWriteReservedStorageUpload,
}));
vi.mock('../services/brandingAssetValidation', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../services/brandingAssetValidation')>();
    return { ...actual, validateBrandingAsset: mockValidateBrandingAsset };
});
vi.mock('../config/logger', () => ({ default: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import router from './branding';

type BrandingRequest = Pick<Request, 'query' | 'headers'> & {
    tenantId: string;
    tenantSubdomain: string;
};
type BrandingResponseBody = {
    data?: {
        companyName?: string;
        subdomain?: string;
        logoUrl?: string;
        brandingVersion?: string;
        deletionPending?: boolean;
    };
    success?: boolean;
    message?: string;
    error?: unknown;
};
type BrandingResponse = {
    headers: Record<string, string>;
    statusCode: number;
    body: BrandingResponseBody | undefined;
    set: (values: Record<string, string>) => BrandingResponse;
    status: (statusCode: number) => BrandingResponse;
    json: (body: BrandingResponseBody) => BrandingResponse;
    end: ReturnType<typeof vi.fn>;
};
type BrandingRouteHandler = (req: BrandingRequest, res: BrandingResponse) => Promise<void> | void;
type BrandingRouteLayer = {
    route?: {
        path: string;
        methods: Record<string, boolean>;
        stack: Array<{ handle: BrandingRouteHandler }>;
    };
};

function publicHandler(): BrandingRouteHandler {
    const expressRouter = router as unknown as { stack: BrandingRouteLayer[] };
    const layer = expressRouter.stack.find((candidate) => (
        candidate.route?.path === '/public' && candidate.route?.methods.get
    ));
    const route = layer?.route;
    const routeHandler = route?.stack.at(-1)?.handle;
    if (!routeHandler) throw new Error('Public branding route not found');
    return routeHandler;
}

function routeHandler(method: string, routePath: string) {
    const expressRouter = router as unknown as { stack: BrandingRouteLayer[] };
    const layer = expressRouter.stack.find((candidate) => (
        candidate.route?.path === routePath && candidate.route.methods[method]
    ));
    const route = layer?.route;
    const routeHandler = route?.stack.at(-1)?.handle;
    if (!routeHandler) throw new Error(`${method.toUpperCase()} ${routePath} branding route not found`);
    return routeHandler;
}

function response(): BrandingResponse {
    const res: BrandingResponse = {
        headers: {} as Record<string, string>,
        statusCode: 200,
        body: undefined,
        set: vi.fn(function (values: Record<string, string>) {
            Object.assign(res.headers, values);
            return res;
        }),
        status: vi.fn(function (statusCode: number) {
            res.statusCode = statusCode;
            return res;
        }),
        json: vi.fn(function (body: BrandingResponseBody) {
            res.body = body;
            return res;
        }),
        end: vi.fn(),
    };
    return res;
}

const company = {
    name: 'Acme Maritime',
    subdomain: 'acme',
    logoUrl: 'tenant-1/branding/logo.png',
    logoFileSize: 12n,
    faviconUrl: null,
    faviconFileSize: null,
    loginBgImage: null,
    loginBgImageFileSize: null,
    emailLogoUrl: null,
    emailLogoFileSize: null,
    primaryColor: null,
    secondaryColor: null,
    accentColor: null,
    appTitle: 'Acme',
    supportEmail: null,
    supportUrl: null,
    updatedAt: new Date('2026-08-12T10:00:00.000Z'),
};

describe('public branding route', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockPrisma.company.findUnique.mockResolvedValue(company);
        mockPrisma.company.findFirst.mockResolvedValue(company);
        mockPrisma.company.update.mockResolvedValue(company);
        mockPrisma.$queryRaw.mockResolvedValue([{ id: 'tenant-1' }]);
        mockPrisma.$transaction.mockImplementation(
            async (callback: (tx: typeof mockPrisma) => unknown) => callback(mockPrisma),
        );
        mockStorage.getSignedUrl.mockResolvedValue('https://signed.example/logo.png');
        mockStorage.upload.mockResolvedValue('tenant-1/branding/logo-new.png');
        mockStorage.delete.mockResolvedValue(undefined);
        mockQueueStorageDeletion.mockResolvedValue({ id: 'deletion-1' });
        mockProcessStorageDeletion.mockResolvedValue(true);
        mockValidateBrandingAsset.mockResolvedValue({
            extension: '.png', contentType: 'image/png', buffer: Buffer.from('validated-png'),
        });
    });

    it('resolves tenant-host branding from req.tenantId when Login has no query label', async () => {
        const req: BrandingRequest = { query: {}, tenantId: 'tenant-1', tenantSubdomain: 'acme', headers: {} };
        const res = response();

        await publicHandler()(req, res);

        expect(mockPrisma.company.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: 'tenant-1', isActive: true, status: { not: 'suspended' } },
        }));
        expect(res.body?.data).toMatchObject({ companyName: 'Acme Maritime', subdomain: 'acme', logoUrl: 'https://signed.example/logo.png' });
        expect(res.body?.data?.brandingVersion).toMatch(/^[A-Za-z0-9_-]{20,}$/);
        expect(res.headers['Cache-Control']).toBe('public, max-age=0, must-revalidate');
        expect(res.headers.ETag).toMatch(/^W\/"branding-/);
    });

    it('returns a conditional 304 without creating a new signed URL when the version is unchanged', async () => {
        const first = response();
        await publicHandler()({ query: {}, tenantId: 'tenant-1', tenantSubdomain: 'acme', headers: {} }, first);
        mockStorage.getSignedUrl.mockClear();
        const revalidated = response();

        await publicHandler()({
            query: {}, tenantId: 'tenant-1', tenantSubdomain: 'acme',
            headers: { 'if-none-match': first.headers.ETag },
        }, revalidated);

        expect(revalidated.statusCode).toBe(304);
        expect(revalidated.end).toHaveBeenCalledOnce();
        expect(mockStorage.getSignedUrl).not.toHaveBeenCalled();
    });

    it('rejects a query label that conflicts with the tenant host before lookup', async () => {
        const req: BrandingRequest = { query: { subdomain: 'other-tenant' }, tenantId: 'tenant-1', tenantSubdomain: 'acme', headers: {} };
        const res = response();

        await publicHandler()(req, res);

        expect(res.statusCode).toBe(404);
        expect(res.body).toEqual(expect.objectContaining({ success: false }));
        expect(mockPrisma.company.findUnique).not.toHaveBeenCalled();
        expect(mockPrisma.company.findFirst).not.toHaveBeenCalled();
    });

    it('ignores a query label on a host without a resolved tenant (no tenant enumeration)', async () => {
        const req = { query: { subdomain: 'acme' }, headers: {} } as unknown as BrandingRequest;
        const res = response();

        await publicHandler()(req, res);

        expect(mockPrisma.company.findUnique).not.toHaveBeenCalled();
        expect(mockPrisma.company.findFirst).not.toHaveBeenCalled();
        expect(res.statusCode).toBe(200);
        expect(res.body?.data).toMatchObject({ appTitle: 'Neryth', brandingVersion: 'default-v1' });
        expect(res.body?.data).not.toHaveProperty('companyName');
        expect(res.body?.data).not.toHaveProperty('supportEmail');
    });

    it('falls back to default branding when the host tenant is inactive or suspended', async () => {
        mockPrisma.company.findFirst.mockResolvedValueOnce(null);
        const req: BrandingRequest = { query: {}, tenantId: 'tenant-1', tenantSubdomain: 'acme', headers: {} };
        const res = response();

        await publicHandler()(req, res);

        expect(res.body?.data).toMatchObject({ appTitle: 'Neryth', brandingVersion: 'default-v1' });
        expect(res.body?.data).not.toHaveProperty('companyName');
        expect(mockStorage.getSignedUrl).not.toHaveBeenCalled();
    });

    it('never returns supportEmail from the public endpoint', async () => {
        mockPrisma.company.findFirst.mockResolvedValueOnce({
            ...company, supportEmail: 'help@acme.example', supportUrl: 'https://help.acme.example',
        });
        const req: BrandingRequest = { query: { subdomain: 'acme' }, tenantId: 'tenant-1', tenantSubdomain: 'acme', headers: {} };
        const res = response();

        await publicHandler()(req, res);

        const selectArg = mockPrisma.company.findFirst.mock.calls[0][0] as { select: Record<string, boolean> };
        expect(selectArg.select).not.toHaveProperty('supportEmail');
        expect(res.body?.data).not.toHaveProperty('supportEmail');
        expect(res.body?.data).toMatchObject({ companyName: 'Acme Maritime', supportUrl: 'https://help.acme.example' });
    });

    it('atomically swaps a branding asset and durably deletes the previous object', async () => {
        const res = response();

        await routeHandler('post', '/logo')({
            user: { id: 'admin-1', companyId: 'tenant-1', role: 'ADMIN' },
            file: {
                originalname: 'logo.png', mimetype: 'image/png', size: 13,
                buffer: Buffer.from('uploaded-logo'),
            },
        } as never, res);

        expect(mockPrisma.$queryRaw).toHaveBeenCalledOnce();
        expect(mockPrisma.$transaction).toHaveBeenCalledWith(
            expect.any(Function),
            { maxWait: 10_000, timeout: 60_000 },
        );
        expect(mockPrisma.company.update).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: 'tenant-1' },
            data: {
                logoUrl: 'tenant-1/branding/logo-new.png',
                logoFileSize: 13n,
            },
        }));
        expect(mockQueueStorageDeletion).toHaveBeenCalledWith(
            mockPrisma, 'tenant-1', 'tenant-1/branding/logo.png', { byteSize: 12n },
        );
        expect(mockProcessStorageDeletion).toHaveBeenCalledWith(
            mockPrisma, 'tenant-1', 'deletion-1',
        );
        expect(res.statusCode).toBe(200);
        expect(res.body?.data?.deletionPending).toBe(false);
    });

    it('uses the reference-aware outbox when the branding transaction fails ambiguously', async () => {
        mockPrisma.company.update.mockRejectedValueOnce(new Error('database unavailable'));
        const res = response();

        await routeHandler('post', '/logo')({
            user: { id: 'admin-1', companyId: 'tenant-1', role: 'ADMIN' },
            file: {
                originalname: 'logo.png', mimetype: 'image/png', size: 13,
                buffer: Buffer.from('uploaded-logo'),
            },
        } as never, res);

        expect(mockReserveStorageUpload).toHaveBeenCalled();
        expect(mockRetireStorageUploadReservation).not.toHaveBeenCalled();
        expect(mockQueueStorageDeletion).not.toHaveBeenCalled();
        expect(mockProcessStorageDeletion).not.toHaveBeenCalled();
        expect(mockStorage.delete).not.toHaveBeenCalled();
        expect(res.statusCode).toBe(500);
    });

    it('commits logo removal before processing the durable storage deletion', async () => {
        mockProcessStorageDeletion.mockResolvedValueOnce(false);
        const res = response();

        await routeHandler('delete', '/logo')({
            user: { id: 'admin-1', companyId: 'tenant-1', role: 'ADMIN' },
        } as never, res);

        expect(mockQueueStorageDeletion).toHaveBeenCalledWith(
            mockPrisma, 'tenant-1', 'tenant-1/branding/logo.png', { byteSize: 12n },
        );
        expect(mockPrisma.company.update).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: 'tenant-1' }, data: { logoUrl: null, logoFileSize: null },
        }));
        expect(res.statusCode).toBe(202);
        expect(res.body?.data?.deletionPending).toBe(true);
    });

    it('queues every reset asset in the same transaction and reports deferred cleanup', async () => {
        mockPrisma.company.findUnique.mockResolvedValueOnce({
            ...company,
            faviconUrl: 'tenant-1/branding/favicon.ico',
            faviconFileSize: 2n,
            loginBgImage: 'tenant-1/branding/background.png',
            loginBgImageFileSize: 3n,
            emailLogoUrl: 'tenant-1/branding/email-logo.png',
            emailLogoFileSize: 4n,
        });
        mockQueueStorageDeletion
            .mockResolvedValueOnce({ id: 'deletion-logo' })
            .mockResolvedValueOnce({ id: 'deletion-favicon' })
            .mockResolvedValueOnce({ id: 'deletion-background' })
            .mockResolvedValueOnce({ id: 'deletion-email-logo' });
        mockProcessStorageDeletion
            .mockResolvedValueOnce(true)
            .mockResolvedValueOnce(false)
            .mockResolvedValueOnce(true)
            .mockResolvedValueOnce(true);
        const res = response();

        await routeHandler('put', '/reset')({
            user: { id: 'admin-1', companyId: 'tenant-1', role: 'ADMIN' },
        } as never, res);

        expect(mockQueueStorageDeletion).toHaveBeenCalledTimes(4);
        expect(mockQueueStorageDeletion).toHaveBeenNthCalledWith(
            1, mockPrisma, 'tenant-1', 'tenant-1/branding/logo.png', { byteSize: 12n },
        );
        expect(mockQueueStorageDeletion).toHaveBeenNthCalledWith(
            2, mockPrisma, 'tenant-1', 'tenant-1/branding/favicon.ico', { byteSize: 2n },
        );
        expect(mockQueueStorageDeletion).toHaveBeenNthCalledWith(
            3, mockPrisma, 'tenant-1', 'tenant-1/branding/background.png', { byteSize: 3n },
        );
        expect(mockQueueStorageDeletion).toHaveBeenNthCalledWith(
            4, mockPrisma, 'tenant-1', 'tenant-1/branding/email-logo.png', { byteSize: 4n },
        );
        expect(mockPrisma.company.update).toHaveBeenCalledOnce();
        expect(mockStorage.delete).not.toHaveBeenCalled();
        expect(res.statusCode).toBe(202);
        expect(res.body?.data?.deletionPending).toBe(true);
    });
});
