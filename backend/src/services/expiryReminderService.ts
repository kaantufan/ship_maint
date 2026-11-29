import { prisma } from '../config/database';
import { getTenantPrisma } from '../config/tenantPrisma';
import logger from '../config/logger';
import { checkExpiryStatus } from './certificateService';
import { checkSurveyDueStatus } from './surveyService';

/** Tenants read per query, so memory stays bounded however many tenants exist. */
export const EXPIRY_COMPANY_BATCH_SIZE = 100;

export type CompanyExpiryResult = { certificates: number; surveys: number };

/** One tenant: every query goes through that tenant's scoped client. */
export async function runCompanyExpiryCheck(companyId: string, now = new Date()): Promise<CompanyExpiryResult> {
    const db = getTenantPrisma(companyId);
    const certificates = await checkExpiryStatus(db, companyId, now);
    const surveys = await checkSurveyDueStatus(db, companyId, now);
    return { certificates, surveys };
}

/**
 * Daily job: moves certificate and survey statuses to what their dates imply for every
 * live tenant. A failing tenant is logged and skipped; the run still throws at the end so
 * pg-boss records the failure (and retries; every step is idempotent).
 */
export async function runExpiryCheck(now = new Date()) {
    const totals = { companies: 0, failedCompanies: 0, certificates: 0, surveys: 0 };
    let cursor: string | undefined;
    for (;;) {
        const companies = await prisma.company.findMany({
            where: {
                isActive: true,
                status: { not: 'suspended' },
                OR: [{ subscriptionEndDate: null }, { subscriptionEndDate: { gte: now } }],
            },
            select: { id: true },
            orderBy: { id: 'asc' },
            take: EXPIRY_COMPANY_BATCH_SIZE,
            ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        });
        if (companies.length === 0) break;
        cursor = companies[companies.length - 1].id;

        for (const company of companies) {
            totals.companies += 1;
            try {
                const result = await runCompanyExpiryCheck(company.id, now);
                totals.certificates += result.certificates;
                totals.surveys += result.surveys;
            } catch (error) {
                totals.failedCompanies += 1;
                logger.error('Expiry check failed for tenant', { companyId: company.id, error });
            }
        }
        if (companies.length < EXPIRY_COMPANY_BATCH_SIZE) break;
    }

    logger.info('Expiry check finished', totals);
    if (totals.failedCompanies > 0) {
        throw new Error(`Expiry check failed for ${totals.failedCompanies} of ${totals.companies} tenants`);
    }
    return totals;
}
