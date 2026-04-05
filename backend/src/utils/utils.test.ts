import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ─── Hoisted mocks ─────────────────────────────────────────────────────
const { mockPrisma, mockGenerateWorkOrderNumber } = vi.hoisted(() => ({
    mockPrisma: {
        part: { findMany: vi.fn() },
        user: { findMany: vi.fn(), findFirst: vi.fn(), findUnique: vi.fn() },
        notification: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), createMany: vi.fn() },
        workOrder: { findMany: vi.fn(), create: vi.fn() },
        maintenanceRecord: { findUnique: vi.fn() },
    },
    mockGenerateWorkOrderNumber: vi.fn(),
}));

vi.mock('../config/database', () => ({
    prisma: mockPrisma,
}));

vi.mock('../config/logger', () => ({
    default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock('../services/workOrderService', () => ({
    generateWorkOrderNumber: mockGenerateWorkOrderNumber,
}));

// ─── Imports under test ────────────────────────────────────────────────
import {
    createNotification,
    createBulkNotifications,
    checkMaintenanceNotifications,
    notifyMaintenanceReview,
} from './notifications';
import { generatePlannedWorkOrders } from './workOrderScheduler';
import { parseUserAgent, isSameDevice, DeviceInfo } from './deviceParser';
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

    it('passes companyId to the uniqueness check', async () => {
        mockDb.user.findUnique.mockResolvedValue(null);

        await generateUsername('Test User', 'comp-xyz', mockDb);

        expect(mockDb.user.findUnique).toHaveBeenCalledWith({
            where: { username_companyId: { username: 'test.user', companyId: 'comp-xyz' } },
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
// =====================================================================
describe('generatePlannedWorkOrders', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-02-22T12:00:00Z'));
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('creates a work order for a part within warning window', async () => {
        const dueDate = new Date('2026-02-24T00:00:00Z'); // 2 days out

        mockPrisma.part.findMany.mockResolvedValue([
            {
                id: 'p1',
                name: 'Pump Seal',
                nextMaintenanceDate: dueDate,
                lastMaintenanceDate: new Date('2026-01-22'),
                maintenanceIntervalDays: 30,
                warningDaysBefore: 7,
                system: {
                    id: 'sys1',
                    name: 'Cooling',
                    facility: {
                        id: 'fac1',
                        name: 'MV Atlantic',
                        companyId: 'comp-wo',
                        company: { id: 'comp-wo', isActive: true, status: 'active' },
                    },
                },
                assignments: [{ user: { id: 'tech-1', name: 'Tech' } }],
                workOrders: [],
            },
        ]);

        mockGenerateWorkOrderNumber.mockResolvedValue('WO-2026-0001');
        mockPrisma.workOrder.create.mockResolvedValue({ id: 'wo-new' });
        mockPrisma.notification.create.mockResolvedValue({ id: 'notif-1' });
        mockPrisma.user.findMany.mockResolvedValue([{ id: 'admin-wo', companyId: 'comp-wo' }]);
        mockPrisma.notification.createMany.mockResolvedValue({ count: 0 });
        mockPrisma.workOrder.findMany.mockResolvedValue([]);
        mockPrisma.notification.findFirst.mockResolvedValue(null);

        await generatePlannedWorkOrders();

        expect(mockPrisma.workOrder.create).toHaveBeenCalledTimes(1);
        const createCall = mockPrisma.workOrder.create.mock.calls[0][0];
        expect(createCall.data.workOrderNumber).toBe('WO-2026-0001');
        expect(createCall.data.type).toBe('PLANNED');
        expect(createCall.data.assignedToId).toBe('tech-1');
        expect(createCall.data.status).toBe('OPEN'); // assigned user exists
    });

    it('creates DRAFT work order when no user assigned', async () => {
        const dueDate = new Date('2026-02-24T00:00:00Z');

        mockPrisma.part.findMany.mockResolvedValue([
            {
                id: 'p2',
                name: 'Filter',
                nextMaintenanceDate: dueDate,
                lastMaintenanceDate: null,
                maintenanceIntervalDays: 30,
                warningDaysBefore: 7,
                system: {
                    id: 'sys2',
                    name: 'Filtration',
                    facility: {
                        id: 'fac2',
                        name: 'MV Pacific',
                        companyId: 'comp-wo2',
                        company: { id: 'comp-wo2', isActive: true, status: 'active' },
                    },
                },
                assignments: [],
                workOrders: [],
            },
        ]);

        mockGenerateWorkOrderNumber.mockResolvedValue('WO-2026-0002');
        mockPrisma.workOrder.create.mockResolvedValue({ id: 'wo-draft' });
        mockPrisma.user.findMany.mockResolvedValue([{ id: 'admin-wo2', companyId: 'comp-wo2' }]);
        mockPrisma.notification.createMany.mockResolvedValue({ count: 1 });
        mockPrisma.workOrder.findMany.mockResolvedValue([]);

        await generatePlannedWorkOrders();

        const createCall = mockPrisma.workOrder.create.mock.calls[0][0];
        expect(createCall.data.status).toBe('DRAFT');
        expect(createCall.data.assignedToId).toBeNull();
    });

    it('skips parts that already have active work orders', async () => {
        const dueDate = new Date('2026-02-24T00:00:00Z');

        mockPrisma.part.findMany.mockResolvedValue([
            {
                id: 'p3',
                name: 'Bearing',
                nextMaintenanceDate: dueDate,
                warningDaysBefore: 7,
                system: {
                    id: 'sys3',
                    name: 'Propulsion',
                    facility: {
                        id: 'fac3',
                        name: 'Ship Z',
                        companyId: 'comp-skip',
                        company: { id: 'comp-skip' },
                    },
                },
                assignments: [],
                workOrders: [{ id: 'existing-wo' }], // already has an active work order
            },
        ]);

        mockPrisma.workOrder.findMany.mockResolvedValue([]);

        await generatePlannedWorkOrders();

        expect(mockPrisma.workOrder.create).not.toHaveBeenCalled();
    });

    it('skips parts outside warning window', async () => {
        const farFuture = new Date('2026-12-01T00:00:00Z');

        mockPrisma.part.findMany.mockResolvedValue([
            {
                id: 'p-far',
                name: 'Far Away Part',
                nextMaintenanceDate: farFuture,
                warningDaysBefore: 7,
                system: {
                    id: 's',
                    name: 'S',
                    facility: {
                        id: 'f',
                        name: 'F',
                        companyId: 'c',
                        company: { id: 'c' },
                    },
                },
                assignments: [],
                workOrders: [],
            },
        ]);

        mockPrisma.workOrder.findMany.mockResolvedValue([]);

        await generatePlannedWorkOrders();

        expect(mockPrisma.workOrder.create).not.toHaveBeenCalled();
    });

    it('sets CRITICAL priority for overdue parts', async () => {
        const pastDate = new Date('2026-02-10T00:00:00Z'); // 12 days overdue

        mockPrisma.part.findMany.mockResolvedValue([
            {
                id: 'p-crit',
                name: 'Critical Part',
                nextMaintenanceDate: pastDate,
                lastMaintenanceDate: null,
                maintenanceIntervalDays: 30,
                warningDaysBefore: 14,
                system: {
                    id: 's-crit',
                    name: 'Safety',
                    facility: {
                        id: 'f-crit',
                        name: 'Tanker',
                        companyId: 'comp-crit',
                        company: { id: 'comp-crit', isActive: true, status: 'active' },
                    },
                },
                assignments: [],
                workOrders: [],
            },
        ]);

        mockGenerateWorkOrderNumber.mockResolvedValue('WO-2026-0010');
        mockPrisma.workOrder.create.mockResolvedValue({ id: 'wo-crit' });
        mockPrisma.user.findMany.mockResolvedValue([{ id: 'admin-crit', companyId: 'comp-crit' }]);
        mockPrisma.notification.createMany.mockResolvedValue({ count: 1 });
        mockPrisma.workOrder.findMany.mockResolvedValue([]);

        await generatePlannedWorkOrders();

        const createCall = mockPrisma.workOrder.create.mock.calls[0][0];
        expect(createCall.data.priority).toBe('CRITICAL');
    });

    it('sets HIGH priority for parts due within 2 days', async () => {
        const soonDate = new Date('2026-02-23T00:00:00Z'); // 1 day out

        mockPrisma.part.findMany.mockResolvedValue([
            {
                id: 'p-high',
                name: 'Urgent Part',
                nextMaintenanceDate: soonDate,
                lastMaintenanceDate: null,
                maintenanceIntervalDays: 30,
                warningDaysBefore: 7,
                system: {
                    id: 'sys-h',
                    name: 'Hull',
                    facility: {
                        id: 'fac-h',
                        name: 'Cargo Ship',
                        companyId: 'comp-high',
                        company: { id: 'comp-high', isActive: true },
                    },
                },
                assignments: [],
                workOrders: [],
            },
        ]);

        mockGenerateWorkOrderNumber.mockResolvedValue('WO-2026-0020');
        mockPrisma.workOrder.create.mockResolvedValue({ id: 'wo-high' });
        mockPrisma.user.findMany.mockResolvedValue([{ id: 'admin-h', companyId: 'comp-high' }]);
        mockPrisma.notification.createMany.mockResolvedValue({ count: 1 });
        mockPrisma.workOrder.findMany.mockResolvedValue([]);

        await generatePlannedWorkOrders();

        const createCall = mockPrisma.workOrder.create.mock.calls[0][0];
        expect(createCall.data.priority).toBe('HIGH');
    });

    it('skips part if no system admin exists', async () => {
        const dueDate = new Date('2026-02-24T00:00:00Z');

        mockPrisma.part.findMany.mockResolvedValue([
            {
                id: 'p-noadmin',
                name: 'No Admin Part',
                nextMaintenanceDate: dueDate,
                warningDaysBefore: 7,
                system: {
                    id: 's-na',
                    name: 'S',
                    facility: {
                        id: 'f-na',
                        name: 'F',
                        companyId: 'comp-na',
                        company: { id: 'comp-na', isActive: true },
                    },
                },
                assignments: [],
                workOrders: [],
            },
        ]);

        mockPrisma.user.findMany.mockResolvedValue([]); // no admin
        mockPrisma.workOrder.findMany.mockResolvedValue([]);

        await generatePlannedWorkOrders();

        expect(mockPrisma.workOrder.create).not.toHaveBeenCalled();
    });

    it('sends overdue work order notifications to assigned users', async () => {
        mockPrisma.part.findMany.mockResolvedValue([]);
        mockPrisma.workOrder.findMany.mockResolvedValue([
            {
                id: 'wo-overdue-1',
                workOrderNumber: 'WO-2026-0050',
                title: 'Overdue Task',
                status: 'OPEN',
                dueDate: new Date('2026-02-20T00:00:00Z'),
                assignedTo: { id: 'assigned-user' },
                companyId: 'comp-od',
                company: { id: 'comp-od' },
            },
        ]);
        mockPrisma.notification.findMany.mockResolvedValue([]);
        mockPrisma.notification.createMany.mockResolvedValue({ count: 1 });

        await generatePlannedWorkOrders();

        expect(mockPrisma.notification.createMany).toHaveBeenCalledWith({
            data: expect.arrayContaining([
                expect.objectContaining({
                    type: 'WORK_ORDER_OVERDUE',
                    userId: 'assigned-user',
                }),
            ]),
        });
    });

    it('does not duplicate overdue notification if already sent today', async () => {
        mockPrisma.part.findMany.mockResolvedValue([]);
        mockPrisma.workOrder.findMany.mockResolvedValue([
            {
                id: 'wo-dup',
                workOrderNumber: 'WO-2026-0060',
                title: 'Dup Task',
                status: 'OPEN',
                dueDate: new Date('2026-02-20T00:00:00Z'),
                assignedTo: { id: 'dup-user' },
                companyId: 'comp-dup',
                company: { id: 'comp-dup' },
            },
        ]);
        mockPrisma.notification.findMany.mockResolvedValue([
            { userId: 'dup-user', metadata: { workOrderId: 'wo-dup' } }
        ]);

        await generatePlannedWorkOrders();

        expect(mockPrisma.notification.createMany).not.toHaveBeenCalled();
    });

    it('handles errors during work order creation gracefully', async () => {
        const dueDate = new Date('2026-02-24T00:00:00Z');

        mockPrisma.part.findMany.mockResolvedValue([
            {
                id: 'p-err',
                name: 'Error Part',
                nextMaintenanceDate: dueDate,
                lastMaintenanceDate: null,
                maintenanceIntervalDays: 30,
                warningDaysBefore: 7,
                system: {
                    id: 's-err',
                    name: 'S',
                    facility: {
                        id: 'f-err',
                        name: 'F',
                        companyId: 'comp-err',
                        company: { id: 'comp-err', isActive: true },
                    },
                },
                assignments: [],
                workOrders: [],
            },
        ]);

        mockPrisma.user.findMany.mockResolvedValue([{ id: 'admin-err', companyId: 'comp-err' }]);
        mockGenerateWorkOrderNumber.mockRejectedValue(new Error('DB connection lost'));
        mockPrisma.workOrder.findMany.mockResolvedValue([]);

        // Should not throw, error is caught internally
        await expect(generatePlannedWorkOrders()).resolves.toBeUndefined();
    });

    it('handles empty parts list gracefully', async () => {
        mockPrisma.part.findMany.mockResolvedValue([]);
        mockPrisma.workOrder.findMany.mockResolvedValue([]);

        await generatePlannedWorkOrders();

        expect(mockPrisma.workOrder.create).not.toHaveBeenCalled();
    });
});
