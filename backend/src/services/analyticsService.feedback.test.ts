import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ feedback: { findMany: vi.fn(), count: vi.fn() } }));
vi.mock('../config/database', () => ({ prisma: db }));

import { getFeedbackAnalytics } from './analyticsService';

describe('getFeedbackAnalytics', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        db.feedback.findMany.mockResolvedValue([]);
        db.feedback.count.mockResolvedValue(41);
    });

    it('applies the same tenant/state filter to the page and the total', async () => {
        const result = await getFeedbackAnalytics(3, 20, { companyId: 'company-1', status: 'NEW' });

        const where = { companyId: 'company-1', status: 'NEW' };
        expect(db.feedback.findMany).toHaveBeenCalledWith(expect.objectContaining({ where, skip: 40, take: 20, orderBy: { createdAt: 'desc' } }));
        expect(db.feedback.count).toHaveBeenCalledWith({ where });
        expect(result).toEqual({ feedbacks: [], totalCount: 41, page: 3, totalPages: 3 });
    });

    it('lists every tenant when no filter is given', async () => {
        await getFeedbackAnalytics(1, 50);
        expect(db.feedback.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: {} }));
        expect(db.feedback.count).toHaveBeenCalledWith({ where: {} });
    });
});
