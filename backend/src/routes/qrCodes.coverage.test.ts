import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    getTenantPrisma: vi.fn(),
    generatePng: vi.fn(),
    generateSvg: vi.fn(),
    batchGenerate: vi.fn(),
    buildScanUrl: vi.fn(),
    qrToDataUrl: vi.fn(),
    logger: {
        error: vi.fn(),
        warn: vi.fn(),
        info: vi.fn(),
        debug: vi.fn(),
    },
    archiveFactory: vi.fn(),
    archive: {
        on: vi.fn(),
        pipe: vi.fn(),
        append: vi.fn(),
        finalize: vi.fn(),
    },
    archiveErrorHandler: undefined as ((error: Error) => void) | undefined,
    assertEntityFacilityAccess: vi.fn(),
}));

vi.mock('express-rate-limit', () => ({
    default: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../middleware', () => ({
    authenticate: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../config/tenantPrisma', () => ({
    getTenantPrisma: mocks.getTenantPrisma,
}));
vi.mock('../services/facilityScopeService', () => ({
    FacilityScopeError: class FacilityScopeError extends Error {
        status: number;
        code: string;

        constructor(status: number, code: string, message: string) {
            super(message);
            this.status = status;
            this.code = code;
        }
    },
    assertEntityFacilityAccess: mocks.assertEntityFacilityAccess,
}));
vi.mock('../services/qrCodeService', () => ({
    generateQRPng: mocks.generatePng,
    generateQRSvg: mocks.generateSvg,
    batchGenerateQR: mocks.batchGenerate,
    buildScanUrl: mocks.buildScanUrl,
}));
vi.mock('qrcode', () => ({
    default: { toDataURL: mocks.qrToDataUrl },
    toDataURL: mocks.qrToDataUrl,
}));
vi.mock('archiver', () => ({
    default: mocks.archiveFactory,
}));
vi.mock('../config/logger', () => ({ default: mocks.logger }));

import router from './qrCodes';

type Method = 'get' | 'post';

type TestResponse = {
    statusCode: number;
    body: unknown;
    headers: Record<string, string>;
    headersSent: boolean;
    destroyedWith: unknown;
    status: (code: number) => TestResponse;
    json: (body: unknown) => TestResponse;
    set: (headers: Record<string, string>) => TestResponse;
    send: (body: unknown) => TestResponse;
    destroy: (error?: unknown) => TestResponse;
};

function response(headersSent = false): TestResponse {
    return {
        statusCode: 200,
        body: undefined,
        headers: {},
        headersSent,
        destroyedWith: undefined,
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(body) {
            this.body = body;
            return this;
        },
        set(headers) {
            Object.assign(this.headers, headers);
            return this;
        },
        send(body) {
            this.body = body;
            return this;
        },
        destroy(error) {
            this.destroyedWith = error ?? true;
            return this;
        },
    };
}

function request(overrides: Record<string, unknown> = {}) {
    return {
        user: {
            id: 'user-1',
            companyId: 'company-1',
            role: 'TECHNICIAN',
        },
        params: {},
        query: {},
        body: {},
        ...overrides,
    };
}

function handler(method: Method, path: string) {
    const layer = (router as unknown as {
        stack: Array<{
            route?: {
                path: string;
                methods: Record<string, boolean>;
                stack: Array<{ handle: (...args: unknown[]) => unknown }>;
            };
        }>;
    }).stack.find((entry) => (
        entry.route?.path === path && entry.route.methods[method]
    ));
    if (!layer?.route) throw new Error(`${method.toUpperCase()} ${path} route missing`);
    return layer.route.stack.at(-1)!.handle;
}

async function call(
    method: Method,
    path: string,
    req = request(),
    res = response(),
) {
    await handler(method, path)(req, res);
    return res;
}

function database() {
    return {
        facility: {
            findFirst: vi.fn().mockResolvedValue({
                id: 'facility-1',
                name: 'MV Neryth',
                identifier: 'IMO-123',
            }),
        },
        system: {
            findFirst: vi.fn().mockResolvedValue({ name: 'Main Engine', facilityId: 'facility-1' }),
            findMany: vi.fn().mockResolvedValue([
                { id: 'system-1', name: 'Main Engine' },
            ]),
        },
        part: {
            findFirst: vi.fn().mockResolvedValue({
                name: 'Fuel Filter',
                system: { facilityId: 'facility-1' },
            }),
            findMany: vi.fn().mockResolvedValue([
                {
                    id: 'part-1',
                    name: 'Fuel Filter',
                    partNumber: 'FF-001',
                    system: { name: 'Main Engine' },
                },
                {
                    id: 'part-2',
                    name: 'Oil Filter',
                    partNumber: null,
                    system: { name: 'Aux Engine' },
                },
                {
                    id: 'part-3',
                    name: 'Loose Part',
                    partNumber: null,
                    system: null,
                },
            ]),
        },
        company: {
            findFirst: vi.fn().mockResolvedValue({ subdomain: 'acme' }),
        },
    };
}

describe('QR route branch coverage', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        const db = database();
        mocks.getTenantPrisma.mockReturnValue(db);
        mocks.assertEntityFacilityAccess.mockResolvedValue(undefined);
        mocks.generatePng.mockResolvedValue(Buffer.from('png'));
        mocks.generateSvg.mockResolvedValue('<svg />');
        mocks.batchGenerate.mockResolvedValue([
            { filename: 'part.png', buffer: Buffer.from('png') },
        ]);
        mocks.buildScanUrl.mockImplementation(
            (type: string, id: string, subdomain?: string) =>
                `https://${subdomain ?? 'app'}.example/scan/${type}/${id}`,
        );
        mocks.qrToDataUrl.mockResolvedValue('data:image/png;base64,cG5n');
        mocks.archive.on.mockImplementation((event: string, callback: (error: Error) => void) => {
            if (event === 'error') mocks.archiveErrorHandler = callback;
            return mocks.archive;
        });
        mocks.archive.pipe.mockReturnValue(mocks.archive);
        mocks.archive.append.mockReturnValue(mocks.archive);
        mocks.archive.finalize.mockResolvedValue(undefined);
        mocks.archiveFactory.mockReturnValue(mocks.archive);
        mocks.archiveErrorHandler = undefined;
    });

    it.each([
        ['facility', 'facility-1', 'MV Neryth'],
        ['system', 'system-1', 'Main Engine'],
        ['part', 'part-1', 'Fuel Filter'],
    ])('generates %s PNG after tenant-scoped entity resolution', async (
        entityType,
        entityId,
        _name,
    ) => {
        const res = await call('get', '/:entityType/:entityId', request({
            params: { entityType, entityId },
        }));

        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual(Buffer.from('png'));
        expect(res.headers).toEqual({
            'Content-Type': 'image/png',
            'Content-Disposition': `inline; filename="${entityType}-${entityId.substring(0, 8)}.png"`,
            'Cache-Control': 'public, max-age=86400',
        });
        expect(mocks.generatePng).toHaveBeenCalledWith(
            entityType,
            entityId,
            'acme',
            { width: 200 },
        );
        expect(mocks.assertEntityFacilityAccess).toHaveBeenCalledWith(
            expect.any(Object),
            expect.objectContaining({ id: 'user-1', companyId: 'company-1' }),
            'facility-1',
        );
    });

    it('denies a QR for an entity in an unassigned facility before rendering', async () => {
        const { FacilityScopeError } = await import('../services/facilityScopeService');
        mocks.assertEntityFacilityAccess.mockRejectedValueOnce(
            new FacilityScopeError(403, 'FACILITY_ACCESS_DENIED', 'You do not have access to this facility'),
        );

        const res = await call('get', '/:entityType/:entityId', request({
            params: { entityType: 'part', entityId: 'part-1' },
        }));

        expect(res.statusCode).toBe(403);
        expect(mocks.generatePng).not.toHaveBeenCalled();
    });

    it.each([
        [undefined, 200],
        ['20', 50],
        ['5000', 2000],
        ['invalid', 200],
        ['320', 320],
    ])('bounds PNG width %s to %s', async (width, expected) => {
        await call('get', '/:entityType/:entityId', request({
            params: { entityType: 'part', entityId: 'part-1' },
            query: width === undefined ? {} : { width },
        }));
        expect(mocks.generatePng).toHaveBeenCalledWith(
            'part',
            'part-1',
            'acme',
            { width: expected },
        );
    });

    it('rejects invalid and missing PNG entities', async () => {
        let res = await call('get', '/:entityType/:entityId', request({
            params: { entityType: 'crew', entityId: 'user-1' },
        }));
        expect(res.statusCode).toBe(400);
        expect(res.body).toEqual({
            error: {
                code: 'INVALID_QR_ENTITY_TYPE',
                message: 'Invalid entity type. Valid types: facility, system, part',
            },
        });

        const db = database();
        db.part.findFirst.mockResolvedValueOnce(null);
        mocks.getTenantPrisma.mockReturnValueOnce(db);
        res = await call('get', '/:entityType/:entityId', request({
            params: { entityType: 'part', entityId: 'missing' },
        }));
        expect(res.statusCode).toBe(404);

        db.part.findFirst.mockRejectedValueOnce(new Error('tenant database down'));
        mocks.getTenantPrisma.mockReturnValueOnce(db);
        res = await call('get', '/:entityType/:entityId', request({
            params: { entityType: 'part', entityId: 'missing' },
        }));
        expect(res.statusCode).toBe(500);
    });

    it('maps PNG generation failures without leaking internals', async () => {
        mocks.generatePng.mockRejectedValueOnce(new Error('qrcode failure'));
        const res = await call('get', '/:entityType/:entityId', request({
            params: { entityType: 'part', entityId: 'part-1' },
        }));
        expect(res.statusCode).toBe(500);
        expect(res.body).toEqual({
            error: { code: 'QR_GENERATION_FAILED', message: 'Failed to generate QR code' },
        });
    });

    it('generates SVG and handles validation, lookup, and renderer failures', async () => {
        let res = await call('get', '/:entityType/:entityId/svg', request({
            params: { entityType: 'system', entityId: 'system-12345678' },
        }));
        expect(res.body).toBe('<svg />');
        expect(res.headers['Content-Type']).toBe('image/svg+xml');

        res = await call('get', '/:entityType/:entityId/svg', request({
            params: { entityType: 'crew', entityId: 'user-1' },
        }));
        expect(res.statusCode).toBe(400);

        const db = database();
        db.system.findFirst.mockResolvedValueOnce(null);
        mocks.getTenantPrisma.mockReturnValueOnce(db);
        res = await call('get', '/:entityType/:entityId/svg', request({
            params: { entityType: 'system', entityId: 'missing' },
        }));
        expect(res.statusCode).toBe(404);

        mocks.generateSvg.mockRejectedValueOnce(new Error('svg failure'));
        res = await call('get', '/:entityType/:entityId/svg', request({
            params: { entityType: 'system', entityId: 'system-1' },
        }));
        expect(res.statusCode).toBe(500);
    });

    it.each([
        [undefined],
        [null],
        ['not-an-array'],
        [[]],
    ])('rejects missing or empty batch items: %s', async (items) => {
        const res = await call('post', '/batch', request({
            body: items === undefined ? {} : { items },
        }));
        expect(res.statusCode).toBe(400);
        expect(res.body).toEqual({
            error: { code: 'INVALID_QR_BATCH', message: 'items array is required' },
        });
    });

    it('rejects batches above 200 items', async () => {
        const res = await call('post', '/batch', request({
            body: {
                items: Array.from({ length: 201 }, (_, index) => ({
                    entityType: 'part',
                    entityId: `part-${index}`,
                })),
            },
        }));
        expect(res.statusCode).toBe(400);
        expect(res.body).toEqual({
            error: {
                code: 'INVALID_QR_BATCH',
                message: 'Maximum of 200 QR codes can be generated at once',
            },
        });
    });

    it('enriches authorized batch labels, streams ZIP content, and handles archive errors', async () => {
        const db = database();
        db.part.findFirst
            .mockResolvedValueOnce({ name: 'Fuel Filter', system: { facilityId: 'facility-1' } })
            .mockResolvedValueOnce({ name: 'Oil Filter', system: { facilityId: 'facility-1' } });
        mocks.getTenantPrisma.mockReturnValueOnce(db);
        const archiveError = new Error('stream broken');
        const res = await call('post', '/batch', request({
            body: {
                items: [
                    { entityType: 'part', entityId: 'part-1' },
                    { entityType: 'part', entityId: 'part-abcdefgh' },
                ],
            },
        }));

        expect(mocks.batchGenerate).toHaveBeenCalledWith([
            { entityType: 'part', entityId: 'part-1', label: 'Fuel Filter' },
            { entityType: 'part', entityId: 'part-abcdefgh', label: 'Oil Filter' },
        ], 'acme');
        expect(mocks.archiveFactory).toHaveBeenCalledWith('zip', {
            zlib: { level: 6 },
        });
        expect(mocks.archive.append).toHaveBeenCalledWith(
            Buffer.from('png'),
            { name: 'part.png' },
        );
        expect(mocks.archive.finalize).toHaveBeenCalled();
        expect(res.headers['Content-Type']).toBe('application/zip');

        mocks.archiveErrorHandler?.(archiveError);
        expect(res.destroyedWith).toBe(archiveError);
        expect(mocks.logger.error).toHaveBeenCalledWith(
            'QR ZIP archive stream error',
            { error: 'stream broken' },
        );
    });

    it('rejects invalid, missing, and inaccessible batch entities before ZIP generation', async () => {
        let res = await call('post', '/batch', request({
            body: { items: [{ entityType: 'invalid', entityId: 'entity-1' }] },
        }));
        expect(res.statusCode).toBe(400);
        expect(mocks.batchGenerate).not.toHaveBeenCalled();

        const db = database();
        db.part.findFirst.mockResolvedValueOnce(null);
        mocks.getTenantPrisma.mockReturnValueOnce(db);
        res = await call('post', '/batch', request({
            body: { items: [{ entityType: 'part', entityId: 'missing' }] },
        }));
        expect(res.statusCode).toBe(404);
        expect(mocks.batchGenerate).not.toHaveBeenCalled();

        const { FacilityScopeError } = await import('../services/facilityScopeService');
        mocks.assertEntityFacilityAccess.mockRejectedValueOnce(
            new FacilityScopeError(403, 'FACILITY_ACCESS_DENIED', 'denied'),
        );
        res = await call('post', '/batch', request({
            body: { items: [{ entityType: 'part', entityId: 'part-1' }] },
        }));
        expect(res.statusCode).toBe(403);
        expect(mocks.batchGenerate).not.toHaveBeenCalled();
    });

    it('returns JSON before headers and destroys streamed responses after batch failures', async () => {
        mocks.batchGenerate.mockRejectedValueOnce(new Error('batch failed'));
        let res = await call('post', '/batch', request({
            body: { items: [{ entityType: 'part', entityId: 'part-1' }] },
        }));
        expect(res.statusCode).toBe(500);
        expect(res.body).toEqual({
            error: {
                code: 'QR_BATCH_GENERATION_FAILED',
                message: 'Failed to generate batch QR codes',
            },
        });

        mocks.batchGenerate.mockRejectedValueOnce(new Error('batch failed'));
        res = await call('post', '/batch', request({
            body: { items: [{ entityType: 'part', entityId: 'part-1' }] },
        }), response(true));
        expect(res.statusCode).toBe(200);
        expect(res.destroyedWith).toBe(true);
    });

    it('returns facility, system, and part labels with subtitle fallbacks', async () => {
        const res = await call('get', '/labels/:facilityId', request({
            params: { facilityId: 'facility-1' },
        }));
        const body = res.body as {
            labels: Array<{ type: string; subtitle: string }>;
            totalCount: number;
        };
        expect(body.totalCount).toBe(5);
        expect(body.labels).toEqual(expect.arrayContaining([
            expect.objectContaining({ type: 'facility', subtitle: 'IMO-123' }),
            expect.objectContaining({ type: 'system', subtitle: 'MV Neryth' }),
            expect.objectContaining({ type: 'part', subtitle: 'P/N: FF-001' }),
            expect.objectContaining({ type: 'part', subtitle: 'Aux Engine' }),
            expect.objectContaining({ type: 'part', subtitle: '' }),
        ]));
        expect(mocks.buildScanUrl).toHaveBeenCalledTimes(5);
    });

    it('uses an empty facility identifier and maps label lookup failures', async () => {
        const db = database();
        db.facility.findFirst.mockResolvedValueOnce({
            id: 'facility-1',
            name: 'MV Neryth',
            identifier: null,
        });
        mocks.getTenantPrisma.mockReturnValueOnce(db);
        let res = await call('get', '/labels/:facilityId', request({
            params: { facilityId: 'facility-1' },
        }));
        expect((res.body as { labels: Array<{ subtitle: string }> }).labels[0].subtitle).toBe('');

        db.facility.findFirst.mockResolvedValueOnce(null);
        mocks.getTenantPrisma.mockReturnValueOnce(db);
        res = await call('get', '/labels/:facilityId', request({
            params: { facilityId: 'missing' },
        }));
        expect(res.statusCode).toBe(404);

        db.facility.findFirst.mockRejectedValueOnce(new Error('database down'));
        mocks.getTenantPrisma.mockReturnValueOnce(db);
        res = await call('get', '/labels/:facilityId', request({
            params: { facilityId: 'facility-1' },
        }));
        expect(res.statusCode).toBe(500);
    });

    it('returns QR info with image formats and handles all failure boundaries', async () => {
        let res = await call('get', '/:entityType/:entityId/info', request({
            params: { entityType: 'part', entityId: 'part-1' },
        }));
        expect(res.body).toEqual({
            entityType: 'part',
            entityId: 'part-1',
            entityName: 'Fuel Filter',
            scanUrl: 'https://acme.example/scan/part/part-1',
            pngDataUrl: 'data:image/png;base64,cG5n',
            svgContent: '<svg />',
        });
        expect(mocks.qrToDataUrl).toHaveBeenCalledWith(
            'https://acme.example/scan/part/part-1',
            { width: 300, margin: 2, errorCorrectionLevel: 'M' },
        );

        res = await call('get', '/:entityType/:entityId/info', request({
            params: { entityType: 'crew', entityId: 'user-1' },
        }));
        expect(res.statusCode).toBe(400);

        const db = database();
        db.part.findFirst.mockResolvedValueOnce(null);
        mocks.getTenantPrisma.mockReturnValueOnce(db);
        res = await call('get', '/:entityType/:entityId/info', request({
            params: { entityType: 'part', entityId: 'missing' },
        }));
        expect(res.statusCode).toBe(404);

        mocks.qrToDataUrl.mockRejectedValueOnce(new Error('renderer down'));
        res = await call('get', '/:entityType/:entityId/info', request({
            params: { entityType: 'part', entityId: 'part-1' },
        }));
        expect(res.statusCode).toBe(500);
        expect(res.body).toEqual({
            error: { code: 'QR_INFO_FAILED', message: 'Failed to get QR info' },
        });
    });
});
