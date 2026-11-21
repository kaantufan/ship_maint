import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { describe, it, expect } from 'vitest';
import {
    sanitizeInput,
    enforceJsonContentType,
    validatePayloadStructure,
    JSON_BODY_LIMIT,
    rejectOversizedJsonBody,
} from '../middleware/sanitize';

// Helper to create mock Express req/res/next
function mockReqResNext(overrides: { body?: any; method?: string; headers?: Record<string, string> } = {}) {
    const req: any = {
        method: overrides.method || 'POST',
        headers: { 'content-type': 'application/json', ...overrides.headers },
        body: overrides.body ?? {},
        path: '/api/test',
        header: function (name: string) {
            return this.headers[name.toLowerCase()];
        },
    };
    const res: any = {
        status: function (code: number) { this.statusCode = code; return this; },
        json: function (data: any) { this.body = data; return this; },
        statusCode: 200,
        body: null,
    };
    let nextCalled = false;
    const next = () => { nextCalled = true; };
    return { req, res, next, wasNextCalled: () => nextCalled };
}

describe('sanitizeInput middleware', () => {
    it('strips HTML script tags from string values', () => {
        const { req, res, next, wasNextCalled } = mockReqResNext({
            body: { name: 'Hello <script>alert("xss")</script> World' }
        });
        sanitizeInput(req, res, next);
        expect(wasNextCalled()).toBe(true);
        expect(req.body.name).not.toContain('<script>');
        expect(req.body.name).toContain('Hello');
        expect(req.body.name).toContain('World');
    });

    it('strips event handler attributes from strings', () => {
        const { req, res, next } = mockReqResNext({
            body: { description: '<div onclick="evil()">Click</div>' }
        });
        sanitizeInput(req, res, next);
        expect(req.body.description).not.toContain('onclick');
    });

    it('blocks SQL injection attempts', () => {
        const { req, res, next, wasNextCalled } = mockReqResNext({
            body: { search: "'; DROP TABLE users; --" }
        });
        sanitizeInput(req, res, next);
        expect(wasNextCalled()).toBe(false);
        expect(res.statusCode).toBe(400);
    });

    it('allows normal text through', () => {
        const { req, res, next, wasNextCalled } = mockReqResNext({
            body: { name: 'John Doe', email: 'john@example.com', count: 42 }
        });
        sanitizeInput(req, res, next);
        expect(wasNextCalled()).toBe(true);
        expect(req.body.name).toBe('John Doe');
        expect(req.body.email).toBe('john@example.com');
        expect(req.body.count).toBe(42);
    });

    it('strips prototype pollution keys', () => {
        const { req, res, next, wasNextCalled } = mockReqResNext({
            body: { __proto__: { admin: true }, name: 'test' }
        });
        sanitizeInput(req, res, next);
        expect(wasNextCalled()).toBe(true);
        // The __proto__ key with { admin: true } should be stripped during sanitization
        // Note: req.body.__proto__ always exists as Object.prototype, so check the actual property
        expect(Object.prototype.hasOwnProperty.call(req.body, '__proto__')).toBe(false);
        expect(req.body.name).toBe('test');
    });

    it('handles nested objects', () => {
        const { req, res, next, wasNextCalled } = mockReqResNext({
            body: {
                user: {
                    name: 'Test <img src=x onerror=alert(1)>',
                    nested: { value: 'clean' }
                }
            }
        });
        sanitizeInput(req, res, next);
        expect(wasNextCalled()).toBe(true);
        expect(req.body.user.name).not.toContain('onerror');
        expect(req.body.user.nested.value).toBe('clean');
    });

    it('passes through GET requests without sanitizing body', () => {
        const { req, res, next, wasNextCalled } = mockReqResNext({
            method: 'GET',
            body: undefined
        });
        sanitizeInput(req, res, next);
        expect(wasNextCalled()).toBe(true);
    });
});

describe('sanitizeInput handler stripping is word-anchored', () => {
    it('keeps text that merely contains "on" inside a longer word', () => {
        const { req, res, next, wasNextCalled } = mockReqResNext({
            body: { note: 'Conditions=3 and Version=2', tag: '<img src=x onerror=alert(1)>' }
        });
        sanitizeInput(req, res, next);
        expect(wasNextCalled()).toBe(true);
        expect(req.body.note).toBe('Conditions=3 and Version=2');
        expect(req.body.tag).not.toContain('onerror');
    });
});

describe('sanitizeInput linear-time guarantees (pre-auth DoS)', () => {
    // Before the fix each of these inputs took seconds to minutes at the 500k
    // body ceiling because the regexes rescanned the tail from every offset.
    const LIMIT = 499_000;
    const hostile: Record<string, string> = {
        'repeated on': 'on'.repeat(LIMIT / 2),
        'repeated <script': '<script'.repeat(Math.floor(LIMIT / 7)),
        'repeated <embed': '<embed'.repeat(Math.floor(LIMIT / 6)),
        'repeated <link': '<link '.repeat(Math.floor(LIMIT / 6)),
        "' OR then whitespace": "' OR" + ' '.repeat(LIMIT) + 'x',
    };

    for (const [name, value] of Object.entries(hostile)) {
        it(`handles ${name} within a small time budget`, () => {
            const { req, res, next } = mockReqResNext({ body: { value } });
            const started = Date.now();
            sanitizeInput(req, res, next);
            expect(Date.now() - started).toBeLessThan(1500);
        });
    }

    it('still strips complete and unterminated tag blocks and handlers', () => {
        const { req, res, next } = mockReqResNext({
            body: {
                a: 'x<script>evil()</script>y<iframe src=z></iframe>w<object data=q></object>v',
                b: 'k<embed src=1>l<link rel=a href=b>m',
                c: 'p<script src=x',
                d: 'a onerror=alert(1) b onclick="x()" c',
            },
        });
        sanitizeInput(req, res, next);
        expect(req.body.a).toBe('xywv');
        expect(req.body.b).toBe('klm');
        expect(req.body.c).toBe('p&lt;script src=x');
        expect(req.body.d).not.toMatch(/onerror|onclick/);
    });

    it('still blocks spaced-out SQL boolean injection', () => {
        for (const search of ["' OR 1=1", "' or '1'='1", "x' AND   ="]) {
            const { req, res, next, wasNextCalled } = mockReqResNext({ body: { search } });
            sanitizeInput(req, res, next);
            expect(wasNextCalled()).toBe(false);
            expect(res.statusCode).toBe(400);
        }
    });
});

describe('sanitizeInput path traversal removal is recursive and linear', () => {
    function sanitized(value: string): string {
        const { req, res, next } = mockReqResNext({ body: { value } });
        sanitizeInput(req, res, next);
        return req.body.value;
    }

    it.each([
        ['....//etc/passwd', 'etc/passwd'],
        ['....//....//etc', 'etc'],
        ['..././etc', 'etc'],
        ['....\\\\windows', 'windows'],
        ['../../etc/passwd', 'etc/passwd'],
        ['a/../b', 'a/b'],
    ])('leaves no traversal sequence behind in %j', (input, expected) => {
        const out = sanitized(input);
        expect(out).toBe(expected);
        expect(out).not.toMatch(/\.\.[/\\]/);
    });

    it('does not strip anything else', () => {
        for (const value of ['v1.2..3', 'file...name', 'a/./b', 'trailing..', 'dir/..', 'C:\\temp\\x']) {
            expect(sanitized(value)).toBe(value);
        }
    });

    it('resolves deeply nested sequences within a small time budget (pre-auth DoS)', () => {
        const depth = 80_000;
        const started = Date.now();
        expect(sanitized('..'.repeat(depth) + '/'.repeat(depth))).toBe('');
        expect(Date.now() - started).toBeLessThan(1500);
    });
});

describe('oversized JSON bodies', () => {
    it('rejects a parsed body above the structural cap with the standard 413 contract', () => {
        const { req, res, next, wasNextCalled } = mockReqResNext({ body: { blob: 'x'.repeat(500_001) } });
        validatePayloadStructure(req, res, next);
        expect(wasNextCalled()).toBe(false);
        expect(res.statusCode).toBe(413);
        expect(res.body).toEqual({ success: false, error: { code: 'PAYLOAD_TOO_LARGE', message: expect.any(String) } });
    });

    async function post(app: express.Express, body: string): Promise<{ status: number; json: unknown }> {
        const server = http.createServer(app);
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        try {
            const { port } = server.address() as AddressInfo;
            const response = await fetch(`http://127.0.0.1:${port}/echo`, {
                method: 'POST', headers: { 'content-type': 'application/json' }, body,
            });
            return { status: response.status, json: await response.json() };
        } finally {
            await new Promise((resolve) => server.close(resolve));
        }
    }

    function appWithGlobalParser(): express.Express {
        const app = express();
        app.use(express.json({ limit: JSON_BODY_LIMIT }));
        app.use(rejectOversizedJsonBody);
        app.post('/echo', (_req, res) => res.json({ ok: true }));
        return app;
    }

    it('caps the pre-auth parser near the 500k structural limit, not 10 MB', () => {
        expect(JSON_BODY_LIMIT).toBe('600kb');
    });

    it('answers a body above the parser limit with the standard 413 error contract', async () => {
        const result = await post(appWithGlobalParser(), JSON.stringify({ blob: 'x'.repeat(700_000) }));
        expect(result.status).toBe(413);
        expect(result.json).toEqual({ success: false, error: { code: 'PAYLOAD_TOO_LARGE', message: expect.any(String) } });
    });

    it('still accepts a body just under the limit and passes other parser errors through', async () => {
        const ok = await post(appWithGlobalParser(), JSON.stringify({ blob: 'x'.repeat(550_000) }));
        expect(ok.status).toBe(200);
        const app = appWithGlobalParser();
        app.use((_err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
            res.status(400).json({ passedThrough: true });
        });
        const bad = await post(app, '{not json');
        expect(bad).toEqual({ status: 400, json: { passedThrough: true } });
    });
});

describe('enforceJsonContentType middleware', () => {
    it('allows POST with application/json', () => {
        const { req, res, next, wasNextCalled } = mockReqResNext({
            method: 'POST',
            headers: { 'content-type': 'application/json' }
        });
        enforceJsonContentType(req, res, next);
        expect(wasNextCalled()).toBe(true);
    });

    it('allows GET requests without content-type check', () => {
        const { req, res, next, wasNextCalled } = mockReqResNext({
            method: 'GET',
            headers: {}
        });
        enforceJsonContentType(req, res, next);
        expect(wasNextCalled()).toBe(true);
    });

    it('allows multipart/form-data for file uploads', () => {
        const { req, res, next, wasNextCalled } = mockReqResNext({
            method: 'POST',
            headers: { 'content-type': 'multipart/form-data; boundary=----abc' }
        });
        enforceJsonContentType(req, res, next);
        expect(wasNextCalled()).toBe(true);
    });
});

describe('validatePayloadStructure middleware', () => {
    it('allows normal payloads', () => {
        const { req, res, next, wasNextCalled } = mockReqResNext({
            body: { name: 'test', items: [1, 2, 3] }
        });
        validatePayloadStructure(req, res, next);
        expect(wasNextCalled()).toBe(true);
    });

    it('blocks deeply nested payloads (depth > 10)', () => {
        // Build a deeply nested object
        let obj: any = { value: 'deep' };
        for (let i = 0; i < 15; i++) {
            obj = { nested: obj };
        }
        const { req, res, next, wasNextCalled } = mockReqResNext({ body: obj });
        validatePayloadStructure(req, res, next);
        expect(wasNextCalled()).toBe(false);
        expect(res.statusCode).toBe(400);
    });
});

describe('mobile API exemption', () => {
    function mobileReq(body: unknown, url = '/api/v1/mobile/sync/batches') {
        const ctx = mockReqResNext({ body });
        ctx.req.originalUrl = url;
        ctx.req.path = url;
        return ctx;
    }

    it('never rewrites signed mobile bodies or rejects field text that looks like SQL/XSS', () => {
        const body = {
            payload: {
                comment: ' pressure > 5 bar ',
                markup: '<b>x</b><script>alert(1)</script>',
                hash: 'Pump #',
                dashes: 'line --',
                sqlish: "a' OR '1'='1",
                handler: 'onload=x',
                traversal: '../../x',
                'key with spaces': 'kept',
            },
        };
        const snapshot = JSON.stringify(body);
        const { req, res, next, wasNextCalled } = mobileReq(body);
        sanitizeInput(req, res, next);
        expect(wasNextCalled()).toBe(true);
        expect(req.body).toBe(body);
        expect(JSON.stringify(req.body)).toBe(snapshot);
    });

    it('matches the mobile prefix case-insensitively, like Express routing', () => {
        const body = { payload: { comment: 'a > b' } };
        const { req, res, next } = mobileReq(body, '/API/V1/Mobile/sync/batches?x=1');
        sanitizeInput(req, res, next);
        expect(req.body.payload.comment).toBe('a > b');
    });

    it('keeps sanitizing non-mobile routes that merely share a prefix', () => {
        const { req, res, next } = mobileReq({ name: 'a > b' }, '/api/v1/mobilefoo');
        sanitizeInput(req, res, next);
        expect(req.body.name).toBe('a &gt; b');
    });

    it('allows mobile bodies above the browser 500,000-character ceiling', () => {
        const { req, res, next, wasNextCalled } = mobileReq({ payload: { note: 'x'.repeat(600_000) } });
        validatePayloadStructure(req, res, next);
        expect(wasNextCalled()).toBe(true);
    });

    it('allows contract-depth mobile payloads but rejects excessive depth with a mobile error', () => {
        type NestedPayload = string | { nested: NestedPayload };
        let allowed: NestedPayload = 'leaf';
        for (let i = 0; i < 20; i++) allowed = { nested: allowed };
        const ok = mobileReq(allowed);
        validatePayloadStructure(ok.req, ok.res, ok.next);
        expect(ok.wasNextCalled()).toBe(true);

        let tooDeep: NestedPayload = 'leaf';
        for (let i = 0; i < 40; i++) tooDeep = { nested: tooDeep };
        const rejected = mobileReq(tooDeep);
        validatePayloadStructure(rejected.req, rejected.res, rejected.next);
        expect(rejected.wasNextCalled()).toBe(false);
        expect(rejected.res.statusCode).toBe(400);
        expect(rejected.res.body.error.code).toBe('MOBILE_PAYLOAD_TOO_DEEP');
    });

    it('rejects prototype-pollution keys in mobile bodies without mutating them', () => {
        const body = JSON.parse('{"payload":{"nested":{"__proto__":{"polluted":true}}}}');
        const { req, res, next, wasNextCalled } = mobileReq(body);
        validatePayloadStructure(req, res, next);
        expect(wasNextCalled()).toBe(false);
        expect(res.statusCode).toBe(400);
        expect(res.body).toEqual({ error: { code: 'MOBILE_REQUEST_INVALID', message: 'Mobile request contains a forbidden key' } });
    });
});
