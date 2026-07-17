import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminAuthLevel, AdminRole } from '@prisma/client';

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

import { writeAdminAudit } from './adminAuditService';

describe('writeAdminAudit', () => {
    beforeEach(() => {
        mockPrisma.adminAuditLog.create.mockReset();
        mockPrisma.adminAuditLog.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
            id: 'audit-1',
            createdAt: new Date('2026-07-15T12:00:00.000Z'),
            ...data,
        }));
    });

    it('stores allowlisted context while excluding payloads and redacting free-form secrets', async () => {
        const result = await writeAdminAudit({
            actor: {
                id: 'admin-1',
                email: 'admin@neryth.com',
                role: AdminRole.SUPER_ADMIN,
                authLevel: AdminAuthLevel.PASSWORD_WEBAUTHN,
                ipAddress: '203.0.113.10',
                userAgent: 'Mozilla/5.0',
            },
            sessionId: 'session-1',
            requestId: 'req-1',
            action: 'TENANT_SUSPEND',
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
                companyId: 'company-1',
                userId: 'user-1',
                description: 'Suspended tenant company-1',
                metadata: {
                    enforcementAction: true,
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
                outcome: 'success',
                refreshToken: 'refresh-me-not',
                diagnostic: 'Authorization=Bearer abcdefghijklmnopqrstuvwxyz',
                error: new Error('boom'),
            },
        });

        expect(result.id).toBe('audit-1');
        expect(mockPrisma.adminAuditLog.create).toHaveBeenCalledOnce();

        const { data } = mockPrisma.adminAuditLog.create.mock.calls[0][0] as { data: Record<string, unknown> };
        expect(data).toMatchObject({
            adminUserId: 'admin-1',
            action: 'TENANT_SUSPEND',
            targetCompanyId: 'company-1',
            targetUserId: 'user-1',
            description: 'TENANT_SUSPEND',
            requestId: 'req-1',
            authLevel: 'PASSWORD_WEBAUTHN',
            ipAddress: '203.0.113.10',
        });
        expect(data.sessionId).toMatch(/^sha256:[a-f0-9]{64}$/);
        expect(data).not.toHaveProperty('userAgent');

        expect(data.metadata).toMatchObject({
            request: {
                id: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
                method: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
                ipAddress: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
            },
            session: {
                id: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
            },
            auth: {
                actorId: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
                actorEmail: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
                actorRole: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
                authLevel: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
            },
            target: {
                companyId: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
                userId: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
                metadata: {
                    enforcementAction: true,
                    passwordResetRequested: '[REDACTED]',
                },
            },
        });
        expect((data.metadata as any).request).not.toHaveProperty('query');
        expect((data.metadata as any).request).not.toHaveProperty('body');
        expect((data.metadata as any).request).not.toHaveProperty('path');
        expect((data.metadata as any).request).not.toHaveProperty('params');
        expect((data.metadata as any).request).not.toHaveProperty('userAgent');

        expect(data.beforeAfter).toEqual({
            before: {
                status: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
                security: {
                    secretKey: '[REDACTED]',
                },
            },
            after: {
                status: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
                stackTrace: '[REDACTED]',
            },
        });

        expect(data.result).toMatchObject({
            outcome: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
            refreshToken: '[REDACTED]',
            diagnostic: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
            error: {
                name: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
                message: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
                stack: '[REDACTED]',
            },
        });

        const persisted = JSON.stringify(data);
        for (const forbidden of [
            'session-1',
            'Mozilla/5.0',
            '/api/admin/tenants/company-1/suspend',
            'Authorization=Bearer',
            'abcdefghijklmnopqrstuvwxyz',
            'boom',
            'active',
            'suspended',
        ]) {
            expect(persisted).not.toContain(forbidden);
        }
    });

    it('never stores opaque or aliased secrets from caller-controlled audit fields', async () => {
        const opaque = 'opaque-value-with-no-secret-looking-prefix-1234567890';
        await writeAdminAudit({
            actor: { id: 'admin-4', userAgent: `agent ${opaque}` },
            sessionId: opaque,
            action: 'SECURITY_MUTATION',
            request: {
                path: `/reset/${opaque}`,
                params: { id: opaque },
                userAgent: `agent ${opaque}`,
            },
            target: {
                description: `changed ${opaque}`,
                metadata: {
                    pwd: 'hunter2',
                    jwt: opaque,
                    mfa: opaque,
                    sessionId: opaque,
                    harmlessName: opaque,
                },
            },
            before: { apiKey: `colon:${opaque}`, harmlessName: opaque },
            result: { authorization: `Basic ${opaque}`, harmlessName: opaque },
        });

        const { data } = mockPrisma.adminAuditLog.create.mock.calls[0][0] as { data: Record<string, unknown> };
        const persisted = JSON.stringify(data);
        expect(persisted).not.toContain(opaque);
        expect(persisted).not.toContain('hunter2');
        expect(persisted).not.toContain('Basic');
        expect(persisted).not.toContain('colon:');
        expect(data.description).toBe('SECURITY_MUTATION');
        expect(data).not.toHaveProperty('userAgent');
        expect((data.metadata as any).request).toBeUndefined();
        expect((data.metadata as any).target.metadata).toMatchObject({
            pwd: '[REDACTED]',
            jwt: '[REDACTED]',
            mfa: '[REDACTED]',
            sessionId: '[REDACTED]',
            harmlessName: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
        });
    });

    it('falls back to the action name when the target description is missing', async () => {
        await writeAdminAudit({
            actor: {
                id: 'admin-2',
            },
            action: 'ADMIN_USER_DEACTIVATE',
            result: {
                ok: true,
            },
        });

        const { data } = mockPrisma.adminAuditLog.create.mock.calls[0][0] as { data: Record<string, unknown> };
        expect(data.description).toBe('ADMIN_USER_DEACTIVATE');
        expect(data.metadata).toMatchObject({
            auth: {
                actorId: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
            },
        });
    });

    it('rejects caller-controlled free-form action text before persistence', async () => {
        await expect(writeAdminAudit({
            actor: { id: 'admin-5' },
            action: 'reset token=opaque-secret-value',
        })).rejects.toThrow('stable uppercase code');

        expect(mockPrisma.adminAuditLog.create).not.toHaveBeenCalled();
    });

    it('uses the supplied transaction client without escaping to global prisma', async () => {
        const create = vi.fn().mockResolvedValue({ id: 'audit-tx' });

        await writeAdminAudit({
            actor: { id: 'admin-3' },
            action: 'ATOMIC_ADMIN_MUTATION',
        }, { adminAuditLog: { create } } as any);

        expect(create).toHaveBeenCalledOnce();
        expect(mockPrisma.adminAuditLog.create).not.toHaveBeenCalled();
    });
});
