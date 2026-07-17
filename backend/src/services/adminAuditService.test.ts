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
            sessionId: IDS.session,
            authLevel: 'PASSWORD_WEBAUTHN',
            ipAddress: '203.0.113.10',
            result: { status: 'committed' },
        });
        expect(data).not.toHaveProperty('userAgent');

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

    it('omits numeric PINs, passcodes, binary data, typed arrays and special objects', async () => {
        const opaque = 'opaque-value-with-no-secret-looking-prefix-1234567890';
        await writeAdminAudit({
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
        });

        const { data } = mockPrisma.adminAuditLog.create.mock.calls[0][0] as { data: Record<string, unknown> };
        const persisted = JSON.stringify(data);
        for (const secret of [opaque, 'hunter2', '481516', '2342', 'buffer-secret', 'typed-secret', 'map-secret', 'Basic', 'colon:']) {
            expect(persisted).not.toContain(secret);
        }
        expect(data.description).toBe('TENANT_SUSPEND');
        expect(data).not.toHaveProperty('userAgent');
        expect(data.sessionId).toBeUndefined();
        expect(data.requestId).toBeUndefined();
        expect(data.ipAddress).toBeUndefined();
        expect(data.result).toBeUndefined();
        expect(data.beforeAfter).toBeUndefined();
        expect((data.metadata as any)?.target).toBeUndefined();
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
});
