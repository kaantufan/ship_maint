import { describe, expect, it, vi } from 'vitest';
import { SurveyStatus } from '@prisma/client';

vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: vi.fn() }));
vi.mock('../config/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { checkSurveyDueStatus, surveyStatusWhere } from './surveyService';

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
