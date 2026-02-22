import { describe, it, expect } from 'vitest';
import { sanitizeInput, enforceJsonContentType, validatePayloadStructure } from '../middleware/sanitize';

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
