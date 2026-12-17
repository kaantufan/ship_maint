import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ─── Hoisted mocks ─────────────────────────────────────────────────────
const { mockPrisma, mockGenerateWorkOrderNumber, mockNotifyMobile } = vi.hoisted(() => ({
    mockNotifyMobile: vi.fn(),
    mockPrisma: {
        part: { findMany: vi.fn(), findFirst: vi.fn() },
        user: { findMany: vi.fn(), findFirst: vi.fn(), findUnique: vi.fn() },
        notification: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), createMany: vi.fn() },
        workOrder: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), updateMany: vi.fn() },
        workOrderAudit: { create: vi.fn() },
        maintenanceRecord: { findUnique: vi.fn(), findFirst: vi.fn() },
        $transaction: vi.fn(),
        $executeRaw: vi.fn(),
        $queryRaw: vi.fn(),
    },
    mockGenerateWorkOrderNumber: vi.fn(),
}));

vi.mock('../config/database', () => ({
    prisma: mockPrisma,
}));

vi.mock('../config/logger', () => ({
    default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock('../services/mobileDeliveryNotifier', () => ({ notifyMobileRecordChanged: mockNotifyMobile }));

vi.mock('../services/workOrderService', () => ({
    generateWorkOrderNumber: mockGenerateWorkOrderNumber,
    retryOnWorkOrderNumberCollision: async (attempt: (n: string) => Promise<unknown>) =>
        attempt(await mockGenerateWorkOrderNumber()),
}));

/** The part of a `part.findMany` scan call the batching tests inspect. */
type PartScanArgs = {
    where: { system: { facility: Record<string, unknown> } };
    take: number;
    cursor?: { id: string };
    skip?: number;
};

// ─── Imports under test ────────────────────────────────────────────────
import {
    createNotification,
    createBulkNotifications,
    checkMaintenanceNotifications,
    notifyMaintenanceReview,
    PART_SCAN_BATCH_SIZE,
} from './notifications';
import { generatePlannedWorkOrders, generatePlannedWorkOrderForPart } from './workOrderScheduler';
import { parseUserAgent, isSameDevice, ipNetwork, DeviceInfo } from './deviceParser';
import { generateUsername, validateUsername } from './usernameGenerator';

// =====================================================================
// deviceParser.ts — parseUserAgent
// =====================================================================
describe('parseUserAgent', () => {
    it('returns unknown for undefined input', () => {
        const result = parseUserAgent(undefined);
        expect(result).toEqual({
            browser: 'Unknown',
            os: 'Unknown',
            deviceType: 'unknown',
            deviceName: 'Unknown Device',
        });
    });

    it('returns unknown for null input', () => {
        const result = parseUserAgent(null);
        expect(result.browser).toBe('Unknown');
        expect(result.deviceName).toBe('Unknown Device');
    });

    it('returns unknown for empty string', () => {
        const result = parseUserAgent('');
        expect(result.browser).toBe('Unknown');
        expect(result.deviceType).toBe('unknown');
    });

    it('detects Chrome on Windows', () => {
        const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
        const result = parseUserAgent(ua);
        expect(result.browser).toBe('Chrome 120');
        expect(result.os).toBe('Windows');
        expect(result.deviceType).toBe('desktop');
        expect(result.deviceName).toBe('Chrome 120 on Windows');
    });

    it('detects Firefox on Linux', () => {
        const ua = 'Mozilla/5.0 (X11; Linux x86_64; rv:109.0) Gecko/20100101 Firefox/121.0';
        const result = parseUserAgent(ua);
        expect(result.browser).toBe('Firefox 121');
        expect(result.os).toBe('Linux');
        expect(result.deviceType).toBe('desktop');
    });

    it('detects Edge on Windows', () => {
        const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 Edg/120.0.2210.91';
        const result = parseUserAgent(ua);
        expect(result.browser).toBe('Edge 120');
        expect(result.os).toBe('Windows');
    });

    it('detects Safari on macOS', () => {
        const ua = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17 Safari/605';
        const result = parseUserAgent(ua);
        expect(result.browser).toBe('Safari 17');
        expect(result.os).toBe('macOS 10.15');
    });

    it('detects mobile device on iPhone', () => {
        const ua = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17 Mobile/15E148 Safari/604';
        const result = parseUserAgent(ua);
        expect(result.os).toBe('iOS 17');
        expect(result.deviceType).toBe('mobile');
    });

    it('detects Android mobile', () => {
        const ua = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.6099.43 Mobile Safari/537.36';
        const result = parseUserAgent(ua);
        expect(result.browser).toBe('Chrome 120');
        expect(result.os).toBe('Android 14');
        expect(result.deviceType).toBe('mobile');
    });

    it('detects Android tablet (no Mobile keyword)', () => {
        const ua = 'Mozilla/5.0 (Linux; Android 13; SM-X810) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.0.0 Safari/537.36';
        const result = parseUserAgent(ua);
        expect(result.deviceType).toBe('tablet');
    });

    it('detects iPad as tablet', () => {
        const ua = 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17 Safari/604.1';
        const result = parseUserAgent(ua);
        expect(result.deviceType).toBe('tablet');
    });

    it('detects Opera browser', () => {
        const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 OPR/106';
        const result = parseUserAgent(ua);
        expect(result.browser).toBe('Opera 106');
    });

    it('detects Samsung Browser', () => {
        const ua = 'Mozilla/5.0 (Linux; Android 13; SAMSUNG SM-G991B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/23.0 Chrome/115.0.0.0 Mobile Safari/537.36';
        const result = parseUserAgent(ua);
        expect(result.browser).toBe('Samsung Browser 23');
    });

    it('detects Chrome OS', () => {
        const ua = 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
        const result = parseUserAgent(ua);
        expect(result.os).toBe('Chrome OS');
    });

    it('detects Windows 7', () => {
        const ua = 'Mozilla/5.0 (Windows NT 6.1; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/47.0.2526.111 Safari/537.36';
        const result = parseUserAgent(ua);
        expect(result.os).toBe('Windows 7');
    });

    it('detects macOS without version', () => {
        const ua = 'Mozilla/5.0 (Macintosh; Intel Mac) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
        const result = parseUserAgent(ua);
        expect(result.os).toBe('macOS');
    });

    it('returns Unknown Browser for unrecognized UA', () => {
        const ua = 'SomeCrawler/1.0 (compatible; FooBot)';
        const result = parseUserAgent(ua);
        expect(result.browser).toBe('Unknown Browser');
    });
});

// =====================================================================
// deviceParser.ts — isSameDevice
// =====================================================================
describe('isSameDevice', () => {
    it('returns true for same browser+OS with different versions', () => {
        const ua1 = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/119.0.0.0 Safari/537.36';
        const ua2 = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36';
        expect(isSameDevice(ua1, ua2)).toBe(true);
    });

    it('returns false for different browsers on same OS', () => {
        const ua1 = 'Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36';
        const ua2 = 'Mozilla/5.0 (Windows NT 10.0; rv:109.0) Gecko/20100101 Firefox/121.0';
        expect(isSameDevice(ua1, ua2)).toBe(false);
    });

    it('returns false for same browser on different OS', () => {
        const ua1 = 'Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36';
        const ua2 = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36';
        expect(isSameDevice(ua1, ua2)).toBe(false);
    });
});

// =====================================================================
// usernameGenerator.ts — validateUsername
// =====================================================================
describe('ipNetwork', () => {
    it.each([
        ['10.0.0.5', '10.0.0'],
        ['::ffff:10.0.0.5', '10.0.0'],
        ['2001:db8:abcd:12::1', '2001:db8:abcd'],
        ['2001:0DB8:ABCD::', '2001:db8:abcd'],
        ['2001:db8::1', '2001:db8:0'],
        ['::1', '0:0:0'],
    ])('reduces %s to its network %s', (address, network) => {
        expect(ipNetwork(address)).toBe(network);
    });

    it.each(['unknown', '', null, undefined, '10.0.0', 'not:an:ip'])('has no network for %s', (address) => {
        expect(ipNetwork(address)).toBeUndefined();
    });
});

describe('validateUsername', () => {
    it('accepts a valid username', () => {
        expect(validateUsername('mehmet.yilmaz')).toEqual({ valid: true });
    });

    it('accepts username with hyphens', () => {
        expect(validateUsername('ali-veli')).toEqual({ valid: true });
    });

    it('accepts numeric username', () => {
        expect(validateUsername('user123')).toEqual({ valid: true });
    });

    it('rejects username shorter than 3 characters', () => {
        const result = validateUsername('ab');
        expect(result.valid).toBe(false);
        expect(result.error).toContain('at least 3');
    });

    it('rejects username longer than 30 characters', () => {
        const result = validateUsername('a'.repeat(31));
        expect(result.valid).toBe(false);
        expect(result.error).toContain('at most 30');
    });

    it('rejects username starting with a dot', () => {
        const result = validateUsername('.hello');
        expect(result.valid).toBe(false);
    });

    it('rejects username ending with a dot', () => {
        const result = validateUsername('hello.');
        expect(result.valid).toBe(false);
    });

    it('rejects consecutive dots', () => {
        const result = validateUsername('hello..world');
        expect(result.valid).toBe(false);
        expect(result.error).toContain('consecutive');
    });

    it('rejects consecutive hyphens', () => {
        const result = validateUsername('hello--world');
        expect(result.valid).toBe(false);
    });

    it('rejects uppercase characters', () => {
        const result = validateUsername('HelloWorld');
        expect(result.valid).toBe(false);
    });

    it('accepts exactly 3-character username', () => {
        expect(validateUsername('abc')).toEqual({ valid: true });
    });

    it('accepts exactly 30-character username', () => {
        expect(validateUsername('a' + 'b'.repeat(28) + 'c')).toEqual({ valid: true });
    });
});

// =====================================================================
// usernameGenerator.ts — generateUsername
// =====================================================================
describe('generateUsername', () => {
    let mockDb: any;

    beforeEach(() => {
        mockDb = {
            user: { findUnique: vi.fn() },
        };
    });

    it('generates a simple username from full name', async () => {
        mockDb.user.findUnique.mockResolvedValue(null);

        const result = await generateUsername('John Doe', 'company-1', mockDb);
        expect(result).toBe('john.doe');
    });

    it('transliterates Turkish characters', async () => {
        mockDb.user.findUnique.mockResolvedValue(null);

        const result = await generateUsername('Mehmet Yilmaz', 'company-1', mockDb);
        expect(result).toBe('mehmet.yilmaz');
    });

    it('transliterates Turkish special chars (c-cedilla, g-breve, i-dotless, etc.)', async () => {
        mockDb.user.findUnique.mockResolvedValue(null);

        const result = await generateUsername('Gokce Gumus', 'company-1', mockDb);
        expect(result).toBe('gokce.gumus');
    });

    it('adds numeric suffix when base username is taken', async () => {
        // First call (base) returns existing, second call (base2) returns null
        mockDb.user.findUnique
            .mockResolvedValueOnce({ id: 'existing' }) // 'john.doe' taken
            .mockResolvedValueOnce(null);               // 'john.doe2' available

        const result = await generateUsername('John Doe', 'company-1', mockDb);
        expect(result).toBe('john.doe2');
    });

    it('increments suffix until an available one is found', async () => {
        mockDb.user.findUnique
            .mockResolvedValueOnce({ id: 'e1' }) // base taken
            .mockResolvedValueOnce({ id: 'e2' }) // base2 taken
            .mockResolvedValueOnce({ id: 'e3' }) // base3 taken
            .mockResolvedValueOnce(null);          // base4 available

        const result = await generateUsername('John Doe', 'company-1', mockDb);
        expect(result).toBe('john.doe4');
    });

    it('returns fallback for empty/special-only name', async () => {
        const result = await generateUsername('!!!', 'company-1', mockDb);
        expect(result).toMatch(/^user\./);
    });

    it('handles single word name', async () => {
        mockDb.user.findUnique.mockResolvedValue(null);

        const result = await generateUsername('Madonna', 'company-1', mockDb);
        expect(result).toBe('madonna');
    });

    it('trims whitespace in name', async () => {
        mockDb.user.findUnique.mockResolvedValue(null);

        const result = await generateUsername('  John  Doe  ', 'company-1', mockDb);
        // After slugify: "john..doe" — actually spaces become dots, multiple spaces become single dots
        // Let's see: trim -> "John  Doe", replace spaces -> "john..doe" — hmm, \s+ -> one dot => "john.doe"
        expect(result).toBe('john.doe');
    });

    it('passes companyId to the uniqueness check and selects only the id', async () => {
        mockDb.user.findUnique.mockResolvedValue(null);

        await generateUsername('Test User', 'comp-xyz', mockDb);

        expect(mockDb.user.findUnique).toHaveBeenCalledWith({
            where: { username_companyId: { username: 'test.user', companyId: 'comp-xyz' } },
            select: { id: true },
        });
    });
});

// =====================================================================
// notifications.ts — createNotification
// =====================================================================
describe('createNotification', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('creates a notification with all fields', async () => {
        mockPrisma.notification.create.mockResolvedValue({ id: 'n1' });

        await createNotification(
            'user-1',
            'MAINTENANCE_DUE' as any,
            'Test Title',
            'Test message',
            { extra: 'data' },
            'company-1'
        );

        expect(mockPrisma.notification.create).toHaveBeenCalledWith({
            data: {
                userId: 'user-1',
                type: 'MAINTENANCE_DUE',
                title: 'Test Title',
                message: 'Test message',
                metadata: { extra: 'data' },
                companyId: 'company-1',
            },
        });
    });

    it('returns null when companyId is not provided', async () => {
        const result = await createNotification(
            'user-1',
            'MAINTENANCE_DUE' as any,
            'Title',
            'Message',
            undefined,
            undefined
        );

        expect(result).toBeNull();
        expect(mockPrisma.notification.create).not.toHaveBeenCalled();
    });

    it('omits metadata when not provided', async () => {
        mockPrisma.notification.create.mockResolvedValue({ id: 'n2' });

        await createNotification(
            'user-1',
            'MAINTENANCE_DUE' as any,
            'Title',
            'Message',
            undefined,
            'company-1'
        );

        expect(mockPrisma.notification.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                metadata: undefined,
            }),
        });
    });
});

// =====================================================================
// notifications.ts — createBulkNotifications
// =====================================================================
describe('createBulkNotifications', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('creates notifications for multiple users', async () => {
        mockPrisma.notification.createMany.mockResolvedValue({ count: 3 });

        const result = await createBulkNotifications(
            ['u1', 'u2', 'u3'],
            'MAINTENANCE_DUE' as any,
            'Title',
            'Message',
            { key: 'val' },
            'company-1'
        );

        expect(result).toEqual({ count: 3 });
        expect(mockPrisma.notification.createMany).toHaveBeenCalledWith({
            data: [
                { userId: 'u1', type: 'MAINTENANCE_DUE', title: 'Title', message: 'Message', metadata: { key: 'val' }, companyId: 'company-1' },
                { userId: 'u2', type: 'MAINTENANCE_DUE', title: 'Title', message: 'Message', metadata: { key: 'val' }, companyId: 'company-1' },
                { userId: 'u3', type: 'MAINTENANCE_DUE', title: 'Title', message: 'Message', metadata: { key: 'val' }, companyId: 'company-1' },
            ],
        });
    });

    it('returns count 0 for empty userIds array', async () => {
        const result = await createBulkNotifications(
            [],
            'MAINTENANCE_DUE' as any,
            'Title',
            'Message',
            undefined,
            'company-1'
        );

        expect(result).toEqual({ count: 0 });
        expect(mockPrisma.notification.createMany).not.toHaveBeenCalled();
    });

    it('returns count 0 when companyId is missing', async () => {
        const result = await createBulkNotifications(
            ['u1'],
            'MAINTENANCE_DUE' as any,
            'Title',
            'Message',
            undefined,
            undefined
        );

        expect(result).toEqual({ count: 0 });
    });
});

// =====================================================================
// notifications.ts — checkMaintenanceNotifications
// =====================================================================
describe('checkMaintenanceNotifications', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-02-22T12:00:00Z'));
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('sends overdue notifications for parts past nextMaintenanceDate', async () => {
        const pastDate = new Date('2026-02-15T00:00:00Z');

        mockPrisma.part.findMany
            .mockResolvedValueOnce([
                {
                    id: 'part-1',
                    name: 'Engine Filter',
                    nextMaintenanceDate: pastDate,
                    warningDaysBefore: 7,
                    system: {
                        name: 'Main Engine',
                        facility: {
                            name: 'Ship Alpha',
                            companyId: 'comp-1',
                            company: { isActive: true, status: 'active' },
                        },
                    },
                    assignments: [{ user: { id: 'user-1', name: 'Tech A' } }],
                },
            ])
            // Second findMany for running hours parts
            .mockResolvedValueOnce([]);

        mockPrisma.user.findMany.mockResolvedValue([{ id: 'admin-1' }]);
        mockPrisma.notification.findMany.mockResolvedValue([]);
        mockPrisma.notification.createMany.mockResolvedValue({ count: 2 });

        await checkMaintenanceNotifications();

        // Should have queried for parts and created overdue notifications
        expect(mockPrisma.part.findMany).toHaveBeenCalledTimes(2);
        expect(mockPrisma.notification.createMany).toHaveBeenCalled();

        const createManyCall = mockPrisma.notification.createMany.mock.calls[0][0];
        expect(createManyCall.data[0].type).toBe('MAINTENANCE_OVERDUE');
        expect(createManyCall.data[0].title).toContain('Overdue');
        expect(createManyCall.data[0].metadata).toMatchObject({
            i18nKey: 'notifications.events.maintenanceOverdue',
            i18nParams: { part: 'Engine Filter', facility: 'Ship Alpha', system: 'Main Engine' },
        });
        expect(createManyCall.data[0].metadata.i18nParams.days).toBeGreaterThan(0);
    });

    it('sends upcoming notifications when within warning window', async () => {
        const futureDate = new Date('2026-02-25T00:00:00Z'); // 3 days out

        mockPrisma.part.findMany
            .mockResolvedValueOnce([
                {
                    id: 'part-2',
                    name: 'Oil Pump',
                    nextMaintenanceDate: futureDate,
                    warningDaysBefore: 7,
                    system: {
                        name: 'Lubrication System',
                        facility: {
                            name: 'Ship Beta',
                            companyId: 'comp-2',
                            company: { isActive: true, status: 'active' },
                        },
                    },
                    assignments: [],
                },
            ])
            .mockResolvedValueOnce([]);

        mockPrisma.user.findMany.mockResolvedValue([{ id: 'admin-2', companyId: 'comp-2' }]);
        mockPrisma.notification.findMany.mockResolvedValue([]);
        mockPrisma.notification.createMany.mockResolvedValue({ count: 1 });

        await checkMaintenanceNotifications();

        const call = mockPrisma.notification.createMany.mock.calls[0][0];
        expect(call.data[0].type).toBe('MAINTENANCE_DUE');
        expect(call.data[0].title).toContain('Upcoming');
        expect(call.data[0].metadata).toMatchObject({
            i18nKey: 'notifications.events.maintenanceDue',
            i18nParams: { part: 'Oil Pump', facility: 'Ship Beta', system: 'Lubrication System', days: 3 },
        });
    });

    it('skips parts where daysUntilDue exceeds warningDaysBefore', async () => {
        const farFuture = new Date('2026-06-01T00:00:00Z');

        mockPrisma.part.findMany
            .mockResolvedValueOnce([
                {
                    id: 'part-3',
                    name: 'Radar',
                    nextMaintenanceDate: farFuture,
                    warningDaysBefore: 7,
                    system: {
                        name: 'Navigation',
                        facility: {
                            name: 'Ship Gamma',
                            companyId: 'comp-3',
                            company: { isActive: true, status: 'active' },
                        },
                    },
                    assignments: [],
                },
            ])
            .mockResolvedValueOnce([]);

        mockPrisma.user.findMany.mockResolvedValue([{ id: 'admin-3' }]);

        await checkMaintenanceNotifications();

        expect(mockPrisma.notification.createMany).not.toHaveBeenCalled();
    });

    it('skips parts with null nextMaintenanceDate in iteration', async () => {
        mockPrisma.part.findMany
            .mockResolvedValueOnce([
                {
                    id: 'part-null',
                    name: 'NullPart',
                    nextMaintenanceDate: null,
                    warningDaysBefore: 7,
                    system: {
                        name: 'Sys',
                        facility: { name: 'Fac', companyId: 'c', company: {} },
                    },
                    assignments: [],
                },
            ])
            .mockResolvedValueOnce([]);

        await checkMaintenanceNotifications();

        expect(mockPrisma.notification.createMany).not.toHaveBeenCalled();
    });

    it('deduplicates user IDs between assigned and admin users', async () => {
        const pastDate = new Date('2026-02-20T00:00:00Z');

        mockPrisma.part.findMany
            .mockResolvedValueOnce([
                {
                    id: 'part-dup',
                    name: 'Dup Part',
                    nextMaintenanceDate: pastDate,
                    warningDaysBefore: 7,
                    system: {
                        name: 'Sys',
                        facility: { name: 'Fac', companyId: 'comp-d', company: {} },
                    },
                    assignments: [{ user: { id: 'shared-user', name: 'Both' } }],
                },
            ])
            .mockResolvedValueOnce([]);

        // Admin list includes the same user as assigned
        mockPrisma.user.findMany.mockResolvedValue([{ id: 'shared-user' }]);
        mockPrisma.notification.findMany.mockResolvedValue([]);
        mockPrisma.notification.createMany.mockResolvedValue({ count: 1 });

        await checkMaintenanceNotifications();

        // The createMany should be called with exactly 1 user (deduplicated)
        const call = mockPrisma.notification.createMany.mock.calls[0][0];
        expect(call.data.length).toBe(1);
    });

    it('skips notification if all users already notified today', async () => {
        const pastDate = new Date('2026-02-20T00:00:00Z');

        mockPrisma.part.findMany
            .mockResolvedValueOnce([
                {
                    id: 'part-existing',
                    name: 'Already Notified',
                    nextMaintenanceDate: pastDate,
                    warningDaysBefore: 7,
                    system: {
                        name: 'Sys',
                        facility: { name: 'Fac', companyId: 'comp-e', company: {} },
                    },
                    assignments: [{ user: { id: 'user-e', name: 'E' } }],
                },
            ])
            .mockResolvedValueOnce([]);

        mockPrisma.user.findMany.mockResolvedValue([]);
        // batchGetExistingDailyNotifications returns existing notification with partId for dedup
        mockPrisma.notification.findMany.mockResolvedValue([{ userId: 'user-e', metadata: { partId: 'part-existing' } }]);

        await checkMaintenanceNotifications();

        expect(mockPrisma.notification.createMany).not.toHaveBeenCalled();
    });

    it('handles running hours overdue notifications', async () => {
        // First call: date-based parts (empty)
        mockPrisma.part.findMany
            .mockResolvedValueOnce([])
            .mockResolvedValueOnce([
                {
                    id: 'rh-part-1',
                    name: 'Generator',
                    runningHoursEnabled: true,
                    currentRunningHours: 5100,
                    nextMaintenanceHours: 5000,
                    warningHoursBefore: 200,
                    system: {
                        name: 'Power',
                        facility: { name: 'Vessel A', companyId: 'comp-rh', company: {} },
                    },
                    assignments: [{ user: { id: 'rh-user', name: 'Engineer' } }],
                },
            ]);

        mockPrisma.user.findMany.mockResolvedValue([]);
        mockPrisma.notification.findMany.mockResolvedValue([]);
        mockPrisma.notification.createMany.mockResolvedValue({ count: 1 });

        await checkMaintenanceNotifications();

        const call = mockPrisma.notification.createMany.mock.calls[0][0];
        expect(call.data[0].type).toBe('RUNNING_HOURS_OVERDUE');
        expect(call.data[0].title).toContain('Hours Overdue');
        expect(call.data[0].metadata).toMatchObject({
            i18nKey: 'notifications.events.runningHoursOverdue',
            i18nParams: { part: 'Generator', facility: 'Vessel A', system: 'Power', hours: 100 },
        });
    });

    it('handles running hours upcoming notifications', async () => {
        mockPrisma.part.findMany
            .mockResolvedValueOnce([])
            .mockResolvedValueOnce([
                {
                    id: 'rh-part-2',
                    name: 'Compressor',
                    runningHoursEnabled: true,
                    currentRunningHours: 4850,
                    nextMaintenanceHours: 5000,
                    warningHoursBefore: 200,
                    system: {
                        name: 'HVAC',
                        facility: { name: 'Vessel B', companyId: 'comp-rh2', company: {} },
                    },
                    assignments: [],
                },
            ]);

        mockPrisma.user.findMany.mockResolvedValue([{ id: 'rh-admin', companyId: 'comp-rh2' }]);
        mockPrisma.notification.findMany.mockResolvedValue([]);
        mockPrisma.notification.createMany.mockResolvedValue({ count: 1 });

        await checkMaintenanceNotifications();

        const call = mockPrisma.notification.createMany.mock.calls[0][0];
        expect(call.data[0].type).toBe('RUNNING_HOURS_DUE');
        expect(call.data[0].title).toContain('Upcoming (Hours)');
        expect(call.data[0].metadata).toMatchObject({
            i18nKey: 'notifications.events.runningHoursDue',
            i18nParams: { part: 'Compressor', facility: 'Vessel B', system: 'HVAC', hours: 150 },
        });
    });

    it('scans only live parts of ACTIVE facilities, in keyset-paginated batches', async () => {
        const part = (id: string) => ({
            id, name: id, nextMaintenanceDate: new Date('2026-12-01T00:00:00Z'), warningDaysBefore: 7,
            system: { name: 'S', facility: { name: 'F', companyId: 'comp-1' } }, assignments: [],
        });
        mockPrisma.part.findMany
            .mockResolvedValueOnce(Array.from({ length: PART_SCAN_BATCH_SIZE }, (_, i) => part(`p-${i}`)))
            .mockResolvedValueOnce([part('p-last')])
            .mockResolvedValueOnce([]);
        mockPrisma.user.findMany.mockResolvedValue([]);
        mockPrisma.notification.findMany.mockResolvedValue([]);

        await checkMaintenanceNotifications();

        const calls = mockPrisma.part.findMany.mock.calls.map(([arg]: PartScanArgs[]) => arg);
        expect(calls).toHaveLength(3);
        expect(calls[0].where.system.facility).toMatchObject({ deletedAt: null, isActive: true });
        expect(calls[0].take).toBe(PART_SCAN_BATCH_SIZE);
        expect(calls[1].cursor).toEqual({ id: `p-${PART_SCAN_BATCH_SIZE - 1}` });
    });

    it('skips parts with no assigned users and no admins', async () => {
        const pastDate = new Date('2026-02-20T00:00:00Z');

        mockPrisma.part.findMany
            .mockResolvedValueOnce([
                {
                    id: 'part-no-users',
                    name: 'Orphan Part',
                    nextMaintenanceDate: pastDate,
                    warningDaysBefore: 7,
                    system: {
                        name: 'Sys',
                        facility: { name: 'Fac', companyId: 'comp-none', company: {} },
                    },
                    assignments: [],
                },
            ])
            .mockResolvedValueOnce([]);

        mockPrisma.user.findMany.mockResolvedValue([]);

        await checkMaintenanceNotifications();

        expect(mockPrisma.notification.createMany).not.toHaveBeenCalled();
    });
});

// =====================================================================
// notifications.ts — notifyMaintenanceReview
// =====================================================================
describe('notifyMaintenanceReview', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('sends approved notification', async () => {
        mockPrisma.maintenanceRecord.findUnique.mockResolvedValue({
            id: 'mr-1',
            performedById: 'user-performer',
            part: {
                name: 'Valve',
                system: {
                    facility: { name: 'Ship X', companyId: 'comp-x' },
                },
            },
        });
        mockPrisma.notification.create.mockResolvedValue({ id: 'n-approve' });

        await notifyMaintenanceReview('mr-1', 'APPROVED', 'Captain Smith');

        expect(mockPrisma.notification.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                userId: 'user-performer',
                type: 'MAINTENANCE_APPROVED',
                title: 'Approved: Valve',
                companyId: 'comp-x',
            }),
        });
    });

    it('sends rejected notification', async () => {
        mockPrisma.maintenanceRecord.findUnique.mockResolvedValue({
            id: 'mr-2',
            performedById: 'user-performer',
            part: {
                name: 'Pump',
                system: {
                    facility: { name: 'Ship Y', companyId: 'comp-y' },
                },
            },
        });
        mockPrisma.notification.create.mockResolvedValue({ id: 'n-reject' });

        await notifyMaintenanceReview('mr-2', 'REJECTED', 'Chief Engineer');

        expect(mockPrisma.notification.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                type: 'MAINTENANCE_REJECTED',
                title: 'Rejected: Pump',
            }),
        });
    });

    it('does nothing when record is not found', async () => {
        mockPrisma.maintenanceRecord.findUnique.mockResolvedValue(null);

        await notifyMaintenanceReview('nonexistent', 'APPROVED', 'Admin');

        expect(mockPrisma.notification.create).not.toHaveBeenCalled();
    });
});

// =====================================================================
// workOrderScheduler.ts — generatePlannedWorkOrders
// (idempotency, soft-delete and tenant behaviour against a real database:
//  workOrderScheduler.postgres.test.ts)
// =====================================================================
describe('generatePlannedWorkOrders', () => {
    const DUE_IN_2_DAYS = new Date('2026-02-24T00:00:00Z');

    function schedulerPart(overrides: {
        id?: string;
        companyId?: string;
        nextMaintenanceDate?: Date;
        warningDaysBefore?: number;
        system?: { id: string; name: string; facility: { id: string; name: string; companyId: string } };
        assignments?: Array<{ companyId: string; user: { id: string } }>;
    } = {}) {
        const companyId = overrides.companyId ?? 'comp-wo';
        return {
            id: 'p1',
            name: 'Pump Seal',
            companyId,
            nextMaintenanceDate: DUE_IN_2_DAYS,
            lastMaintenanceDate: new Date('2026-01-22'),
            maintenanceIntervalDays: 30,
            warningDaysBefore: 7,
            system: { id: 'sys1', name: 'Cooling', facility: { id: 'fac1', name: 'MV Atlantic', companyId } },
            assignments: [] as Array<{ companyId: string; user: { id: string } }>,
            ...overrides,
        };
    }

    beforeEach(() => {
        vi.clearAllMocks();
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-02-22T12:00:00Z'));
        mockPrisma.$transaction.mockImplementation(async (fn: (tx: typeof mockPrisma) => unknown) => fn(mockPrisma));
        mockPrisma.$executeRaw.mockResolvedValue(1);
        mockPrisma.$queryRaw.mockResolvedValue([]);
        // The part as re-read under the lock, and "no work order generated yet".
        mockPrisma.part.findFirst.mockResolvedValue({ nextMaintenanceDate: DUE_IN_2_DAYS });
        mockPrisma.workOrder.findFirst.mockResolvedValue(null);
        mockPrisma.workOrder.findMany.mockResolvedValue([]);
        mockPrisma.user.findMany.mockResolvedValue([{ id: 'admin-wo', companyId: 'comp-wo' }]);
        mockPrisma.workOrder.create.mockResolvedValue({ id: 'wo-new', workOrderNumber: 'WO-2026-0001' });
        mockPrisma.notification.createMany.mockResolvedValue({ count: 0 });
        mockPrisma.notification.create.mockResolvedValue({ id: 'notif-1' });
        mockGenerateWorkOrderNumber.mockResolvedValue('WO-2026-0001');
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('creates an OPEN work order for a part within the warning window and assigns the active assignee', async () => {
        mockPrisma.part.findMany.mockResolvedValue([
            schedulerPart({ assignments: [{ companyId: 'comp-wo', user: { id: 'tech-1' } }] }),
        ]);

        await generatePlannedWorkOrders();

        expect(mockPrisma.workOrder.create).toHaveBeenCalledTimes(1);
        const data = mockPrisma.workOrder.create.mock.calls[0][0].data;
        expect(data).toMatchObject({
            workOrderNumber: 'WO-2026-0001', type: 'PLANNED', assignedToId: 'tech-1', status: 'OPEN',
            companyId: 'comp-wo', createdById: 'admin-wo', partId: 'p1', scheduledDate: DUE_IN_2_DAYS,
        });
        // Assignee and admin each get a notification keyed to the same company.
        expect(mockPrisma.notification.create.mock.calls[0][0].data.companyId).toBe('comp-wo');
    });

    it('creates an OPEN, unassigned work order when no user is assigned, so a technician can take it', async () => {
        mockPrisma.part.findMany.mockResolvedValue([schedulerPart()]);

        await generatePlannedWorkOrders();

        const data = mockPrisma.workOrder.create.mock.calls[0][0].data;
        expect(data.status).toBe('OPEN');
        expect(data.assignedToId).toBeNull();
    });

    it('never assigns a user from another company', async () => {
        mockPrisma.part.findMany.mockResolvedValue([
            schedulerPart({ assignments: [{ companyId: 'other-company', user: { id: 'foreign-user' } }] }),
        ]);

        await generatePlannedWorkOrders();

        expect(mockPrisma.workOrder.create.mock.calls[0][0].data.assignedToId).toBeNull();
    });

    it('skips a part whose company disagrees with its facility company', async () => {
        mockPrisma.part.findMany.mockResolvedValue([schedulerPart({ companyId: 'comp-a',
            system: { id: 's', name: 'S', facility: { id: 'f', name: 'F', companyId: 'comp-b' } } })]);

        await generatePlannedWorkOrders();

        expect(mockPrisma.workOrder.create).not.toHaveBeenCalled();
    });

    it('skips a part that already has an open or awaiting-decision planned order', async () => {
        mockPrisma.part.findMany.mockResolvedValue([schedulerPart()]);
        mockPrisma.workOrder.findFirst.mockResolvedValue({ id: 'existing-wo', status: 'IN_PROGRESS', version: 1, dueDate: null });

        await generatePlannedWorkOrders();

        expect(mockPrisma.workOrder.create).not.toHaveBeenCalled();
        expect(mockPrisma.workOrder.findFirst.mock.calls[0][0].where).toEqual({
            companyId: 'comp-wo', partId: 'p1', deletedAt: null, type: 'PLANNED',
            OR: [
                { status: { in: ['DRAFT', 'OPEN', 'IN_PROGRESS', 'ON_HOLD'] } },
                { status: 'COMPLETED', maintenanceRecord: { companyId: 'comp-wo', status: 'PENDING' } },
            ],
        });
    });

    it('skips a date-due part whose planned order of this due date was cancelled', async () => {
        mockPrisma.part.findMany.mockResolvedValue([schedulerPart()]);
        mockPrisma.workOrder.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'cancelled-wo' });

        await generatePlannedWorkOrders();

        expect(mockPrisma.workOrder.create).not.toHaveBeenCalled();
        expect(mockPrisma.workOrder.findFirst.mock.calls[1][0].where).toEqual({
            companyId: 'comp-wo', partId: 'p1', deletedAt: null, type: 'PLANNED', status: 'CANCELLED', scheduledDate: DUE_IN_2_DAYS,
        });
    });

    it('skips a part whose due date moved (approval) between the batch read and the lock', async () => {
        mockPrisma.part.findMany.mockResolvedValue([schedulerPart()]);
        mockPrisma.part.findFirst.mockResolvedValue({ nextMaintenanceDate: new Date('2026-05-24T00:00:00Z') });

        await generatePlannedWorkOrders();

        expect(mockPrisma.workOrder.create).not.toHaveBeenCalled();
    });

    it('takes the per-part advisory lock before checking and creating', async () => {
        mockPrisma.part.findMany.mockResolvedValue([schedulerPart()]);
        const order: string[] = [];
        mockPrisma.$executeRaw.mockImplementation(async () => { order.push('lock'); return 1; });
        mockPrisma.workOrder.findFirst.mockImplementation(async () => { order.push('check'); return null; });
        mockPrisma.part.findFirst.mockImplementation(async () => { order.push('part'); return { nextMaintenanceDate: DUE_IN_2_DAYS }; });
        mockPrisma.workOrder.create.mockImplementation(async () => { order.push('create'); return { id: 'w', workOrderNumber: 'N' }; });

        await generatePlannedWorkOrders();

        // Open orders are read before the part: an approval committing in between cannot slip a duplicate through.
        expect(order).toEqual(['lock', 'check', 'part', 'check', 'create']);
    });

    it('reads parts in keyset-paginated batches', async () => {
        const full = Array.from({ length: PART_SCAN_BATCH_SIZE }, (_, i) =>
            schedulerPart({ id: `p-far-${i}`, nextMaintenanceDate: new Date('2026-12-01T00:00:00Z') }));
        mockPrisma.part.findMany
            .mockResolvedValueOnce(full)
            .mockResolvedValueOnce([schedulerPart({ id: 'p-last' })]);

        await generatePlannedWorkOrders();

        expect(mockPrisma.part.findMany).toHaveBeenCalledTimes(2);
        const [first, second] = mockPrisma.part.findMany.mock.calls.map(([arg]: PartScanArgs[]) => arg);
        expect(first.take).toBe(PART_SCAN_BATCH_SIZE);
        expect(first.cursor).toBeUndefined();
        expect(second.cursor).toEqual({ id: `p-far-${PART_SCAN_BATCH_SIZE - 1}` });
        expect(second.skip).toBe(1);
        expect(mockPrisma.workOrder.create).toHaveBeenCalledTimes(1);
    });

    it('only scans live parts of active facilities of active, non-suspended companies', async () => {
        mockPrisma.part.findMany.mockResolvedValue([]);

        await generatePlannedWorkOrders();

        expect(mockPrisma.part.findMany.mock.calls[0][0].where).toMatchObject({
            deletedAt: null,
            system: { deletedAt: null, facility: { deletedAt: null, isActive: true, company: expect.objectContaining({ isActive: true, status: { not: 'suspended' } }) } },
        });
    });

    it('skips parts outside warning window', async () => {
        mockPrisma.part.findMany.mockResolvedValue([schedulerPart({ nextMaintenanceDate: new Date('2026-12-01T00:00:00Z') })]);

        await generatePlannedWorkOrders();

        expect(mockPrisma.workOrder.create).not.toHaveBeenCalled();
        expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    });

    it('sets CRITICAL priority for overdue parts', async () => {
        const pastDate = new Date('2026-02-10T00:00:00Z');
        mockPrisma.part.findMany.mockResolvedValue([schedulerPart({ nextMaintenanceDate: pastDate, warningDaysBefore: 14 })]);
        mockPrisma.part.findFirst.mockResolvedValue({ nextMaintenanceDate: pastDate });

        await generatePlannedWorkOrders();

        expect(mockPrisma.workOrder.create.mock.calls[0][0].data.priority).toBe('CRITICAL');
    });

    it('sets HIGH priority for parts due within 2 days', async () => {
        const soonDate = new Date('2026-02-23T00:00:00Z');
        mockPrisma.part.findMany.mockResolvedValue([schedulerPart({ nextMaintenanceDate: soonDate })]);
        mockPrisma.part.findFirst.mockResolvedValue({ nextMaintenanceDate: soonDate });

        await generatePlannedWorkOrders();

        expect(mockPrisma.workOrder.create.mock.calls[0][0].data.priority).toBe('HIGH');
    });

    it('skips part if no system admin exists', async () => {
        mockPrisma.part.findMany.mockResolvedValue([schedulerPart()]);
        mockPrisma.user.findMany.mockResolvedValue([]);

        await generatePlannedWorkOrders();

        expect(mockPrisma.workOrder.create).not.toHaveBeenCalled();
    });

    it('sends overdue work order notifications to assigned users, excluding deleted and archived-facility orders by query', async () => {
        mockPrisma.part.findMany.mockResolvedValue([]);
        mockPrisma.workOrder.findMany.mockResolvedValue([
            {
                id: 'wo-overdue-1', workOrderNumber: 'WO-2026-0050', title: 'Overdue Task',
                assignedToId: 'assigned-user', companyId: 'comp-od', facilityId: 'fac-od',
                assignedTo: { role: 'TECHNICIAN', facilityAssignments: [{ facilityId: 'fac-od' }] },
            },
        ]);
        mockPrisma.notification.findMany.mockResolvedValue([]);
        mockPrisma.notification.createMany.mockResolvedValue({ count: 1 });

        await generatePlannedWorkOrders();

        expect(mockPrisma.notification.createMany).toHaveBeenCalledWith({
            data: [expect.objectContaining({
                type: 'WORK_ORDER_OVERDUE', userId: 'assigned-user', companyId: 'comp-od',
                metadata: expect.objectContaining({ i18nKey: 'notifications.events.workOrderOverdue' }),
            })],
        });
        expect(mockPrisma.workOrder.findMany.mock.calls[0][0].where).toMatchObject({
            status: { in: ['OPEN', 'IN_PROGRESS'] },
            deletedAt: null,
            OR: [{ facilityId: null }, { facility: { isActive: true, deletedAt: null } }],
        });
    });

    it('notifies only assignees whose work order list shows the order, role by role, and only live users', async () => {
        mockPrisma.part.findMany.mockResolvedValue([]);
        const row = (id: string, facilityId: string | null, role: string, assigned: string[]) => ({
            id, workOrderNumber: id, title: `title ${id}`, assignedToId: `user-${id}`, companyId: 'comp-lost', facilityId,
            assignedTo: { role, facilityAssignments: assigned.map((f) => ({ facilityId: f })) },
        });
        mockPrisma.workOrder.findMany.mockResolvedValue([
            row('moved', 'fac-b', 'TECHNICIAN', ['fac-a']),
            row('kept', 'fac-a', 'MANAGER', ['fac-a']),
            row('admin', 'fac-b', 'ADMIN', []),
            row('nofac', null, 'TECHNICIAN', []),
            row('mgr-nofac', null, 'MANAGER', ['fac-a']),
            { ...row('gone', 'fac-a', 'TECHNICIAN', ['fac-a']), assignedTo: null },
        ]);
        mockPrisma.notification.findMany.mockResolvedValue([]);
        mockPrisma.notification.createMany.mockResolvedValue({ count: 3 });

        await generatePlannedWorkOrders();

        const sent = mockPrisma.notification.createMany.mock.calls[0][0].data.map((n: { metadata: { workOrderId: string } }) => n.metadata.workOrderId);
        // A MANAGER's list never shows facility-less orders, so neither does the notice.
        expect(sent).toEqual(['kept', 'admin', 'nofac']);
        expect(mockPrisma.workOrder.findMany.mock.calls[0][0].where.assignedTo).toEqual({ isActive: true, deletedAt: null });
    });

    it('does not duplicate overdue notification if already sent today', async () => {
        mockPrisma.part.findMany.mockResolvedValue([]);
        mockPrisma.workOrder.findMany.mockResolvedValue([
            { id: 'wo-dup', workOrderNumber: 'WO-2026-0060', title: 'Dup Task', assignedToId: 'dup-user', companyId: 'comp-dup', facilityId: null, assignedTo: { role: 'TECHNICIAN', facilityAssignments: [] } },
        ]);
        mockPrisma.notification.findMany.mockResolvedValue([{ userId: 'dup-user', metadata: { workOrderId: 'wo-dup' } }]);

        await generatePlannedWorkOrders();

        expect(mockPrisma.notification.createMany).not.toHaveBeenCalled();
    });

    it('repeats an overdue notice only once the earlier one was read and a day has passed', async () => {
        type Stored = { userId: string; type: string; isRead: boolean; createdAt: Date; metadata: { workOrderId: string } };
        const day = 86_400_000;
        const now = Date.now();
        const stored: Stored[] = [
            { userId: 'u1', type: 'WORK_ORDER_OVERDUE', isRead: false, createdAt: new Date(now - 3 * day), metadata: { workOrderId: 'wo-unread' } },
            { userId: 'u1', type: 'WORK_ORDER_OVERDUE', isRead: true, createdAt: new Date(now - 3 * day), metadata: { workOrderId: 'wo-read' } },
            { userId: 'u1', type: 'WORK_ORDER_OVERDUE', isRead: true, createdAt: new Date(now - 1000), metadata: { workOrderId: 'wo-today' } },
            { userId: 'u2', type: 'WORK_ORDER_OVERDUE', isRead: false, createdAt: new Date(now - 3 * day), metadata: { workOrderId: 'wo-moved' } },
        ];
        // Answer like the database: only rows that match type, user list and the OR of "today" / "unread".
        mockPrisma.notification.findMany.mockImplementation(async ({ where }: { where: { type: string; userId: { in: string[] }; OR: Array<{ createdAt?: { gte: Date }; isRead?: boolean }> } }) =>
            stored.filter((n) => n.type === where.type && where.userId.in.includes(n.userId)
                && where.OR.some((c) => (c.createdAt ? n.createdAt >= c.createdAt.gte : n.isRead === c.isRead))));
        const order = (id: string, userId: string) => ({
            id, workOrderNumber: id, title: id, assignedToId: userId, companyId: 'comp-od', facilityId: null,
            assignedTo: { role: 'TECHNICIAN', facilityAssignments: [] },
        });
        mockPrisma.part.findMany.mockResolvedValue([]);
        mockPrisma.workOrder.findMany.mockResolvedValue([
            order('wo-unread', 'u1'), order('wo-read', 'u1'), order('wo-today', 'u1'),
            order('wo-moved', 'u1'), order('wo-other', 'u1'),
        ]);
        mockPrisma.notification.createMany.mockResolvedValue({ count: 3 });

        await generatePlannedWorkOrders();

        const created = mockPrisma.notification.createMany.mock.calls[0][0].data
            .map((n: { metadata: { workOrderId: string } }) => n.metadata.workOrderId);
        // wo-unread: still unread, so no pile-up. wo-today: already sent today. The rest are new for u1:
        // wo-read (read earlier, day passed), wo-moved (the unread one belongs to the previous assignee u2), wo-other (new).
        expect(created).toEqual(['wo-read', 'wo-moved', 'wo-other']);
    });

    it('handles errors during work order creation gracefully', async () => {
        mockPrisma.part.findMany.mockResolvedValue([schedulerPart()]);
        mockGenerateWorkOrderNumber.mockRejectedValue(new Error('DB connection lost'));

        await expect(generatePlannedWorkOrders()).resolves.toBeUndefined();
    });

    it('handles empty parts list gracefully', async () => {
        mockPrisma.part.findMany.mockResolvedValue([]);

        await generatePlannedWorkOrders();

        expect(mockPrisma.workOrder.create).not.toHaveBeenCalled();
    });

    describe('language-neutral generated text (audit: titles were fixed English)', () => {
        beforeEach(() => {
            mockPrisma.part.findMany.mockResolvedValue([schedulerPart()]);
        });

        it('titles the order with the part name and the tenant maintenance type of its last approved record', async () => {
            mockPrisma.maintenanceRecord.findFirst.mockResolvedValue({
                approvedAt: new Date('2026-01-22T00:00:00Z'),
                maintenanceType: { name: 'Periyodik Bakım', companyId: 'comp-wo' },
            });

            await generatePlannedWorkOrders();

            expect(mockPrisma.workOrder.create.mock.calls[0][0].data.title).toBe('Pump Seal - Periyodik Bakım');
        });

        it('uses the part name alone without a type of this tenant, and a description of names, dates and units', async () => {
            mockPrisma.maintenanceRecord.findFirst.mockResolvedValue({
                approvedAt: new Date('2026-01-22T00:00:00Z'),
                maintenanceType: { name: 'Foreign', companyId: 'other-company' },
            });

            await generatePlannedWorkOrders();

            const data = mockPrisma.workOrder.create.mock.calls[0][0].data;
            expect(data.title).toBe('Pump Seal');
            expect(data.description).toBe('MV Atlantic › Cooling › Pump Seal\n2026-01-22 → 2026-02-24 (30 d)');
        });

        it('cuts an over-long title on whole characters with an ellipsis', async () => {
            mockPrisma.part.findMany.mockResolvedValue([schedulerPart({ name: `${'A'.repeat(253)}😀😀` } as never)]);
            mockPrisma.maintenanceRecord.findFirst.mockResolvedValue({
                maintenanceType: { name: 'Periodic', companyId: 'comp-wo' },
            });

            await generatePlannedWorkOrders();

            const title: string = mockPrisma.workOrder.create.mock.calls[0][0].data.title;
            expect(title.length).toBeLessThanOrEqual(255);
            expect(title).toBe(`${'A'.repeat(253)}…`);
        });

        it('adds the counter line for an hours-tracked part', async () => {
            const part = {
                ...schedulerPart(), runningHoursEnabled: true, currentRunningHours: 1490.4, nextMaintenanceHours: 1500,
                warningHoursBefore: 50, lastMaintenanceHours: 1000, maintenanceIntervalHours: 500,
            };
            mockPrisma.part.findMany.mockResolvedValue([part]);
            mockPrisma.maintenanceRecord.findFirst.mockResolvedValue(null);

            await generatePlannedWorkOrders();

            expect(mockPrisma.workOrder.create.mock.calls[0][0].data.description.split('\n')[2]).toBe('1490 h / 1500 h (500 h)');
        });
    });

    describe('due by running hours (audit finding 22)', () => {
        const FAR_DATE = new Date('2026-12-01T00:00:00Z');
        const hoursPart = (current: number, next: number | null = 1500, overrides: Record<string, unknown> = {}) => ({
            ...schedulerPart({ nextMaintenanceDate: FAR_DATE }),
            runningHoursEnabled: true,
            currentRunningHours: current,
            nextMaintenanceHours: next,
            warningHoursBefore: 50,
            ...overrides,
        });
        const live = (part: ReturnType<typeof hoursPart>) => ({
            nextMaintenanceDate: part.nextMaintenanceDate, warningDaysBefore: part.warningDaysBefore,
            runningHoursEnabled: part.runningHoursEnabled, currentRunningHours: part.currentRunningHours,
            nextMaintenanceHours: part.nextMaintenanceHours, warningHoursBefore: part.warningHoursBefore,
        });

        beforeEach(() => {
            mockPrisma.maintenanceRecord.findFirst.mockResolvedValue(null);
        });

        it('scans parts that have a date or an hours threshold', async () => {
            mockPrisma.part.findMany.mockResolvedValue([]);

            await generatePlannedWorkOrders();

            expect(mockPrisma.part.findMany.mock.calls[0][0].where.OR).toEqual([
                { nextMaintenanceDate: { not: null } },
                { runningHoursEnabled: true, nextMaintenanceHours: { not: null } },
            ]);
        });

        it('opens a CRITICAL planned order due now when the counter has passed the threshold', async () => {
            const part = hoursPart(1520);
            mockPrisma.part.findMany.mockResolvedValue([part]);
            mockPrisma.part.findFirst.mockResolvedValue(live(part));

            await generatePlannedWorkOrders();

            const data = mockPrisma.workOrder.create.mock.calls[0][0].data;
            expect(data).toMatchObject({ type: 'PLANNED', partId: 'p1', priority: 'CRITICAL', companyId: 'comp-wo' });
            expect(data.scheduledDate).toEqual(new Date('2026-02-22T12:00:00Z'));
            expect(data.dueDate).toEqual(new Date('2026-02-22T12:00:00Z'));
            expect(mockPrisma.notification.createMany.mock.calls[0][0].data[0].message).toContain('OVERDUE');
            expect(mockPrisma.notification.createMany.mock.calls[0][0].data[0].metadata).toMatchObject({
                i18nKey: 'notifications.events.plannedWorkOrderOverdue',
                i18nParams: { part: part.name },
            });
        });

        it('opens it warningHoursBefore early, like the calendar warning window, with the date as deadline', async () => {
            const part = hoursPart(1460);
            mockPrisma.part.findMany.mockResolvedValue([part]);
            mockPrisma.part.findFirst.mockResolvedValue(live(part));

            await generatePlannedWorkOrders();

            const data = mockPrisma.workOrder.create.mock.calls[0][0].data;
            expect(data.priority).toBe('MEDIUM');
            expect(data.dueDate).toEqual(FAR_DATE);
            expect(mockPrisma.notification.createMany.mock.calls[0][0].data[0].message).toContain('40 hours remaining');
        });

        it('does nothing while the counter is outside the warning window', async () => {
            mockPrisma.part.findMany.mockResolvedValue([hoursPart(1400)]);

            await generatePlannedWorkOrders();

            expect(mockPrisma.$transaction).not.toHaveBeenCalled();
        });

        it('ignores hours on a part whose tracking is off', async () => {
            mockPrisma.part.findMany.mockResolvedValue([hoursPart(1600, 1500, { runningHoursEnabled: false })]);

            await generatePlannedWorkOrders();

            expect(mockPrisma.$transaction).not.toHaveBeenCalled();
        });

        it('lets a cancellation keep an hours-only due part quiet for 14 days, then opens a new order', async () => {
            const part = hoursPart(1520);
            mockPrisma.part.findMany.mockResolvedValue([part]);
            mockPrisma.part.findFirst.mockResolvedValue(live(part));
            mockPrisma.workOrder.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'cancelled-wo' });

            await generatePlannedWorkOrders();

            expect(mockPrisma.workOrder.create).not.toHaveBeenCalled();
            expect(mockPrisma.workOrder.findFirst.mock.calls[1][0].where).toEqual({
                companyId: 'comp-wo', partId: 'p1', deletedAt: null, type: 'PLANNED', status: 'CANCELLED',
                auditTrail: { some: {
                    action: 'STATUS_CHANGE', oldValue: { in: ['OPEN', 'IN_PROGRESS'] }, newValue: 'CANCELLED',
                    createdAt: { gte: new Date('2026-02-08T12:00:00Z') },
                } },
            });

            // Older cancellations (the query finds none): a never-approved part still gets its order.
            vi.clearAllMocks();
            mockPrisma.workOrder.findFirst.mockResolvedValue(null);
            await generatePlannedWorkOrders();
            expect(mockPrisma.workOrder.create).toHaveBeenCalledTimes(1);
        });

        it('does not let a withdrawn draft (DRAFT to CANCELLED) start the hours cool-off', async () => {
            const part = hoursPart(1520);
            mockPrisma.part.findMany.mockResolvedValue([part]);
            mockPrisma.part.findFirst.mockResolvedValue(live(part));
            // Only an opened order's cancellation matches the cool-off query; a withdrawn draft does not.
            mockPrisma.workOrder.findFirst.mockImplementation(async (args: { where: { auditTrail?: { some: { oldValue?: { in: string[] } } } } }) => {
                const allowed = args.where.auditTrail?.some.oldValue?.in;
                if (!args.where.auditTrail) return null; // the open-order check: none open
                return allowed && !allowed.includes('DRAFT') ? null : { id: 'withdrawn-draft' };
            });

            await generatePlannedWorkOrders();

            expect(mockPrisma.workOrder.create).toHaveBeenCalledTimes(1);
        });

        it('keeps the date rule as it was: any order cancelled for this date, a draft included, covers the date cycle', async () => {
            const part = hoursPart(1460, 1500, { nextMaintenanceDate: DUE_IN_2_DAYS });
            mockPrisma.part.findMany.mockResolvedValue([part]);
            mockPrisma.part.findFirst.mockResolvedValue(live(part));
            mockPrisma.workOrder.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'cancelled-draft-for-date' });

            await generatePlannedWorkOrders();

            expect(mockPrisma.workOrder.findFirst.mock.calls[1][0].where).not.toHaveProperty('auditTrail');
            expect(mockPrisma.workOrder.create).not.toHaveBeenCalled();
        });

        it('keeps a date-due part covered by an order cancelled for this date while the hours are not reached', async () => {
            const part = hoursPart(1460, 1500, { nextMaintenanceDate: DUE_IN_2_DAYS });
            mockPrisma.part.findMany.mockResolvedValue([part]);
            mockPrisma.part.findFirst.mockResolvedValue(live(part));
            mockPrisma.workOrder.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'cancelled-for-date' });

            await generatePlannedWorkOrders();

            expect(mockPrisma.workOrder.findFirst.mock.calls[1][0].where).toEqual({
                companyId: 'comp-wo', partId: 'p1', deletedAt: null, type: 'PLANNED', status: 'CANCELLED', scheduledDate: DUE_IN_2_DAYS,
            });
            expect(mockPrisma.workOrder.create).not.toHaveBeenCalled();
        });

        it('no longer lets an old calendar cancellation cover a part whose counter reached its threshold', async () => {
            // Order for this date cancelled long ago, never approved; the counter now at 1000 of 1000.
            const part = hoursPart(1000, 1000, { nextMaintenanceDate: new Date('2026-02-01T00:00:00Z') });
            mockPrisma.part.findMany.mockResolvedValue([part]);
            mockPrisma.part.findFirst.mockResolvedValue(live(part));

            await generatePlannedWorkOrders();

            expect(mockPrisma.workOrder.findFirst.mock.calls[1][0].where).toEqual({
                companyId: 'comp-wo', partId: 'p1', deletedAt: null, type: 'PLANNED', status: 'CANCELLED',
                auditTrail: { some: {
                    action: 'STATUS_CHANGE', oldValue: { in: ['OPEN', 'IN_PROGRESS'] }, newValue: 'CANCELLED',
                    createdAt: { gte: new Date('2026-02-08T12:00:00Z') },
                } },
            });
            expect(mockPrisma.workOrder.create).toHaveBeenCalledTimes(1);
            expect(mockPrisma.workOrder.create.mock.calls[0][0].data.priority).toBe('CRITICAL');
        });

        it('opens an order due now for an hours-only part that has no calendar date', async () => {
            const part = hoursPart(1520, 1500, { nextMaintenanceDate: null });
            mockPrisma.part.findMany.mockResolvedValue([part]);
            mockPrisma.part.findFirst.mockResolvedValue(live(part));

            await generatePlannedWorkOrders();

            expect(mockPrisma.workOrder.create.mock.calls[0][0].data.dueDate).toEqual(new Date('2026-02-22T12:00:00Z'));
        });

        const earlyOrder = {
            id: 'early-wo', status: 'OPEN', version: 3, dueDate: FAR_DATE as Date | null, priority: 'MEDIUM', facilityId: 'fac1',
            assignedToId: 'tech-1', createdById: 'admin-wo', auditTrail: [] as Array<{ id: string }>,
        };

        it('brings the oldest not-started order to overdue once the counter reaches the threshold, and records it', async () => {
            const part = hoursPart(1500);
            mockPrisma.part.findMany.mockResolvedValue([part]);
            mockPrisma.part.findFirst.mockResolvedValue(live(part));
            mockPrisma.workOrder.findFirst.mockResolvedValueOnce({
                ...earlyOrder,
            });
            mockPrisma.workOrder.updateMany.mockResolvedValue({ count: 1 });

            await generatePlannedWorkOrders();

            const now = new Date('2026-02-22T12:00:00Z');
            expect(mockPrisma.workOrder.findFirst.mock.calls[0][0]).toMatchObject({
                orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
                select: expect.objectContaining({ auditTrail: { where: { action: 'ESCALATION' }, select: { id: true }, take: 1 } }),
            });
            expect(mockPrisma.workOrder.updateMany).toHaveBeenCalledWith({
                where: { id: 'early-wo', companyId: 'comp-wo', version: 3, status: 'OPEN', OR: [{ dueDate: null }, { dueDate: { gt: now } }] },
                // The version stays, so an offline phone's start at version 3 is still accepted.
                data: { dueDate: now, priority: 'CRITICAL' },
            });
            expect(mockPrisma.workOrderAudit.create).toHaveBeenCalledWith({
                data: expect.objectContaining({
                    workOrderId: 'early-wo', companyId: 'comp-wo', action: 'ESCALATION', changedById: null,
                    oldValue: 'MEDIUM', newValue: 'CRITICAL',
                    metadata: expect.objectContaining({
                        previousDueDate: FAR_DATE.toISOString(), newDueDate: now.toISOString(),
                        previousPriority: 'MEDIUM', newPriority: 'CRITICAL',
                    }),
                }),
            });
            expect(mockNotifyMobile).toHaveBeenCalledWith(expect.objectContaining({ workOrderId: 'early-wo', userIds: ['tech-1', 'admin-wo'] }));
            expect(mockPrisma.workOrder.create).not.toHaveBeenCalled();
        });

        it('key-shares the rows the change-feed trigger needs before it updates the order row', async () => {
            const part = hoursPart(1500);
            mockPrisma.part.findMany.mockResolvedValue([part]);
            mockPrisma.part.findFirst.mockResolvedValue(live(part));
            mockPrisma.workOrder.findFirst.mockResolvedValueOnce({ ...earlyOrder });
            const steps: string[] = [];
            mockPrisma.$queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
                steps.push(strings.join('?').replace(/\s+/g, ' '));
                return [];
            });
            mockPrisma.workOrder.updateMany.mockImplementation(async () => { steps.push('update order'); return { count: 1 }; });

            await generatePlannedWorkOrders();

            // Company, then the assignee and creator (sorted), then the facility, then the order row.
            expect(steps).toEqual([
                'SELECT "id" FROM "companies" WHERE "id" = ? FOR KEY SHARE',
                'SELECT "id" FROM "users" WHERE "id" IN (?) AND "companyId" = ? ORDER BY "id" FOR KEY SHARE',
                'SELECT "id" FROM "facilities" WHERE "id" = ? AND "companyId" = ? FOR KEY SHARE',
                'update order',
            ]);
            const [companyCall, userCall, facilityCall] = mockPrisma.$queryRaw.mock.calls;
            expect(companyCall.slice(1)).toEqual(['comp-wo']);
            expect((userCall[1] as { values: unknown[] }).values).toEqual(['admin-wo', 'tech-1']);
            expect(userCall[2]).toBe('comp-wo');
            expect(facilityCall.slice(1)).toEqual(['fac1', 'comp-wo']);
        });

        it('never escalates an order twice, so a due date set by hand afterwards stands', async () => {
            const part = hoursPart(1500);
            mockPrisma.part.findMany.mockResolvedValue([part]);
            mockPrisma.part.findFirst.mockResolvedValue(live(part));
            mockPrisma.workOrder.findFirst.mockResolvedValueOnce({
                ...earlyOrder, auditTrail: [{ id: 'earlier-escalation' }],
            });

            await generatePlannedWorkOrders();

            expect(mockPrisma.workOrder.updateMany).not.toHaveBeenCalled();
            expect(mockPrisma.workOrderAudit.create).not.toHaveBeenCalled();
        });

        it('checks the due date against a fresh clock, not the start of the run', async () => {
            const part = hoursPart(1500);
            mockPrisma.part.findMany.mockResolvedValue([part]);
            // A reading escalated the order at 12:10 while this run (started 12:00) was busy.
            mockPrisma.workOrder.findFirst.mockResolvedValueOnce({
                ...earlyOrder, dueDate: new Date('2026-02-22T12:10:00Z'),
            });
            mockPrisma.part.findFirst.mockImplementation(async () => {
                vi.setSystemTime(new Date('2026-02-22T12:20:00Z'));
                return live(part);
            });

            await generatePlannedWorkOrders();

            expect(mockPrisma.workOrder.updateMany).not.toHaveBeenCalled();
        });

        it('leaves started, already-late and warning-window orders as they are', async () => {
            const cases = [
                { part: hoursPart(1500), order: { status: 'IN_PROGRESS', dueDate: FAR_DATE } },
                { part: hoursPart(1500), order: { status: 'OPEN', dueDate: new Date('2026-02-01T00:00:00Z') } },
                { part: hoursPart(1470), order: { status: 'OPEN', dueDate: FAR_DATE } },
            ];
            for (const { part, order } of cases) {
                mockPrisma.part.findMany.mockResolvedValue([part]);
                mockPrisma.part.findFirst.mockResolvedValue(live(part));
                mockPrisma.workOrder.findFirst.mockResolvedValueOnce({
                    id: 'wo', version: 1, priority: 'LOW', facilityId: 'fac1', assignedToId: null, createdById: null, auditTrail: [], ...order,
                });

                await generatePlannedWorkOrders();
            }

            expect(mockPrisma.workOrder.updateMany).not.toHaveBeenCalled();
            expect(mockPrisma.workOrder.create).not.toHaveBeenCalled();
        });

        it('still escalates a scheduler order after a technician took it (OPEN, now assigned)', async () => {
            const part = hoursPart(1500);
            mockPrisma.part.findMany.mockResolvedValue([part]);
            mockPrisma.part.findFirst.mockResolvedValue(live(part));
            mockPrisma.workOrder.findFirst.mockResolvedValueOnce({ ...earlyOrder, status: 'OPEN', assignedToId: 'tech-took-it', version: 4 });
            mockPrisma.workOrder.updateMany.mockResolvedValue({ count: 1 });

            await generatePlannedWorkOrders();

            expect(mockPrisma.workOrder.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                where: expect.objectContaining({ id: 'early-wo', version: 4, status: 'OPEN' }),
                data: expect.objectContaining({ priority: 'CRITICAL' }),
            }));
            expect(mockNotifyMobile).toHaveBeenCalledWith(expect.objectContaining({ userIds: ['tech-took-it', 'admin-wo'] }));
        });

        it('keeps a draft a draft and writes no history when the escalation lost a concurrent edit', async () => {
            const part = hoursPart(1500);
            mockPrisma.part.findMany.mockResolvedValue([part]);
            mockPrisma.part.findFirst.mockResolvedValue(live(part));
            mockPrisma.workOrder.findFirst.mockResolvedValueOnce({
                ...earlyOrder, status: 'DRAFT', dueDate: null,
            });
            mockPrisma.workOrder.updateMany.mockResolvedValue({ count: 0 });

            await generatePlannedWorkOrders();

            expect(mockPrisma.workOrder.updateMany).toHaveBeenCalledTimes(1);
            expect(mockPrisma.workOrder.updateMany.mock.calls[0][0].data).not.toHaveProperty('status');
            expect(mockPrisma.workOrderAudit.create).not.toHaveBeenCalled();
            expect(mockNotifyMobile).not.toHaveBeenCalled();
        });

        it('skips the part when an approval moved the hours threshold before the lock', async () => {
            const part = hoursPart(1520);
            mockPrisma.part.findMany.mockResolvedValue([part]);
            mockPrisma.part.findFirst.mockResolvedValue({ ...live(part), nextMaintenanceHours: 2020 });

            await generatePlannedWorkOrders();

            expect(mockPrisma.workOrder.create).not.toHaveBeenCalled();
        });

        it('opens one order when date and hours are both due, at the more urgent priority', async () => {
            const part = hoursPart(1520, 1500, { nextMaintenanceDate: DUE_IN_2_DAYS });
            mockPrisma.part.findMany.mockResolvedValue([part]);
            mockPrisma.part.findFirst.mockResolvedValue(live(part));

            await generatePlannedWorkOrders();

            expect(mockPrisma.workOrder.create).toHaveBeenCalledTimes(1);
            const data = mockPrisma.workOrder.create.mock.calls[0][0].data;
            expect(data.priority).toBe('CRITICAL');
            expect(data.scheduledDate).toEqual(DUE_IN_2_DAYS);
        });

        it('runs the same rule for one part on demand', async () => {
            const part = hoursPart(1520);
            mockPrisma.part.findFirst
                .mockResolvedValueOnce(part)
                .mockResolvedValueOnce(live(part));

            const created = await generatePlannedWorkOrderForPart('comp-wo', 'p1');

            expect(created).toEqual({ id: 'wo-new', workOrderNumber: 'WO-2026-0001' });
            expect(mockPrisma.part.findFirst.mock.calls[0][0].where).toMatchObject({ id: 'p1', companyId: 'comp-wo', deletedAt: null });
            expect(mockPrisma.$executeRaw).toHaveBeenCalled();
        });

        it('returns null on demand for a part that is not schedulable', async () => {
            mockPrisma.part.findFirst.mockResolvedValueOnce(null);

            await expect(generatePlannedWorkOrderForPart('comp-wo', 'gone')).resolves.toBeNull();
            expect(mockPrisma.$transaction).not.toHaveBeenCalled();
        });
    });
});
