import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const migrationPath = path.resolve(
    __dirname,
    '../../prisma/migrations/20260717130000_email_delivery_webhook_events/migration.sql',
);
const migration = fs.readFileSync(migrationPath, 'utf8');
const schema = fs.readFileSync(path.resolve(__dirname, '../../prisma/schema.prisma'), 'utf8');
const tenantPrisma = fs.readFileSync(path.resolve(__dirname, '../config/tenantPrisma.ts'), 'utf8');

describe('email delivery webhook migration contract', () => {
    it('adds a forward-only normalized ledger with durable replay protection', () => {
        expect(migration).toContain('CREATE TABLE "email_delivery_events"');
        expect(migration).toContain('"eventIdHash" TEXT NOT NULL');
        expect(migration).toContain('"payloadHash" TEXT NOT NULL');
        expect(migration).toContain('"EmailDeliveryEventDisposition"');
        expect(migration).toContain('CREATE UNIQUE INDEX "email_delivery_events_companyId_eventIdHash_key"');
        expect(migration).toContain('ON "email_delivery_events"("companyId", "eventIdHash")');
    });

    it('enforces the company/outbox correlation in the database', () => {
        expect(migration).toContain('UNIQUE INDEX "notification_outbox_id_companyId_key"');
        expect(migration).toContain('FOREIGN KEY ("outboxId", "companyId")');
        expect(schema).toContain('@relation(fields: [outboxId, companyId], references: [id, companyId]');
    });

    it('does not add raw event, recipient, message, header, token or provider diagnostic columns', () => {
        const tableBody = migration.split('CREATE TABLE "email_delivery_events" (')[1].split(');')[0];
        for (const forbidden of [
            'providerEventId', 'email', 'recipient', 'message', 'header', 'token', 'signature',
            'providerResponse', 'diagnostic',
        ]) {
            expect(tableBody).not.toMatch(new RegExp(`^\\s*"${forbidden}"\\s`, 'im'));
        }
    });

    it('registers the ledger as tenant scoped', () => {
        expect(tenantPrisma).toContain("'emailDeliveryEvent'");
    });
});
