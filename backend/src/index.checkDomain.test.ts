import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

describe('on-demand TLS ask endpoint contract', () => {
    it('answers Caddy before tenant resolution can reject its backend:3001 Host', () => {
        const source = fs.readFileSync(path.join(__dirname, 'index.ts'), 'utf8');
        const caddyfile = fs.readFileSync(path.join(__dirname, '..', '..', 'Caddyfile'), 'utf8');
        const askRoute = source.indexOf("app.get('/api/internal/check-domain', checkDomainHandler);");
        const tenantResolver = source.indexOf('app.use(resolveTenant);');

        expect(caddyfile).toContain('ask http://backend:3001/api/internal/check-domain');
        expect(askRoute).toBeGreaterThan(-1);
        expect(tenantResolver).toBeGreaterThan(-1);
        expect(askRoute).toBeLessThan(tenantResolver);
    });
});
