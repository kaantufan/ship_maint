import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CertificateStatus, NotificationOutboxChannel, NotificationOutboxStatus, SurveyStatus, UserRole } from '@prisma/client';

const mocks = vi.hoisted(() => ({
    companyFindMany: vi.fn(),
    getTenantPrisma: vi.fn(),
    checkExpiryStatus: vi.fn(),
    checkSurveyDueStatus: vi.fn(),
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('../config/database', () => ({ prisma: { company: { findMany: mocks.companyFindMany } } }));
vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: mocks.getTenantPrisma }));
vi.mock('../config/logger', () => ({ default: mocks.logger }));
vi.mock('./certificateService', async (importOriginal) => ({
    ...(await importOriginal<typeof import('./certificateService')>()),
    checkExpiryStatus: mocks.checkExpiryStatus,
}));
vi.mock('./surveyService', async (importOriginal) => ({
    ...(await importOriginal<typeof import('./surveyService')>()),
    checkSurveyDueStatus: mocks.checkSurveyDueStatus,
}));

import {
    EXPIRY_COMPANY_BATCH_SIZE,
    EXPIRY_REMINDER_BATCH_SIZE,
    enqueueCompanyExpiryReminders,
    getExpiryReminderPolicy,
    reminderStep,
    runCompanyExpiryCheck,
    stepStart,
    runExpiryCheck,
} from './expiryReminderService';

const DAY = 24 * 60 * 60 * 1000;
const now = new Date('2026-11-29T05:00:00.000Z');
const inDays = (days: number) => new Date(now.getTime() + days * DAY);
const companies = (count: number, offset = 0) => Array.from({ length: count }, (_, index) => ({
    id: `company-${offset + index}`, isActive: true, status: 'active', subscriptionEndDate: null, trialEndsAt: null,
}));

// A signed-in user as isUserAuthenticationEligible sees it.
const person = (id: string, name: string, overrides: Record<string, unknown> = {}) => ({
    id, name, status: 'APPROVED', role: UserRole.ADMIN, invitedById: null, passwordHash: 'hash',
    emailVerified: true, createdAt: new Date('2026-08-01T00:00:00.000Z'), isActive: true, deletedAt: null,
    mobileDeletionRequestedAt: null, ...overrides,
});
const admin = person('admin-1', 'Owner');
const manager = person('manager-1', 'Chief Engineer', { role: UserRole.MANAGER });

function certificate(id: string, expiryDate: Date, facilityId = 'facility-1') {
    return { id, name: `Cert ${id}`, expiryDate, facilityId, facility: { name: `Vessel ${facilityId}` } };
}

function tenantDb(overrides: Record<string, unknown> = {}) {
    return {
        user: { findMany: vi.fn().mockResolvedValue([admin]) },
        facilityAssignment: { findMany: vi.fn().mockResolvedValue([{ facilityId: 'facility-1', user: manager }]) },
        certificate: { findMany: vi.fn().mockResolvedValue([]) },
        survey: { findMany: vi.fn().mockResolvedValue([]) },
        notificationOutbox: {
            // null: the tenant has no reminder row yet, i.e. its first run.
            findFirst: vi.fn().mockResolvedValue(null),
            createMany: vi.fn(async ({ data }: { data: unknown[] }) => ({ count: data.length })),
        },
        ...overrides,
    };
}

type OutboxRow = Record<string, unknown>;
const queuedRows = (db: ReturnType<typeof tenantDb>): OutboxRow[] =>
    db.notificationOutbox.createMany.mock.calls.flatMap(([args]) => args.data as OutboxRow[]);

describe('reminderStep', () => {
    it('returns the nearest step reached: 60, 30, 7 days, then 0 once expired, for 30 days only', () => {
        expect([61, 60, 31, 30, 8, 7, 1, 0, -1, -29, -30, -400].map(reminderStep))
            .toEqual([null, 60, 60, 30, 30, 7, 7, 7, 0, 0, null, null]);
    });
});

describe('stepStart', () => {
    it('is the first instant at which reminderStep reaches the step', () => {
        const date = new Date('2027-01-15T00:00:00.000Z');
        const days = (at: Date) => Math.ceil((date.getTime() - at.getTime()) / DAY);
        for (const step of [60, 30, 7, 0]) {
            const start = stepStart(date, step);
            expect(reminderStep(days(start)), `step ${step} at start`).toBe(step);
            expect(reminderStep(days(new Date(start.getTime() - 1))), `step ${step} just before`).not.toBe(step);
        }
    });
});

describe('getExpiryReminderPolicy', () => {
    it('maps each reminder event to its notification type and an accepted preference type', () => {
        expect(getExpiryReminderPolicy('CERTIFICATE_EXPIRED')).toMatchObject({ notificationType: 'CERTIFICATE_EXPIRED', preferenceType: 'CERTIFICATE_EXPIRING' });
        expect(getExpiryReminderPolicy('SURVEY_OVERDUE')).toMatchObject({ notificationType: 'SURVEY_OVERDUE', preferenceType: 'SURVEY_DUE' });
        expect(getExpiryReminderPolicy('MATERIAL_REQUEST_APPROVED')).toBeNull();
        expect(getExpiryReminderPolicy('toString')).toBeNull();
    });
});

describe('enqueueCompanyExpiryReminders', () => {
    beforeEach(() => vi.clearAllMocks());

    it('queues one in-app row per reminder and person, keyed so a re-run adds nothing', async () => {
        const db = tenantDb();
        db.certificate.findMany.mockResolvedValueOnce([certificate('c-7', inDays(5.5)), certificate('c-60', inDays(45))]);

        const queued = await enqueueCompanyExpiryReminders(db as never, 'company-1', now);

        expect(queued).toBe(4);
        expect(db.notificationOutbox.createMany).toHaveBeenCalledWith(expect.objectContaining({ skipDuplicates: true }));
        const rows = queuedRows(db);
        expect(rows.map((row) => `${row.domainEventId}>${row.recipientId}`)).toEqual([
            `certificate-expiry:c-7:${inDays(5.5).toISOString()}:7>admin-1`,
            `certificate-expiry:c-7:${inDays(5.5).toISOString()}:7>manager-1`,
            `certificate-expiry:c-60:${inDays(45).toISOString()}:60>admin-1`,
            `certificate-expiry:c-60:${inDays(45).toISOString()}:60>manager-1`,
        ]);
        expect(rows[0]).toEqual({
            companyId: 'company-1',
            facilityId: 'facility-1',
            domainEventId: `certificate-expiry:c-7:${inDays(5.5).toISOString()}:7`,
            eventType: 'CERTIFICATE_EXPIRING',
            recipientId: 'admin-1',
            recipientNameSnapshot: 'Owner',
            channel: NotificationOutboxChannel.IN_APP,
            actionUrl: '/certificates/c-7',
            title: 'Certificate expiring: Cert c-7',
            message: `Cert c-7 (Vessel facility-1) expires in 6 days, on ${inDays(5.5).toISOString().slice(0, 10)}.`,
            payload: {
                i18nKey: 'notifications.reminders.certificateExpiring',
                i18nParams: { name: 'Cert c-7', facility: 'Vessel facility-1', days: 6, date: inDays(5.5).toISOString() },
                certificateId: 'c-7',
                reminderDays: 7,
            },
            status: NotificationOutboxStatus.PENDING,
        });
        expect(rows.every((row) => row.channel === NotificationOutboxChannel.IN_APP)).toBe(true);

        // A second run sees the same keys; the unique index drops them, so nothing new is counted.
        db.certificate.findMany.mockResolvedValueOnce([certificate('c-7', inDays(5.5))]);
        db.notificationOutbox.createMany.mockResolvedValueOnce({ count: 0 });
        await expect(enqueueCompanyExpiryReminders(db as never, 'company-1', now)).resolves.toBe(0);
    });

    it('reads only live, date-derived items of this tenant within the 60-day horizon', async () => {
        const db = tenantDb();

        await enqueueCompanyExpiryReminders(db as never, 'company-1', now);

        expect(db.user.findMany).toHaveBeenCalledWith({
            where: {
                companyId: 'company-1', role: { in: [UserRole.ADMIN, UserRole.SUPER_ADMIN] }, isActive: true, deletedAt: null,
                // A pending account counts only with a password set, decided in the query.
                OR: [{ status: { not: 'PENDING' } }, { passwordHash: { not: '' } }],
            },
            select: expect.objectContaining({ id: true, name: true, status: true }),
        });
        // The job never loads a password hash.
        expect(db.user.findMany.mock.calls[0][0].select).not.toHaveProperty('passwordHash');
        expect(db.certificate.findMany.mock.calls[0][0]).toMatchObject({
            where: {
                companyId: 'company-1',
                status: { in: [CertificateStatus.ACTIVE, CertificateStatus.EXPIRING_SOON, CertificateStatus.EXPIRED] },
                expiryDate: { gt: inDays(-30), lte: inDays(60) },
                facility: { deletedAt: null, isActive: true },
            },
            take: EXPIRY_REMINDER_BATCH_SIZE,
        });
        expect(db.survey.findMany.mock.calls[0][0]).toMatchObject({
            where: {
                companyId: 'company-1',
                status: { in: [SurveyStatus.SCHEDULED, SurveyStatus.DUE_SOON, SurveyStatus.OVERDUE] },
                dueDate: { gt: inDays(-30), lte: inDays(60) },
                facility: { deletedAt: null, isActive: true },
            },
        });
        expect(db.notificationOutbox.createMany).not.toHaveBeenCalled();
    });

    it('sends expired and overdue steps, names surveys, and asks only assigned managers of each vessel', async () => {
        const db = tenantDb({
            facilityAssignment: {
                findMany: vi.fn().mockResolvedValue([
                    { facilityId: 'facility-1', user: manager },
                    { facilityId: 'facility-1', user: admin },
                ]),
            },
        });
        db.certificate.findMany.mockResolvedValueOnce([certificate('c-old', inDays(-3)), certificate('c-2', inDays(-3), 'facility-2')]);
        db.survey.findMany.mockResolvedValueOnce([
            { id: 's-1', surveyType: 'ANNUAL', description: '  ', dueDate: inDays(-2), facilityId: 'facility-1', facility: { name: 'Vessel One' } },
            { id: 's-2', surveyType: 'SPECIAL', description: 'Hull', dueDate: inDays(20), facilityId: 'facility-1', facility: { name: 'Vessel One' } },
        ]);

        await enqueueCompanyExpiryReminders(db as never, 'company-1', now);

        expect(db.facilityAssignment.findMany).toHaveBeenCalledWith({
            where: {
                companyId: 'company-1',
                facilityId: { in: ['facility-1', 'facility-2'] },
                user: { role: UserRole.MANAGER, isActive: true, deletedAt: null, OR: [{ status: { not: 'PENDING' } }, { passwordHash: { not: '' } }] },
            },
            select: { facilityId: true, createdAt: true, user: { select: expect.objectContaining({ id: true, name: true, status: true }) } },
        });
        // Facilities already looked up are cached, so the survey batch asks for nothing new.
        expect(db.facilityAssignment.findMany).toHaveBeenCalledTimes(1);
        const rows = queuedRows(db);
        const byItem = (id: string) => rows.filter((row) => String(row.actionUrl).endsWith(`/${id}`));
        expect(byItem('c-old').map((row) => row.recipientId)).toEqual(['admin-1', 'manager-1']);
        expect(byItem('c-2').map((row) => row.recipientId)).toEqual(['admin-1']);
        expect(byItem('c-old')[0]).toMatchObject({
            eventType: 'CERTIFICATE_EXPIRED',
            title: 'Certificate expired: Cert c-old',
            message: `Cert c-old (Vessel facility-1) expired on ${inDays(-3).toISOString().slice(0, 10)}.`,
            payload: { i18nKey: 'notifications.reminders.certificateExpired', reminderDays: 0 },
        });
        expect(byItem('s-1')[0]).toMatchObject({
            eventType: 'SURVEY_OVERDUE',
            actionUrl: '/surveys/s-1',
            title: 'Survey overdue: ANNUAL',
            message: `ANNUAL (Vessel One) was due on ${inDays(-2).toISOString().slice(0, 10)}.`,
            payload: { i18nKey: 'notifications.reminders.surveyOverdue', i18nParams: { surveyType: 'ANNUAL' }, surveyId: 's-1' },
        });
        expect(byItem('s-2')[0]).toMatchObject({
            eventType: 'SURVEY_DUE',
            title: 'Survey due: Hull',
            payload: { i18nKey: 'notifications.reminders.surveyDue', i18nParams: { name: 'Hull', days: 20 }, reminderDays: 30 },
        });
    });

    it('sends no backlog on a first run: only items expired or overdue in the last 30 days', async () => {
        const db = tenantDb();
        // Even if an old item reached the producer, it would get no row.
        db.certificate.findMany.mockResolvedValueOnce([
            certificate('c-year-old', inDays(-365)),
            certificate('c-31-days', inDays(-31)),
            certificate('c-recent', inDays(-10)),
        ]);
        db.survey.findMany.mockResolvedValueOnce([
            { id: 's-old', surveyType: 'ANNUAL', description: null, dueDate: inDays(-200), facilityId: 'facility-1', facility: { name: 'Vessel One' } },
        ]);

        await enqueueCompanyExpiryReminders(db as never, 'company-1', now);

        expect(new Set(queuedRows(db).map((row) => row.actionUrl))).toEqual(new Set(['/certificates/c-recent']));
    });

    it('gives a recipient added later only the steps that begin after they joined', async () => {
        const items = () => [certificate('c-old', inDays(-90)), certificate('c-soon', inDays(20)), certificate('c-next', inDays(37))];
        const first = tenantDb();
        first.certificate.findMany.mockResolvedValueOnce(items());
        await enqueueCompanyExpiryReminders(first as never, 'company-1', now);
        // The first run gives the people already there the current picture.
        expect(queuedRows(first).filter((row) => row.recipientId === 'admin-1').map((row) => row.actionUrl))
            .toEqual(['/certificates/c-soon', '/certificates/c-next']);

        // A week later: reminders exist, and an admin and a manager joined yesterday.
        const later = now.getTime() + 7 * DAY;
        const joined = new Date(later - DAY);
        const db = tenantDb({
            user: { findMany: vi.fn().mockResolvedValue([admin, person('admin-new', 'New Admin', { createdAt: joined })]) },
            facilityAssignment: {
                findMany: vi.fn().mockResolvedValue([
                    { facilityId: 'facility-1', createdAt: joined, user: person('manager-new', 'New Manager', { role: UserRole.MANAGER }) },
                    // An admin also assigned to the vessel keeps the start of their admin account.
                    { facilityId: 'facility-1', createdAt: joined, user: admin },
                ]),
            },
        });
        db.notificationOutbox.findFirst.mockResolvedValue({ id: 'earlier-reminder' });
        db.certificate.findMany.mockResolvedValueOnce(items());
        await enqueueCompanyExpiryReminders(db as never, 'company-1', new Date(later));

        const byRecipient = (id: string) => queuedRows(db).filter((row) => row.recipientId === id).map((row) => row.actionUrl);
        // c-soon entered its 30-day step 16 days before they joined; c-next entered it today.
        expect(byRecipient('admin-new')).toEqual(['/certificates/c-next']);
        expect(byRecipient('manager-new')).toEqual(['/certificates/c-next']);
        expect(byRecipient('admin-1')).toEqual(['/certificates/c-soon', '/certificates/c-next']);
        expect(db.notificationOutbox.findFirst).toHaveBeenCalledWith({
            where: { companyId: 'company-1', eventType: { in: ['CERTIFICATE_EXPIRING', 'CERTIFICATE_EXPIRED', 'SURVEY_DUE', 'SURVEY_OVERDUE'] } },
            select: { id: true },
        });
    });

    it('still gives the step of that day to someone who joined after it started but before the 05:00 run', async () => {
        // c-1 enters its 30-day step at 00:00 UTC today (expiry 00:00 UTC in 30 days).
        const midnight = new Date('2026-11-29T00:00:00.000Z');
        const run = new Date('2026-11-29T05:00:00.000Z');
        const db = tenantDb({
            user: {
                findMany: vi.fn().mockResolvedValue([
                    person('admin-0300', 'Joined 03:00', { createdAt: new Date('2026-11-29T03:00:00.000Z') }),
                    person('admin-late', 'Joined a day and a minute later', { createdAt: new Date(midnight.getTime() + DAY + 60_000) }),
                ]),
            },
            facilityAssignment: { findMany: vi.fn().mockResolvedValue([]) },
        });
        db.notificationOutbox.findFirst.mockResolvedValue({ id: 'earlier-reminder' });
        db.certificate.findMany.mockResolvedValueOnce([certificate('c-1', new Date(midnight.getTime() + 30 * DAY))]);

        await enqueueCompanyExpiryReminders(db as never, 'company-1', run);

        expect(queuedRows(db).map((row) => row.recipientId)).toEqual(['admin-0300']);
    });

    it('skips people who cannot sign in, such as an invitation not yet accepted', async () => {
        const db = tenantDb({
            user: {
                findMany: vi.fn().mockResolvedValue([
                    admin,
                    person('invited-admin', 'Invited', { status: 'PENDING', invitedById: 'admin-1', passwordHash: '' }),
                ]),
            },
            facilityAssignment: {
                findMany: vi.fn().mockResolvedValue([
                    { facilityId: 'facility-1', user: person('invited-manager', 'Invited', { role: UserRole.MANAGER, status: 'PENDING', invitedById: 'admin-1', passwordHash: '' }) },
                    { facilityId: 'facility-1', user: manager },
                ]),
            },
        });
        db.certificate.findMany.mockResolvedValueOnce([certificate('c-1', inDays(3))]);

        await enqueueCompanyExpiryReminders(db as never, 'company-1', now);

        expect(queuedRows(db).map((row) => row.recipientId)).toEqual(['admin-1', 'manager-1']);
        expect(db.facilityAssignment.findMany.mock.calls[0][0].select.user.select).not.toHaveProperty('passwordHash');
    });

    it('keeps a self-registered pending admin the query found with a password set', async () => {
        // The row carries no hash: the query's passwordHash filter already decided it is set.
        const { passwordHash: _hash, ...owner } = person('owner-1', 'Owner', { status: 'PENDING', invitedById: null });
        const db = tenantDb({
            user: { findMany: vi.fn().mockResolvedValue([owner]) },
            facilityAssignment: { findMany: vi.fn().mockResolvedValue([]) },
        });
        db.certificate.findMany.mockResolvedValueOnce([certificate('c-1', inDays(3))]);

        await enqueueCompanyExpiryReminders(db as never, 'company-1', now);

        expect(queuedRows(db).map((row) => row.recipientId)).toEqual(['owner-1']);
    });

    it('pages through large tenants and skips items nobody can receive or that are not yet due', async () => {
        const full = Array.from({ length: EXPIRY_REMINDER_BATCH_SIZE }, (_, index) => certificate(`c-${index}`, inDays(90)));
        const db = tenantDb({ user: { findMany: vi.fn().mockResolvedValue([]) }, facilityAssignment: { findMany: vi.fn().mockResolvedValue([]) } });
        db.certificate.findMany.mockResolvedValueOnce(full).mockResolvedValueOnce([certificate('c-last', inDays(1))]);

        await expect(enqueueCompanyExpiryReminders(db as never, 'company-1', now)).resolves.toBe(0);

        expect(db.certificate.findMany).toHaveBeenCalledTimes(2);
        expect(db.certificate.findMany.mock.calls[1][0].where).toMatchObject({ id: { gt: `c-${EXPIRY_REMINDER_BATCH_SIZE - 1}` } });
        expect(db.certificate.findMany.mock.calls[1][0].cursor).toBeUndefined();
        expect(db.notificationOutbox.createMany).not.toHaveBeenCalled();
    });
});

describe('runCompanyExpiryCheck', () => {
    beforeEach(() => vi.clearAllMocks());

    it('updates statuses, then queues reminders, all through the tenant-scoped client', async () => {
        const db = tenantDb();
        db.certificate.findMany.mockResolvedValueOnce([certificate('c-1', inDays(2))]);
        mocks.getTenantPrisma.mockReturnValue(db);
        mocks.checkExpiryStatus.mockResolvedValue(2);
        mocks.checkSurveyDueStatus.mockResolvedValue(1);

        await expect(runCompanyExpiryCheck('company-a', now)).resolves.toEqual({ certificates: 2, surveys: 1, reminders: 2 });

        expect(mocks.getTenantPrisma).toHaveBeenCalledWith('company-a');
        expect(mocks.checkExpiryStatus).toHaveBeenCalledWith(db, 'company-a', now);
        expect(mocks.checkSurveyDueStatus).toHaveBeenCalledWith(db, 'company-a', now);
        expect(mocks.checkSurveyDueStatus.mock.invocationCallOrder[0])
            .toBeLessThan(db.certificate.findMany.mock.invocationCallOrder[0]);
    });
});

describe('runExpiryCheck', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.getTenantPrisma.mockImplementation(() => tenantDb());
        mocks.checkExpiryStatus.mockResolvedValue(1);
        mocks.checkSurveyDueStatus.mockResolvedValue(0);
    });

    it('pages through live tenants by id instead of loading them all', async () => {
        mocks.companyFindMany
            .mockResolvedValueOnce(companies(EXPIRY_COMPANY_BATCH_SIZE))
            .mockResolvedValueOnce(companies(1, EXPIRY_COMPANY_BATCH_SIZE));

        const totals = await runExpiryCheck(now);

        expect(totals).toMatchObject({ companies: EXPIRY_COMPANY_BATCH_SIZE + 1, failedCompanies: 0, certificates: EXPIRY_COMPANY_BATCH_SIZE + 1, reminders: 0 });
        expect(mocks.companyFindMany).toHaveBeenCalledTimes(2);
        const [first, second] = mocks.companyFindMany.mock.calls.map(([args]) => args);
        expect(first).toMatchObject({ take: EXPIRY_COMPANY_BATCH_SIZE, orderBy: { id: 'asc' }, select: { id: true, trialEndsAt: true } });
        expect(first.where.id).toBeUndefined();
        expect(second.where).toMatchObject({ id: { gt: `company-${EXPIRY_COMPANY_BATCH_SIZE - 1}` } });
        expect(second.cursor).toBeUndefined();
    });

    it('stops at the next tenant once pg-boss aborts a timed-out run', async () => {
        mocks.companyFindMany.mockResolvedValueOnce(companies(3));
        const controller = new AbortController();
        mocks.checkExpiryStatus.mockImplementationOnce(async () => { controller.abort(); return 1; });

        await expect(runExpiryCheck(now, controller.signal)).rejects.toThrow('stopped after 1 tenants');
        expect(mocks.checkExpiryStatus).toHaveBeenCalledTimes(1);
    });

    it('skips tenants that cannot sign in: inactive, suspended, subscription or trial ended', async () => {
        const [live, ...rest] = companies(5);
        mocks.companyFindMany.mockResolvedValueOnce([
            live,
            { ...rest[0], isActive: false },
            { ...rest[1], status: 'suspended' },
            { ...rest[2], subscriptionEndDate: new Date(now.getTime() - DAY) },
            { ...rest[3], status: 'trial', trialEndsAt: new Date(now.getTime() - DAY) },
        ]);

        await expect(runExpiryCheck(now)).resolves.toMatchObject({ companies: 1 });
        expect(mocks.getTenantPrisma.mock.calls.map(([id]) => id)).toEqual(['company-0']);
    });

    it('stops on an empty page', async () => {
        mocks.companyFindMany.mockResolvedValueOnce([]);
        await expect(runExpiryCheck(now)).resolves.toMatchObject({ companies: 0 });
        expect(mocks.checkExpiryStatus).not.toHaveBeenCalled();
    });

    it('keeps going when one tenant fails, then reports the failure', async () => {
        mocks.companyFindMany.mockResolvedValueOnce(companies(3));
        mocks.checkExpiryStatus
            .mockResolvedValueOnce(1)
            .mockRejectedValueOnce(new Error('tenant broken'))
            .mockResolvedValueOnce(1);

        await expect(runExpiryCheck(now)).rejects.toThrow('Expiry check failed for 1 of 3 tenants');

        expect(mocks.checkExpiryStatus).toHaveBeenCalledTimes(3);
        expect(mocks.logger.error).toHaveBeenCalledWith('Expiry check failed for tenant', expect.objectContaining({ companyId: 'company-1' }));
    });
});
