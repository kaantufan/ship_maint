import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Request } from 'express';

const { mockPrisma, mockStorage } = vi.hoisted(() => ({
    mockPrisma: {
        company: { findUnique: vi.fn() },
    },
    mockStorage: {
        getSignedUrl: vi.fn(),
        upload: vi.fn(),
        delete: vi.fn(),
    },
}));

vi.mock('../config/database', () => ({ prisma: mockPrisma }));
vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: vi.fn(() => mockPrisma) }));
vi.mock('../middleware/auth', () => ({ authenticate: (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock('../middleware/requireRole', () => ({ requireRole: () => (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock('../services/storageService', () => ({ getStorageService: () => mockStorage }));
vi.mock('../config/logger', () => ({ default: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import router from './branding';

type BrandingRequest = Pick<Request, 'query' | 'headers'> & {
    tenantId: string;
    tenantSubdomain: string;
};
type BrandingResponseBody = {
    data: {
        companyName?: string;
        subdomain?: string;
        logoUrl?: string;
        brandingVersion?: string;
    };
    success?: boolean;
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
    faviconUrl: null,
    loginBgImage: null,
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
        mockStorage.getSignedUrl.mockResolvedValue('https://signed.example/logo.png');
    });

    it('resolves tenant-host branding from req.tenantId when Login has no query label', async () => {
        const req: BrandingRequest = { query: {}, tenantId: 'tenant-1', tenantSubdomain: 'acme', headers: {} };
        const res = response();

        await publicHandler()(req, res);

        expect(mockPrisma.company.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'tenant-1' } }));
        expect(res.body?.data).toMatchObject({ companyName: 'Acme Maritime', subdomain: 'acme', logoUrl: 'https://signed.example/logo.png' });
        expect(res.body?.data.brandingVersion).toMatch(/^[A-Za-z0-9_-]{20,}$/);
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
    });
});
