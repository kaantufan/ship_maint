import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const compose = readFileSync(resolve(__dirname, '../../../docker-compose.prod.yml'), 'utf8');

function serviceBlock(serviceName: string): string {
    const marker = `  ${serviceName}:\n`;
    const start = compose.indexOf(marker);
    if (start < 0) throw new Error(`Missing Compose service: ${serviceName}`);
    const remainder = compose.slice(start + marker.length);
    const nextService = remainder.search(/^  [A-Za-z0-9_-]+:\s*$/m);
    return nextService < 0 ? remainder : remainder.slice(0, nextService);
}

describe('production object storage Compose wiring', () => {
    const required = {
        STORAGE_PROVIDER: '${STORAGE_PROVIDER:?Set STORAGE_PROVIDER=s3 in .env}',
        SIGNED_URL_SECRET: '${SIGNED_URL_SECRET:?Set SIGNED_URL_SECRET in .env}',
        S3_ACCESS_KEY_ID: '${S3_ACCESS_KEY_ID:?Set S3_ACCESS_KEY_ID in .env}',
        S3_SECRET_ACCESS_KEY: '${S3_SECRET_ACCESS_KEY:?Set S3_SECRET_ACCESS_KEY in .env}',
        S3_BUCKET: '${S3_BUCKET:?Set S3_BUCKET in .env}',
        S3_ENDPOINT: '${S3_ENDPOINT:?Set S3_ENDPOINT in .env}',
        S3_REGION: '${S3_REGION:?Set S3_REGION in .env}',
        B2_BUCKET: '${B2_BUCKET:?Set B2_BUCKET in .env}',
    };

    it.each(['backend', 'worker'])('requires the exact storage boundary in %s', (serviceName) => {
        const block = serviceBlock(serviceName);
        for (const [key, value] of Object.entries(required)) {
            expect(block).toContain(`      ${key}: ${value}`);
        }
        expect(block).not.toContain('STORAGE_PROVIDER: ${STORAGE_PROVIDER:-local}');
        expect(block).not.toMatch(/^      S3_(?:ACCESS_KEY|SECRET_KEY):/m);
    });

    it('does not expose backup credentials to application services', () => {
        for (const serviceName of ['backend', 'worker']) {
            const block = serviceBlock(serviceName);
            expect(block).not.toMatch(/BACKUP_GPG|RCLONE_CONFIG|B2_APPLICATION_KEY/);
        }
    });
});
