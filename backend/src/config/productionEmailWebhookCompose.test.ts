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
    it('forwards email delivery and SendGrid provider configuration only to backend', () => {
        const backend = serviceBlock('backend');
        const worker = serviceBlock('worker');
        expect(backend).toContain('EMAIL_DELIVERY_WEBHOOK_ENABLED: ${EMAIL_DELIVERY_WEBHOOK_ENABLED:-false}');
        expect(backend).toContain('EMAIL_DELIVERY_WEBHOOK_SECRET: ${EMAIL_DELIVERY_WEBHOOK_SECRET:-}');
        expect(backend).toContain('EMAIL_DELIVERY_CORRELATION_SECRET: ${EMAIL_DELIVERY_CORRELATION_SECRET:-}');
        expect(backend).toContain('EMAIL_DELIVERY_CORRELATION_SECRET_PREVIOUS: ${EMAIL_DELIVERY_CORRELATION_SECRET_PREVIOUS:-}');
        const sendGridForwards = [
            'SENDGRID_EVENT_WEBHOOK_ENABLED: ${SENDGRID_EVENT_WEBHOOK_ENABLED:-false}',
            'SENDGRID_EVENT_WEBHOOK_PUBLIC_KEY_CURRENT: ${SENDGRID_EVENT_WEBHOOK_PUBLIC_KEY_CURRENT:-}',
            'SENDGRID_EVENT_WEBHOOK_PUBLIC_KEY_PREVIOUS: ${SENDGRID_EVENT_WEBHOOK_PUBLIC_KEY_PREVIOUS:-}',
            'SENDGRID_EVENT_WEBHOOK_MAX_AGE_SECONDS: ${SENDGRID_EVENT_WEBHOOK_MAX_AGE_SECONDS:-300}',
            'SENDGRID_INVITATION_SMTP_ENABLED: ${SENDGRID_INVITATION_SMTP_ENABLED:-false}',
            'SENDGRID_INVITATION_SMTP_HOST: ${SENDGRID_INVITATION_SMTP_HOST:-smtp.sendgrid.net}',
            'SENDGRID_INVITATION_SMTP_PORT: ${SENDGRID_INVITATION_SMTP_PORT:-587}',
            'SENDGRID_INVITATION_SMTP_USER: ${SENDGRID_INVITATION_SMTP_USER:-apikey}',
            'SENDGRID_INVITATION_SMTP_API_KEY: ${SENDGRID_INVITATION_SMTP_API_KEY:-}',
            'SENDGRID_INVITATION_FROM_EMAIL: ${SENDGRID_INVITATION_FROM_EMAIL:-}',
            'SENDGRID_INVITATION_FROM_NAME: ${SENDGRID_INVITATION_FROM_NAME:-Neryth}',
        ];
        for (const forward of sendGridForwards) {
            expect(backend).toContain(forward);
            expect(worker).not.toContain(forward.split(':', 1)[0]);
            expect(compose.match(new RegExp(`^      ${forward.split(':', 1)[0]}:`, 'gm'))).toHaveLength(1);
        }
        expect(worker).not.toContain('EMAIL_DELIVERY_WEBHOOK_ENABLED');
        expect(worker).not.toContain('EMAIL_DELIVERY_WEBHOOK_SECRET');
        expect(worker).not.toContain('EMAIL_DELIVERY_CORRELATION_SECRET');
        expect(worker).not.toContain('EMAIL_DELIVERY_CORRELATION_SECRET_PREVIOUS');
        expect(compose.match(/^      EMAIL_DELIVERY_WEBHOOK_ENABLED:/gm)).toHaveLength(1);
        expect(compose.match(/^      EMAIL_DELIVERY_WEBHOOK_SECRET:/gm)).toHaveLength(1);
        expect(compose.match(/^      EMAIL_DELIVERY_CORRELATION_SECRET:/gm)).toHaveLength(1);
        expect(compose.match(/^      EMAIL_DELIVERY_CORRELATION_SECRET_PREVIOUS:/gm)).toHaveLength(1);
    });
});
