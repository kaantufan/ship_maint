import { describe, expect, it, vi } from 'vitest';
import { SurveyStatus } from '@prisma/client';

const tenantDb = vi.hoisted(() => ({
    survey: { count: vi.fn(), groupBy: vi.fn(), findMany: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
}));

vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: vi.fn(() => tenantDb) }));
vi.mock('../config/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import {
    checkSurveyDueStatus,
    deriveSurveyStatus,
    getSurveyById,
    getSurveyStats,
    listSurveys,
    surveyStatusWhere,
    updateSurvey,
    updateSurveyStatus,
} from './surveyService';

const DAY = 24 * 60 * 60 * 1000;
const now = new Date('2026-11-29T10:00:00.000Z');

describe('surveyStatusWhere', () => {
    it('splits due dates into overdue (a full day past), due soon (30 days) and scheduled', () => {
        expect(surveyStatusWhere(SurveyStatus.OVERDUE, now).dueDate).toEqual({ lte: new Date(now.getTime() - DAY) });
        expect(surveyStatusWhere(SurveyStatus.DUE_SOON, now).dueDate).toEqual({
            gt: new Date(now.getTime() - DAY),
            lte: new Date(now.getTime() + 30 * DAY),
        });
        expect(surveyStatusWhere(SurveyStatus.SCHEDULED, now).dueDate).toEqual({ gt: new Date(now.getTime() + 30 * DAY) });
    });

    it('leaves statuses people set (in progress, completed, postponed) to the stored value', () => {
        for (const status of [SurveyStatus.IN_PROGRESS, SurveyStatus.COMPLETED, SurveyStatus.POSTPONED]) {
            expect(surveyStatusWhere(status, now)).toEqual({ status });
        }
    });
});

describe('checkSurveyDueStatus', () => {
    it('moves only date-derived surveys of the tenant and counts the changes', async () => {
        const db = {
            survey: {
                updateMany: vi.fn()
                    .mockResolvedValueOnce({ count: 0 })
                    .mockResolvedValueOnce({ count: 2 })
                    .mockResolvedValueOnce({ count: 1 }),
            },
        };

        const updated = await checkSurveyDueStatus(db as never, 'company-1', now);

        expect(updated).toBe(3);
        expect(db.survey.updateMany).toHaveBeenCalledWith({
            where: {
                companyId: 'company-1',
                dueDate: { lte: new Date(now.getTime() - DAY) },
                status: { in: [SurveyStatus.SCHEDULED, SurveyStatus.DUE_SOON] },
            },
            data: { status: SurveyStatus.OVERDUE },
        });
        for (const [args] of db.survey.updateMany.mock.calls) {
            expect(args.where.companyId).toBe('company-1');
            expect(args.where.status.in).not.toContain(SurveyStatus.COMPLETED);
            expect(args.where.status.in).not.toContain(SurveyStatus.IN_PROGRESS);
            expect(args.where.status.in).not.toContain(SurveyStatus.POSTPONED);
        }
    });
});

describe('getSurveyStats', () => {
    it('counts overdue and due-soon surveys from the due date, whatever status the job last stored', async () => {
        tenantDb.survey.count.mockResolvedValueOnce(7).mockResolvedValueOnce(2).mockResolvedValueOnce(3);
        tenantDb.survey.groupBy
            .mockResolvedValueOnce([{ status: SurveyStatus.OVERDUE, _count: { status: 2 } }])
            .mockResolvedValueOnce([{ surveyType: 'ANNUAL', _count: { surveyType: 7 } }]);

        const stats = await getSurveyStats('company-1', 'facility-1');

        expect(stats).toEqual({ total: 7, byStatus: { OVERDUE: 2 }, byType: { ANNUAL: 7 }, overdue: 2, dueSoon: 3 });
        const [, overdue, dueSoon] = tenantDb.survey.count.mock.calls.map(([args]) => args.where);
        for (const where of [overdue, dueSoon]) {
            expect(where).toMatchObject({ companyId: 'company-1', facilityId: 'facility-1' });
            expect(where.status).toEqual({ in: [SurveyStatus.SCHEDULED, SurveyStatus.DUE_SOON, SurveyStatus.OVERDUE] });
        }
        expect(Object.keys(overdue.dueDate)).toEqual(['lte']);
        expect(Object.keys(dueSoon.dueDate)).toEqual(['gt', 'lte']);
    });
});

describe('deriveSurveyStatus', () => {
    it('gives exactly the status whose surveyStatusWhere range holds the due date', () => {
        const statuses = [SurveyStatus.SCHEDULED, SurveyStatus.DUE_SOON, SurveyStatus.OVERDUE];
        for (const offset of [-400, -1.0001, -1, -0.9999, 0, 29.9999, 30, 30.0001, 400]) {
            const dueDate = new Date(now.getTime() + offset * DAY);
            const inRange = statuses.filter((status) => {
                const range = surveyStatusWhere(status, now).dueDate as { lte?: Date; gt?: Date };
                return (range.lte === undefined || dueDate <= range.lte) && (range.gt === undefined || dueDate > range.gt);
            });
            expect(inRange, `offset ${offset}`).toEqual([deriveSurveyStatus(SurveyStatus.SCHEDULED, dueDate, now)]);
        }
        expect(deriveSurveyStatus(SurveyStatus.POSTPONED, new Date(now.getTime() - 10 * DAY), now)).toBe(SurveyStatus.POSTPONED);
    });
});

describe('survey reads show the date-derived status', () => {
    const overdueDue = new Date(Date.now() - 5 * DAY);

    it('lists and opens a stale SCHEDULED survey as OVERDUE, and filters by the same rule', async () => {
        tenantDb.survey.findMany.mockResolvedValue([
            { id: 's-1', status: SurveyStatus.SCHEDULED, dueDate: overdueDue },
            { id: 's-2', status: SurveyStatus.POSTPONED, dueDate: overdueDue },
        ]);
        tenantDb.survey.count.mockResolvedValue(2);

        const { surveys } = await listSurveys('company-1', { status: SurveyStatus.OVERDUE });

        expect(surveys.map((survey) => survey.status)).toEqual([SurveyStatus.OVERDUE, SurveyStatus.POSTPONED]);
        expect(tenantDb.survey.findMany.mock.calls.at(-1)![0].where).toMatchObject({
            companyId: 'company-1',
            status: { in: [SurveyStatus.SCHEDULED, SurveyStatus.DUE_SOON, SurveyStatus.OVERDUE] },
            dueDate: { lte: expect.any(Date) },
        });

        tenantDb.survey.findFirst.mockResolvedValueOnce({ id: 's-1', status: SurveyStatus.DUE_SOON, dueDate: overdueDue });
        await expect(getSurveyById('s-1', 'company-1')).resolves.toMatchObject({ status: SurveyStatus.OVERDUE });
        tenantDb.survey.findFirst.mockResolvedValueOnce(null);
        await expect(getSurveyById('missing', 'company-1')).resolves.toBeNull();
    });
});

describe('date-driven survey statuses are not a manual choice', () => {
    it('stores the status it is given; the route decides which ones a person may set', async () => {
        tenantDb.survey.findFirst.mockResolvedValue({ id: 's-1', status: SurveyStatus.SCHEDULED, dueDate: new Date(), completedDate: null });
        tenantDb.survey.update.mockResolvedValue({});

        await updateSurveyStatus('s-1', 'company-1', SurveyStatus.POSTPONED);
        expect(tenantDb.survey.update.mock.calls.at(-1)![0].data).toEqual({ status: SurveyStatus.POSTPONED });
    });

    it('clears the completed date when a completed survey is moved to another status', async () => {
        const completedDate = new Date('2026-10-01T00:00:00.000Z');
        tenantDb.survey.update.mockResolvedValue({});

        tenantDb.survey.findFirst.mockResolvedValue({ id: 's-1', status: SurveyStatus.COMPLETED, dueDate: new Date(), completedDate });
        await updateSurveyStatus('s-1', 'company-1', SurveyStatus.IN_PROGRESS);
        expect(tenantDb.survey.update.mock.calls.at(-1)![0].data).toEqual({ status: SurveyStatus.IN_PROGRESS, completedDate: null });

        // Staying completed, or never having been completed, leaves the date alone.
        await updateSurveyStatus('s-1', 'company-1', SurveyStatus.COMPLETED);
        expect(tenantDb.survey.update.mock.calls.at(-1)![0].data).toEqual({ status: SurveyStatus.COMPLETED });
        tenantDb.survey.findFirst.mockResolvedValue({ id: 's-1', status: SurveyStatus.POSTPONED, dueDate: new Date(), completedDate: null });
        await updateSurveyStatus('s-1', 'company-1', SurveyStatus.IN_PROGRESS);
        expect(tenantDb.survey.update.mock.calls.at(-1)![0].data).toEqual({ status: SurveyStatus.IN_PROGRESS });
    });

    it('re-derives a date-driven status at once when the due date is extended', async () => {
        tenantDb.survey.findFirst.mockResolvedValue({ id: 's-1', status: SurveyStatus.OVERDUE, dueDate: new Date(Date.now() - 3 * DAY) });
        tenantDb.survey.update.mockResolvedValue({});

        await updateSurvey('s-1', 'company-1', { dueDate: new Date(Date.now() + 90 * DAY) });
        expect(tenantDb.survey.update.mock.calls.at(-1)![0].data.status).toBe(SurveyStatus.SCHEDULED);

        tenantDb.survey.findFirst.mockResolvedValue({ id: 's-1', status: SurveyStatus.POSTPONED, dueDate: new Date() });
        await updateSurvey('s-1', 'company-1', { dueDate: new Date(Date.now() + 90 * DAY) });
        expect(tenantDb.survey.update.mock.calls.at(-1)![0].data.status).toBe(SurveyStatus.POSTPONED);
    });
});
