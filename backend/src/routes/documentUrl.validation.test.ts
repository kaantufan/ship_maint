import { describe, expect, it, vi } from 'vitest';
import { validationResult, type ValidationChain } from 'express-validator';

vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: vi.fn() }));
vi.mock('../config/logger', () => ({ default: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock('../middleware', () => ({
    authenticate: (_req: unknown, _res: unknown, next: () => void) => next(),
    hasPermission: () => (_req: unknown, _res: unknown, next: () => void) => next(),
    requireRole: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../middleware/facilityAccess', () => ({ assertFacilityAccess: vi.fn(), assertFacilityReadAccess: vi.fn() }));
vi.mock('../services/certificateService');
vi.mock('../services/complianceService');

import certificatesRouter from './certificates';
import complianceRouter from './compliance';

type RouteLayer = {
    route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: unknown }> };
};

/** Runs the express-validator chains registered on a real route and returns documentUrl errors. */
async function documentUrlErrors(router: unknown, method: string, path: string, body: Record<string, unknown>) {
    const layer = (router as { stack: RouteLayer[] }).stack.find((l) => l.route?.path === path && l.route.methods[method]);
    if (!layer?.route) throw new Error(`Route ${method} ${path} not found`);
    const chains = layer.route.stack
        .map((entry) => entry.handle)
        .filter((handle): handle is ValidationChain => typeof (handle as ValidationChain).run === 'function');
    const req = { body, params: {}, query: {}, headers: {}, cookies: {} };
    for (const chain of chains) await chain.run(req);
    return validationResult(req).array().filter((e) => 'path' in e && e.path === 'documentUrl');
}

const ROUTES: Array<[string, unknown, string, string, number]> = [
    ['certificate create', certificatesRouter, 'post', '/', 1000],
    ['certificate update', certificatesRouter, 'put', '/:id', 1000],
    ['certificate renew', certificatesRouter, 'post', '/:id/renew', 1000],
    ['compliance check update', complianceRouter, 'put', '/checks/:id', 500],
];

describe.each(ROUTES)('documentUrl validation on %s', (_name, router, method, path, maxLength) => {
    it.each([
        'javascript:alert(1)',
        'JaVaScRiPt:alert(1)',
        ' javascript:alert(1)',
        'java\tscript:alert(1)',
        'data:text/html;base64,PHNjcmlwdD4=',
        'vbscript:msgbox(1)',
        'file:///etc/passwd',
        'ftp://files.example.com/a.pdf',
        '//evil.example/a.pdf',
        'uploads\\cert.pdf',
        'https://',
    ])('rejects %j', async (documentUrl) => {
        expect(await documentUrlErrors(router, method, path, { documentUrl })).not.toHaveLength(0);
    });

    it('rejects non-strings and values over the length limit', async () => {
        expect(await documentUrlErrors(router, method, path, { documentUrl: 42 })).not.toHaveLength(0);
        expect(await documentUrlErrors(router, method, path, { documentUrl: `https://example.com/${'a'.repeat(maxLength)}` })).not.toHaveLength(0);
    });

    it.each([
        'https://example.com/certs/a.pdf',
        'http://intranet.local/certs/a.pdf?x=1#p2',
        '  https://example.com/padded.pdf  ',
        // What CertificateCreate.tsx submits for an attached file.
        'uploads/Safety Equipment Certificate 2026.pdf',
        'uploads/ISM: Annual.pdf',
        // A relative path, not a scheme: the `/` precedes the colon, so a browser never
        // parses `uploads/javascript:` as a javascript: URL, and the frontend only
        // renders http(s) values as links (plain text otherwise).
        'uploads/javascript:alert(1)',
        // Legacy stored shapes must stay re-submittable.
        'certs/2024.pdf',
        'www.example.com/x.pdf',
        '/uploads/legacy.pdf',
        '',
        null,
        undefined,
    ])('accepts %j', async (documentUrl) => {
        const body: Record<string, unknown> = documentUrl === undefined ? {} : { documentUrl };
        expect(await documentUrlErrors(router, method, path, body)).toHaveLength(0);
    });
});
