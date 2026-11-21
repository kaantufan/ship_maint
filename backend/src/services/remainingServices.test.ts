import { describe, it, expect, vi, beforeEach } from 'vitest';
import crypto from 'crypto';
import fs from 'fs';

// ─────────────────────────────────────────────────────────────────────
// Hoisted mocks — vi.hoisted() runs before vi.mock factories
// ─────────────────────────────────────────────────────────────────────

const {
    mockSendMail,
    mockExistsSync,
    mockMkdirSync,
    mockWriteFileSync,
    mockUnlinkSync,
    mockStatSync,
    mockReadFileSync,
    mockOpenSync,
    mockFstatSync,
    mockReadSync,
    mockCloseSync,
    mockLstatSync,
    mockPrisma,
    mockTenantDb,
    mockEnqueueJob,
    mockBossWork,
    mockFetch,
} = vi.hoisted(() => {
    const mockSendMail = vi.fn().mockResolvedValue({
        state: 'accepted',
        acceptedRecipientCount: 1,
        rejectedRecipientCount: 0,
        attemptCount: 1,
    });
    const mockExistsSync = vi.fn().mockReturnValue(true);
    const mockMkdirSync = vi.fn();
    const mockWriteFileSync = vi.fn();
    const mockUnlinkSync = vi.fn();
    const mockStatSync = vi.fn().mockReturnValue({ size: 1024, isFile: () => true });
    const mockReadFileSync = vi.fn().mockReturnValue(Buffer.from('stored-file'));
    const mockOpenSync = vi.fn().mockReturnValue(42);
    const mockFstatSync = vi.fn().mockReturnValue({ size: 11, isFile: () => true });
    const mockReadSync = vi.fn((_fd, target: Buffer) => {
        Buffer.from('stored-file').copy(target);
        return target.length;
    });
    const mockCloseSync = vi.fn();
    const mockLstatSync = vi.fn().mockReturnValue({ isSymbolicLink: () => false });
    const mockPrisma: any = {
        webhookSubscription: {
            findUnique: vi.fn().mockResolvedValue(null),
            findMany: vi.fn().mockResolvedValue([]),
            update: vi.fn().mockResolvedValue({}),
        },
    };
    const mockTenantDb: any = {
        webhookSubscription: {
            findMany: vi.fn().mockResolvedValue([]),
            findFirst: vi.fn().mockResolvedValue(null),
            update: vi.fn().mockResolvedValue({}),
        },
    };
    const mockEnqueueJob = vi.fn().mockResolvedValue('job-1');
    const mockBossWork = vi.fn().mockResolvedValue('worker-1');
    const mockFetch = vi.fn();
    return {
        mockSendMail,
        mockExistsSync,
        mockMkdirSync,
        mockWriteFileSync,
        mockUnlinkSync,
        mockStatSync,
        mockReadFileSync,
        mockOpenSync,
        mockFstatSync,
        mockReadSync,
        mockCloseSync,
        mockLstatSync,
        mockPrisma,
        mockTenantDb,
        mockEnqueueJob,
        mockBossWork,
        mockFetch,
    };
});

// ─────────────────────────────────────────────────────────────────────
// Module-level mocks
// ─────────────────────────────────────────────────────────────────────

vi.mock('../config/logger', () => ({
    default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock('../config/email', () => ({
    sendMail: mockSendMail,
    emailFrom: 'Test <noreply@test.io>',
    isDevMode: true,
}));

vi.mock('fs', async (importOriginal) => {
    const actual = await importOriginal<typeof import('fs')>();
    return {
        ...actual,
        default: {
            ...actual,
            existsSync: mockExistsSync,
            mkdirSync: mockMkdirSync,
            writeFileSync: mockWriteFileSync,
            unlinkSync: mockUnlinkSync,
            statSync: mockStatSync,
            readFileSync: mockReadFileSync,
            openSync: mockOpenSync,
            fstatSync: mockFstatSync,
            readSync: mockReadSync,
            closeSync: mockCloseSync,
            lstatSync: mockLstatSync,
        },
        existsSync: mockExistsSync,
        mkdirSync: mockMkdirSync,
        writeFileSync: mockWriteFileSync,
        unlinkSync: mockUnlinkSync,
        statSync: mockStatSync,
        readFileSync: mockReadFileSync,
        openSync: mockOpenSync,
        fstatSync: mockFstatSync,
        readSync: mockReadSync,
        closeSync: mockCloseSync,
        lstatSync: mockLstatSync,
    };
});

vi.mock('../config', () => ({
    config: {
        uploadDir: '/tmp/test-uploads',
        jwtSecret: 'test-secret-key-for-hmac-signing',
        s3: {
            bucket: '',
            region: 'eu-central-1',
            endpoint: '',
            accessKeyId: '',
            secretAccessKey: '',
        },
        databaseUrl: 'postgresql://test:test@localhost/test',
    },
}));

vi.mock('../config/database', () => ({
    prisma: mockPrisma,
}));

vi.mock('../config/tenantPrisma', () => ({
    getTenantPrisma: vi.fn().mockReturnValue(mockTenantDb),
}));

vi.mock('./jobQueue', () => ({
    enqueueJob: mockEnqueueJob,
    boss: { work: mockBossWork },
    JOBS: {
        MAINTENANCE_NOTIFICATIONS: 'maintenance-notifications',
        WORK_ORDER_GENERATION: 'work-order-generation',
        CERTIFICATE_EXPIRY_CHECK: 'certificate-expiry-check',
        SURVEY_DUE_CHECK: 'survey-due-check',
    },
    initJobQueue: vi.fn().mockResolvedValue(undefined),
    stopJobQueue: vi.fn().mockResolvedValue(undefined),
}));

// Stub DNS-dependent SSRF revalidation (validatePublicUrlEx does a real dns.lookup;
// test hostnames are unresolvable, which aborts delivery before fetch). Keep all
// other urlValidator exports real.
vi.mock('../utils/urlValidator', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../utils/urlValidator')>();
    return {
        ...actual,
        validatePublicUrlEx: vi.fn(async () => ({ error: null, resolvedIps: ['203.0.113.10'] })),
    };
});

vi.mock('../utils/safeOutboundRequest', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../utils/safeOutboundRequest')>()),
    postToPublicUrl: mockFetch,
}));

// Mock global fetch
vi.stubGlobal('fetch', mockFetch);

// ─────────────────────────────────────────────────────────────────────
// Imports (after mocks)
// ─────────────────────────────────────────────────────────────────────

import {
    sendCertificateExpiredEmail,
    sendCertificateExpiringEmail,
    sendVerificationEmail,
    sendPasswordEmail,
    sendNewDeviceAlert,
    sendDeviceDeletionConfirmation,
    sendLowStockEmail,
    sendMaintenanceApprovedEmail,
    sendMaintenanceOverdueEmail,
    sendMaintenanceRejectedEmail,
    sendMaintenanceReminderEmail,
    sendPasswordResetEmail,
    sendRunningHoursDueEmail,
    sendRunningHoursOverdueEmail,
    sendSLABreachEmail,
    sendSLAWarningEmail,
    sendStockOutEmail,
    sendSurveyDueEmail,
    sendSurveyOverdueEmail,
    sendSystemAlertEmail,
    sendWelcomeEmail,
    sendWelcomeEmailWithDetails,
    sendWorkOrderAssignedEmail,
    sendWorkOrderCompletedEmail,
    sendWorkOrderOverdueEmail,
} from './emailService';

import {
    LocalStorageService,
} from './storageService';

import {
    dispatchWebhook,
    sendTestWebhook,
    WEBHOOK_EVENTS,
    registerWebhookWorker,
} from './webhookService';

import {
    enqueueJob,
    initJobQueue,
    stopJobQueue,
} from './jobQueue';

// =====================================================================
// EMAIL SERVICE TESTS
// =====================================================================

describe('emailService', () => {
    beforeEach(() => {
        mockSendMail.mockReset();
        mockSendMail.mockResolvedValue({
            state: 'accepted',
            acceptedRecipientCount: 1,
            rejectedRecipientCount: 0,
            attemptCount: 1,
        });
    });

    // ── sendVerificationEmail ───────────────────────────────────

    describe('sendVerificationEmail', () => {
        it('sends an email with the correct subject', async () => {
            const result = await sendVerificationEmail('user@test.com', 'abc123', 'John');

            expect(result).toMatchObject({ state: 'accepted', acceptedRecipientCount: 1 });
            expect(mockSendMail).toHaveBeenCalledTimes(1);
            expect(mockSendMail).toHaveBeenCalledWith(
                expect.objectContaining({
                    to: 'user@test.com',
                    subject: expect.stringContaining('Verify Your Email'),
                })
            );
        });

        it('includes the verification URL in the HTML body', async () => {
            await sendVerificationEmail('user@test.com', 'token-xyz', 'John');

            const callArgs = mockSendMail.mock.calls[0][0];
            expect(callArgs.html).toContain('token-xyz');
            expect(callArgs.html).toContain('verify-email');
        });

        it('includes the user name in the greeting', async () => {
            await sendVerificationEmail('user@test.com', 'tok', 'Alice');

            const callArgs = mockSendMail.mock.calls[0][0];
            expect(callArgs.html).toContain('Alice');
        });

        it('includes plaintext fallback', async () => {
            await sendVerificationEmail('user@test.com', 'tok', 'Bob');

            const callArgs = mockSendMail.mock.calls[0][0];
            expect(callArgs.text).toBeDefined();
            expect(callArgs.text).toContain('Bob');
            expect(callArgs.text).toContain('verify');
        });

        it('propagates a typed submission failure', async () => {
            mockSendMail.mockRejectedValue(Object.assign(new Error('EMAIL_SUBMISSION_REJECTED'), {
                name: 'EmailSubmissionError',
                code: 'EMAIL_SUBMISSION_REJECTED',
                retryable: false,
            }));

            await expect(sendVerificationEmail('user@test.com', 'tok', 'John')).rejects.toMatchObject({
                name: 'EmailSubmissionError',
                code: 'EMAIL_SUBMISSION_REJECTED',
            });
        });
    });

    // ── sendPasswordEmail ───────────────────────────────────────

    describe('sendPasswordEmail', () => {
        it('sends credentials with correct subject', async () => {
            const result = await sendPasswordEmail('user@test.com', 'jdoe', 'P@ss123', 'Jane');

            expect(result).toMatchObject({ state: 'accepted', acceptedRecipientCount: 1 });
            expect(mockSendMail).toHaveBeenCalledWith(
                expect.objectContaining({
                    to: 'user@test.com',
                    subject: expect.stringContaining('Login Credentials'),
                })
            );
        });

        it('includes username and password in the HTML', async () => {
            await sendPasswordEmail('user@test.com', 'jdoe', 'P@ss123', 'Jane');

            const html = mockSendMail.mock.calls[0][0].html;
            expect(html).toContain('jdoe');
            expect(html).toContain('P@ss123');
        });

        it('includes login URL in the HTML', async () => {
            await sendPasswordEmail('user@test.com', 'jdoe', 'P@ss123', 'Jane');

            const html = mockSendMail.mock.calls[0][0].html;
            expect(html).toContain('/login');
        });

        it('includes plaintext with credentials', async () => {
            await sendPasswordEmail('user@test.com', 'admin', 'secret', 'Bob');

            const text = mockSendMail.mock.calls[0][0].text;
            expect(text).toContain('admin');
            expect(text).toContain('secret');
        });
    });

    // ── sendNewDeviceAlert ──────────────────────────────────────

    describe('sendNewDeviceAlert', () => {
        it('sends alert with device info and correct subject', async () => {
            const result = await sendNewDeviceAlert(
                'user@test.com',
                { browser: 'Chrome', os: 'Windows 11', deviceType: 'Desktop' },
                '192.168.1.100',
                'Alice'
            );

            expect(result).toMatchObject({ state: 'accepted', acceptedRecipientCount: 1 });
            expect(mockSendMail).toHaveBeenCalledWith(
                expect.objectContaining({
                    to: 'user@test.com',
                    subject: expect.stringContaining('New Device Login'),
                })
            );
        });

        it('includes device description in HTML', async () => {
            await sendNewDeviceAlert(
                'user@test.com',
                { browser: 'Firefox', os: 'macOS', deviceType: 'Laptop' },
                '10.0.0.1',
                'Bob'
            );

            const html = mockSendMail.mock.calls[0][0].html;
            expect(html).toContain('Firefox');
            expect(html).toContain('macOS');
            expect(html).toContain('10.0.0.1');
        });

        it('handles missing device info gracefully', async () => {
            await sendNewDeviceAlert('user@test.com', {}, '127.0.0.1', 'Carol');

            const html = mockSendMail.mock.calls[0][0].html;
            expect(html).toContain('Unknown');
            expect(html).toContain('127.0.0.1');
        });

        it('includes IP address in plaintext', async () => {
            await sendNewDeviceAlert(
                'user@test.com',
                { browser: 'Safari', os: 'iOS' },
                '8.8.8.8',
                'Dave'
            );

            const text = mockSendMail.mock.calls[0][0].text;
            expect(text).toContain('8.8.8.8');
        });

        it('constructs device description from browser and os', async () => {
            await sendNewDeviceAlert(
                'user@test.com',
                { browser: 'Edge', os: 'Linux' },
                '1.2.3.4',
                'Eve'
            );

            const text = mockSendMail.mock.calls[0][0].text;
            expect(text).toContain('Edge on Linux');
        });
    });

    // ── sendDeviceDeletionConfirmation ───────────────────────────

    describe('sendDeviceDeletionConfirmation', () => {
        it('sends confirmation email with correct subject', async () => {
            const result = await sendDeviceDeletionConfirmation(
                'user@test.com',
                { browser: 'Chrome', os: 'Windows', deviceType: 'Desktop' },
                'confirm-tok-abc',
                'Eve'
            );

            expect(result).toMatchObject({ state: 'accepted', acceptedRecipientCount: 1 });
            expect(mockSendMail).toHaveBeenCalledWith(
                expect.objectContaining({
                    subject: expect.stringContaining('Confirm Device Removal'),
                })
            );
        });

        it('includes confirm URL with token in HTML', async () => {
            await sendDeviceDeletionConfirmation(
                'user@test.com',
                { browser: 'Edge', os: 'Linux' },
                'my-confirm-token',
                'Frank'
            );

            const html = mockSendMail.mock.calls[0][0].html;
            expect(html).toContain('my-confirm-token');
            expect(html).toContain('confirm-delete');
        });

        it('includes device info in the HTML body', async () => {
            await sendDeviceDeletionConfirmation(
                'user@test.com',
                { browser: 'Chrome', os: 'Android', deviceType: 'Mobile' },
                'tok',
                'Grace'
            );

            const html = mockSendMail.mock.calls[0][0].html;
            expect(html).toContain('Chrome');
            expect(html).toContain('Android');
            expect(html).toContain('Mobile');
        });
    });

    // ── sendPasswordResetEmail ──────────────────────────────────

    describe('sendPasswordResetEmail', () => {
        it('sends reset email with correct subject', async () => {
            const result = await sendPasswordResetEmail('user@test.com', 'reset-tok', 'Grace');

            expect(result).toMatchObject({ state: 'accepted', acceptedRecipientCount: 1 });
            expect(mockSendMail).toHaveBeenCalledWith(
                expect.objectContaining({
                    subject: expect.stringContaining('Password Reset'),
                })
            );
        });

        it('includes reset URL in HTML and plaintext', async () => {
            await sendPasswordResetEmail('user@test.com', 'reset-tok-xyz', 'Hank');

            const callArgs = mockSendMail.mock.calls[0][0];
            expect(callArgs.html).toContain('reset-tok-xyz');
            expect(callArgs.html).toContain('reset-password');
            expect(callArgs.text).toContain('reset-tok-xyz');
        });

        it('includes user name in the greeting', async () => {
            await sendPasswordResetEmail('user@test.com', 'tok', 'Ivy');

            const callArgs = mockSendMail.mock.calls[0][0];
            expect(callArgs.html).toContain('Ivy');
            expect(callArgs.text).toContain('Ivy');
        });
    });

    it('submits each operational notification as a structured recipient outcome', async () => {
        const cases: Array<{ name: string; expectedSubject: string; submit: () => Promise<unknown> }> = [
            { name: 'welcome', expectedSubject: 'Welcome', submit: () => sendWelcomeEmail('user@test.com', 'operator', 'temporary-password', 'Taylor') },
            { name: 'verified welcome', expectedSubject: 'Account is Active', submit: () => sendWelcomeEmailWithDetails('user@test.com', 'operator', 'temporary-password', 'Taylor', 'Acme', 'Admin', new Date('2026-07-19T00:00:00.000Z')) },
            { name: 'work order assignment', expectedSubject: 'Assigned', submit: () => sendWorkOrderAssignedEmail('user@test.com', 'Taylor', 'WO-1', 'Inspect pump', 'Pump A', '2026-07-20', 'Plant 1', '/work-orders/1') },
            { name: 'work order completion', expectedSubject: 'Completed', submit: () => sendWorkOrderCompletedEmail('user@test.com', 'WO-1', 'Inspect pump', 'Taylor', 'Plant 1') },
            { name: 'work order overdue', expectedSubject: 'OVERDUE', submit: () => sendWorkOrderOverdueEmail('user@test.com', 'WO-1', 'Inspect pump', 2, 'high', 'Plant 1', '/work-orders/1') },
            { name: 'SLA warning', expectedSubject: 'SLA Warning', submit: () => sendSLAWarningEmail('user@test.com', 'WO-1', 'Inspect pump', '2 hours', 'Plant 1', '/work-orders/1') },
            { name: 'SLA breach', expectedSubject: 'SLA BREACH', submit: () => sendSLABreachEmail('user@test.com', 'WO-1', 'Inspect pump', '1 hour', 2, 'Plant 1', '/work-orders/1') },
            { name: 'certificate expiring', expectedSubject: 'Certificate Expiring', submit: () => sendCertificateExpiringEmail('user@test.com', 'Safety certificate', '2026-08-01', 'CERT-1', 'Plant 1', '/certificates/1') },
            { name: 'certificate expired', expectedSubject: 'EXPIRED', submit: () => sendCertificateExpiredEmail('user@test.com', 'Safety certificate', '2026-07-01', 18, 'CERT-1', 'Plant 1', '/certificates/1') },
            { name: 'low stock', expectedSubject: 'Low Stock', submit: () => sendLowStockEmail('user@test.com', 'Bearing', 2, 10, 'BRG-1', 'Plant 1', '/parts/1') },
            { name: 'stock out', expectedSubject: 'OUT OF STOCK', submit: () => sendStockOutEmail('user@test.com', 'Bearing', 'BRG-1', 'Plant 1', '/parts/1') },
            { name: 'maintenance reminder', expectedSubject: 'Maintenance Due', submit: () => sendMaintenanceReminderEmail('user@test.com', 'Lubrication', 'Pump A', 'Plant 1', 'Weekly schedule', '/maintenance/1') },
            { name: 'maintenance overdue', expectedSubject: 'OVERDUE', submit: () => sendMaintenanceOverdueEmail('user@test.com', 'Lubrication', 'Pump A', 3, 'Plant 1', '/maintenance/1') },
            { name: 'maintenance approval', expectedSubject: 'Maintenance Approved', submit: () => sendMaintenanceApprovedEmail('user@test.com', 'Lubrication', 'Pump A', 'Manager', 'Plant 1', '/maintenance/1') },
            { name: 'maintenance rejection', expectedSubject: 'Maintenance Rejected', submit: () => sendMaintenanceRejectedEmail('user@test.com', 'Lubrication', 'Pump A', 'Manager', 'Missing evidence', 'Plant 1', '/maintenance/1') },
            { name: 'running hours due', expectedSubject: 'Running Hours Due', submit: () => sendRunningHoursDueEmail('user@test.com', 'Pump A', 900, 1000, 100, 'hours', 'Plant 1', '/maintenance/1') },
            { name: 'running hours overdue', expectedSubject: 'OVERDUE', submit: () => sendRunningHoursOverdueEmail('user@test.com', 'Pump A', 1100, 1000, 100, 'hours', 'Plant 1', '/maintenance/1') },
            { name: 'survey due', expectedSubject: 'Survey Due', submit: () => sendSurveyDueEmail('user@test.com', 'Hull survey', '2026-08-01', 13, 'Surveyor', 'Plant 1', '/surveys/1') },
            { name: 'survey overdue', expectedSubject: 'OVERDUE', submit: () => sendSurveyOverdueEmail('user@test.com', 'Hull survey', '2026-07-01', 18, 'Surveyor', 'Plant 1', '/surveys/1') },
            { name: 'system alert', expectedSubject: '[CRITICAL]', submit: () => sendSystemAlertEmail('user@test.com', 'Database', 'Read replica lagging', 'critical', 'Replication lag is 90 seconds', '/system-status') },
        ];

        for (const notification of cases) {
            mockSendMail.mockClear();
            const result = await notification.submit();

            expect(result, notification.name).toMatchObject({ state: 'accepted', acceptedRecipientCount: 1 });
            expect(mockSendMail, notification.name).toHaveBeenCalledTimes(1);
            expect(mockSendMail, notification.name).toHaveBeenCalledWith(expect.objectContaining({
                to: 'user@test.com',
                subject: expect.stringContaining(notification.expectedSubject),
                html: expect.any(String),
                text: expect.any(String),
            }));
        }
    });
});

// =====================================================================
// STORAGE SERVICE TESTS (LocalStorageService)
// =====================================================================

describe('storageService - LocalStorageService', () => {
    let service: LocalStorageService;

    beforeEach(() => {
        mockExistsSync.mockReturnValue(true);
        mockMkdirSync.mockReset();
        mockWriteFileSync.mockReset();
        mockUnlinkSync.mockReset();
        mockStatSync.mockReset().mockReturnValue({ size: 2048, isFile: () => true });
        mockReadFileSync.mockReset().mockReturnValue(Buffer.from('stored-file'));
        mockOpenSync.mockReset().mockReturnValue(42);
        mockFstatSync.mockReset().mockReturnValue({ size: 11, isFile: () => true });
        mockReadSync.mockReset().mockImplementation((_fd, target: Buffer) => {
            Buffer.from('stored-file').copy(target);
            return target.length;
        });
        mockCloseSync.mockReset();
        mockLstatSync.mockReset().mockReturnValue({ isSymbolicLink: () => false });

        service = new LocalStorageService();
    });

    describe('read', () => {
        it('returns a bounded stored object', async () => {
            await expect(service.read('tenant-1/manuals/file.pdf', 4096))
                .resolves.toEqual(Buffer.from('stored-file'));
            expect(mockOpenSync).toHaveBeenCalledWith(
                '/tmp/test-uploads/tenant-1/manuals/file.pdf',
                expect.any(Number),
            );
            const openFlags = mockOpenSync.mock.calls[0][1];
            expect(openFlags & fs.constants.O_RDONLY).toBe(fs.constants.O_RDONLY);
            if (fs.constants.O_NOFOLLOW !== undefined) {
                expect(openFlags & fs.constants.O_NOFOLLOW).toBe(fs.constants.O_NOFOLLOW);
            }
            expect(mockCloseSync).toHaveBeenCalledWith(42);
        });

        it('rejects path traversal before filesystem access', async () => {
            await expect(service.read('../../etc/passwd', 4096))
                .rejects.toThrow('STORAGE_KEY_INVALID');
            expect(mockReadFileSync).not.toHaveBeenCalled();
        });

        it('rejects objects larger than the requested bound', async () => {
            mockFstatSync.mockReturnValue({ size: 4097, isFile: () => true });

            await expect(service.read('tenant-1/manuals/file.pdf', 4096))
                .rejects.toThrow('Stored object exceeds the allowed size');
            expect(mockCloseSync).toHaveBeenCalledWith(42);
        });

        it('closes the no-follow descriptor when reading fails', async () => {
            mockReadSync.mockImplementationOnce(() => {
                throw new Error('read failed');
            });

            await expect(service.read('tenant-1/manuals/file.pdf', 4096))
                .rejects.toThrow('read failed');
            expect(mockCloseSync).toHaveBeenCalledWith(42);
        });
    });

    // ── upload ──────────────────────────────────────────────────

    describe('upload', () => {
        it('writes the buffer to disk and returns the key', async () => {
            const buffer = Buffer.from('file content');
            const key = await service.upload('tenant-1', 'documents', 'report.pdf', buffer, 'application/pdf');

            expect(key).toMatch(/^tenant-1\/documents\/.+\.pdf$/);
            expect(mockWriteFileSync).toHaveBeenCalledTimes(1);
        });

        it('creates directory if it does not exist', async () => {
            mockExistsSync.mockReturnValue(false);

            service = new LocalStorageService();
            const buffer = Buffer.from('data');
            await service.upload('tenant-2', 'photos', 'img.jpg', buffer, 'image/jpeg');

            expect(mockMkdirSync).toHaveBeenCalled();
        });

        it('generates unique filenames for the same source name', async () => {
            const buffer = Buffer.from('data');
            const key1 = await service.upload('t1', 'docs', 'file.pdf', buffer, 'application/pdf');
            const key2 = await service.upload('t1', 'docs', 'file.pdf', buffer, 'application/pdf');

            expect(key1).not.toBe(key2);
        });

        it('preserves the file extension', async () => {
            const key = await service.upload('t1', 'cat', 'image.png', Buffer.from('x'), 'image/png');
            expect(key).toMatch(/\.png$/);
        });

        it('creates key with tenant/category/filename structure', async () => {
            const key = await service.upload('tenant-abc', 'manuals', 'guide.docx', Buffer.from('d'), 'application/octet-stream');
            expect(key).toMatch(/^tenant-abc\/manuals\//);
            expect(key).toMatch(/\.docx$/);
        });
    });

    // ── getSignedUrl ────────────────────────────────────────────

    describe('getSignedUrl', () => {
        it('returns a URL with key, expires, and sig parameters', async () => {
            const url = await service.getSignedUrl('tenant-1/docs/abc.pdf');

            expect(url).toContain('/api/files/download');
            expect(url).toContain('key=');
            expect(url).toContain('expires=');
            expect(url).toContain('sig=');
        });

        it('URL-encodes the key parameter', async () => {
            const url = await service.getSignedUrl('tenant/category/file name.pdf');

            expect(url).toContain(encodeURIComponent('tenant/category/file name.pdf'));
        });

        it('uses the provided expiry duration', async () => {
            const before = Date.now();
            const url = await service.getSignedUrl('key', 600);

            const expiresMatch = url.match(/expires=(\d+)/);
            expect(expiresMatch).not.toBeNull();
            const expiry = parseInt(expiresMatch![1], 10);
            expect(expiry).toBeGreaterThanOrEqual(before + 599 * 1000);
            expect(expiry).toBeLessThanOrEqual(Date.now() + 601 * 1000);
        });

        it('defaults to 300 seconds when no expiry is provided', async () => {
            const before = Date.now();
            const url = await service.getSignedUrl('key');

            const expiresMatch = url.match(/expires=(\d+)/);
            const expiry = parseInt(expiresMatch![1], 10);
            // Should be roughly now + 300 seconds (5 minutes)
            expect(expiry).toBeGreaterThanOrEqual(before + 299 * 1000);
            expect(expiry).toBeLessThanOrEqual(Date.now() + 301 * 1000);
        });
    });

    // ── delete ──────────────────────────────────────────────────

    describe('delete', () => {
        it('deletes the file when it exists', async () => {
            mockExistsSync.mockReturnValue(true);

            await service.delete('tenant-1/docs/file.pdf');

            expect(mockUnlinkSync).toHaveBeenCalledTimes(1);
        });

        it('does nothing when file does not exist', async () => {
            mockExistsSync.mockReturnValue(false);

            await service.delete('nonexistent/key');

            expect(mockUnlinkSync).not.toHaveBeenCalled();
        });
    });

    // ── getFileSize ─────────────────────────────────────────────

    describe('getFileSize', () => {
        it('returns the file size from fs.statSync', async () => {
            mockExistsSync.mockReturnValue(true);
            mockStatSync.mockReturnValue({ size: 4096 });

            const size = await service.getFileSize('tenant-1/file.pdf');

            expect(size).toBe(4096);
        });

        it('returns 0 when file does not exist', async () => {
            mockExistsSync.mockReturnValue(false);

            const size = await service.getFileSize('missing/file');

            expect(size).toBe(0);
        });
    });

    // ── verifyAndGetPath ────────────────────────────────────────

    describe('verifyAndGetPath', () => {
        it('returns file path for valid signature and non-expired token', () => {
            const key = 'tenant/cat/file.pdf';
            const expiry = Date.now() + 60000;
            const payload = `${key}:${expiry}`;
            const signature = crypto
                .createHmac('sha256', 'test-secret-key-for-hmac-signing')
                .update(payload)
                .digest('hex');

            mockExistsSync.mockReturnValue(true);

            const result = service.verifyAndGetPath(key, String(expiry), signature);
            expect(result).not.toBeNull();
            expect(result).toContain('file.pdf');
        });

        it('returns null for expired token', () => {
            const key = 'tenant/cat/file.pdf';
            const expiry = Date.now() - 10000;
            const payload = `${key}:${expiry}`;
            const signature = crypto
                .createHmac('sha256', 'test-secret-key-for-hmac-signing')
                .update(payload)
                .digest('hex');

            const result = service.verifyAndGetPath(key, String(expiry), signature);
            expect(result).toBeNull();
        });

        it('returns null for invalid signature', () => {
            const key = 'tenant/cat/file.pdf';
            const expiry = Date.now() + 60000;

            const result = service.verifyAndGetPath(key, String(expiry), 'bad-signature');
            expect(result).toBeNull();
        });

        it('returns null when file does not exist on disk', () => {
            const key = 'tenant/cat/gone.pdf';
            const expiry = Date.now() + 60000;
            const payload = `${key}:${expiry}`;
            const signature = crypto
                .createHmac('sha256', 'test-secret-key-for-hmac-signing')
                .update(payload)
                .digest('hex');

            mockExistsSync.mockReturnValue(false);

            const result = service.verifyAndGetPath(key, String(expiry), signature);
            expect(result).toBeNull();
        });
    });
});

// =====================================================================
// WEBHOOK SERVICE TESTS
// =====================================================================

describe('webhookService', () => {
    beforeEach(() => {
        mockTenantDb.webhookSubscription.findMany.mockReset().mockResolvedValue([]);
        mockTenantDb.webhookSubscription.findFirst.mockReset().mockResolvedValue(null);
        mockTenantDb.webhookSubscription.update.mockReset().mockResolvedValue({});
        mockEnqueueJob.mockReset().mockResolvedValue('job-1');
        mockBossWork.mockReset().mockResolvedValue('worker-1');
        mockFetch.mockReset();
    });

    // ── WEBHOOK_EVENTS constant ─────────────────────────────────

    describe('WEBHOOK_EVENTS', () => {
        it('contains expected event types', () => {
            expect(WEBHOOK_EVENTS).toContain('maintenance.created');
            expect(WEBHOOK_EVENTS).toContain('work-order.created');
            expect(WEBHOOK_EVENTS).toContain('work-order.completed');
            expect(WEBHOOK_EVENTS).toContain('inventory.low-stock');
            expect(WEBHOOK_EVENTS).toContain('certificate.expiring');
            expect(WEBHOOK_EVENTS).toContain('survey.scheduled');
        });

        it('has no duplicate events', () => {
            const uniqueEvents = new Set(WEBHOOK_EVENTS);
            expect(uniqueEvents.size).toBe(WEBHOOK_EVENTS.length);
        });
    });

    // ── dispatchWebhook ─────────────────────────────────────────

    describe('dispatchWebhook', () => {
        it('does nothing when no active subscriptions', async () => {
            mockTenantDb.webhookSubscription.findMany.mockResolvedValue([]);

            await dispatchWebhook('company-1', 'maintenance.created', { id: 'mr-1' });

            expect(mockEnqueueJob).not.toHaveBeenCalled();
        });

        it('does nothing when subscriptions exist but none match the event', async () => {
            mockTenantDb.webhookSubscription.findMany.mockResolvedValue([
                { id: 'sub-1', url: 'https://hook.test/a', secret: 's1', events: ['work-order.created'], isActive: true },
            ]);

            await dispatchWebhook('company-1', 'maintenance.created', { id: 'mr-1' });

            expect(mockEnqueueJob).not.toHaveBeenCalled();
        });

        it('enqueues delivery jobs for matching subscriptions', async () => {
            mockTenantDb.webhookSubscription.findMany.mockResolvedValue([
                { id: 'sub-1', url: 'https://hook.test/a', secret: 's1', events: ['maintenance.created'], isActive: true },
                { id: 'sub-2', url: 'https://hook.test/b', secret: 's2', events: ['maintenance.created', 'work-order.created'], isActive: true },
            ]);

            await dispatchWebhook('company-1', 'maintenance.created', { id: 'mr-1' });

            expect(mockEnqueueJob).toHaveBeenCalledTimes(2);
            expect(mockEnqueueJob).toHaveBeenCalledWith(
                'webhook-delivery',
                expect.objectContaining({
                    subscriptionId: 'sub-1',
                    url: 'https://hook.test/a',
                    payload: expect.objectContaining({
                        event: 'maintenance.created',
                        data: { id: 'mr-1' },
                    }),
                    attempt: 1,
                    maxAttempts: 3,
                }),
                expect.any(Object)
            );
        });

        it('matches subscriptions with wildcard event (*)', async () => {
            mockTenantDb.webhookSubscription.findMany.mockResolvedValue([
                { id: 'sub-1', url: 'https://hook.test/all', secret: 's', events: ['*'], isActive: true },
            ]);

            await dispatchWebhook('company-1', 'certificate.expired', { id: 'cert-1' });

            expect(mockEnqueueJob).toHaveBeenCalledTimes(1);
        });

        it('does not throw when an error occurs (fire-and-forget)', async () => {
            mockTenantDb.webhookSubscription.findMany.mockRejectedValue(new Error('DB error'));

            await expect(dispatchWebhook('company-1', 'test', {})).resolves.toBeUndefined();
        });

        it('includes timestamp in the payload', async () => {
            mockTenantDb.webhookSubscription.findMany.mockResolvedValue([
                { id: 'sub-1', url: 'https://hook.test/a', secret: 's', events: ['maintenance.created'], isActive: true },
            ]);

            await dispatchWebhook('company-1', 'maintenance.created', { foo: 'bar' });

            const enqueuedPayload = mockEnqueueJob.mock.calls[0][1].payload;
            expect(enqueuedPayload.timestamp).toBeDefined();
            // ISO string format check
            expect(new Date(enqueuedPayload.timestamp).toISOString()).toBe(enqueuedPayload.timestamp);
        });
    });

    // ── sendTestWebhook ─────────────────────────────────────────

    describe('sendTestWebhook', () => {
        it('returns error result when subscription not found', async () => {
            mockTenantDb.webhookSubscription.findFirst.mockResolvedValue(null);

            const result = await sendTestWebhook('company-1', 'nonexistent');

            expect(result.success).toBe(false);
            expect(result.errorCode).toBe('WEBHOOK_NOT_FOUND');
        });

        it('delivers test payload to the subscription URL', async () => {
            mockTenantDb.webhookSubscription.findFirst.mockResolvedValue({
                id: 'sub-1',
                url: 'https://hook.test/endpoint',
                secret: 'my-secret',
                failCount: 0,
            });
            mockFetch.mockResolvedValue({
                status: 200,
                ok: true,
            });

            const result = await sendTestWebhook('company-1', 'sub-1');

            expect(mockFetch).toHaveBeenCalledTimes(1);
            expect(mockFetch).toHaveBeenCalledWith(
                'https://hook.test/endpoint',
                expect.objectContaining({
                    headers: expect.objectContaining({
                        'Content-Type': 'application/json',
                        'X-Webhook-Event': 'test',
                    }),
                })
            );
            expect(result.success).toBe(true);
            expect(result.statusCode).toBe(200);
        });

        it('includes HMAC signature header', async () => {
            mockTenantDb.webhookSubscription.findFirst.mockResolvedValue({
                id: 'sub-1',
                url: 'https://hook.test/endpoint',
                secret: 'webhook-secret-123',
                failCount: 0,
            });
            mockFetch.mockResolvedValue({ status: 200, ok: true });

            await sendTestWebhook('company-1', 'sub-1');

            const fetchCall = mockFetch.mock.calls[0];
            const headers = fetchCall[1].headers;
            expect(headers['X-Webhook-Signature']).toMatch(/^sha256=[a-f0-9]{64}$/);
        });

        it('returns failure result for non-2xx response', async () => {
            mockTenantDb.webhookSubscription.findFirst.mockResolvedValue({
                id: 'sub-1',
                url: 'https://hook.test/fail',
                secret: 's',
                failCount: 0,
            });
            mockFetch.mockResolvedValue({ status: 500, ok: false });

            const result = await sendTestWebhook('company-1', 'sub-1');

            expect(result.success).toBe(false);
            expect(result.statusCode).toBe(500);
        });

        it('returns failure on network error (fetch throws)', async () => {
            mockTenantDb.webhookSubscription.findFirst.mockResolvedValue({
                id: 'sub-1',
                url: 'https://hook.test/down',
                secret: 's',
                failCount: 0,
            });
            mockFetch.mockRejectedValue(new Error('Connection refused'));

            const result = await sendTestWebhook('company-1', 'sub-1');

            expect(result.success).toBe(false);
            expect(result.errorCode).toBe('WEBHOOK_NETWORK_ERROR');
        });

        it('handles abort timeout error', async () => {
            mockTenantDb.webhookSubscription.findFirst.mockResolvedValue({
                id: 'sub-1',
                url: 'https://hook.test/slow',
                secret: 's',
                failCount: 0,
            });
            const abortError = new Error('Aborted');
            abortError.name = 'AbortError';
            mockFetch.mockRejectedValue(abortError);

            const result = await sendTestWebhook('company-1', 'sub-1');

            expect(result.success).toBe(false);
            expect(result.errorCode).toBe('WEBHOOK_NETWORK_ERROR');
        });

        it('includes delivery UUID header', async () => {
            mockTenantDb.webhookSubscription.findFirst.mockResolvedValue({
                id: 'sub-1',
                url: 'https://hook.test/endpoint',
                secret: 'sec',
                failCount: 0,
            });
            mockFetch.mockResolvedValue({ status: 200, ok: true });

            await sendTestWebhook('company-1', 'sub-1');

            const headers = mockFetch.mock.calls[0][1].headers;
            expect(headers['X-Webhook-Delivery']).toBeDefined();
            // UUID format
            expect(headers['X-Webhook-Delivery']).toMatch(
                /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
            );
        });

        it('sends with User-Agent header', async () => {
            mockTenantDb.webhookSubscription.findFirst.mockResolvedValue({
                id: 'sub-1',
                url: 'https://hook.test/ua',
                secret: 's',
                failCount: 0,
            });
            mockFetch.mockResolvedValue({ status: 200, ok: true });

            await sendTestWebhook('company-1', 'sub-1');

            const headers = mockFetch.mock.calls[0][1].headers;
            expect(headers['User-Agent']).toBe('Neryth-Webhook/1.0');
        });
    });

    // ── registerWebhookWorker ───────────────────────────────────

    describe('registerWebhookWorker', () => {
        it('registers five local workers and processes the pg-boss job array', async () => {
            mockFetch.mockResolvedValue({ status: 204, ok: true });
            mockTenantDb.webhookSubscription.findFirst.mockResolvedValue({
                id: 'sub-worker', isActive: true, url: 'https://hook.test/worker', secret: 'legacy-plaintext-secret',
            });

            await registerWebhookWorker();

            expect(mockBossWork).toHaveBeenCalledWith(
                'webhook-delivery',
                { localConcurrency: 5 },
                expect.any(Function)
            );

            const handler = mockBossWork.mock.calls[0][2] as (
                jobs: Array<{ data: Record<string, unknown> }>
            ) => Promise<void>;
            await handler([{
                data: {
                    companyId: 'company-1',
                    subscriptionId: 'sub-worker',
                    deliveryId: 'delivery-worker',
                    url: 'https://hook.test/worker',
                    secret: 'legacy-plaintext-secret',
                    payload: {
                        event: 'maintenance.created',
                        timestamp: new Date().toISOString(),
                        data: { id: 'mr-worker' },
                    },
                    attempt: 1,
                    maxAttempts: 3,
                },
            }]);

            expect(mockFetch).toHaveBeenCalledWith(
                'https://hook.test/worker',
                expect.objectContaining({
                    body: expect.any(String),
                    totalTimeoutMs: 10_000,
                    inactivityTimeoutMs: 3_000,
                })
            );
        });
    });
});

// =====================================================================
// JOB QUEUE TESTS (enqueueJob, initJobQueue, stopJobQueue)
// =====================================================================

describe('jobQueue', () => {
    describe('enqueueJob', () => {
        it('is exported as a function', () => {
            expect(typeof enqueueJob).toBe('function');
        });
    });

    describe('initJobQueue', () => {
        it('is exported as a function', () => {
            expect(typeof initJobQueue).toBe('function');
        });
    });

    describe('stopJobQueue', () => {
        it('is exported as a function', () => {
            expect(typeof stopJobQueue).toBe('function');
        });

        it('does not throw when boss is null', async () => {
            await expect(stopJobQueue()).resolves.toBeUndefined();
        });
    });
});
