import 'dotenv/config';
import crypto from 'node:crypto';
import { prisma } from '../config/database';
import { getTenantPrisma } from '../config/tenantPrisma';
import type { TenantPrismaClient } from '../config/tenantPrisma';
import {
    claimCommissioningNotificationOutboxRow,
    processNotificationOutboxRow,
    type CommissioningOutboxClaim,
    type CommissioningOutboxPhase,
} from '../services/notificationOutboxService';
import {
    isSendGridInvitationSenderDisabled,
    runSendGridDeliverabilityMonitor,
    setSendGridMonitorReady,
} from '../services/sendgridDeliverabilityMonitor';

const MAX_STDIN_BYTES = 4096;
const OPAQUE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const EMAIL = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

export type CommissioningDispatchInput = {
    schemaVersion: 1;
    expectedSha: string;
    phase: 'provision' | 'activate' | 'reset';
    companyId?: string;
    recipientEmail?: string;
};

export type CommissioningDispatchReceipt = {
    schemaVersion: 1;
    kind: 'server-switch-commissioning-outbox-dispatch';
    expectedSha: string;
    phase: CommissioningDispatchInput['phase'];
    status: 'sent' | 'not-required';
    eventType: 'TENANT_ACCESS_INVITATION' | 'SECURITY_PASSWORD_RESET' | null;
    recipientIdentitySha256: string | null;
    outboxIdentitySha256: string | null;
    intentIdentitySha256: string | null;
    completedAt: string;
};

type DispatchClaim = {
    id: string;
    recipientId: string | null;
    invitationId?: string | null;
    dispatchToken: unknown;
};

export type CommissioningDispatchDependencies = {
    getTenantDb(companyId: string): unknown;
    refreshProviderMonitor(now: Date): Promise<unknown>;
    setProviderMonitorReady(ready: boolean): Promise<void>;
    providerDisabled(): Promise<boolean>;
    claim(db: unknown, input: {
        phase: CommissioningOutboxPhase;
        companyId: string;
        recipientEmail: string;
    }): Promise<DispatchClaim>;
    process(db: unknown, row: DispatchClaim): Promise<'sent' | 'dead' | 'retry' | 'unknown'>;
    now(): Date;
};

const defaultDependencies: CommissioningDispatchDependencies = {
    getTenantDb: getTenantPrisma,
    refreshProviderMonitor: (now) => runSendGridDeliverabilityMonitor(now),
    setProviderMonitorReady: (ready) => setSendGridMonitorReady(ready),
    providerDisabled: () => isSendGridInvitationSenderDisabled(),
    claim: async (db, input) => {
        const row = await claimCommissioningNotificationOutboxRow(db as TenantPrismaClient, input);
        return {
            id: row.id,
            recipientId: row.recipientId,
            invitationId: row.invitationId,
            dispatchToken: row,
        };
    },
    process: (db, row) => processNotificationOutboxRow(
        db as TenantPrismaClient,
        row.dispatchToken as CommissioningOutboxClaim,
    ),
    now: () => new Date(),
};

function safeHash(context: string, value: string): string {
    return crypto.createHash('sha256').update(`${context}\n${value}`, 'utf8').digest('hex');
}

function receiptTimestamp(value: Date): string {
    if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
        throw new Error('COMMISSIONING_DISPATCH_TIME_INVALID');
    }
    // jq 1.6 fromdateiso8601 accepts whole-second RFC3339 only. Keep the
    // producer canonical instead of weakening the wrapper's freshness gate.
    return new Date(Math.floor(value.getTime() / 1_000) * 1_000)
        .toISOString()
        .replace('.000Z', 'Z');
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
    const actual = Object.keys(value).sort();
    return actual.length === expected.length
        && actual.every((key, index) => key === [...expected].sort()[index]);
}

export function parseCommissioningDispatchInput(raw: string): CommissioningDispatchInput {
    if (Buffer.byteLength(raw, 'utf8') === 0 || Buffer.byteLength(raw, 'utf8') > MAX_STDIN_BYTES) {
        throw new Error('COMMISSIONING_DISPATCH_INPUT_SIZE_INVALID');
    }
    // Every accepted field is deliberately ASCII-only. Refusing JSON escapes
    // prevents a duplicate key from being hidden as (for example)
    // "\\u0073chemaVersion" and then silently collapsed by JSON.parse.
    if (raw.includes('\0') || raw.includes('\\')) {
        throw new Error('COMMISSIONING_DISPATCH_INPUT_INVALID');
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        throw new Error('COMMISSIONING_DISPATCH_INPUT_INVALID');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('COMMISSIONING_DISPATCH_INPUT_INVALID');
    }
    const record = parsed as Record<string, unknown>;
    if (record.schemaVersion !== 1
        || typeof record.expectedSha !== 'string'
        || !/^[a-f0-9]{40}$/.test(record.expectedSha)
        || !['provision', 'activate', 'reset'].includes(String(record.phase))) {
        throw new Error('COMMISSIONING_DISPATCH_INPUT_INVALID');
    }
    const phase = record.phase as CommissioningDispatchInput['phase'];
    const expectedKeys = phase === 'reset'
        ? ['expectedSha', 'phase', 'schemaVersion']
        : ['companyId', 'expectedSha', 'phase', 'recipientEmail', 'schemaVersion'];
    if (!exactKeys(record, expectedKeys)) throw new Error('COMMISSIONING_DISPATCH_INPUT_INVALID');
    for (const key of expectedKeys) {
        const occurrences = raw.match(new RegExp(`"${key}"\\s*:`, 'g'))?.length ?? 0;
        if (occurrences !== 1) throw new Error('COMMISSIONING_DISPATCH_INPUT_INVALID');
    }
    if (phase === 'reset') {
        return { schemaVersion: 1, expectedSha: record.expectedSha, phase };
    }
    if (
        typeof record.companyId !== 'string'
        || !OPAQUE_ID.test(record.companyId)
        || typeof record.recipientEmail !== 'string'
        || record.recipientEmail.length > 254
        || record.recipientEmail !== record.recipientEmail.trim().toLowerCase()
        || !EMAIL.test(record.recipientEmail)
    ) {
        throw new Error('COMMISSIONING_DISPATCH_INPUT_INVALID');
    }
    return {
        schemaVersion: 1,
        expectedSha: record.expectedSha,
        phase,
        companyId: record.companyId,
        recipientEmail: record.recipientEmail,
    };
}

function assertBlockedCommissioningRuntime(env: NodeJS.ProcessEnv): void {
    if (
        env.NODE_ENV !== 'production'
        || env.CUTOVER_WRITE_MODE !== 'blocked'
        || env.CUTOVER_CONTROL_PLANE_COMMISSIONING !== 'true'
    ) {
        throw new Error('COMMISSIONING_DISPATCH_RUNTIME_FORBIDDEN');
    }
}

export async function dispatchCommissioningOutbox(
    input: CommissioningDispatchInput,
    dependencies: CommissioningDispatchDependencies = defaultDependencies,
    env: NodeJS.ProcessEnv = process.env,
): Promise<CommissioningDispatchReceipt> {
    assertBlockedCommissioningRuntime(env);
    if (input.phase === 'reset') {
        return {
            schemaVersion: 1,
            kind: 'server-switch-commissioning-outbox-dispatch',
            expectedSha: input.expectedSha,
            phase: input.phase,
            status: 'not-required',
            eventType: null,
            recipientIdentitySha256: null,
            outboxIdentitySha256: null,
            intentIdentitySha256: null,
            completedAt: receiptTimestamp(dependencies.now()),
        };
    }

    const companyId = input.companyId!;
    const recipientEmail = input.recipientEmail!;
    const db = dependencies.getTenantDb(companyId);
    let monitorReset = false;
    try {
        monitorReset = true;
        const monitorAt = dependencies.now();
        await dependencies.refreshProviderMonitor(monitorAt);
        await dependencies.setProviderMonitorReady(true);
        if (await dependencies.providerDisabled()) {
            throw new Error('COMMISSIONING_DISPATCH_PROVIDER_DISABLED');
        }
        const row = await dependencies.claim(db, {
            phase: input.phase,
            companyId,
            recipientEmail,
        });
        const outcome = await dependencies.process(db, row);
        if (outcome !== 'sent') throw new Error('COMMISSIONING_DISPATCH_NOT_SENT');
        if (!row.recipientId || !row.invitationId || typeof row.id !== 'string') {
            throw new Error('COMMISSIONING_DISPATCH_RECEIPT_IDENTITY_INVALID');
        }
        const completedAt = dependencies.now();
        return {
            schemaVersion: 1,
            kind: 'server-switch-commissioning-outbox-dispatch',
            expectedSha: input.expectedSha,
            phase: input.phase,
            status: 'sent',
            eventType: input.phase === 'provision'
                ? 'TENANT_ACCESS_INVITATION'
                : 'SECURITY_PASSWORD_RESET',
            recipientIdentitySha256: safeHash('commissioning-recipient-v1', `${companyId}:${row.recipientId}`),
            outboxIdentitySha256: safeHash('commissioning-outbox-v1', `${companyId}:${row.id}`),
            intentIdentitySha256: safeHash('commissioning-intent-v1', `${companyId}:${row.invitationId}`),
            completedAt: receiptTimestamp(completedAt),
        };
    } finally {
        if (monitorReset) await dependencies.setProviderMonitorReady(false);
    }
}

export async function readBoundedStdin(input: NodeJS.ReadableStream = process.stdin): Promise<string> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of input) {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
        size += bytes.length;
        if (size > MAX_STDIN_BYTES) throw new Error('COMMISSIONING_DISPATCH_INPUT_SIZE_INVALID');
        chunks.push(bytes);
    }
    return Buffer.concat(chunks).toString('utf8');
}

export async function main(): Promise<number> {
    try {
        const input = parseCommissioningDispatchInput(await readBoundedStdin());
        const receipt = await dispatchCommissioningOutbox(input);
        process.stdout.write(`${JSON.stringify(receipt)}\n`);
        return 0;
    } catch {
        process.stderr.write(`${JSON.stringify({
            error: {
                code: 'COMMISSIONING_OUTBOX_DISPATCH_FAILED',
                message: 'Commissioning outbox dispatch failed',
            },
        })}\n`);
        return 1;
    } finally {
        await prisma.$disconnect();
    }
}

if (require.main === module) {
    void main().then((exitCode) => {
        process.exitCode = exitCode;
    });
}
