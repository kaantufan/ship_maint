import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const repositoryRoot = resolve(__dirname, '../../..');
const compose = readFileSync(resolve(repositoryRoot, 'docker-compose.prod.yml'), 'utf8');
const environmentTemplate = readFileSync(resolve(repositoryRoot, '.env.production.example'), 'utf8');

function serviceBlock(name: string): string {
    const marker = `  ${name}:\n`;
    const start = compose.indexOf(marker);
    if (start < 0) throw new Error(`Missing Compose service: ${name}`);
    const rest = compose.slice(start + marker.length);
    const next = rest.search(/^  [A-Za-z0-9_-]+:\s*$/m);
    return next < 0 ? rest : rest.slice(0, next);
}

describe('production secret-encryption key wiring', () => {
    it('fails Compose interpolation closed and forwards the dedicated key to both runtimes', () => {
        const strictForward = 'SECRET_ENCRYPTION_KEY: ${SECRET_ENCRYPTION_KEY:?Set SECRET_ENCRYPTION_KEY in .env}';
        expect(serviceBlock('backend')).toContain(strictForward);
        expect(serviceBlock('worker')).toContain(strictForward);
        expect(compose.match(/^      SECRET_ENCRYPTION_KEY:/gm)).toHaveLength(2);
    });

    it('documents the dedicated production key in the environment template', () => {
        expect(environmentTemplate).toMatch(/^SECRET_ENCRYPTION_KEY=$/m);
        expect(environmentTemplate).toContain('openssl rand -hex 32');
    });
});
