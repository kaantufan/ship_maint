import { NotificationOutboxChannel, NotificationOutboxStatus, NotificationType, Prisma, UserRole } from '@prisma/client';
import { prisma } from '../config/database';
import { getTenantPrisma } from '../config/tenantPrisma';
import type { TenantPrismaClient } from '../config/tenantPrisma';
import logger from '../config/logger';
import {
    COMPANY_AUTHENTICATION_STATE_SELECT,
    isCompanyAuthenticationEligible,
    isUserAuthenticationEligible,
} from '../utils/userAuthorizationVersion';
import { checkExpiryStatus, DATE_DERIVED_CERTIFICATE_STATUSES } from './certificateService';
import { checkSurveyDueStatus, DATE_DERIVED_SURVEY_STATUSES } from './surveyService';

/** Tenants read per query, so memory stays bounded however many tenants exist. */
export const EXPIRY_COMPANY_BATCH_SIZE = 100;
/** Certificates or surveys read per query within one tenant. */
export const EXPIRY_REMINDER_BATCH_SIZE = 500;
/** Reminder steps in days before the expiry or due date; step 0 is "expired" / "overdue". */
export const EXPIRY_REMINDER_DAYS = [60, 30, 7] as const;
/**
 * The expired / overdue step is only for items that crossed the line in this many days.
 * Older ones are not reminded (the dashboard and list filters still show them). A recipient
 * added later gets only the steps that begin after they became a recipient (see recipientSince).
 */
export const EXPIRED_REMINDER_WINDOW_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;
const ADMIN_ROLES = [UserRole.ADMIN, UserRole.SUPER_ADMIN];

type ReminderPolicy = { eventType: string; notificationType: NotificationType; preferenceType: string };

/**
 * Outbox vocabulary for these reminders. Preference types are the ones the
 * /notification-preferences API accepts, so a user's IN_APP switch applies.
 */
const REMINDER_POLICIES: Record<string, ReminderPolicy> = {
    CERTIFICATE_EXPIRING: { eventType: 'CERTIFICATE_EXPIRING', notificationType: NotificationType.CERTIFICATE_EXPIRING, preferenceType: 'CERTIFICATE_EXPIRING' },
    CERTIFICATE_EXPIRED: { eventType: 'CERTIFICATE_EXPIRED', notificationType: NotificationType.CERTIFICATE_EXPIRED, preferenceType: 'CERTIFICATE_EXPIRING' },
    SURVEY_DUE: { eventType: 'SURVEY_DUE', notificationType: NotificationType.SURVEY_DUE, preferenceType: 'SURVEY_DUE' },
    SURVEY_OVERDUE: { eventType: 'SURVEY_OVERDUE', notificationType: NotificationType.SURVEY_OVERDUE, preferenceType: 'SURVEY_DUE' },
};

export function getExpiryReminderPolicy(eventType: string): ReminderPolicy | null {
    return Object.prototype.hasOwnProperty.call(REMINDER_POLICIES, eventType) ? REMINDER_POLICIES[eventType] : null;
}

/** Whole days left, rounded up like calculateCertificateStatus: negative only once a full day has passed. */
function daysLeft(date: Date, now: Date): number {
    return Math.ceil((date.getTime() - now.getTime()) / DAY_MS);
}

/**
 * The reminder step a date has reached, or null when it is further away than every step.
 * Only the nearest step is sent, so a first run never sends 60, 30 and 7 at once, and as
 * days only go down, a step already passed is never sent later.
 */
export function reminderStep(days: number): number | null {
    // days <= -30 is exactly "date <= now - 30 days", the queries' lower bound.
    if (days <= -EXPIRED_REMINDER_WINDOW_DAYS) return null;
    if (days < 0) return 0;
    const reached = EXPIRY_REMINDER_DAYS.filter((step) => days <= step);
    return reached.length > 0 ? Math.min(...reached) : null;
}

/**
 * since: steps that began before this moment are not sent to this person. null on a tenant's
 * first reminder run, so the people who are recipients at deployment get the current picture once.
 */
type Recipient = { id: string; name: string; since: Date | null };

/**
 * The moment an item entered a step: days <= step holds from date - step days on; the
 * expired step (days < 0) from one day after the date. Same rule as daysLeft/reminderStep.
 */
export function stepStart(date: Date, step: number): Date {
    return new Date(date.getTime() + (step === 0 ? DAY_MS : -step * DAY_MS));
}

/**
 * The fields isUserAuthenticationEligible reads, so an invitation not yet accepted gets nothing,
 * except the password hash: it only matters for a PENDING account, and PASSWORD_SET_WHERE keeps
 * such an account only when the hash is set, so the job never loads a hash.
 */
const RECIPIENT_SELECT = {
    id: true, name: true, status: true, role: true, invitedById: true,
    emailVerified: true, createdAt: true, isActive: true, deletedAt: true, mobileDeletionRequestedAt: true,
} as const;
const PASSWORD_SET_WHERE = {
    OR: [{ status: { not: 'PENDING' } }, { passwordHash: { not: '' } }],
} satisfies Prisma.UserWhereInput;

type EligibilityState = Parameters<typeof isUserAuthenticationEligible>[0];

function eligibleRecipient<T extends Omit<EligibilityState, 'passwordHash'> & { id: string; name: string }>(
    user: T,
    since: Date | null,
): Recipient[] {
    // Any non-empty value: the query already required a set hash wherever it decides.
    return isUserAuthenticationEligible({ ...user, passwordHash: 'set' })
        ? [{ id: user.id, name: user.name, since }]
        : [];
}
type ReminderItem = {
    kind: 'certificate' | 'survey';
    id: string;
    facilityId: string;
    facilityName: string;
    date: Date;
    name: string;
    surveyType?: string;
};

function reminderRows(
    companyId: string,
    item: ReminderItem,
    recipients: Recipient[],
    now: Date,
): Prisma.NotificationOutboxCreateManyInput[] {
    const days = daysLeft(item.date, now);
    const step = reminderStep(days);
    if (step === null || recipients.length === 0) return [];
    const started = stepStart(item.date, step);
    // A day of slack: steps start at the date's time of day (usually 00:00 UTC) but are sent at
    // 05:00, so someone who joined between the two still gets that day's step.
    const current = recipients.filter((recipient) => (
        !recipient.since || started.getTime() >= recipient.since.getTime() - DAY_MS
    ));
    if (current.length === 0) return [];
    const past = step === 0;
    const certificate = item.kind === 'certificate';
    const eventType = certificate
        ? (past ? 'CERTIFICATE_EXPIRED' : 'CERTIFICATE_EXPIRING')
        : (past ? 'SURVEY_OVERDUE' : 'SURVEY_DUE');
    const isoDay = item.date.toISOString().slice(0, 10);
    // English fallback; the web app renders i18nKey with i18nParams in the reader's language.
    const subject = `${item.name} (${item.facilityName})`;
    const title = certificate
        ? `${past ? 'Certificate expired' : 'Certificate expiring'}: ${item.name}`
        : `${past ? 'Survey overdue' : 'Survey due'}: ${item.name}`;
    const message = past
        ? `${subject} ${certificate ? 'expired' : 'was due'} on ${isoDay}.`
        : `${subject} ${certificate ? 'expires' : 'is due'} in ${days} days, on ${isoDay}.`;
    const i18nKey = `notifications.reminders.${certificate
        ? (past ? 'certificateExpired' : 'certificateExpiring')
        : (past ? 'surveyOverdue' : 'surveyDue')}`;
    // The date is part of the key: a changed expiry or due date starts a new reminder cycle.
    const domainEventId = `${item.kind}-expiry:${item.id}:${item.date.toISOString()}:${step}`;
    return current.map((recipient) => ({
        companyId,
        facilityId: item.facilityId,
        domainEventId,
        eventType,
        recipientId: recipient.id,
        recipientNameSnapshot: recipient.name,
        channel: NotificationOutboxChannel.IN_APP,
        actionUrl: `/${certificate ? 'certificates' : 'surveys'}/${item.id}`,
        title,
        message,
        payload: {
            i18nKey,
            i18nParams: {
                name: item.name,
                facility: item.facilityName,
                days,
                date: item.date.toISOString(),
                ...(item.surveyType ? { surveyType: item.surveyType } : {}),
            },
            [certificate ? 'certificateId' : 'surveyId']: item.id,
            reminderDays: step,
        },
        status: NotificationOutboxStatus.PENDING,
    }));
}

/**
 * Queues the in-app reminders a tenant's certificates and surveys have reached, for the
 * tenant's admins and the managers assigned to the vessel. The outbox unique key
 * (domainEventId, recipientId, channel) makes each step land once per person, however often
 * this runs; the outbox drain then applies recipient scope and notification preferences.
 */
export async function enqueueCompanyExpiryReminders(
    db: TenantPrismaClient,
    companyId: string,
    now = new Date(),
): Promise<number> {
    // A tenant with no reminder row yet is on its first run: no late-recipient rule then.
    const firstRun = !(await db.notificationOutbox.findFirst({
        where: { companyId, eventType: { in: Object.keys(REMINDER_POLICIES) } },
        select: { id: true },
    }));
    // shortcut: an admin counts from account creation and a manager from the vessel assignment;
    // no timestamp exists for a promotion, reactivation or accepted invitation, so those count
    // from creation too. A dated role/activation history would tighten this.
    const admins: Recipient[] = (await db.user.findMany({
        where: { companyId, role: { in: ADMIN_ROLES }, isActive: true, deletedAt: null, ...PASSWORD_SET_WHERE },
        select: RECIPIENT_SELECT,
    })).flatMap((user) => eligibleRecipient(user, firstRun ? null : user.createdAt));
    const managersByFacility = new Map<string, Recipient[]>();
    const horizon = new Date(now.getTime() + Math.max(...EXPIRY_REMINDER_DAYS) * DAY_MS);
    const dateWindow = { gt: new Date(now.getTime() - EXPIRED_REMINDER_WINDOW_DAYS * DAY_MS), lte: horizon };
    const liveFacility = { deletedAt: null, isActive: true };
    let queued = 0;

    const send = async (items: ReminderItem[]) => {
        const missing = [...new Set(items.map((item) => item.facilityId))].filter((id) => !managersByFacility.has(id));
        if (missing.length > 0) {
            const assignments = await db.facilityAssignment.findMany({
                where: {
                    companyId,
                    facilityId: { in: missing },
                    user: { role: UserRole.MANAGER, isActive: true, deletedAt: null, ...PASSWORD_SET_WHERE },
                },
                select: { facilityId: true, createdAt: true, user: { select: RECIPIENT_SELECT } },
            });
            for (const id of missing) managersByFacility.set(id, []);
            for (const assignment of assignments) {
                managersByFacility.get(assignment.facilityId)!
                    .push(...eligibleRecipient(assignment.user, firstRun ? null : assignment.createdAt));
            }
        }
        const rows = items.flatMap((item) => {
            // First entry wins, so an admin who is also assigned keeps the admin (earlier) start.
            const recipients = new Map<string, Recipient>();
            for (const user of [...admins, ...managersByFacility.get(item.facilityId)!]) {
                if (!recipients.has(user.id)) recipients.set(user.id, user);
            }
            return reminderRows(companyId, item, [...recipients.values()], now);
        });
        if (rows.length === 0) return;
        const { count } = await db.notificationOutbox.createMany({ data: rows, skipDuplicates: true });
        queued += count;
    };

    let cursor: string | undefined;
    for (;;) {
        // Keyset paging by id: a deleted cursor row cannot end the walk early.
        const certificates = await db.certificate.findMany({
            where: {
                companyId,
                ...(cursor ? { id: { gt: cursor } } : {}),
                status: { in: DATE_DERIVED_CERTIFICATE_STATUSES },
                expiryDate: dateWindow,
                facility: liveFacility,
            },
            select: { id: true, name: true, expiryDate: true, facilityId: true, facility: { select: { name: true } } },
            orderBy: { id: 'asc' },
            take: EXPIRY_REMINDER_BATCH_SIZE,
        });
        if (certificates.length === 0) break;
        cursor = certificates[certificates.length - 1].id;
        await send(certificates.map((cert) => ({
            kind: 'certificate' as const,
            id: cert.id,
            facilityId: cert.facilityId,
            facilityName: cert.facility.name,
            date: cert.expiryDate,
            name: cert.name,
        })));
        if (certificates.length < EXPIRY_REMINDER_BATCH_SIZE) break;
    }

    let surveyCursor: string | undefined;
    for (;;) {
        const surveys = await db.survey.findMany({
            where: {
                companyId,
                ...(surveyCursor ? { id: { gt: surveyCursor } } : {}),
                status: { in: DATE_DERIVED_SURVEY_STATUSES },
                dueDate: dateWindow,
                facility: liveFacility,
            },
            select: { id: true, surveyType: true, description: true, dueDate: true, facilityId: true, facility: { select: { name: true } } },
            orderBy: { id: 'asc' },
            take: EXPIRY_REMINDER_BATCH_SIZE,
        });
        if (surveys.length === 0) break;
        surveyCursor = surveys[surveys.length - 1].id;
        await send(surveys.map((survey) => ({
            kind: 'survey' as const,
            id: survey.id,
            facilityId: survey.facilityId,
            facilityName: survey.facility.name,
            date: survey.dueDate,
            name: survey.description?.trim() || survey.surveyType,
            surveyType: survey.surveyType,
        })));
        if (surveys.length < EXPIRY_REMINDER_BATCH_SIZE) break;
    }

    return queued;
}

export type CompanyExpiryResult = { certificates: number; surveys: number; reminders: number };

/** One tenant: every query goes through that tenant's scoped client. */
export async function runCompanyExpiryCheck(companyId: string, now = new Date()): Promise<CompanyExpiryResult> {
    const db = getTenantPrisma(companyId);
    const certificates = await checkExpiryStatus(db, companyId, now);
    const surveys = await checkSurveyDueStatus(db, companyId, now);
    const reminders = await enqueueCompanyExpiryReminders(db, companyId, now);
    return { certificates, surveys, reminders };
}

/**
 * Daily job: moves certificate and survey statuses to what their dates imply and queues
 * the reminders they have reached, for every live tenant. A failing tenant is logged and
 * skipped; the run still throws at the end so pg-boss records the failure (and retries;
 * every step is idempotent).
 */
export async function runExpiryCheck(now = new Date(), signal?: AbortSignal) {
    const totals = { companies: 0, failedCompanies: 0, certificates: 0, surveys: 0, reminders: 0 };
    let cursor: string | undefined;
    for (;;) {
        const page = await prisma.company.findMany({
            where: cursor ? { id: { gt: cursor } } : {},
            select: { id: true, ...COMPANY_AUTHENTICATION_STATE_SELECT },
            orderBy: { id: 'asc' },
            take: EXPIRY_COMPANY_BATCH_SIZE,
        });
        if (page.length === 0) break;
        cursor = page[page.length - 1].id;

        // Same rule as sign-in: active, not suspended, subscription and trial not ended.
        for (const company of page.filter((candidate) => isCompanyAuthenticationEligible(candidate, now))) {
            if (signal?.aborted) {
                throw new Error(`Expiry check stopped after ${totals.companies} tenants: the job timed out`);
            }
            totals.companies += 1;
            try {
                const result = await runCompanyExpiryCheck(company.id, now);
                totals.certificates += result.certificates;
                totals.surveys += result.surveys;
                totals.reminders += result.reminders;
            } catch (error) {
                totals.failedCompanies += 1;
                logger.error('Expiry check failed for tenant', { companyId: company.id, error });
            }
        }
        if (page.length < EXPIRY_COMPANY_BATCH_SIZE) break;
    }

    logger.info('Expiry check finished', totals);
    if (totals.failedCompanies > 0) {
        throw new Error(`Expiry check failed for ${totals.failedCompanies} of ${totals.companies} tenants`);
    }
    return totals;
}
