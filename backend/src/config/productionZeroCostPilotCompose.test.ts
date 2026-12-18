import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const repositoryRoot = resolve(__dirname, '../../..');
const compose = readFileSync(resolve(repositoryRoot, 'docker-compose.prod.yml'), 'utf8');
const frontendDockerfile = readFileSync(resolve(repositoryRoot, 'Dockerfile.frontend'), 'utf8');
const productionExample = readFileSync(resolve(repositoryRoot, '.env.production.example'), 'utf8');

function serviceBlock(serviceName: string): string {
    const marker = `  ${serviceName}:\n`;
    const start = compose.indexOf(marker);
    if (start < 0) throw new Error(`Missing Compose service: ${serviceName}`);
    const remainder = compose.slice(start + marker.length);
    const nextService = remainder.search(/^ {2}[A-Za-z0-9_-]+:\s*$/m);
    return nextService < 0 ? remainder : remainder.slice(0, nextService);
}

describe('zero-cost customer pilot production composition', () => {
    it.each(['backend', 'worker'])('defaults paid AI off and makes the provider key optional in %s', (serviceName) => {
        const service = serviceBlock(serviceName);
        expect(service).toContain('AI_ENABLED: ${AI_ENABLED:-false}');
        expect(service).toContain('OPENAI_API_KEY: ${OPENAI_API_KEY:-}');
        expect(service).not.toContain('OPENAI_API_KEY: ${OPENAI_API_KEY:?');
    });

    it('builds the frontend without paid AI affordances by default', () => {
        expect(serviceBlock('frontend')).toContain('VITE_AI_ENABLED: ${VITE_AI_ENABLED:-false}');
        expect(frontendDockerfile).toContain('ARG VITE_AI_ENABLED="false"');
        expect(frontendDockerfile).toContain('VITE_AI_ENABLED=$VITE_AI_ENABLED');
    });

    it.each(['backend', 'worker'])('applies the 512 MiB application-storage ceiling to %s', (serviceName) => {
        const service = serviceBlock(serviceName);
        expect(service).toContain(
            'STORAGE_BUDGET_HARD_LIMIT_BYTES: ${STORAGE_BUDGET_HARD_LIMIT_BYTES:-536870912}',
        );
        expect(service).toContain('STORAGE_PROVIDER: ${STORAGE_PROVIDER:?Set STORAGE_PROVIDER=local or s3 in .env}');
        expect(service).toContain('LOCAL_STORAGE_PRODUCTION_ENABLED: ${LOCAL_STORAGE_PRODUCTION_ENABLED:-false}');
        expect(service).toContain('S3_ACCESS_KEY_ID: ${S3_ACCESS_KEY_ID:-}');
    });

    it('documents own-domain sending through Resend SMTP while keeping both SendGrid paths disabled', () => {
        const lines = productionExample.split(/\r?\n/);
        for (const setting of ['SMTP_HOST=', 'SMTP_PORT=', 'SMTP_SECURE=', 'SMTP_USER=', 'SMTP_PASS=', 'EMAIL_ENVELOPE_FROM=']) {
            expect(lines).toContain(setting);
        }
        expect(lines).toContain('EMAIL_FROM=Neryth <noreply@neryth.com>');
        expect(lines).toContain('EMAIL_FROM_NAME=Neryth');
        expect(lines).toContain('EMAIL_REPLY_TO=support.neryth@gmail.com');
        expect(productionExample).toContain('Resend dashboard');
        expect(productionExample).not.toMatch(/^(SMTP_HOST=smtp\.gmail\.com|SMTP_USER=.*@gmail\.com|EMAIL_FROM=.*@gmail\.com)/m);
        expect(productionExample).toContain('TENANT_ACCESS_INVITATION_TRANSPORT_PROFILE=default');
        expect(productionExample).toContain('SENDGRID_INVITATION_SMTP_ENABLED=false');
        expect(productionExample).toContain('SENDGRID_EVENT_WEBHOOK_ENABLED=false');
        expect(productionExample).toContain('STORAGE_PROVIDER=local');
        expect(productionExample).toContain('LOCAL_STORAGE_PRODUCTION_ENABLED=true');
        expect(productionExample).toContain('STORAGE_MIGRATION_SOURCE_RELEASE_SHA=');
        expect(productionExample).toContain('STORAGE_MIGRATION_SOURCE_BUCKET_SHA256=');
        expect(productionExample).toContain('B2_ACCOUNT_STORAGE_BUDGET_BYTES=9500000000');
    });

    it.each(['backend', 'worker'])('passes the explicit invitation transport selection to %s', (serviceName) => {
        expect(serviceBlock(serviceName)).toContain(
            'TENANT_ACCESS_INVITATION_TRANSPORT_PROFILE: ${TENANT_ACCESS_INVITATION_TRANSPORT_PROFILE:-sendgrid_invitation}',
        );
    });
});
