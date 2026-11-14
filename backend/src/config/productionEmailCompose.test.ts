import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const composePath = resolve(__dirname, '../../../docker-compose.prod.yml');
const compose = readFileSync(composePath, 'utf8');

function serviceBlock(serviceName: string): string {
    const marker = `  ${serviceName}:\n`;
    const start = compose.indexOf(marker);
    if (start < 0) throw new Error(`Missing Compose service: ${serviceName}`);
    const remainder = compose.slice(start + marker.length);
    const nextService = remainder.search(/^  [A-Za-z0-9_-]+:\s*$/m);
    return nextService < 0 ? remainder : remainder.slice(0, nextService);
}

function environmentValue(block: string, key: string): string[] {
    const pattern = new RegExp(`^      ${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: (.+)$`, 'gm');
    return [...block.matchAll(pattern)].map((match) => match[1]);
}

describe('production email Compose wiring', () => {
    const expectedPolicy = {
        SMTP_HOST: '${SMTP_HOST:?Set SMTP_HOST in .env}',
        SMTP_USER: '${SMTP_USER:?Set SMTP_USER in .env}',
        SMTP_PASS: '${SMTP_PASS:?Set SMTP_PASS in .env}',
        EMAIL_FROM: '${EMAIL_FROM:?Set EMAIL_FROM in .env}',
        EMAIL_FROM_NAME: '${EMAIL_FROM_NAME:-Neryth CMMS}',
        EMAIL_REPLY_TO: '${EMAIL_REPLY_TO:-}',
        EMAIL_ENVELOPE_FROM: '${EMAIL_ENVELOPE_FROM:-}',
    };

    it.each(['backend', 'worker'])('requires and forwards the exact email policy to %s', (serviceName) => {
        const block = serviceBlock(serviceName);
        const actualPolicy = Object.fromEntries(
            Object.keys(expectedPolicy).map((key) => {
                const values = environmentValue(block, key);
                expect(values, `${serviceName}.${key}`).toHaveLength(1);
                return [key, values[0]];
            }),
        );

        expect(actualPolicy).toEqual(expectedPolicy);
    });

    it('forwards the mailbox probe switch, off by default, to the API process that sends mail', () => {
        expect(environmentValue(serviceBlock('backend'), 'EMAIL_MAILBOX_PROBE_ENABLED'))
            .toEqual(['${EMAIL_MAILBOX_PROBE_ENABLED:-false}']);
    });

    it('contains no effective EMAIL_FROM fallback anywhere in production Compose', () => {
        expect(compose).not.toContain('EMAIL_FROM: ${EMAIL_FROM:-');
        expect(compose.match(/^      EMAIL_FROM:/gm)).toHaveLength(2);
    });
});
