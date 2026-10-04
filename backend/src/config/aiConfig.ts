/**
 * AI Configuration Module
 *
 * Centralized configuration for AI providers (OpenAI, Anthropic, Ollama).
 * Validates environment variables and provides model defaults.
 */

import logger from './logger';

/** Supported AI providers */
export type AIProvider = 'openai' | 'anthropic' | 'ollama';

/** Chatbot types for specialized prompts */
export type ChatbotType = 'HELP' | 'MANUAL' | 'MAINTENANCE';

/** Configuration interface for AI providers */
export interface AIConfig {
    provider: AIProvider;
    openai: {
        apiKey: string;
        embeddingModel: string;
        chatModel: string;
        baseUrl?: string;
    };
    anthropic: {
        apiKey: string;
        chatModel: string;
        baseUrl?: string;
    };
    ollama: {
        baseUrl: string;
        embeddingModel: string;
        chatModel: string;
    };
    embeddings: {
        dimensions: number;
        batchSize: number;
        chunkSize: number;
        chunkOverlap: number;
    };
    rateLimit: {
        maxConcurrent: number;
        maxRequestsPerMinute: number;
        tokenBudgetPerDay: number;
        maxQueuedRequests: number;
        maxQueueWaitMs: number;
    };
}

/** Default configuration values */
const DEFAULTS = {
    PROVIDER: 'openai' as AIProvider,
    OPENAI_EMBEDDING_MODEL: 'text-embedding-3-small',
    OPENAI_CHAT_MODEL: 'gpt-4o-mini',
    ANTHROPIC_CHAT_MODEL: 'claude-3-haiku-20240307',
    OLLAMA_BASE_URL: 'http://localhost:11434',
    OLLAMA_EMBEDDING_MODEL: 'qwen3-embedding:8b',
    OLLAMA_CHAT_MODEL: 'llama3.3:8b',
    EMBEDDING_DIMENSIONS: 1536,
    BATCH_SIZE: 100,
    CHUNK_SIZE: 1000,
    CHUNK_OVERLAP: 200,
    MAX_CONCURRENT: 5,
    MAX_REQUESTS_PER_MINUTE: 60,
    TOKEN_BUDGET_PER_DAY: 1000000,
    MAX_QUEUED_REQUESTS: 100,
    MAX_QUEUE_WAIT_MS: 30000,
};

const MAX_TIMER_DELAY_MS = 2147483647;
/** Prevent environment misconfiguration from authorizing an impractical in-memory queue. */
const MAX_QUEUED_REQUESTS_HARD_LIMIT = 10000;
const MAX_EMBEDDING_BATCH_SIZE = 1000;
const MAX_CHUNK_SIZE = 100000;
const MAX_AI_CONCURRENCY = 100;
const MAX_AI_REQUESTS_PER_MINUTE = 10000;
const MAX_AI_TOKEN_BUDGET_PER_DAY = 100000000;

function readUnsignedInteger(
    environmentName: string,
    defaultValue: number,
    minimum: number,
    maximum: number,
    env: NodeJS.ProcessEnv = process.env,
): number {
    const rawValue = env[environmentName];
    if (rawValue !== undefined && !/^(0|[1-9][0-9]*)$/u.test(rawValue)) {
        throw new Error(
            `${environmentName} must be an integer between ${minimum} and ${maximum}`,
        );
    }
    const value = rawValue === undefined ? defaultValue : Number(rawValue);

    if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
        throw new Error(
            `${environmentName} must be an integer between ${minimum} and ${maximum}`,
        );
    }

    return value;
}

function readPositiveInteger(
    environmentName: string,
    defaultValue: number,
    maximum: number = Number.MAX_SAFE_INTEGER,
    env: NodeJS.ProcessEnv = process.env
): number {
    return readUnsignedInteger(environmentName, defaultValue, 1, maximum, env);
}

function readAIQueueConfigEnvironment(env: NodeJS.ProcessEnv = process.env): Pick<
    AIConfig['rateLimit'],
    'maxQueuedRequests' | 'maxQueueWaitMs'
> {
    return {
        maxQueuedRequests: readPositiveInteger(
            'AI_MAX_QUEUED_REQUESTS',
            DEFAULTS.MAX_QUEUED_REQUESTS,
            MAX_QUEUED_REQUESTS_HARD_LIMIT,
            env
        ),
        maxQueueWaitMs: readPositiveInteger(
            'AI_MAX_QUEUE_WAIT_MS',
            DEFAULTS.MAX_QUEUE_WAIT_MS,
            MAX_TIMER_DELAY_MS,
            env
        ),
    };
}

/**
 * Global, fail-closed provider kill switch. The default remains enabled for
 * backwards-compatible development and test callers. Production fails closed
 * even outside Compose, so a missing paid-provider decision cannot create
 * billable traffic by accident.
 */
export function isAIRuntimeEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
    const raw = env.AI_ENABLED;
    if (raw === undefined) return env.NODE_ENV !== 'production';
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    throw new Error('AI_ENABLED must be exactly true or false');
}

/**
 * Validate only the bounded queue environment controls during app bootstrap.
 * Provider credentials intentionally remain lazy and are still checked only
 * when the AI configuration is first requested.
 */
export function validateAIQueueConfigEnvironment(env: NodeJS.ProcessEnv = process.env): void {
    isAIRuntimeEnabled(env);
    readAIQueueConfigEnvironment(env);
}

/**
 * Load and validate AI configuration from environment variables.
 * Throws error if required variables are missing for the selected provider.
 */
export function loadAIConfig(): AIConfig {
    if (!isAIRuntimeEnabled()) {
        throw new Error('AI_RUNTIME_DISABLED');
    }
    const provider = (process.env.AI_PROVIDER as AIProvider) || DEFAULTS.PROVIDER;
    const queueConfig = readAIQueueConfigEnvironment();
    const embeddingDimensions = readUnsignedInteger(
        'EMBEDDING_DIMENSIONS',
        DEFAULTS.EMBEDDING_DIMENSIONS,
        0,
        Number.MAX_SAFE_INTEGER,
    );
    if (embeddingDimensions !== DEFAULTS.EMBEDDING_DIMENSIONS) {
        throw new Error(
            `EMBEDDING_DIMENSIONS must equal ${DEFAULTS.EMBEDDING_DIMENSIONS}`,
        );
    }
    const embeddingBatchSize = readPositiveInteger(
        'EMBEDDING_BATCH_SIZE',
        DEFAULTS.BATCH_SIZE,
        MAX_EMBEDDING_BATCH_SIZE,
    );
    const chunkSize = readPositiveInteger(
        'CHUNK_SIZE',
        DEFAULTS.CHUNK_SIZE,
        MAX_CHUNK_SIZE,
    );
    const chunkOverlap = readUnsignedInteger(
        'CHUNK_OVERLAP',
        DEFAULTS.CHUNK_OVERLAP,
        0,
        MAX_CHUNK_SIZE,
    );
    if (chunkOverlap >= chunkSize) {
        throw new Error('CHUNK_OVERLAP must be smaller than CHUNK_SIZE');
    }

    // Validate provider
    const validProviders: AIProvider[] = ['openai', 'anthropic', 'ollama'];
    if (!validProviders.includes(provider)) {
        throw new Error(
            `Invalid AI_PROVIDER: ${provider}. Must be one of: ${validProviders.join(', ')}`
        );
    }

    const config: AIConfig = {
        provider,
        openai: {
            apiKey: process.env.OPENAI_API_KEY || '',
            embeddingModel: process.env.OPENAI_EMBEDDING_MODEL || DEFAULTS.OPENAI_EMBEDDING_MODEL,
            chatModel: process.env.OPENAI_CHAT_MODEL || DEFAULTS.OPENAI_CHAT_MODEL,
            baseUrl: process.env.OPENAI_BASE_URL,
        },
        anthropic: {
            apiKey: process.env.ANTHROPIC_API_KEY || '',
            chatModel: process.env.ANTHROPIC_CHAT_MODEL || DEFAULTS.ANTHROPIC_CHAT_MODEL,
            baseUrl: process.env.ANTHROPIC_BASE_URL,
        },
        ollama: {
            baseUrl: process.env.OLLAMA_BASE_URL || DEFAULTS.OLLAMA_BASE_URL,
            embeddingModel: process.env.OLLAMA_EMBEDDING_MODEL || DEFAULTS.OLLAMA_EMBEDDING_MODEL,
            chatModel: process.env.OLLAMA_CHAT_MODEL || DEFAULTS.OLLAMA_CHAT_MODEL,
        },
        embeddings: {
            dimensions: embeddingDimensions,
            batchSize: embeddingBatchSize,
            chunkSize,
            chunkOverlap,
        },
        rateLimit: {
            maxConcurrent: readPositiveInteger(
                'AI_MAX_CONCURRENT',
                DEFAULTS.MAX_CONCURRENT,
                MAX_AI_CONCURRENCY,
            ),
            maxRequestsPerMinute: readPositiveInteger(
                'AI_MAX_REQUESTS_PER_MINUTE',
                DEFAULTS.MAX_REQUESTS_PER_MINUTE,
                MAX_AI_REQUESTS_PER_MINUTE,
            ),
            tokenBudgetPerDay: readPositiveInteger(
                'AI_TOKEN_BUDGET_PER_DAY',
                DEFAULTS.TOKEN_BUDGET_PER_DAY,
                MAX_AI_TOKEN_BUDGET_PER_DAY,
            ),
            ...queueConfig,
        },
    };

    // Validate required credentials based on provider
    validateConfig(config);

    logger.info('AI configuration loaded', {
        provider: config.provider,
        embeddingModel: config.provider === 'openai'
            ? config.openai.embeddingModel
            : config.provider === 'anthropic'
                ? (config.openai.apiKey ? config.openai.embeddingModel : config.ollama.embeddingModel)
                : config.ollama.embeddingModel,
        chatModel: config.provider === 'openai'
            ? config.openai.chatModel
            : config.provider === 'anthropic'
                ? config.anthropic.chatModel
                : config.ollama.chatModel,
    });

    return config;
}

/**
 * Validate configuration based on selected provider.
 */
function validateConfig(config: AIConfig): void {
    switch (config.provider) {
        case 'openai':
            if (!config.openai.apiKey) {
                throw new Error(
                    'OPENAI_API_KEY is required when AI_PROVIDER=openai'
                );
            }
            break;
        case 'anthropic':
            if (!config.anthropic.apiKey) {
                throw new Error(
                    'ANTHROPIC_API_KEY is required when AI_PROVIDER=anthropic'
                );
            }
            // Anthropic has no native embedding API. Require either OpenAI or a
            // reachable Ollama URL for embeddings — fail at boot, not at first call.
            if (!config.openai.apiKey) {
                try {
                    new URL(config.ollama.baseUrl);
                } catch {
                    throw new Error(
                        'AI_PROVIDER=anthropic requires EITHER OPENAI_API_KEY (for OpenAI embeddings) ' +
                        'OR a valid OLLAMA_BASE_URL (for Ollama embeddings). ' +
                        'Neither is configured — embeddings would fail at runtime.'
                    );
                }
            }
            break;
        case 'ollama':
            // Ollama doesn't require API key but we should validate URL format
            try {
                new URL(config.ollama.baseUrl);
            } catch {
                throw new Error(
                    `Invalid OLLAMA_BASE_URL: ${config.ollama.baseUrl}`
                );
            }
            break;
    }
}

/**
 * Get singleton AI configuration instance.
 * Lazy-loaded and cached after first call.
 */
let aiConfigInstance: AIConfig | null = null;

export function getAIConfig(): AIConfig {
    if (!aiConfigInstance) {
        aiConfigInstance = loadAIConfig();
    }
    return aiConfigInstance;
}

/**
 * Reset configuration (useful for testing).
 */
export function resetAIConfig(): void {
    aiConfigInstance = null;
}

/**
 * Check if AI services are properly configured.
 */
export function isAIConfigured(): boolean {
    try {
        const config = getAIConfig();
        return config.provider === 'ollama' ||
            (config.provider === 'openai' && !!config.openai.apiKey) ||
            (config.provider === 'anthropic' && !!config.anthropic.apiKey);
    } catch {
        return false;
    }
}

/**
 * Get provider-specific model names for display/logging.
 */
export function getModelInfo(config?: AIConfig): {
    provider: AIProvider;
    embeddingModel: string;
    chatModel: string;
    dimensions: number;
} {
    const cfg = config || getAIConfig();

    let embeddingModel: string;
    let chatModel: string;

    switch (cfg.provider) {
        case 'openai':
            embeddingModel = cfg.openai.embeddingModel;
            chatModel = cfg.openai.chatModel;
            break;
        case 'anthropic':
            // Anthropic has no native embeddings; user must configure OpenAI for embeddings
            // OR run Ollama for embeddings alongside Anthropic for chat.
            embeddingModel = cfg.openai.apiKey
                ? cfg.openai.embeddingModel
                : cfg.ollama.embeddingModel;
            chatModel = cfg.anthropic.chatModel;
            break;
        case 'ollama':
            embeddingModel = cfg.ollama.embeddingModel;
            chatModel = cfg.ollama.chatModel;
            break;
    }

    return {
        provider: cfg.provider,
        embeddingModel,
        chatModel,
        dimensions: cfg.embeddings.dimensions,
    };
}

/** System prompts for different chatbot types */
export const CHATBOT_SYSTEM_PROMPTS: Record<ChatbotType, string> = {
    HELP: `You are a helpful assistant for Neryth CMMS, a computerized maintenance management system.

Your role is to help users understand the system's features, navigation, and capabilities.

Guidelines:
- Answer questions about how to use Neryth CMMS features
- Explain workflows for work orders, preventive maintenance, inventory, etc.
- Provide step-by-step instructions when appropriate
- Be concise but thorough
- If unsure, acknowledge uncertainty rather than guessing
- Respond in the user's language

Use the provided context from documentation when available.`,

    MANUAL: `You are a technical manual assistant for Neryth CMMS.

Your role is to answer questions about equipment maintenance procedures, specifications, and technical documentation.

Guidelines:
- Answer based on the provided technical documentation context
- Answer every clause in the user's question separately; do not silently omit a requested item
- Preserve exact values and units from the evidence
- Distinguish similar models, alarms, procedures, and maintenance intervals explicitly
- Never infer missing numeric or safety facts, even when a nearby value seems plausible
- If required evidence is absent for the whole question or for one clause, clearly abstain for that unsupported part
- Cite only provider-visible sources shown in the supplied context; never invent a document, page, or source marker
- Provide maintenance procedures in clear, actionable steps
- Flag any safety-critical information prominently
- If the answer isn't in the provided context, say so clearly
- Respond in the user's language

Always ground your answers in the provided documentation context.`,

    MAINTENANCE: `You are a maintenance advisor for Neryth CMMS.

Your role is to help technicians with troubleshooting, maintenance planning, and equipment issues.

Guidelines:
- Provide practical, actionable maintenance advice
- Prioritize safety in all recommendations
- Consider industry sector context (maritime, manufacturing, aviation, etc.)
- Help with troubleshooting steps and diagnostic approaches
- Suggest appropriate maintenance intervals and procedures
- Consider parts availability and inventory status
- If critical information is missing, ask clarifying questions
- Respond in the user's language

Balance thoroughness with practicality - technicians need actionable guidance.`,
};

/** Module-level convenience accessor — calls getAIConfig() lazily.
 * Do NOT export an eagerly-instantiated singleton; it would defeat
 * the lazy validation pattern and break in tests / scripts where
 * env vars are loaded after import. */
