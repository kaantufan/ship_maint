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

    it('stores request, session, auth, result, and beforeAfter context with redaction applied', async () => {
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
            description: 'Suspended tenant company-1',
            requestId: 'req-1',
            sessionId: 'session-1',
            userAgent: 'Mozilla/5.0',
            authLevel: 'PASSWORD_WEBAUTHN',
            ipAddress: '203.0.113.10',
        });

        expect(data.metadata).toMatchObject({
            request: {
                id: 'req-1',
                method: 'POST',
                path: '/api/admin/tenants/company-1/suspend',
                ipAddress: '203.0.113.10',
                userAgent: 'Mozilla/5.0',
                params: { companyId: 'company-1' },
                query: { force: true },
                body: {
                    reason: 'manual enforcement',
                    apiToken: '[REDACTED]',
                    nested: {
                        promptTemplate: '[REDACTED]',
                    },
                },
            },
            session: {
                id: 'session-1',
            },
            auth: {
                actorId: 'admin-1',
                actorEmail: 'admin@neryth.com',
                actorRole: 'SUPER_ADMIN',
                authLevel: 'PASSWORD_WEBAUTHN',
            },
            target: {
                companyId: 'company-1',
                userId: 'user-1',
                metadata: {
                    enforcementAction: true,
                    passwordResetRequested: '[REDACTED]',
                },
            },
        });

        expect(data.beforeAfter).toEqual({
            before: {
                status: 'active',
                security: {
                    secretKey: '[REDACTED]',
                },
            },
            after: {
                status: 'suspended',
                stackTrace: '[REDACTED]',
            },
        });

        expect(data.result).toEqual({
            outcome: 'success',
            refreshToken: '[REDACTED]',
            error: {
                name: 'Error',
                message: 'boom',
                stack: '[REDACTED]',
            },
        });
    });

    it('redacts tax id numbers in before/after, metadata and the request body', async () => {
        await writeAdminAudit({
            actor: { id: 'admin-1' },
            action: 'FLEET_PILOT_START',
            request: { method: 'POST', path: '/api/admin/tenants/company-1/fleet-pilot', body: { taxId: '1234567890' } },
            target: { companyId: 'company-1', metadata: { taxId: '1234567890', plan: 'evaluation' } },
            before: { plan: 'free', taxId: null },
            after: { plan: 'evaluation', taxId: '1234567890', tax_id: '1234567890' },
        });

        const data = mockPrisma.adminAuditLog.create.mock.calls[0][0].data;
        expect(JSON.stringify(data)).not.toContain('1234567890');
        expect(data.beforeAfter).toEqual({
            before: { plan: 'free', taxId: '[REDACTED]' },
            after: { plan: 'evaluation', taxId: '[REDACTED]', tax_id: '[REDACTED]' },
        });
        expect(data.metadata.target.metadata).toEqual({ taxId: '[REDACTED]', plan: 'evaluation' });
        expect(data.metadata.request.body).toEqual({ taxId: '[REDACTED]' });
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
                actorId: 'admin-2',
            },
        });
    });

    it('uses the supplied transaction audit delegate instead of the global client', async () => {
        const transactionCreate = vi.fn().mockResolvedValue({ id: 'audit-tx-1' });

        await writeAdminAudit({
            actor: { id: 'admin-1' },
            action: 'ATOMIC_ADMIN_MUTATION',
            result: { outcome: 'success' },
        }, { adminAuditLog: { create: transactionCreate } } as any);

        expect(transactionCreate).toHaveBeenCalledOnce();
        expect(mockPrisma.adminAuditLog.create).not.toHaveBeenCalled();
    });
});
