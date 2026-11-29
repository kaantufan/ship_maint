import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    companyFindMany: vi.fn(),
    getTenantPrisma: vi.fn((companyId: string) => ({ companyId })),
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

import { EXPIRY_COMPANY_BATCH_SIZE, runCompanyExpiryCheck, runExpiryCheck } from './expiryReminderService';

const now = new Date('2026-11-29T05:00:00.000Z');
const companies = (count: number, offset = 0) => Array.from({ length: count }, (_, index) => ({ id: `company-${offset + index}` }));

describe('runCompanyExpiryCheck', () => {
    beforeEach(() => vi.clearAllMocks());

    it('updates certificates and surveys through the tenant-scoped client', async () => {
        mocks.checkExpiryStatus.mockResolvedValue(2);
        mocks.checkSurveyDueStatus.mockResolvedValue(1);

        await expect(runCompanyExpiryCheck('company-a', now)).resolves.toMatchObject({ certificates: 2, surveys: 1 });

        expect(mocks.getTenantPrisma).toHaveBeenCalledWith('company-a');
        expect(mocks.checkExpiryStatus).toHaveBeenCalledWith({ companyId: 'company-a' }, 'company-a', now);
        expect(mocks.checkSurveyDueStatus).toHaveBeenCalledWith({ companyId: 'company-a' }, 'company-a', now);
    });
});

describe('runExpiryCheck', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.checkExpiryStatus.mockResolvedValue(1);
        mocks.checkSurveyDueStatus.mockResolvedValue(0);
    });

    it('pages through live tenants by id instead of loading them all', async () => {
        mocks.companyFindMany
            .mockResolvedValueOnce(companies(EXPIRY_COMPANY_BATCH_SIZE))
            .mockResolvedValueOnce(companies(1, EXPIRY_COMPANY_BATCH_SIZE));

        const totals = await runExpiryCheck(now);

        expect(totals).toMatchObject({ companies: EXPIRY_COMPANY_BATCH_SIZE + 1, failedCompanies: 0, certificates: EXPIRY_COMPANY_BATCH_SIZE + 1 });
        expect(mocks.companyFindMany).toHaveBeenCalledTimes(2);
        const [first, second] = mocks.companyFindMany.mock.calls.map(([args]) => args);
        expect(first).toMatchObject({ take: EXPIRY_COMPANY_BATCH_SIZE, orderBy: { id: 'asc' }, where: { isActive: true, status: { not: 'suspended' } } });
        expect(first.cursor).toBeUndefined();
        expect(second).toMatchObject({ cursor: { id: `company-${EXPIRY_COMPANY_BATCH_SIZE - 1}` }, skip: 1 });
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
