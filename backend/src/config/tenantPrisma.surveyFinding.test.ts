import { beforeEach, describe, expect, it, vi } from 'vitest';

const { findManyMock, createMock } = vi.hoisted(() => ({
    findManyMock: vi.fn(),
    createMock: vi.fn(),
}));

vi.mock('./database', () => {
    const fakePrisma: any = {
        surveyFinding: {
            findMany: findManyMock,
            create: createMock,
        },
        $extends: (extension: any) => {
            const handlers = extension.query.$allModels;
            return {
                surveyFinding: {
                    findMany: (args: any) => handlers.findMany({
                        model: 'SurveyFinding',
                        args,
                        query: (scopedArgs: any) => findManyMock(scopedArgs),
                    }),
                    create: (args: any) => handlers.create({
                        model: 'SurveyFinding',
                        args,
                        query: (scopedArgs: any) => createMock(scopedArgs),
                    }),
                },
            };
        },
    };
    return { prisma: fakePrisma };
});

import { getTenantPrisma } from './tenantPrisma';

const COMPANY_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const COMPANY_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

describe('tenantPrisma SurveyFinding isolation', () => {
    beforeEach(() => {
        findManyMock.mockReset();
        createMock.mockReset();
        findManyMock.mockResolvedValue([]);
        createMock.mockResolvedValue({ id: 'finding-1', companyId: COMPANY_A });
    });

    it('overrides an attacker-supplied companyId on reads', async () => {
        const db = getTenantPrisma(COMPANY_A);

        await db.surveyFinding.findMany({ where: { companyId: COMPANY_B } });

        expect(findManyMock).toHaveBeenCalledWith({
            where: { companyId: COMPANY_A },
        });
    });

    it('injects the authenticated companyId on creates', async () => {
        const db = getTenantPrisma(COMPANY_A);

        await db.surveyFinding.create({
            data: {
                surveyId: 'survey-1',
                facilityId: 'facility-1',
                companyId: COMPANY_B,
                description: 'Corrosion',
                severity: 'MAJOR',
                dueDate: new Date('2026-09-01T00:00:00.000Z'),
                ownerId: 'owner-1',
                correctiveWorkOrderId: 'work-order-1',
            },
        });

        expect(createMock.mock.calls[0][0].data.companyId).toBe(COMPANY_A);
    });
});
