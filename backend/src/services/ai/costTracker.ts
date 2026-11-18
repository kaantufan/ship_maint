/**
 * AI Cost Tracker (A-02)
 *
 * Her LLM completion sonrası cost hesaplanır ve tenant-scoped loglanır.
 * Dashboard widget + per-tenant quota enforcement temeli.
 *
 * Fiyatlar 2026-04 itibariyle OpenAI'nin public pricing'inden alınmıştır.
 * Fiyat güncellemelerinde buradan merkezi olarak değiştirin.
 */

import { getTenantPrisma } from '../../config/tenantPrisma';
import logger from '../../config/logger';
import type { AIProvider } from '../../config/aiConfig';

/** Cost per 1K tokens for each model (USD) */
interface ModelPricing {
    inputPer1K: number;
    outputPer1K: number;
}

// OpenAI pricing (April 2026 — https://openai.com/pricing)
const OPENAI_PRICING: Record<string, ModelPricing> = {
    'gpt-4o': { inputPer1K: 0.0025, outputPer1K: 0.01 },
    'gpt-4o-mini': { inputPer1K: 0.00015, outputPer1K: 0.0006 },
    'gpt-4-turbo': { inputPer1K: 0.01, outputPer1K: 0.03 },
    'text-embedding-3-small': { inputPer1K: 0.00002, outputPer1K: 0 },
    'text-embedding-3-large': { inputPer1K: 0.00013, outputPer1K: 0 },
};

// Anthropic pricing (April 2026)
const ANTHROPIC_PRICING: Record<string, ModelPricing> = {
    'claude-3-haiku-20240307': { inputPer1K: 0.00025, outputPer1K: 0.00125 },
    'claude-3-5-sonnet-20241022': { inputPer1K: 0.003, outputPer1K: 0.015 },
    'claude-3-opus-20240229': { inputPer1K: 0.015, outputPer1K: 0.075 },
};

// Ollama pricing is intentionally explicit. A self-hosted provider may have
// zero external spend, but an unknown model must still fail closed for cost
// quotas instead of silently becoming an unmetered path.
const OLLAMA_PRICING: Record<string, ModelPricing> = {};

/**
 * Calculate cost in USD from token counts.
 */
export function calculateCost(
    provider: AIProvider,
    model: string,
    inputTokens: number,
    outputTokens: number
): number {
    const estimate = estimateCost(provider, model, inputTokens, outputTokens);
    if (estimate === null) {
        // Unknown model — log but don't fail; cost observability remains best-effort.
        logger.warn('Unknown AI model for cost calculation', { provider, model });
        return 0;
    }
    return estimate;
}

/** Return null when pricing is unknown so quota enforcement can fail closed. */
export function estimateCost(
    provider: AIProvider,
    model: string,
    inputTokens: number,
    outputTokens: number,
): number | null {
    let pricing: ModelPricing | undefined;

    switch (provider) {
        case 'openai':
            pricing = OPENAI_PRICING[model];
            break;
        case 'anthropic':
            pricing = ANTHROPIC_PRICING[model];
            break;
        case 'ollama':
            pricing = OLLAMA_PRICING[model]; // always undefined → 0 cost
            break;
    }

    if (!pricing) return null;

    const inputCost = (inputTokens / 1000) * pricing.inputPer1K;
    const outputCost = (outputTokens / 1000) * pricing.outputPer1K;
    return Number((inputCost + outputCost).toFixed(6));
}

export interface LogAiCostInput {
    companyId: string;
    facilityId?: string;
    userId?: string;
    provider: AIProvider;
    model: string;
    operation: 'chat' | 'embedding' | 'query_translation';
    chatbotType?: 'HELP' | 'MANUAL' | 'MAINTENANCE';
    inputTokens: number;
    outputTokens?: number;
    durationMs?: number;
    success?: boolean;
    errorMessage?: string;
}

export interface LogAiCostOptions {
    /** Propagate a content-free persistence error for quota-critical finalization. */
    strict?: boolean;
}

export class AiCostPersistenceError extends Error {
    readonly code = 'AI_COST_PERSISTENCE_FAILED';

    constructor() {
        super('AI usage could not be persisted');
        this.name = 'AiCostPersistenceError';
    }
}

/**
 * Persist an AI cost log entry.
 * Best-effort by default. Quota-backed completion paths opt into strict mode
 * so a missing ledger row cannot silently weaken hard-stop enforcement.
 */
export async function logAiCost(
    input: LogAiCostInput,
    options: LogAiCostOptions = {},
): Promise<void> {
    try {
        const outputTokens = input.outputTokens ?? 0;
        const totalTokens = input.inputTokens + outputTokens;
        const costUsd = calculateCost(
            input.provider,
            input.model,
            input.inputTokens,
            outputTokens
        );

        await getTenantPrisma(input.companyId).aiCostLog.create({
            data: {
                companyId: input.companyId,
                facilityId: input.facilityId ?? null,
                userId: input.userId ?? null,
                provider: input.provider,
                model: input.model,
                operation: input.operation,
                chatbotType: input.chatbotType ?? null,
                inputTokens: input.inputTokens,
                outputTokens,
                totalTokens,
                costUsd,
                durationMs: input.durationMs ?? null,
                success: input.success ?? true,
                // Provider errors can contain prompts, document fragments, or
                // upstream request details. Keep the ledger operationally
                // useful without persisting raw provider text.
                errorMessage: input.success === false ? 'AI provider request failed' : null,
            },
        });
    } catch {
        logger.error('Failed to log AI cost', {
            companyId: input.companyId,
            model: input.model,
            event: 'AI_COST_LOG_PERSIST_FAILED',
        });
        if (options.strict) throw new AiCostPersistenceError();
    }
}

/**
 * Get current month's total cost for a tenant.
 * Used for dashboard widget + optional quota enforcement.
 */
export async function getMonthlyCost(companyId: string, yearMonth?: string): Promise<{
    totalUsd: number;
    totalTokens: number;
    byOperation: Record<string, { tokens: number; cost: number; count: number }>;
}> {
    const now = new Date();
    const ym = yearMonth ?? `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const [year, month] = ym.split('-').map(Number);
    const start = new Date(year, month - 1, 1);
    const end = new Date(year, month, 1);

    const logs = await getTenantPrisma(companyId).aiCostLog.groupBy({
        by: ['operation'],
        where: {
            companyId,
            createdAt: { gte: start, lt: end },
            success: true,
        },
        _sum: { totalTokens: true, costUsd: true },
        _count: { _all: true },
    });

    const byOperation: Record<string, { tokens: number; cost: number; count: number }> = {};
    let totalUsd = 0;
    let totalTokens = 0;

    for (const row of logs) {
        const cost = Number(row._sum.costUsd ?? 0);
        const tokens = row._sum.totalTokens ?? 0;
        totalUsd += cost;
        totalTokens += tokens;
        byOperation[row.operation] = {
            tokens,
            cost: Number(cost.toFixed(6)),
            count: row._count._all,
        };
    }

    return {
        totalUsd: Number(totalUsd.toFixed(4)),
        totalTokens,
        byOperation,
    };
}
