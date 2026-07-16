import { describe, it, expect, vi, beforeEach } from 'vitest';
import crypto from 'crypto';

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
    mockLstatSync,
    mockRealpathSync,
    mockPrisma,
    mockTenantDb,
    mockEnqueueJob,
    mockBossWork,
    mockFetch,
} = vi.hoisted(() => {
    const mockSendMail = vi.fn().mockResolvedValue(true);
    const mockExistsSync = vi.fn().mockReturnValue(true);
    const mockMkdirSync = vi.fn();
    const mockWriteFileSync = vi.fn();
    const mockUnlinkSync = vi.fn();
    const mockStatSync = vi.fn().mockReturnValue({ size: 1024, isFile: () => true });
    const mockLstatSync = vi.fn().mockReturnValue({ isSymbolicLink: () => false });
    const mockRealpathSync = vi.fn((value: string) => value);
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
        mockLstatSync,
        mockRealpathSync,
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
    transporter: {},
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
            lstatSync: mockLstatSync,
            realpathSync: mockRealpathSync,
        },
        existsSync: mockExistsSync,
        mkdirSync: mockMkdirSync,
        writeFileSync: mockWriteFileSync,
        unlinkSync: mockUnlinkSync,
        statSync: mockStatSync,
        lstatSync: mockLstatSync,
        realpathSync: mockRealpathSync,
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

vi.mock('../utils/safeOutboundRequest', () => ({
    postToPublicUrl: mockFetch,
}));

// Mock global fetch
vi.stubGlobal('fetch', mockFetch);

// ─────────────────────────────────────────────────────────────────────
// Imports (after mocks)
// ─────────────────────────────────────────────────────────────────────

import {
    sendVerificationEmail,
    sendPasswordEmail,
    sendNewDeviceAlert,
    sendDeviceDeletionConfirmation,
    sendPasswordResetEmail,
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
        mockSendMail.mockResolvedValue(true);
    });

    // ── sendVerificationEmail ───────────────────────────────────

    describe('sendVerificationEmail', () => {
        it('sends an email with the correct subject', async () => {
            const result = await sendVerificationEmail('user@test.com', 'abc123', 'John');

            expect(result).toBe(true);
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

        it('returns false when sendMail fails', async () => {
            mockSendMail.mockResolvedValue(false);

            const result = await sendVerificationEmail('user@test.com', 'tok', 'John');
            expect(result).toBe(false);
        });
    });

    // ── sendPasswordEmail ───────────────────────────────────────

    describe('sendPasswordEmail', () => {
        it('sends credentials with correct subject', async () => {
            const result = await sendPasswordEmail('user@test.com', 'jdoe', 'P@ss123', 'Jane');

            expect(result).toBe(true);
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

            expect(result).toBe(true);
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

            expect(result).toBe(true);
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

            expect(result).toBe(true);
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
        mockLstatSync.mockReset().mockReturnValue({ isSymbolicLink: () => false });
        mockRealpathSync.mockReset().mockImplementation((value: string) => value);

        service = new LocalStorageService();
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

        it('rejects tenant/category traversal before creating or writing a file', async () => {
            await expect(service.upload('../escape', 'documents', 'report.pdf', Buffer.from('x'), 'application/pdf'))
                .rejects.toThrow('Invalid local storage path');
            await expect(service.upload('tenant', '../escape', 'report.pdf', Buffer.from('x'), 'application/pdf'))
                .rejects.toThrow('Invalid local storage path');
            expect(mockWriteFileSync).not.toHaveBeenCalled();
        });

        it('rejects a symlinked destination directory that resolves outside the upload root', async () => {
            mockRealpathSync.mockImplementation((value: string) =>
                value === '/tmp/test-uploads' ? value : '/tmp/outside');

            await expect(service.upload('tenant', 'documents', 'report.pdf', Buffer.from('x'), 'application/pdf'))
                .rejects.toThrow('Invalid local storage path');
            expect(mockWriteFileSync).not.toHaveBeenCalled();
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

        it('does not unlink a traversal key or symbolic link', async () => {
            await service.delete('../outside');
            mockLstatSync.mockReturnValue({ isSymbolicLink: () => true });
            await service.delete('tenant/docs/link.pdf');
            expect(mockUnlinkSync).not.toHaveBeenCalled();
        });
    });

    // ── getFileSize ─────────────────────────────────────────────

    describe('getFileSize', () => {
        it('returns the file size from fs.statSync', async () => {
            mockExistsSync.mockReturnValue(true);
            mockStatSync.mockReturnValue({ size: 4096, isFile: () => true });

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

        it('returns null for a validly signed traversal key', () => {
            const key = '../outside.pdf';
            const expiry = Date.now() + 60000;
            const signature = crypto
                .createHmac('sha256', 'test-secret-key-for-hmac-signing')
                .update(`${key}:${expiry}`)
                .digest('hex');

            expect(service.verifyAndGetPath(key, String(expiry), signature)).toBeNull();
        });

        it('returns null when a signed in-root path is a symlink', () => {
            const key = 'tenant/cat/link.pdf';
            const expiry = Date.now() + 60000;
            const signature = crypto
                .createHmac('sha256', 'test-secret-key-for-hmac-signing')
                .update(`${key}:${expiry}`)
                .digest('hex');
            mockLstatSync.mockReturnValue({ isSymbolicLink: () => true });

            expect(service.verifyAndGetPath(key, String(expiry), signature)).toBeNull();
        });
    });
});

// =====================================================================
// WEBHOOK SERVICE TESTS
// =====================================================================

describe('webhookService', () => {
    beforeEach(() => {
        mockTenantDb.webhookSubscription.findMany.mockReset().mockResolvedValue([]);
        mockPrisma.webhookSubscription.findUnique.mockReset().mockResolvedValue(null);
        mockPrisma.webhookSubscription.update.mockReset().mockResolvedValue({});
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
                { id: 'sub-1', url: 'https://hook.test/a', secret: 's', events: ['test'], isActive: true },
            ]);

            await dispatchWebhook('company-1', 'test', { foo: 'bar' });

            const enqueuedPayload = mockEnqueueJob.mock.calls[0][1].payload;
            expect(enqueuedPayload.timestamp).toBeDefined();
            // ISO string format check
            expect(new Date(enqueuedPayload.timestamp).toISOString()).toBe(enqueuedPayload.timestamp);
        });
    });

    // ── sendTestWebhook ─────────────────────────────────────────

    describe('sendTestWebhook', () => {
        it('returns error result when subscription not found', async () => {
            mockPrisma.webhookSubscription.findUnique.mockResolvedValue(null);

            const result = await sendTestWebhook('nonexistent');

            expect(result.success).toBe(false);
            expect(result.error).toBe('Subscription not found');
        });

        it('delivers test payload to the subscription URL', async () => {
            mockPrisma.webhookSubscription.findUnique.mockResolvedValue({
                id: 'sub-1',
                url: 'https://hook.test/endpoint',
                secret: 'my-secret',
                failCount: 0,
            });
            mockFetch.mockResolvedValue({
                status: 200,
                ok: true,
            });

            const result = await sendTestWebhook('sub-1');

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
            mockPrisma.webhookSubscription.findUnique.mockResolvedValue({
                id: 'sub-1',
                url: 'https://hook.test/endpoint',
                secret: 'webhook-secret-123',
                failCount: 0,
            });
            mockFetch.mockResolvedValue({ status: 200, ok: true });

            await sendTestWebhook('sub-1');

            const fetchCall = mockFetch.mock.calls[0];
            const headers = fetchCall[1].headers;
            expect(headers['X-Webhook-Signature']).toMatch(/^sha256=[a-f0-9]{64}$/);
        });

        it('returns failure result for non-2xx response', async () => {
            mockPrisma.webhookSubscription.findUnique.mockResolvedValue({
                id: 'sub-1',
                url: 'https://hook.test/fail',
                secret: 's',
                failCount: 0,
            });
            mockFetch.mockResolvedValue({ status: 500, ok: false });

            const result = await sendTestWebhook('sub-1');

            expect(result.success).toBe(false);
            expect(result.statusCode).toBe(500);
        });

        it('returns failure on network error (fetch throws)', async () => {
            mockPrisma.webhookSubscription.findUnique.mockResolvedValue({
                id: 'sub-1',
                url: 'https://hook.test/down',
                secret: 's',
                failCount: 0,
            });
            mockFetch.mockRejectedValue(new Error('Connection refused'));

            const result = await sendTestWebhook('sub-1');

            expect(result.success).toBe(false);
            expect(result.error).toBe('Connection refused');
        });

        it('handles abort timeout error', async () => {
            mockPrisma.webhookSubscription.findUnique.mockResolvedValue({
                id: 'sub-1',
                url: 'https://hook.test/slow',
                secret: 's',
                failCount: 0,
            });
            const abortError = new Error('Aborted');
            abortError.name = 'AbortError';
            mockFetch.mockRejectedValue(abortError);

            const result = await sendTestWebhook('sub-1');

            expect(result.success).toBe(false);
            expect(result.error).toBe('Timeout (10s)');
        });

        it('includes delivery UUID header', async () => {
            mockPrisma.webhookSubscription.findUnique.mockResolvedValue({
                id: 'sub-1',
                url: 'https://hook.test/endpoint',
                secret: 'sec',
                failCount: 0,
            });
            mockFetch.mockResolvedValue({ status: 200, ok: true });

            await sendTestWebhook('sub-1');

            const headers = mockFetch.mock.calls[0][1].headers;
            expect(headers['X-Webhook-Delivery']).toBeDefined();
            // UUID format
            expect(headers['X-Webhook-Delivery']).toMatch(
                /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
            );
        });

        it('sends with User-Agent header', async () => {
            mockPrisma.webhookSubscription.findUnique.mockResolvedValue({
                id: 'sub-1',
                url: 'https://hook.test/ua',
                secret: 's',
                failCount: 0,
            });
            mockFetch.mockResolvedValue({ status: 200, ok: true });

            await sendTestWebhook('sub-1');

            const headers = mockFetch.mock.calls[0][1].headers;
            expect(headers['User-Agent']).toBe('Neryth-Webhook/1.0');
        });
    });

    // ── registerWebhookWorker ───────────────────────────────────

    describe('registerWebhookWorker', () => {
        it('registers five local workers and processes the pg-boss job array', async () => {
            mockFetch.mockResolvedValue({ status: 204, ok: true });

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
                    subscriptionId: 'sub-worker',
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
                    timeoutMs: 10_000,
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
