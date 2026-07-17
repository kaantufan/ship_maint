import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminAuthLevel, AdminRole } from '@prisma/client';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const { mockPrisma } = vi.hoisted(() => ({
    mockPrisma: {
        adminAuditLog: {
            create: vi.fn(),
        },
    },
}));

vi.mock('../config/database', () => ({
    prisma: mockPrisma,
}));

import { correlateAdminAuditSessionId, writeAdminAudit } from './adminAuditService';

const IDS = {
    actor: '00000000-0000-4000-8000-000000000001',
    company: '00000000-0000-4000-8000-000000000002',
    user: '00000000-0000-4000-8000-000000000003',
    request: '00000000-0000-4000-8000-000000000004',
    session: '00000000-0000-4000-8000-000000000005',
    threshold: '00000000-0000-4000-8000-000000000006',
    facility: '00000000-0000-4000-8000-000000000007',
    alert: '00000000-0000-4000-8000-000000000008',
} as const;

describe('writeAdminAudit', () => {
    beforeEach(() => {
        mockPrisma.adminAuditLog.create.mockReset();
        mockPrisma.adminAuditLog.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
            id: 'audit-1',
            createdAt: new Date('2026-07-15T12:00:00.000Z'),
            ...data,
        }));
    });

    it('stores only purpose-validated identifiers, enums and action metadata', async () => {
        const result = await writeAdminAudit({
            actor: {
                id: IDS.actor,
                email: 'admin@neryth.com',
                role: AdminRole.SUPER_ADMIN,
                authLevel: AdminAuthLevel.PASSWORD_WEBAUTHN,
                ipAddress: '203.0.113.10',
                userAgent: 'Mozilla/5.0',
            },
            sessionId: IDS.session,
            requestId: IDS.request,
            action: 'ADMIN_USAGE_THRESHOLD_CREATE',
            request: {
                method: 'POST',
                path: '/api/admin/tenants/company-1/suspend',
                params: { companyId: 'company-1' },
                query: { force: true },
                body: {
                    reason: 'manual enforcement',
                    apiToken: 'token-123',
                    nested: {
                        promptTemplate: 'do not persist this prompt',
                    },
                },
            },
            target: {
                companyId: IDS.company,
                userId: IDS.user,
                description: 'Description with client_secret=must-not-survive',
                metadata: {
                    thresholdId: IDS.threshold,
                    facilityId: IDS.facility,
                    scope: 'FACILITY',
                    passwordResetRequested: false,
                },
            },
            before: {
                status: 'active',
                security: {
                    secretKey: 'keep-me-out',
                },
            },
            after: {
                status: 'suspended',
                stackTrace: 'raw stack should not survive',
            },
            result: {
                status: 'committed',
                refreshToken: 'refresh-me-not',
            },
        });

        expect(result.id).toBe('audit-1');
        expect(mockPrisma.adminAuditLog.create).toHaveBeenCalledOnce();

        const { data } = mockPrisma.adminAuditLog.create.mock.calls[0][0] as { data: Record<string, unknown> };
        expect(data).toMatchObject({
            adminUserId: IDS.actor,
            action: 'ADMIN_USAGE_THRESHOLD_CREATE',
            targetCompanyId: IDS.company,
            targetUserId: IDS.user,
            description: 'ADMIN_USAGE_THRESHOLD_CREATE',
            requestId: IDS.request,
            sessionId: correlateAdminAuditSessionId(IDS.session),
            authLevel: 'PASSWORD_WEBAUTHN',
            ipAddress: '203.0.113.10',
            result: { status: 'committed' },
        });
        expect(data).not.toHaveProperty('userAgent');
        expect(data.sessionId).not.toBe(IDS.session);

        expect(data.metadata).toMatchObject({
            request: {
                id: IDS.request,
                method: 'POST',
            },
            auth: {
                actorRole: 'SUPER_ADMIN',
                authLevel: 'PASSWORD_WEBAUTHN',
            },
            target: {
                thresholdId: IDS.threshold,
                facilityId: IDS.facility,
                scope: 'FACILITY',
            },
        });
        expect((data.metadata as any).auth).not.toHaveProperty('actorEmail');
        expect((data.metadata as any).auth).not.toHaveProperty('actorId');
        expect((data.metadata as any).request).not.toHaveProperty('query');
        expect((data.metadata as any).request).not.toHaveProperty('body');
        expect((data.metadata as any).request).not.toHaveProperty('path');
        expect((data.metadata as any).request).not.toHaveProperty('params');
        expect((data.metadata as any).request).not.toHaveProperty('userAgent');

        expect(data.beforeAfter).toBeUndefined();

        const persisted = JSON.stringify(data);
        for (const forbidden of [
            'Mozilla/5.0',
            '/api/admin/tenants/company-1/suspend',
            'admin@neryth.com',
            'must-not-survive',
            'refresh-me-not',
            'active',
            'suspended',
        ]) {
            expect(persisted).not.toContain(forbidden);
        }
    });

    it('fails closed on malformed optional evidence instead of silently dropping it', async () => {
        const opaque = 'opaque-value-with-no-secret-looking-prefix-1234567890';
        await expect(writeAdminAudit({
            actor: { id: IDS.actor, userAgent: `agent ${opaque}` },
            sessionId: opaque,
            requestId: 'not-a-uuid-client_secret=opaque',
            action: 'TENANT_SUSPEND',
            request: {
                method: 'TRACE client_secret=opaque',
                ipAddress: 'not-an-ip passcode=481516',
                path: `/reset/${opaque}`,
                params: { id: opaque },
                userAgent: `agent ${opaque}`,
            },
            target: {
                description: `changed ${opaque}`,
                metadata: {
                    pwd: 'hunter2',
                    pin: 481516,
                    passcode: 2342,
                    buffer: Buffer.from('buffer-secret'),
                    typed: new Uint8Array(Buffer.from('typed-secret')),
                    date: new Date('2026-07-17T00:00:00.000Z'),
                    map: new Map([['client_secret', 'map-secret']]),
                },
            },
            before: { pin: 481516, apiKey: `colon:${opaque}` },
            after: { passcode: 2342 },
            result: { authorization: `Basic ${opaque}`, pin: 481516 },
        })).rejects.toThrow('requestId must be a UUID');
        expect(mockPrisma.adminAuditLog.create).not.toHaveBeenCalled();
    });

    it.each([
        ['role', { role: 'ROOT' }],
        ['authLevel', { authLevel: 'PASSWORD_MAGIC' }],
    ])('fails closed on an invalid actor %s', async (_field, actorEvidence) => {
        await expect(writeAdminAudit({
            actor: { id: IDS.actor, ...actorEvidence } as any,
            action: 'TENANT_UPDATE',
        })).rejects.toThrow('is invalid');
        expect(mockPrisma.adminAuditLog.create).not.toHaveBeenCalled();
    });

    it('retains bounded notification counts and reviewed target identifiers', async () => {
        await writeAdminAudit({
            actor: { id: IDS.actor },
            action: 'ADMIN_USAGE_ALERT_NOTIFY',
            target: {
                metadata: {
                    alertId: IDS.alert,
                    thresholdId: IDS.threshold,
                    targetMode: 'company',
                    passcode: 481516,
                },
            },
            result: {
                notificationCount: 42,
                pin: 481516,
            },
        });

        const { data } = mockPrisma.adminAuditLog.create.mock.calls[0][0] as { data: Record<string, unknown> };
        expect(data).toMatchObject({
            description: 'ADMIN_USAGE_ALERT_NOTIFY',
            result: { notificationCount: 42 },
            metadata: {
                target: {
                    alertId: IDS.alert,
                    thresholdId: IDS.threshold,
                    targetMode: 'company',
                },
            },
        });
        expect(JSON.stringify(data)).not.toContain('481516');
    });

    it.each([
        ['TENANT_CREATE', { plan: 'pro', tenantAdminCreated: true, adminEmail: 'secret@example.com' }, { plan: 'pro', tenantAdminCreated: true }],
        ['TENANT_UPDATE', { changedFields: ['name', 'status', 'billingEmail', 'passwordHash'] }, { changedFields: ['billingEmail', 'name'] }],
        ['TENANT_SUSPEND', { affectedUserCount: 42, reasonProvided: true, reason: 'secret reason' }, { affectedUserCount: 42, reasonProvided: true }],
        ['TENANT_ACTIVATE', { affectedUserCount: 42, reason: 'secret reason' }, { affectedUserCount: 42 }],
    ] as const)('persists only the reviewed tenant lifecycle metadata for %s', async (action, metadata, expected) => {
        await writeAdminAudit({
            actor: { id: IDS.actor },
            action,
            target: { companyId: IDS.company, metadata },
            result: { status: 'committed' },
        });
        const { data } = mockPrisma.adminAuditLog.create.mock.calls[0][0] as { data: Record<string, any> };
        expect(data.metadata.target).toEqual(expected);
        expect(JSON.stringify(data)).not.toContain('secret');
        expect(JSON.stringify(data)).not.toContain('passwordHash');
    });

    it.each([
        ['ADMIN_USER_CREATE', { role: 'PLATFORM_SUPPORT', status: 'active', email: 'secret@example.com' }, { role: 'PLATFORM_SUPPORT', status: 'active' }],
        ['ADMIN_USER_UPDATE', { changedFields: ['role', 'name', 'email', 'isActive', 'passwordHash', 'role'] }, { changedFields: ['isActive', 'name', 'role'] }],
        ['ADMIN_USER_PASSWORD_RESET', { status: 'password-replaced', passwordHash: 'secret-hash' }, { status: 'password-replaced' }],
        ['ADMIN_USER_DELETE', { status: 'inactive', email: 'secret@example.com' }, { status: 'inactive' }],
    ] as const)('persists only bounded platform administrator metadata for %s', async (action, metadata, expected) => {
        await writeAdminAudit({
            actor: { id: IDS.actor },
            action,
            target: { userId: IDS.user, metadata },
            result: { status: 'committed' },
        });
        const { data } = mockPrisma.adminAuditLog.create.mock.calls[0][0] as { data: Record<string, any> };
        expect(data.targetUserId).toBe(IDS.user);
        expect(data.metadata.target).toEqual(expected);
        expect(JSON.stringify(data)).not.toContain('secret@example.com');
        expect(JSON.stringify(data)).not.toContain('secret-hash');
        expect(JSON.stringify(data)).not.toContain('passwordHash');
    });

    it.each([
        ['requested', undefined],
        ['verified', undefined],
        ['failed', 'DNS_TIMEOUT'],
        ['failed', 'CHALLENGE_MISMATCH'],
    ] as const)('stores only reviewed domain verification evidence: %s %s', async (status, failureReason) => {
        await writeAdminAudit({
            actor: { id: IDS.actor },
            action: 'DOMAIN_VERIFY',
            target: {
                companyId: IDS.company,
                metadata: {
                    domainId: IDS.threshold,
                    domain: 'secret-customer.example',
                    challenge: 'secret-challenge',
                    resolverAnswer: 'secret-answer',
                },
            },
            result: {
                status,
                failureReason,
                rawError: 'resolver secret',
            },
        });
        const { data } = mockPrisma.adminAuditLog.create.mock.calls[0][0] as { data: Record<string, any> };
        expect(data.metadata.target).toEqual({ domainId: IDS.threshold });
        expect(data.result).toEqual(failureReason ? { status, failureReason } : { status });
        expect(JSON.stringify(data)).not.toContain('secret');
    });

    it('fails closed on an unreviewed domain verification result', async () => {
        await expect(writeAdminAudit({
            actor: { id: IDS.actor },
            action: 'DOMAIN_VERIFY',
            target: { metadata: { domainId: IDS.threshold } },
            result: { status: 'failed', failureReason: 'RAW_RESOLVER_ERROR' },
        })).rejects.toThrow('DOMAIN_VERIFY result is invalid');
        expect(mockPrisma.adminAuditLog.create).not.toHaveBeenCalled();
    });

    it.each(['reset token=opaque-secret-value', 'UNREVIEWED_ACTION'])('rejects unreviewed action %s', async (action) => {
        await expect(writeAdminAudit({
            actor: { id: IDS.actor },
            action: action as any,
        })).rejects.toThrow('reviewed registry');

        expect(mockPrisma.adminAuditLog.create).not.toHaveBeenCalled();
    });

    it('rejects a non-UUID actor identity before persistence', async () => {
        await expect(writeAdminAudit({
            actor: { id: 'admin-client_secret=opaque' },
            action: 'TENANT_UPDATE',
        })).rejects.toThrow('actor.id must be a UUID');
        expect(mockPrisma.adminAuditLog.create).not.toHaveBeenCalled();
    });

    it('uses the supplied transaction client without escaping to global prisma', async () => {
        const create = vi.fn().mockResolvedValue({ id: 'audit-tx' });

        await writeAdminAudit({
            actor: { id: IDS.actor },
            action: 'TENANT_UPDATE',
        }, { adminAuditLog: { create } } as any);

        expect(create).toHaveBeenCalledOnce();
        expect(mockPrisma.adminAuditLog.create).not.toHaveBeenCalled();
    });

    it('keeps all production AdminAuditLog writes behind the reviewed repository', () => {
        const root = path.resolve(process.cwd(), 'src');
        const files: string[] = [];
        const visit = (directory: string) => {
            for (const entry of readdirSync(directory, { withFileTypes: true })) {
                const absolute = path.join(directory, entry.name);
                if (entry.isDirectory()) visit(absolute);
                else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) files.push(absolute);
            }
        };
        visit(root);
        const directModelWritePatterns = [
            /\badminAuditLog\s*\.\s*(?:create|createMany|upsert|update|updateMany|delete|deleteMany)\s*\(/,
            /\badminAuditLog\s*\[\s*['"](?:create|createMany|upsert|update|updateMany|delete|deleteMany)['"]\s*\]\s*\(/,
            /\[\s*['"]adminAuditLog['"]\s*\]\s*(?:\.\s*(?:create|createMany|upsert|update|updateMany|delete|deleteMany)|\[\s*['"](?:create|createMany|upsert|update|updateMany|delete|deleteMany)['"]\s*\])\s*\(/,
        ];
        const isDirectAdminAuditWrite = (source: string) => {
            const rawAdminAuditWrite = /\.\$(?:executeRaw|queryRaw)(?:Unsafe)?\b[\s\S]{0,1000}?(?:AdminAuditLog|admin_audit)/i.test(source);
            return rawAdminAuditWrite || directModelWritePatterns.some((pattern) => pattern.test(source));
        };
        for (const bypass of [
            'db.adminAuditLog.createMany({ data: [] })',
            "db.adminAuditLog['upsert']({})",
            "db['adminAuditLog']['create']({ data: {} })",
            'db.adminAuditLog.update({ where: { id: "audit-1" }, data: {} })',
            'db.adminAuditLog.updateMany({ data: {} })',
            "db.adminAuditLog['delete']({ where: { id: 'audit-1' } })",
            "db['adminAuditLog'].deleteMany({})",
            'db.$executeRaw(`INSERT INTO "AdminAuditLog" DEFAULT VALUES`)',
        ]) {
            expect(isDirectAdminAuditWrite(bypass)).toBe(true);
        }
        for (const allowedRead of [
            'db.adminAuditLog.findUnique({ where: { id: "audit-1" } })',
            'db.adminAuditLog.findMany({ take: 10 })',
            'db.adminAuditLog.count({})',
        ]) {
            expect(isDirectAdminAuditWrite(allowedRead)).toBe(false);
        }
        const bypasses = files.filter((file) => {
            if (file.endsWith(path.join('services', 'adminAuditService.ts'))) return false;
            const source = readFileSync(file, 'utf8');
            return isDirectAdminAuditWrite(source);
        });
        expect(bypasses).toEqual([]);
    });
});
