import { describe, expect, it } from 'vitest';
import { evaluatePaddleReadiness, paddleReadinessFromEnvironment } from './paddleReadiness';

const complete = {
    environment: 'production',
    paidCheckoutEnabled: true,
    financeDecision: 'APPROVED',
    termsUrl: 'https://neryth.com/en/terms/',
    privacyUrl: 'https://neryth.com/en/privacy/',
    refundUrl: 'https://neryth.com/en/refunds/',
    webhookSecret: 'w'.repeat(32),
    coreMonthlyPriceId: 'pri_core_monthly',
    coreAnnualPriceId: 'pri_core_annual',
    completeMonthlyPriceId: 'pri_complete_monthly',
    completeAnnualPriceId: 'pri_complete_annual',
};

describe('Paddle production readiness', () => {
    it('keeps paid checkout closed by default', () => {
        expect(evaluatePaddleReadiness({})).toEqual({
            ready: false,
            checkoutEnabled: false,
            blockers: ['PAID_CHECKOUT_DISABLED'],
        });
    });

    it('lists every missing finance, legal, webhook, and catalog prerequisite', () => {
        const result = evaluatePaddleReadiness({
            environment: 'production',
            paidCheckoutEnabled: true,
            financeDecision: 'FINANCE_INPUT_INCOMPLETE',
        });
        expect(result.ready).toBe(false);
        expect(result.blockers).toEqual([
            'FINANCE_APPROVAL_REQUIRED',
            'TERMS_URL_REQUIRED',
            'PRIVACY_URL_REQUIRED',
            'REFUND_URL_REQUIRED',
            'WEBHOOK_SECRET_REQUIRED',
            'CORE_MONTHLY_PRICE_REQUIRED',
            'CORE_ANNUAL_PRICE_REQUIRED',
            'COMPLETE_MONTHLY_PRICE_REQUIRED',
            'COMPLETE_ANNUAL_PRICE_REQUIRED',
        ]);
    });

    it('requires https neryth.com legal URLs and environment-shaped price IDs', () => {
        const result = evaluatePaddleReadiness({
            ...complete,
            termsUrl: 'http://localhost/terms',
            coreMonthlyPriceId: 'pro_wrong_kind',
        });
        expect(result.ready).toBe(false);
        expect(result.blockers).toContain('TERMS_URL_REQUIRED');
        expect(result.blockers).toContain('CORE_MONTHLY_PRICE_REQUIRED');
    });

    it('reports ready only for the complete explicit production contract', () => {
        expect(evaluatePaddleReadiness(complete)).toEqual({
            ready: true,
            checkoutEnabled: true,
            blockers: [],
        });
    });

    it('maps the fixed environment contract without accepting truthy substitutes', () => {
        expect(paddleReadinessFromEnvironment({
            PADDLE_ENVIRONMENT: 'production',
            PADDLE_PAID_CHECKOUT_ENABLED: 'true',
            PADDLE_FINANCE_DECISION: 'APPROVED',
            PADDLE_TERMS_URL: complete.termsUrl,
            PADDLE_PRIVACY_URL: complete.privacyUrl,
            PADDLE_REFUND_URL: complete.refundUrl,
            PADDLE_WEBHOOK_SECRET: complete.webhookSecret,
            PADDLE_CORE_MONTHLY_PRICE_ID: complete.coreMonthlyPriceId,
            PADDLE_CORE_ANNUAL_PRICE_ID: complete.coreAnnualPriceId,
            PADDLE_COMPLETE_MONTHLY_PRICE_ID: complete.completeMonthlyPriceId,
            PADDLE_COMPLETE_ANNUAL_PRICE_ID: complete.completeAnnualPriceId,
        })).toEqual({ ready: true, checkoutEnabled: true, blockers: [] });
        expect(paddleReadinessFromEnvironment({ PADDLE_PAID_CHECKOUT_ENABLED: '1' }).blockers)
            .toEqual(['PAID_CHECKOUT_DISABLED']);
    });
});
