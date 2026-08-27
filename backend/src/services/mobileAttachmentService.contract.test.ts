import { UserRole } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';

import { type MobileAuthContext } from './mobileAuthService';
import { createMobileAttachmentService } from './mobileAttachmentService';

const ids = {
    company: '00000000-0000-4000-8000-000000000001',
    user: '00000000-0000-4000-8000-000000000002',
    device: '00000000-0000-4000-8000-000000000003',
    session: '00000000-0000-4000-8000-000000000004',
    facility: '00000000-0000-4000-8000-000000000005',
    workOrder: '00000000-0000-4000-8000-000000000006',
    evidence: '00000000-0000-4000-8000-000000000007',
};

function auth(): MobileAuthContext {
    return {
        claims: {} as never,
        accessToken: 'access-token',
        authzFingerprint: 'a'.repeat(64),
        contractVersion: 2,
        accountAccess: {
            state: 'ACTIVE', mode: 'FULL',
            dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
            support: { email: null, url: null }, checkoutEnabled: false,
        },
        accountAccessRevision: 'b'.repeat(64),
        device: {
            id: ids.device,
            sessionId: ids.session,
            userId: ids.user,
            companyId: ids.company,
            platform: 'IOS',
        },
        user: {
            id: ids.user,
            companyId: ids.company,
            email: 'admin@neryth.example',
            name: 'Mobile Admin',
            role: UserRole.ADMIN,
            rank: null,
        },
    };
}

describe('mobile attachment service contract', () => {
    it('fails closed when no commissioned private multipart provider exists', async () => {
        const transaction = {
            mobileAttachmentUpload: { findFirst: async () => null },
            facility: {
                findFirst: async () => ({ id: ids.facility, sector: 'MARITIME', slaEnabled: true }),
            },
            workOrder: { findFirst: async () => ({ id: ids.workOrder }) },
            facilityAssignment: { findFirst: async () => ({ id: 'unused-for-admin' }) },
        };
        const database = {
            $transaction: async <T>(work: (tx: typeof transaction) => Promise<T>): Promise<T> => work(transaction),
        };
        const service = createMobileAttachmentService({
            tenantDb: () => database as never,
            secret: 'attachment-secret-at-least-32-characters',
            mutationAuthorityCheck: vi.fn(async () => ({} as never)),
        });

        await expect(service.init(auth(), {
            protocolVersion: 2,
            schemaVersion: 1,
            clientEvidenceId: ids.evidence,
            idempotencyKey: 'evidence-upload-00000007',
            facilityId: ids.facility,
            entityType: 'WorkOrder',
            entityId: ids.workOrder,
            fileName: 'evidence.jpg',
            evidenceKind: 'PHOTO',
            mimeType: 'image/jpeg',
            byteSize: 128,
            sha256: 'b'.repeat(64),
        }, { ipAddress: '127.0.0.1' })).rejects.toMatchObject({
            statusCode: 503,
            code: 'MOBILE_ATTACHMENT_PROVIDER_UNAVAILABLE',
        });
    });
});
