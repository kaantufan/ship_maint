import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const compose = readFileSync(resolve(__dirname, '../../../docker-compose.prod.yml'), 'utf8');

function serviceBlock(name: string): string {
    const marker = `  ${name}:\n`;
    const start = compose.indexOf(marker);
    if (start < 0) throw new Error(`Missing Compose service: ${name}`);
    const rest = compose.slice(start + marker.length);
    const next = rest.search(/^  [A-Za-z0-9_-]+:\s*$/m);
    return next < 0 ? rest : rest.slice(0, next);
}

describe('production email delivery webhook Compose wiring', () => {
    it('forwards the disabled-by-default flag and optional secret only to backend', () => {
        const backend = serviceBlock('backend');
        const worker = serviceBlock('worker');
        expect(backend).toContain('EMAIL_DELIVERY_WEBHOOK_ENABLED: ${EMAIL_DELIVERY_WEBHOOK_ENABLED:-false}');
        expect(backend).toContain('EMAIL_DELIVERY_WEBHOOK_SECRET: ${EMAIL_DELIVERY_WEBHOOK_SECRET:-}');
        expect(worker).not.toContain('EMAIL_DELIVERY_WEBHOOK_ENABLED');
        expect(worker).not.toContain('EMAIL_DELIVERY_WEBHOOK_SECRET');
        expect(compose.match(/^      EMAIL_DELIVERY_WEBHOOK_ENABLED:/gm)).toHaveLength(1);
        expect(compose.match(/^      EMAIL_DELIVERY_WEBHOOK_SECRET:/gm)).toHaveLength(1);
    });
});
