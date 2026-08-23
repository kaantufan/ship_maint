export interface PaddleReadinessInput {
    environment?: unknown;
    paidCheckoutEnabled?: unknown;
    financeDecision?: unknown;
    termsUrl?: unknown;
    privacyUrl?: unknown;
    refundUrl?: unknown;
    webhookSecret?: unknown;
    coreMonthlyPriceId?: unknown;
    coreAnnualPriceId?: unknown;
    completeMonthlyPriceId?: unknown;
    completeAnnualPriceId?: unknown;
}

export interface PaddleReadinessResult {
    ready: boolean;
    checkoutEnabled: boolean;
    blockers: string[];
}

function isPublicNerythUrl(value: unknown, suffix: string): boolean {
    if (typeof value !== 'string') return false;
    try {
        const parsed = new URL(value);
        return parsed.protocol === 'https:'
            && (parsed.hostname === 'neryth.com' || parsed.hostname === 'www.neryth.com')
            && parsed.pathname === suffix;
    } catch {
        return false;
    }
}

function isPriceId(value: unknown): boolean {
    return typeof value === 'string' && /^pri_[A-Za-z0-9_]{3,120}$/.test(value);
}

export function evaluatePaddleReadiness(input: PaddleReadinessInput): PaddleReadinessResult {
    if (input.paidCheckoutEnabled !== true) {
        return { ready: false, checkoutEnabled: false, blockers: ['PAID_CHECKOUT_DISABLED'] };
    }

    const blockers: string[] = [];
    if (input.environment !== 'production') blockers.push('PRODUCTION_ENVIRONMENT_REQUIRED');
    if (input.financeDecision !== 'APPROVED') blockers.push('FINANCE_APPROVAL_REQUIRED');
    if (!isPublicNerythUrl(input.termsUrl, '/en/terms/')) blockers.push('TERMS_URL_REQUIRED');
    if (!isPublicNerythUrl(input.privacyUrl, '/en/privacy/')) blockers.push('PRIVACY_URL_REQUIRED');
    if (!isPublicNerythUrl(input.refundUrl, '/en/refunds/')) blockers.push('REFUND_URL_REQUIRED');
    if (typeof input.webhookSecret !== 'string' || input.webhookSecret.length < 32) blockers.push('WEBHOOK_SECRET_REQUIRED');
    if (!isPriceId(input.coreMonthlyPriceId)) blockers.push('CORE_MONTHLY_PRICE_REQUIRED');
    if (!isPriceId(input.coreAnnualPriceId)) blockers.push('CORE_ANNUAL_PRICE_REQUIRED');
    if (!isPriceId(input.completeMonthlyPriceId)) blockers.push('COMPLETE_MONTHLY_PRICE_REQUIRED');
    if (!isPriceId(input.completeAnnualPriceId)) blockers.push('COMPLETE_ANNUAL_PRICE_REQUIRED');

    return {
        ready: blockers.length === 0,
        checkoutEnabled: blockers.length === 0,
        blockers,
    };
}

export function paddleReadinessFromEnvironment(env: NodeJS.ProcessEnv = process.env): PaddleReadinessResult {
    return evaluatePaddleReadiness({
        environment: env.PADDLE_ENVIRONMENT,
        paidCheckoutEnabled: env.PADDLE_PAID_CHECKOUT_ENABLED === 'true',
        financeDecision: env.PADDLE_FINANCE_DECISION,
        termsUrl: env.PADDLE_TERMS_URL,
        privacyUrl: env.PADDLE_PRIVACY_URL,
        refundUrl: env.PADDLE_REFUND_URL,
        webhookSecret: env.PADDLE_WEBHOOK_SECRET,
        coreMonthlyPriceId: env.PADDLE_CORE_MONTHLY_PRICE_ID,
        coreAnnualPriceId: env.PADDLE_CORE_ANNUAL_PRICE_ID,
        completeMonthlyPriceId: env.PADDLE_COMPLETE_MONTHLY_PRICE_ID,
        completeAnnualPriceId: env.PADDLE_COMPLETE_ANNUAL_PRICE_ID,
    });
}
