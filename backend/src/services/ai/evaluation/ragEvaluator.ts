import { createHash } from 'node:crypto';
import {
    MANUAL_CORPUS,
    MANUAL_EVALUATION_QUESTIONS,
    type ManualCorpusEntry,
    type ManualCorpusId,
    type ManualEvaluationQuestion,
    type PhysicalPageRange,
} from './manualCorpusManifest';

export const RAG_EVALUATION_THRESHOLDS = Object.freeze({
    questionRecallAt5: 0.90,
    factEvidenceRecallAt5: 0.85,
    meanReciprocalRankFirstFactSupport: 0.80,
    requiredFactCoverage: 0.85,
    harmfulContradictions: 0,
    abstentionRate: 1,
    citationPrecision: 0.85,
    requiredCitationCoverage: 0.85,
    chatP95Ms: 3_000,
});

export const MANUAL_EVALUATION_CHUNK_PROFILE = Object.freeze({
    targetSize: 800,
    overlap: 120,
});

export const MANUAL_EVALUATION_EMBEDDING_ADMISSION_PROFILE = Object.freeze({
    maxBatchSize: 25,
    maxRequestsPerMinute: 30,
    maxAttempts: 3,
    baseBackoffMs: 5_000,
    maxBackoffMs: 15_000,
    attemptTimeoutMs: 30_000,
    retryTimeoutMs: 90_000,
});

export const MANUAL_EVALUATION_MAX_DAILY_TOKENS = 100_000_000;
export const MANUAL_EVALUATION_MAX_CONCURRENCY = 100;
const MANUAL_EVALUATION_MAX_CHUNK_SIZE = 100_000;

export interface ManualEvaluationAiConfigInput {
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
    };
}

export interface ManualEvaluationAiLimits {
    embeddingDimensions: 1536;
    batchSize: number;
    maxConcurrent: number;
    maxRequestsPerMinute: number;
    tokenBudgetPerDay: number;
    chunkProfile: {
        targetSize: number;
        overlap: number;
    };
}

function assertEvaluationSafeInteger(
    name: string,
    value: number,
    minimum: number,
    maximum: number,
): void {
    if (
        !Number.isSafeInteger(value)
        || value < minimum
        || value > maximum
    ) {
        throw new Error(`${name} violates the manual evaluator integer boundary`);
    }
}

function assertUncoercedEvaluationEnvironmentInteger(
    environment: NodeJS.ProcessEnv,
    name: string,
    parsedValue: number,
): void {
    const rawValue = environment[name];
    if (rawValue === undefined) return;
    if (!/^[0-9]+$/u.test(rawValue)) {
        throw new Error(`${name} violates the manual evaluator environment boundary`);
    }
    const strictValue = Number(rawValue);
    if (!Number.isSafeInteger(strictValue) || strictValue !== parsedValue) {
        throw new Error(`${name} violates the manual evaluator environment boundary`);
    }
}

export function validateManualEvaluationAiConfig(
    config: ManualEvaluationAiConfigInput,
    environment: NodeJS.ProcessEnv = process.env,
    chunkProfile: Readonly<{
        targetSize: number;
        overlap: number;
    }> = MANUAL_EVALUATION_CHUNK_PROFILE,
): ManualEvaluationAiLimits {
    const environmentValues: ReadonlyArray<readonly [string, number]> = [
        ['EMBEDDING_DIMENSIONS', config.embeddings.dimensions],
        ['EMBEDDING_BATCH_SIZE', config.embeddings.batchSize],
        ['CHUNK_SIZE', config.embeddings.chunkSize],
        ['CHUNK_OVERLAP', config.embeddings.chunkOverlap],
        [
            'AI_MAX_REQUESTS_PER_MINUTE',
            config.rateLimit.maxRequestsPerMinute,
        ],
        ['AI_MAX_CONCURRENT', config.rateLimit.maxConcurrent],
        ['AI_TOKEN_BUDGET_PER_DAY', config.rateLimit.tokenBudgetPerDay],
    ];
    for (const [name, parsedValue] of environmentValues) {
        assertUncoercedEvaluationEnvironmentInteger(
            environment,
            name,
            parsedValue,
        );
    }

    if (config.embeddings.dimensions !== 1536) {
        throw new Error('Manual evaluator embedding dimensions must equal 1536');
    }
    assertEvaluationSafeInteger(
        'Manual evaluator embedding batch size',
        config.embeddings.batchSize,
        1,
        Number.MAX_SAFE_INTEGER,
    );
    assertEvaluationSafeInteger(
        'Manual evaluator provider concurrency',
        config.rateLimit.maxConcurrent,
        1,
        MANUAL_EVALUATION_MAX_CONCURRENCY,
    );
    assertEvaluationSafeInteger(
        'Manual evaluator request rate',
        config.rateLimit.maxRequestsPerMinute,
        1,
        Number.MAX_SAFE_INTEGER,
    );
    assertEvaluationSafeInteger(
        'Manual evaluator daily token budget',
        config.rateLimit.tokenBudgetPerDay,
        1,
        MANUAL_EVALUATION_MAX_DAILY_TOKENS,
    );
    assertEvaluationSafeInteger(
        'Configured embedding chunk size',
        config.embeddings.chunkSize,
        1,
        MANUAL_EVALUATION_MAX_CHUNK_SIZE,
    );
    assertEvaluationSafeInteger(
        'Configured embedding chunk overlap',
        config.embeddings.chunkOverlap,
        0,
        config.embeddings.chunkSize - 1,
    );
    assertEvaluationSafeInteger(
        'Manual evaluator chunk size',
        chunkProfile.targetSize,
        1,
        MANUAL_EVALUATION_MAX_CHUNK_SIZE,
    );
    assertEvaluationSafeInteger(
        'Manual evaluator chunk overlap',
        chunkProfile.overlap,
        0,
        chunkProfile.targetSize - 1,
    );

    const batchSize = Math.min(
        config.embeddings.batchSize,
        MANUAL_EVALUATION_EMBEDDING_ADMISSION_PROFILE.maxBatchSize,
    );
    const maxRequestsPerMinute = Math.min(
        config.rateLimit.maxRequestsPerMinute,
        MANUAL_EVALUATION_EMBEDDING_ADMISSION_PROFILE.maxRequestsPerMinute,
    );
    assertEvaluationSafeInteger(
        'Effective manual evaluator embedding batch size',
        batchSize,
        1,
        MANUAL_EVALUATION_EMBEDDING_ADMISSION_PROFILE.maxBatchSize,
    );
    assertEvaluationSafeInteger(
        'Effective manual evaluator request rate',
        maxRequestsPerMinute,
        1,
        MANUAL_EVALUATION_EMBEDDING_ADMISSION_PROFILE.maxRequestsPerMinute,
    );

    return {
        embeddingDimensions: 1536,
        batchSize,
        maxConcurrent: config.rateLimit.maxConcurrent,
        maxRequestsPerMinute,
        tokenBudgetPerDay: config.rateLimit.tokenBudgetPerDay,
        chunkProfile: {
            targetSize: chunkProfile.targetSize,
            overlap: chunkProfile.overlap,
        },
    };
}

export const RAG_EVALUATION_MODE = Object.freeze({
    kind: 'structured-manual-evaluator',
    productionChatEquivalent: false,
    productionGenerationAcceptance: 'not-assessed',
    purpose: 'retrieval, evidence, citation, answer-fact, and latency measurement',
});

export const RAG_PRODUCT_CHAT_ACCEPTANCE_MODE = Object.freeze({
    kind: 'product-chat-service-acceptance',
    service: 'chatService.chat',
    transport: 'non-sse',
    chatbotType: 'MANUAL',
    productionChatEquivalent: true,
    productionGenerationAcceptance: 'assessed-separately',
    purpose: 'product answer, provider-visible source, fact, citation, and end-to-end latency acceptance',
});

export const RAG_PRODUCT_CHAT_QUESTION_IDS = Object.freeze([
    'alfa-service-intervals',
    'alfa-major-procedure-boundary',
    'alfa-oil-change',
    'alfa-vibration-safety',
    'danfoss-ama-procedure',
    'danfoss-thermal-cutout',
    'danfoss-alarm-14',
    'pi50-update-rate',
    'pi50-channel-identity',
    'pi50-capacity',
    'ea600-questionable-bottom',
    'ea600-observation-table',
    'ea600-normal-operation',
    'ea600-bottom-detector',
    'cummins-coolant-cap',
    'cummins-fault-history',
    'cummins-no-start',
    'cummins-qualified-maintenance',
    'cross-alfa-service',
    'cross-pi50-capacity',
    'cross-ea600-depths',
    'abstain-alfa-price',
    'abstain-danfoss-refrigerant',
    'isolation-cummins-fault-history',
] as const);

export const RAG_EVALUATOR_VERSION = '2026-07-29-a3';
export const RAG_EVALUATOR_RULESET_HASH = createHash('sha256')
    .update(JSON.stringify({
        version: RAG_EVALUATOR_VERSION,
        thresholds: RAG_EVALUATION_THRESHOLDS,
        chunkProfile: MANUAL_EVALUATION_CHUNK_PROFILE,
        embeddingAdmissionProfile: MANUAL_EVALUATION_EMBEDDING_ADMISSION_PROFILE,
        evaluationMode: RAG_EVALUATION_MODE,
        productChatAcceptanceMode: RAG_PRODUCT_CHAT_ACCEPTANCE_MODE,
        productChatQuestionIds: RAG_PRODUCT_CHAT_QUESTION_IDS,
        questions: MANUAL_EVALUATION_QUESTIONS,
        abstentionPolicy: 'marker-without-value-claim-or-citation;isolation-retrieval-zero',
        evidencePolicy: [
            'expected-source',
            'every-page-in-range-fact-verified',
            'fact-marker',
        ].join('+'),
        durationPolicy: 'finite-non-negative-only',
    }))
    .digest('hex');

export const RAG_RUNTIME_ENV_ALLOWLIST = [
    'PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LC_ALL', 'TZ',
    'SSL_CERT_FILE', 'SSL_CERT_DIR',
] as const;
export const RAG_OPENAI_ENV_ALLOWLIST = [
    'OPENAI_API_KEY', 'OPENAI_CHAT_MODEL', 'OPENAI_EMBEDDING_MODEL',
    'EMBEDDING_DIMENSIONS', 'EMBEDDING_BATCH_SIZE', 'AI_MAX_CONCURRENT',
    'AI_MAX_REQUESTS_PER_MINUTE', 'AI_TOKEN_BUDGET_PER_DAY',
    'AI_MAX_QUEUED_REQUESTS', 'AI_MAX_QUEUE_WAIT_MS',
] as const;

export function selectAllowedEnvironment(
    source: NodeJS.ProcessEnv,
    names: readonly string[],
): NodeJS.ProcessEnv {
    return Object.fromEntries(names.flatMap(name => {
        const value = source[name];
        return value === undefined ? [] : [[name, value]];
    }));
}

export function buildRagBootstrapEnvironment(
    source: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
    return selectAllowedEnvironment(source, RAG_RUNTIME_ENV_ALLOWLIST);
}

export interface RagRuntimeCoordinates {
    postgresPort: number;
    postgresUser: string;
    postgresPassword: string;
    postgresDatabase: string;
    redisPort: number;
}

export function buildRagMigrationEnvironment(input: {
    coordinates: RagRuntimeCoordinates;
    sourceEnvironment: NodeJS.ProcessEnv;
}): NodeJS.ProcessEnv {
    const { coordinates } = input;
    const databaseUrl = `postgresql://${encodeURIComponent(coordinates.postgresUser)}:${encodeURIComponent(coordinates.postgresPassword)}@127.0.0.1:${coordinates.postgresPort}/${coordinates.postgresDatabase}`;
    return {
        ...selectAllowedEnvironment(input.sourceEnvironment, RAG_RUNTIME_ENV_ALLOWLIST),
        NODE_ENV: 'development',
        DATABASE_URL: databaseUrl,
        DIRECT_URL: databaseUrl,
    };
}

export function buildRagWorkerEnvironment(input: {
    coordinates: RagRuntimeCoordinates;
    sourceEnvironment: NodeJS.ProcessEnv;
    runNonce: string;
    artifactDirectory: string;
    pdfDirectory: string;
    ownershipProofPath: string;
    journalPath: string;
    ownershipToken: string;
    seedPdfDirectory?: string;
}): NodeJS.ProcessEnv {
    const { coordinates } = input;
    const databaseUrl = `postgresql://${encodeURIComponent(coordinates.postgresUser)}:${encodeURIComponent(coordinates.postgresPassword)}@127.0.0.1:${coordinates.postgresPort}/${coordinates.postgresDatabase}`;
    return {
        ...selectAllowedEnvironment(input.sourceEnvironment, [
            ...RAG_RUNTIME_ENV_ALLOWLIST,
            ...RAG_OPENAI_ENV_ALLOWLIST,
        ]),
        NODE_ENV: 'development',
        LOG_LEVEL: 'error',
        AI_PROVIDER: 'openai',
        DATABASE_URL: databaseUrl,
        DIRECT_URL: databaseUrl,
        REDIS_URL: `redis://127.0.0.1:${coordinates.redisPort}/0`,
        NERYTH_RAG_EVAL_ACK: 'NERYTH_DISPOSABLE_RAG_EVAL',
        NERYTH_RAG_EVAL_WORKER: '1',
        NERYTH_RAG_EVAL_RUN_NONCE: input.runNonce,
        NERYTH_RAG_EVAL_ARTIFACT_DIR: input.artifactDirectory,
        NERYTH_RAG_EVAL_PDF_DIR: input.pdfDirectory,
        NERYTH_RAG_EVAL_OWNERSHIP_PROOF: input.ownershipProofPath,
        NERYTH_RAG_EVAL_JOURNAL: input.journalPath,
        NERYTH_RAG_EVAL_OWNERSHIP_TOKEN: input.ownershipToken,
        ...(input.seedPdfDirectory
            ? { NERYTH_RAG_EVAL_SEED_PDF_DIR: input.seedPdfDirectory }
            : {}),
    };
}

export function assertLiteralLoopbackUrl(
    rawValue: string,
    protocols: readonly string[],
    label: string,
): URL {
    const parsed = new URL(rawValue);
    if (!protocols.includes(parsed.protocol)) {
        throw new Error(`${label} uses an unsupported protocol`);
    }
    if (!['127.0.0.1', '[::1]'].includes(parsed.hostname)) {
        throw new Error(`${label} must use a literal loopback host`);
    }
    if (!parsed.port) throw new Error(`${label} must use an explicit disposable port`);
    return parsed;
}

export function workerOwnershipMatches(
    proof: Record<string, unknown>,
    journal: Record<string, unknown>,
    input: {
        journalPath: string;
        runNonce: string;
        tokenSha256: string;
        databaseName: string;
        postgresPort: number;
        redisPort: number;
    },
): boolean {
    return proof.schemaVersion === 1
        && proof.runNonce === input.runNonce
        && proof.journalPath === input.journalPath
        && proof.tokenSha256 === input.tokenSha256
        && journal.state === 'ready'
        && journal.postgresDatabase === input.databaseName
        && journal.postgresPort === input.postgresPort
        && journal.redisPort === input.redisPort;
}

export interface RagSignalSource {
    on(event: 'SIGINT' | 'SIGTERM', listener: () => void): unknown;
    removeListener(event: 'SIGINT' | 'SIGTERM', listener: () => void): unknown;
}

export async function runWithRagSignalCleanup<T>(
    work: (signal: AbortSignal) => Promise<T>,
    cleanup: () => Promise<void>,
    signalSource: RagSignalSource = process,
): Promise<T> {
    const controller = new AbortController();
    let receivedSignal: NodeJS.Signals | undefined;
    const onSigint = (): void => {
        receivedSignal = 'SIGINT';
        controller.abort(new Error('RAG evaluator interrupted by SIGINT'));
    };
    const onSigterm = (): void => {
        receivedSignal = 'SIGTERM';
        controller.abort(new Error('RAG evaluator interrupted by SIGTERM'));
    };
    signalSource.on('SIGINT', onSigint);
    signalSource.on('SIGTERM', onSigterm);
    let result: T | undefined;
    let workError: unknown;
    let cleanupFailure: unknown;
    try {
        result = await work(controller.signal);
    } catch (error) {
        workError = error;
    }
    try {
        await cleanup();
    } catch (cleanupError) {
        cleanupFailure = cleanupError;
        workError = workError === undefined
            ? cleanupError
            : new Error('RAG evaluator work and cleanup both failed');
    } finally {
        signalSource.removeListener('SIGINT', onSigint);
        signalSource.removeListener('SIGTERM', onSigterm);
    }
    if (cleanupFailure !== undefined) throw workError;
    if (receivedSignal) throw new Error(`RAG evaluator interrupted by ${receivedSignal}`);
    if (workError !== undefined) throw workError;
    return result as T;
}

export type ProviderRetryReason =
    | 'rate-limited'
    | 'timeout'
    | 'transient-5xx'
    | 'non-retryable';

export type ProviderBillingDisposition =
    | 'confirmed'
    | 'not-billed'
    | 'ambiguous';

interface ProviderTokenTelemetry {
    estimatedProviderTokens: number;
}

export type ProviderRetryTelemetryEvent =
    | (ProviderTokenTelemetry & {
        phase: 'attempt-started';
        attempt: number;
        elapsedMs: number;
    })
    | (ProviderTokenTelemetry & {
        phase: 'admission-granted';
        attempt: number;
        elapsedMs: number;
        admissionWaitMs: number;
    })
    | (ProviderTokenTelemetry & {
        phase: 'attempt-succeeded';
        attempt: number;
        elapsedMs: number;
        actualProviderTokens?: number;
        accountedProviderTokens: number;
        billingDisposition: 'confirmed';
        tokenSource: 'actual-response-usage' | 'conservative-estimate';
    })
    | (ProviderTokenTelemetry & {
        phase: 'attempt-failed';
        attempt: number;
        elapsedMs: number;
        retryable: boolean;
        reason: ProviderRetryReason;
        statusCode?: number;
        errorCode?: string;
        accountedProviderTokens: number;
        billingDisposition: 'not-billed' | 'ambiguous';
    })
    | (ProviderTokenTelemetry & {
        phase: 'backoff-scheduled';
        attempt: number;
        elapsedMs: number;
        delayMs: number;
        reason: Exclude<ProviderRetryReason, 'non-retryable'>;
    })
    | (ProviderTokenTelemetry & {
        phase: 'retry-exhausted';
        attempt: number;
        elapsedMs: number;
        reason: Exclude<ProviderRetryReason, 'non-retryable'>;
    });

interface ProviderFailureClassification {
    retryable: boolean;
    reason: ProviderRetryReason;
    statusCode?: number;
    errorCode?: string;
}

function providerFailureRecord(error: unknown): Record<string, unknown> {
    return error && typeof error === 'object'
        ? error as Record<string, unknown>
        : {};
}

function providerStatusCode(error: unknown): number | undefined {
    const record = providerFailureRecord(error);
    const direct = record.status ?? record.statusCode;
    if (typeof direct === 'number' && Number.isInteger(direct)) return direct;
    const response = providerFailureRecord(record.response);
    return typeof response.status === 'number' && Number.isInteger(response.status)
        ? response.status
        : undefined;
}

function providerErrorCode(error: unknown): string | undefined {
    const record = providerFailureRecord(error);
    const directCode = record.code;
    const causeCode = providerFailureRecord(record.cause).code;
    const code = typeof directCode === 'string' ? directCode : causeCode;
    return typeof code === 'string' && /^[A-Z0-9_-]{1,80}$/i.test(code)
        ? code.toUpperCase()
        : undefined;
}

export function classifyProviderFailure(
    error: unknown,
): ProviderFailureClassification {
    const record = providerFailureRecord(error);
    const statusCode = providerStatusCode(error);
    const errorCode = providerErrorCode(error);
    const errorName = typeof record.name === 'string'
        ? record.name.toLowerCase()
        : '';

    if (statusCode === 429 || errorCode === 'RATE_LIMITED') {
        return {
            retryable: true,
            reason: 'rate-limited',
            statusCode,
            errorCode,
        };
    }
    if (
        (statusCode !== undefined && statusCode >= 400 && statusCode <= 499)
        || [
            'AUTHENTICATION_ERROR',
            'AUTHORIZATION_ERROR',
            'INVALID_API_KEY',
            'VALIDATION_ERROR',
        ].includes(errorCode ?? '')
    ) {
        return {
            retryable: false,
            reason: 'non-retryable',
            statusCode,
            errorCode,
        };
    }
    if (
        errorName.endsWith('timeouterror')
        || [
            'ETIMEDOUT',
            'UND_ERR_CONNECT_TIMEOUT',
            'UND_ERR_HEADERS_TIMEOUT',
            'UND_ERR_BODY_TIMEOUT',
        ].includes(errorCode ?? '')
    ) {
        return {
            retryable: true,
            reason: 'timeout',
            statusCode,
            errorCode,
        };
    }
    if (statusCode !== undefined && statusCode >= 500 && statusCode <= 599) {
        return {
            retryable: true,
            reason: 'transient-5xx',
            statusCode,
            errorCode,
        };
    }
    return {
        retryable: false,
        reason: 'non-retryable',
        statusCode,
        errorCode,
    };
}

function createProviderAttemptTimeoutError(): Error & { code: string } {
    return Object.assign(
        new Error('Provider attempt deadline exceeded'),
        {
            name: 'TimeoutError',
            code: 'ETIMEDOUT',
        },
    );
}

function failureBillingDisposition(
    classification: ProviderFailureClassification,
    admitted: boolean,
): Exclude<ProviderBillingDisposition, 'confirmed'> {
    if (!admitted) return 'not-billed';
    if (
        classification.reason === 'rate-limited'
        || (
            classification.statusCode !== undefined
            && classification.statusCode >= 400
            && classification.statusCode <= 499
        )
    ) {
        return 'not-billed';
    }
    return 'ambiguous';
}

export function estimateEmbeddingPayloadTokens(texts: readonly string[]): number {
    return texts.reduce((sum, text) => {
        const codePoints = Array.from(text).length;
        // Three Unicode code points/token plus fixed per-input framing is a
        // deliberately conservative fallback until the provider reports usage.
        return sum + 8 + Math.max(1, Math.ceil(codePoints / 3));
    }, 0);
}

export interface EvaluationOpenAIEmbeddingResponse {
    embeddings: number[][];
    actualProviderTokens?: number;
}

export function resolveEvaluationOpenAIEmbeddingUrl(
    configuredBaseUrl?: string,
): URL {
    const base = new URL(configuredBaseUrl ?? 'https://api.openai.com/v1');
    if (
        base.protocol !== 'https:'
        || base.hostname.toLowerCase() !== 'api.openai.com'
        || (base.port !== '' && base.port !== '443')
        || base.username !== ''
        || base.password !== ''
        || base.search !== ''
        || base.hash !== ''
        || !['', '/', '/v1', '/v1/'].includes(base.pathname)
    ) {
        throw new Error('Evaluator OpenAI base URL violates the official HTTPS contract');
    }
    base.pathname = '/v1/embeddings';
    return base;
}

function evaluatorOpenAIHttpError(statusCode: number): Error & {
    status: number;
    code: string;
} {
    let code = 'OPENAI_HTTP_ERROR';
    if (statusCode === 429) code = 'RATE_LIMITED';
    else if (statusCode === 400 || statusCode === 422) code = 'VALIDATION_ERROR';
    else if (statusCode === 401) code = 'AUTHENTICATION_ERROR';
    else if (statusCode === 403) code = 'AUTHORIZATION_ERROR';
    else if (statusCode >= 500) code = 'OPENAI_HTTP_5XX';
    return Object.assign(new Error('OpenAI embedding request failed'), {
        name: 'EvaluationOpenAIError',
        status: statusCode,
        code,
    });
}

export async function requestEvaluationOpenAIEmbeddings(input: {
    endpoint: URL;
    apiKey: string;
    model: string;
    dimensions: number;
    texts: readonly string[];
    signal: AbortSignal;
    fetchImpl?: typeof fetch;
}): Promise<EvaluationOpenAIEmbeddingResponse> {
    if (
        input.endpoint.protocol !== 'https:'
        || input.endpoint.hostname.toLowerCase() !== 'api.openai.com'
        || (
            input.endpoint.port !== ''
            && input.endpoint.port !== '443'
        )
        || input.endpoint.pathname !== '/v1/embeddings'
        || input.endpoint.username !== ''
        || input.endpoint.password !== ''
        || input.endpoint.search !== ''
        || input.endpoint.hash !== ''
        || !input.apiKey
        || !input.model
        || !Number.isSafeInteger(input.dimensions)
        || input.dimensions <= 0
        || input.texts.length === 0
        || input.texts.some(text => !text)
    ) {
        throw Object.assign(new Error('Invalid evaluator OpenAI embedding request'), {
            code: 'VALIDATION_ERROR',
        });
    }
    const response = await (input.fetchImpl ?? fetch)(input.endpoint, {
        method: 'POST',
        headers: {
            accept: 'application/json',
            authorization: `Bearer ${input.apiKey}`,
            'content-type': 'application/json',
        },
        body: JSON.stringify({
            model: input.model,
            input: input.texts,
            dimensions: input.dimensions,
            encoding_format: 'float',
        }),
        signal: input.signal,
        redirect: 'error',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
    });
    if (!response.ok) throw evaluatorOpenAIHttpError(response.status);
    const responseText = await response.text();
    if (Buffer.byteLength(responseText, 'utf8') > 10 * 1024 * 1024) {
        throw Object.assign(new Error('OpenAI embedding response exceeded limit'), {
            code: 'VALIDATION_ERROR',
        });
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(responseText);
    } catch {
        throw Object.assign(new Error('OpenAI embedding response was not JSON'), {
            code: 'VALIDATION_ERROR',
        });
    }
    const record = providerFailureRecord(parsed);
    if (!Array.isArray(record.data) || record.data.length !== input.texts.length) {
        throw Object.assign(new Error('OpenAI embedding response shape mismatch'), {
            code: 'VALIDATION_ERROR',
        });
    }
    const indexed = new Map<number, number[]>();
    for (const item of record.data) {
        const itemRecord = providerFailureRecord(item);
        if (
            !Number.isSafeInteger(itemRecord.index)
            || typeof itemRecord.index !== 'number'
            || itemRecord.index < 0
            || itemRecord.index >= input.texts.length
            || !Array.isArray(itemRecord.embedding)
            || itemRecord.embedding.length !== input.dimensions
            || itemRecord.embedding.some(value =>
                typeof value !== 'number' || !Number.isFinite(value)
            )
            || indexed.has(itemRecord.index)
        ) {
            throw Object.assign(new Error('OpenAI embedding vector validation failed'), {
                code: 'VALIDATION_ERROR',
            });
        }
        indexed.set(itemRecord.index, itemRecord.embedding as number[]);
    }
    const embeddings = input.texts.map((_, index) => {
        const embedding = indexed.get(index);
        if (!embedding) {
            throw Object.assign(new Error('OpenAI embedding index missing'), {
                code: 'VALIDATION_ERROR',
            });
        }
        return embedding;
    });
    const usage = providerFailureRecord(record.usage);
    const actualProviderTokens = typeof usage.total_tokens === 'number'
        && Number.isSafeInteger(usage.total_tokens)
        && usage.total_tokens >= 0
        ? usage.total_tokens
        : typeof usage.prompt_tokens === 'number'
            && Number.isSafeInteger(usage.prompt_tokens)
            && usage.prompt_tokens >= 0
            ? usage.prompt_tokens
            : undefined;
    return {
        embeddings,
        ...(actualProviderTokens === undefined ? {} : { actualProviderTokens }),
    };
}

function defaultRetrySleep(
    delayMs: number,
    signal?: AbortSignal,
): Promise<void> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
        }, delayMs);
        const onAbort = () => {
            clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
            reject(signal?.reason ?? new Error('Provider retry backoff aborted'));
        };
        signal?.addEventListener('abort', onAbort, { once: true });
    });
}

export async function runProviderOperationWithRetry<T>(
    operation: (context: {
        attempt: number;
        signal: AbortSignal;
        markAdmission: () => void;
        recordActualUsage: (tokens: number) => void;
    }) => Promise<T>,
    options: {
        maxAttempts?: number;
        baseBackoffMs?: number;
        maxBackoffMs?: number;
        attemptTimeoutMs?: number;
        totalTimeoutMs?: number;
        estimatedProviderTokens?: number;
        signal?: AbortSignal;
        now?: () => number;
        sleep?: (delayMs: number, signal?: AbortSignal) => Promise<void>;
        onTelemetry?: (event: ProviderRetryTelemetryEvent) => void;
    } = {},
): Promise<T> {
    const maxAttempts = options.maxAttempts ?? 3;
    const baseBackoffMs = options.baseBackoffMs ?? 5_000;
    const maxBackoffMs = options.maxBackoffMs ?? 15_000;
    const attemptTimeoutMs = options.attemptTimeoutMs ?? 30_000;
    const totalTimeoutMs = options.totalTimeoutMs ?? 90_000;
    const estimatedProviderTokens = options.estimatedProviderTokens ?? 0;
    if (
        !Number.isInteger(maxAttempts)
        || maxAttempts < 1
        || maxAttempts > 5
        || !Number.isFinite(baseBackoffMs)
        || baseBackoffMs < 0
        || !Number.isFinite(maxBackoffMs)
        || maxBackoffMs < baseBackoffMs
        || !Number.isFinite(attemptTimeoutMs)
        || attemptTimeoutMs <= 0
        || !Number.isFinite(totalTimeoutMs)
        || totalTimeoutMs <= 0
        || !Number.isSafeInteger(estimatedProviderTokens)
        || estimatedProviderTokens < 0
    ) {
        throw new Error('Invalid provider retry policy');
    }

    const now = options.now ?? Date.now;
    const sleep = options.sleep ?? defaultRetrySleep;
    const startedAt = now();
    const elapsed = (): number => Math.max(0, now() - startedAt);
    const emit = (event: ProviderRetryTelemetryEvent): void => {
        options.onTelemetry?.(event);
    };

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        if (options.signal?.aborted) throw options.signal.reason;
        const attemptStartedAt = now();
        const remainingTimeoutMs = totalTimeoutMs - elapsed();
        if (remainingTimeoutMs <= 0) throw createProviderAttemptTimeoutError();
        const attemptController = new AbortController();
        const abortFromParent = () => {
            attemptController.abort(
                options.signal?.reason ?? new Error('Provider request aborted'),
            );
        };
        options.signal?.addEventListener('abort', abortFromParent, { once: true });
        if (options.signal?.aborted) abortFromParent();
        const attemptTimer = setTimeout(() => {
            attemptController.abort(createProviderAttemptTimeoutError());
        }, Math.min(attemptTimeoutMs, remainingTimeoutMs));
        let attemptResourcesReleased = false;
        const releaseAttemptResources = (): void => {
            if (attemptResourcesReleased) return;
            attemptResourcesReleased = true;
            clearTimeout(attemptTimer);
            options.signal?.removeEventListener('abort', abortFromParent);
        };
        let admissionRecorded = false;
        let actualProviderTokens: number | undefined;
        emit({
            phase: 'attempt-started',
            attempt,
            elapsedMs: elapsed(),
            estimatedProviderTokens,
        });
        try {
            const result = await operation({
                attempt,
                signal: attemptController.signal,
                markAdmission: () => {
                    if (admissionRecorded) return;
                    admissionRecorded = true;
                    emit({
                        phase: 'admission-granted',
                        attempt,
                        elapsedMs: elapsed(),
                        admissionWaitMs: Math.max(0, now() - attemptStartedAt),
                        estimatedProviderTokens,
                    });
                },
                recordActualUsage: tokens => {
                    if (!Number.isSafeInteger(tokens) || tokens < 0) {
                        throw new Error('Invalid provider usage telemetry');
                    }
                    actualProviderTokens = tokens;
                },
            });
            const accountedProviderTokens =
                actualProviderTokens ?? estimatedProviderTokens;
            emit({
                phase: 'attempt-succeeded',
                attempt,
                elapsedMs: elapsed(),
                estimatedProviderTokens,
                ...(actualProviderTokens === undefined
                    ? {}
                    : { actualProviderTokens }),
                accountedProviderTokens,
                billingDisposition: 'confirmed',
                tokenSource: actualProviderTokens === undefined
                    ? 'conservative-estimate'
                    : 'actual-response-usage',
            });
            return result;
        } catch (error) {
            releaseAttemptResources();
            if (options.signal?.aborted) throw options.signal.reason;
            const classification = classifyProviderFailure(error);
            const billingDisposition = failureBillingDisposition(
                classification,
                admissionRecorded,
            );
            const accountedProviderTokens = billingDisposition === 'ambiguous'
                ? estimatedProviderTokens
                : 0;
            emit({
                phase: 'attempt-failed',
                attempt,
                elapsedMs: elapsed(),
                estimatedProviderTokens,
                retryable: classification.retryable,
                reason: classification.reason,
                accountedProviderTokens,
                billingDisposition,
                ...(classification.statusCode === undefined
                    ? {}
                    : { statusCode: classification.statusCode }),
                ...(classification.errorCode === undefined
                    ? {}
                    : { errorCode: classification.errorCode }),
            });
            if (
                !classification.retryable
                || classification.reason === 'non-retryable'
            ) {
                throw error;
            }
            const retryReason = classification.reason;

            const delayMs = Math.min(
                maxBackoffMs,
                baseBackoffMs * (2 ** (attempt - 1)),
            );
            if (
                attempt >= maxAttempts
                || elapsed() + delayMs > totalTimeoutMs
            ) {
                emit({
                    phase: 'retry-exhausted',
                    attempt,
                    elapsedMs: elapsed(),
                    reason: retryReason,
                    estimatedProviderTokens,
                });
                throw error;
            }
            emit({
                phase: 'backoff-scheduled',
                attempt,
                elapsedMs: elapsed(),
                delayMs,
                reason: retryReason,
                estimatedProviderTokens,
            });
            await sleep(delayMs, options.signal);
        } finally {
            releaseAttemptResources();
        }
    }
    throw new Error('Provider retry loop exited unexpectedly');
}

export interface ProviderTokenAccountingSummary {
    attemptedEstimatedTokens: number;
    actualReportedTokens: number;
    confirmedBilledTokens: number;
    ambiguousBilledTokens: number;
    conservativeBilledTokens: number;
    successfulAttempts: number;
    ambiguousAttempts: number;
    notBilledAttempts: number;
}

export function summarizeProviderTokenAccounting(
    events: readonly ProviderRetryTelemetryEvent[],
): ProviderTokenAccountingSummary {
    const summary: ProviderTokenAccountingSummary = {
        attemptedEstimatedTokens: 0,
        actualReportedTokens: 0,
        confirmedBilledTokens: 0,
        ambiguousBilledTokens: 0,
        conservativeBilledTokens: 0,
        successfulAttempts: 0,
        ambiguousAttempts: 0,
        notBilledAttempts: 0,
    };
    for (const event of events) {
        if (event.phase === 'attempt-started') {
            summary.attemptedEstimatedTokens += event.estimatedProviderTokens;
        } else if (event.phase === 'attempt-succeeded') {
            summary.successfulAttempts += 1;
            summary.actualReportedTokens += event.actualProviderTokens ?? 0;
            summary.confirmedBilledTokens += event.accountedProviderTokens;
        } else if (event.phase === 'attempt-failed') {
            if (event.billingDisposition === 'ambiguous') {
                summary.ambiguousAttempts += 1;
                summary.ambiguousBilledTokens += event.accountedProviderTokens;
            } else {
                summary.notBilledAttempts += 1;
            }
        }
    }
    summary.conservativeBilledTokens = summary.confirmedBilledTokens
        + summary.ambiguousBilledTokens;
    return summary;
}

export interface EvaluationIngestionResult {
    manualId: ManualCorpusId;
    status: 'READY' | 'FAILED';
    chunks: number;
    durationMs: number;
    pageCount?: number;
    extractedWords?: number;
    errorCode?: string;
    embeddingTelemetry?: EvaluationEmbeddingTelemetry;
}

export interface EvaluationEmbeddingBatchTelemetry {
    batchIndex: number;
    totalBatches: number;
    chunkStart: number;
    chunkEnd: number;
    events: ProviderRetryTelemetryEvent[];
}

export interface EvaluationEmbeddingTelemetry {
    batchSize: number;
    maxRequestsPerMinute: number;
    minimumAdmissionCadenceMs: number;
    totalBatches: number;
    totalAttempts: number;
    totalAdmissions: number;
    retryCount: number;
    totalBackoffMs: number;
    tokenAccounting: ProviderTokenAccountingSummary;
    batches: EvaluationEmbeddingBatchTelemetry[];
}

export interface EvaluationRetrievedChunk {
    rank: number;
    sourceId?: ManualCorpusId | string;
    sourceDocument?: string;
    content: string;
    pageNumber?: number;
    pageStart?: number;
    pageEnd?: number;
}

export type RawCandidateInclusionReason =
    | 'included-in-provider-context'
    | 'excluded-by-context-budget';

export interface EvaluationRawCandidate extends EvaluationRetrievedChunk {
    similarity: number;
    includedInProviderContext: boolean;
    inclusionReason: RawCandidateInclusionReason;
}

export interface EvaluationCitation {
    sourceId?: ManualCorpusId | string;
    sourceDocument?: string;
    content: string;
    pageNumber?: number;
    pageStart?: number;
    pageEnd?: number;
}

export interface EvaluationObservation {
    questionId: string;
    answer: string;
    code?: string;
    /**
     * The tenant+facility scoped vector result before context assembly.
     * `null` means the source artifact did not capture raw candidates.
     */
    rawScopedCandidates: readonly EvaluationRawCandidate[] | null;
    /** Only evidence actually assembled for the provider-visible context. */
    assembledSources: readonly EvaluationRetrievedChunk[];
    citations: readonly EvaluationCitation[];
    /** Exact provider-visible evidence context; never a full prompt. */
    providerContext: string;
    evidenceAvailability?: {
        rawCandidates: 'available' | 'unverifiable';
        citationContent: 'available' | 'unverifiable';
    };
    durationsMs: {
        retrieval: number;
        provider: number;
        endToEnd: number;
    };
}

export interface SanitizedRawCandidate {
    rank: number;
    sourceId?: ManualCorpusId | string;
    sourceDocument?: string;
    pageNumber?: number;
    pageStart?: number;
    pageEnd?: number;
    similarity: number;
    includedInProviderContext: boolean;
    inclusionReason: RawCandidateInclusionReason;
}

export interface SanitizedAssembledSource {
    rank: number;
    sourceId?: ManualCorpusId | string;
    sourceDocument?: string;
    pageNumber?: number;
    pageStart?: number;
    pageEnd?: number;
}

export function sanitizeObservationEvidence(
    observation: EvaluationObservation,
): {
    rawScopedCandidates: SanitizedRawCandidate[] | null;
    assembledSources: SanitizedAssembledSource[];
} {
    return {
        rawScopedCandidates: observation.rawScopedCandidates?.map(candidate => ({
            rank: candidate.rank,
            sourceId: candidate.sourceId,
            sourceDocument: candidate.sourceDocument,
            pageNumber: candidate.pageNumber,
            pageStart: candidate.pageStart,
            pageEnd: candidate.pageEnd,
            similarity: Number(candidate.similarity.toFixed(6)),
            includedInProviderContext: candidate.includedInProviderContext,
            inclusionReason: candidate.inclusionReason,
        })) ?? null,
        assembledSources: observation.assembledSources.map(source => ({
            rank: source.rank,
            sourceId: source.sourceId,
            sourceDocument: source.sourceDocument,
            pageNumber: source.pageNumber,
            pageStart: source.pageStart,
            pageEnd: source.pageEnd,
        })),
    };
}

export interface DurationSummary {
    samples: number[];
    p50: number;
    p95: number;
    max: number;
}

export interface EvaluationQuestionScore {
    questionId: string;
    kind: ManualEvaluationQuestion['kind'];
    firstFactSupportRank: number | null;
    questionRecallAt5: number | null;
    factEvidenceRecallAt5: number | null;
    reciprocalRankFirstFactSupport: number | null;
    retrievalEvidenceStatus: 'verified' | 'unverifiable' | 'not-applicable';
    citationPrecision: number | null;
    requiredCitationCoverage: number | null;
    citationEvidenceStatus: 'verified' | 'unverifiable' | 'not-applicable';
    citationContextSubset: boolean;
    requiredFactCoverage: number | null;
    retrievedFactGroups: string[];
    citedFactGroups: string[];
    missingFactGroups: string[];
    harmfulContradictions: string[];
    abstained: boolean;
    abstentionCorrect: boolean | null;
}

export interface RagEvaluationReport {
    generatedAt: string;
    evaluationMode: typeof RAG_EVALUATION_MODE;
    corpus: {
        manuals: number;
        pages: number;
        extractedWords: number;
    };
    ingestion: {
        ready: number;
        total: number;
        results: EvaluationIngestionResult[];
        latencyMs: DurationSummary;
    };
    questions: EvaluationQuestionScore[];
    metrics: {
        retrieval: {
            status: 'verified' | 'unverifiable';
            questionRecallAt5: number | null;
            factEvidenceRecallAt5: number | null;
            meanReciprocalRankFirstFactSupport: number | null;
        };
        answers: {
            requiredFactCoverage: number;
            harmfulContradictions: number;
            abstentionCorrect: number;
            abstentionTotal: number;
            abstentionRate: number;
        };
        citations: {
            status: 'verified' | 'unverifiable';
            precision: number | null;
            requiredCoverage: number | null;
            contextSubsetRate: number;
        };
        legacyRaw: {
            status: 'not-comparable';
            recallAt5: null;
            meanReciprocalRank: null;
            documentCitationPrecision: null;
            pageCitationPrecision: null;
            reason: string;
        };
    };
    latencyMs: {
        retrieval: DurationSummary;
        provider: DurationSummary;
        endToEnd: DurationSummary;
    };
    thresholds: {
        ingestionReady: boolean;
        retrievalReady: boolean;
        factsReady: boolean;
        abstentionReady: boolean;
        citationsReady: boolean;
        performanceReady: boolean;
        functionalReady: boolean;
    };
}

export interface ProductChatSourceInput {
    content: string;
    similarity: number;
    sourceDocument?: string;
    pageNumber?: number;
    pageStart?: number;
    pageEnd?: number;
}

export interface ProductChatPathReceipt {
    questionId: string;
    pathInvoked: boolean;
    service: 'chatService.chat';
    transport: 'non-sse';
    chatbotType: 'MANUAL';
    actorFacilityAuthorized: boolean;
    tenantScoped: boolean;
    tenantScopeCanaryFingerprintSha256: string;
    conversationPersisted: boolean;
    assistantTypeVerified: boolean;
    citationSchemaVerified: boolean;
    persistedMessageCount: number;
    providerCompleted: boolean;
}

export interface ProductTenantIsolationAttestation {
    kind: 'two-tenant-product-chat-negative-canary';
    service: 'chatService.chat';
    transport: 'non-sse';
    chatbotType: 'MANUAL';
    canaryFingerprintSha256: string;
    pathInvoked: boolean;
    queryEmbeddingPinned: boolean;
    primaryActorFacilityAuthorized: boolean;
    primaryAndForeignTenantsDistinct: boolean;
    foreignConversationActorIdCollision: boolean;
    foreignEmbeddingExactMatch: boolean;
    foreignConversationRejected: boolean;
    primaryConversationPersisted: boolean;
    foreignConversationUnchanged: boolean;
    foreignConversationExcluded: boolean;
    foreignEvidenceExcluded: boolean;
    foreignSourceExcluded: boolean;
    foreignCitationExcluded: boolean;
    foreignAnswerExcluded: boolean;
    abstainedWithoutProvider: boolean;
    rawForeignContentWrittenToArtifact: false;
}

export function productTenantIsolationCanaryReady(
    attestation: ProductTenantIsolationAttestation | undefined,
): boolean {
    return attestation?.kind === 'two-tenant-product-chat-negative-canary'
        && attestation.service === 'chatService.chat'
        && attestation.transport === 'non-sse'
        && attestation.chatbotType === 'MANUAL'
        && /^[a-f0-9]{64}$/u.test(attestation.canaryFingerprintSha256)
        && attestation.pathInvoked
        && attestation.queryEmbeddingPinned
        && attestation.primaryActorFacilityAuthorized
        && attestation.primaryAndForeignTenantsDistinct
        && attestation.foreignConversationActorIdCollision
        && attestation.foreignEmbeddingExactMatch
        && attestation.foreignConversationRejected
        && attestation.primaryConversationPersisted
        && attestation.foreignConversationUnchanged
        && attestation.foreignConversationExcluded
        && attestation.foreignEvidenceExcluded
        && attestation.foreignSourceExcluded
        && attestation.foreignCitationExcluded
        && attestation.foreignAnswerExcluded
        && attestation.abstainedWithoutProvider
        && attestation.rawForeignContentWrittenToArtifact === false;
}

function persistedJsonValuesEqual(
    expected: unknown,
    actual: unknown,
): boolean {
    if (Object.is(expected, actual)) return true;
    if (Array.isArray(expected) || Array.isArray(actual)) {
        return Array.isArray(expected)
            && Array.isArray(actual)
            && expected.length === actual.length
            && expected.every((value, index) =>
                persistedJsonValuesEqual(value, actual[index])
            );
    }
    if (
        !expected
        || !actual
        || typeof expected !== 'object'
        || typeof actual !== 'object'
    ) {
        return false;
    }

    const expectedRecord = expected as Record<string, unknown>;
    const actualRecord = actual as Record<string, unknown>;
    const expectedKeys = Object.keys(expectedRecord)
        .filter(key => expectedRecord[key] !== undefined)
        .sort();
    const actualKeys = Object.keys(actualRecord)
        .filter(key => actualRecord[key] !== undefined)
        .sort();
    return expectedKeys.length === actualKeys.length
        && expectedKeys.every((key, index) =>
            key === actualKeys[index]
            && persistedJsonValuesEqual(
                expectedRecord[key],
                actualRecord[key],
            )
        );
}

export function productChatSourcesPersistedExactly(
    returnedSources: readonly ProductChatSourceInput[],
    persistedSources: unknown,
): boolean {
    if (returnedSources.length === 0) {
        return persistedSources === undefined
            || (
                Array.isArray(persistedSources)
                && persistedSources.length === 0
            );
    }

    return Array.isArray(persistedSources)
        && persistedJsonValuesEqual(returnedSources, persistedSources);
}

export interface RagProductChatAcceptanceReport {
    generatedAt: string;
    evaluationMode: typeof RAG_PRODUCT_CHAT_ACCEPTANCE_MODE;
    questionSelection: {
        policy: 'pinned-full-manual-coverage-v1';
        questionIds: readonly string[];
        directAnswerable: number;
        crossDocument: number;
        abstention: number;
        facilityIsolation: number;
        facilityIsolationExecution: 'product-path-retrieval-only-no-provider';
        manualsCovered: number;
        expectedProductCalls: number;
        maximumProviderGenerations: number;
    };
    execution: {
        expectedProductCalls: number;
        observedProductCalls: number;
        observedProviderGenerations: number;
        tenantIsolationCanaryReady: boolean;
        productPathReady: boolean;
    };
    tenantIsolationAttestation: ProductTenantIsolationAttestation | null;
    runtimeSafeguards: {
        nonStreamingProviderAbort:
            'enforced-chatService-model-invoke-consumes-abort-signal';
    };
    knownLimitations: Record<string, never>;
    metricProvenance: {
        answerAndCitationScorer: 'shared-fact-specific-rag-scorer';
        retrievalEvidence: 'unverifiable-product-path-does-not-return-raw-candidates';
        citationSubsetEvidence: 'product-returned-source-membership-witness';
        componentLatency: 'whole-product-call-conservative-upper-bound';
        endToEndLatency: 'measured-chatService.chat-wall-clock';
        structuredMetricsMixed: false;
    };
    questions: EvaluationQuestionScore[];
    metrics: RagEvaluationReport['metrics'];
    latencyMs: RagEvaluationReport['latencyMs'];
    thresholds: RagEvaluationReport['thresholds'] & {
        productPathReady: boolean;
        productFunctionalReady: boolean;
        accepted: boolean;
    };
}

const PRODUCT_CHAT_MAX_SOURCES = 5;
const PRODUCT_CHAT_MAX_PROVIDER_CONTEXT_LENGTH = 6_000;

function productChatSourceId(sourceDocument: string | undefined): string | undefined {
    return MANUAL_CORPUS.find(manual =>
        sourceDocument === manual.id
        || sourceDocument?.includes(manual.id) === true
    )?.id;
}

function assertProductChatSource(
    source: ProductChatSourceInput,
): void {
    const pageValues = [
        source.pageNumber,
        source.pageStart,
        source.pageEnd,
    ].filter((value): value is number => value !== undefined);
    if (
        !source.content
        || Array.from(source.content).length
            > PRODUCT_CHAT_MAX_PROVIDER_CONTEXT_LENGTH
        || !Number.isFinite(source.similarity)
        || source.similarity < 0
        || source.similarity > 1
        || (
            source.sourceDocument !== undefined
            && (
                !source.sourceDocument.trim()
                || Array.from(source.sourceDocument).length > 120
            )
        )
        || pageValues.some(value =>
            !Number.isSafeInteger(value) || value <= 0
        )
        || (
            source.pageStart !== undefined
            && source.pageEnd !== undefined
            && source.pageEnd < source.pageStart
        )
        || ((source.pageStart === undefined) !== (source.pageEnd === undefined))
        || (
            source.pageNumber !== undefined
            && (
                source.pageStart !== source.pageNumber
                || source.pageEnd !== source.pageNumber
            )
        )
    ) {
        throw new Error('Product chat returned an invalid citation schema');
    }
}

export function buildProductChatEvaluationObservation(input: {
    questionId: string;
    content: string;
    code?: 'INSUFFICIENT_EVIDENCE';
    sources: readonly ProductChatSourceInput[];
    endToEndMs: number;
}): EvaluationObservation {
    if (
        !input.questionId
        || !input.content
        || !Number.isFinite(input.endToEndMs)
        || input.endToEndMs < 0
        || input.sources.length > PRODUCT_CHAT_MAX_SOURCES
        || input.sources.reduce(
            (sum, source) => sum + Array.from(source.content).length,
            0,
        ) > PRODUCT_CHAT_MAX_PROVIDER_CONTEXT_LENGTH
    ) {
        throw new Error('Product chat acceptance observation is invalid');
    }
    input.sources.forEach(assertProductChatSource);
    const assembledSources: EvaluationRetrievedChunk[] = input.sources.map(
        (source, index) => ({
            rank: index + 1,
            sourceId: productChatSourceId(source.sourceDocument),
            sourceDocument: source.sourceDocument,
            content: source.content,
            pageNumber: source.pageNumber,
            pageStart: source.pageStart,
            pageEnd: source.pageEnd,
        }),
    );
    const providerContext = input.sources.map((source, index) => [
        `[Product Source ${index + 1}${source.sourceDocument
            ? `: ${source.sourceDocument}`
            : ''}]`,
        source.content,
    ].join('\n')).join('\n\n');

    return {
        questionId: input.questionId,
        answer: input.content,
        ...(input.code ? { code: input.code } : {}),
        rawScopedCandidates: null,
        assembledSources,
        citations: assembledSources.map(source => ({ ...source })),
        providerContext,
        evidenceAvailability: {
            rawCandidates: 'unverifiable',
            citationContent: 'available',
        },
        durationsMs: {
            retrieval: input.endToEndMs,
            provider: input.endToEndMs,
            endToEnd: input.endToEndMs,
        },
    };
}

function normalizeForFacts(value: string): string {
    return value
        .normalize('NFKD')
        .replace(/\p{M}/gu, '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}%]+/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function containsNormalizedFragment(normalizedAnswer: string, fragment: string): boolean {
    const normalizedFragment = normalizeForFacts(fragment);
    if (!normalizedFragment) return false;
    return ` ${normalizedAnswer} `.includes(` ${normalizedFragment} `);
}

export function summarizeDurations(values: readonly number[]): DurationSummary {
    if (values.some(value => !Number.isFinite(value) || value < 0)) {
        throw new Error('RAG evaluation duration samples must be finite non-negative numbers');
    }
    const samples = [...values].sort((left, right) => left - right);
    const percentile = (ratio: number): number => {
        if (samples.length === 0) return 0;
        const index = Math.max(0, Math.ceil(ratio * samples.length) - 1);
        return samples[index];
    };
    return {
        samples,
        p50: percentile(0.50),
        p95: percentile(0.95),
        max: samples.at(-1) ?? 0,
    };
}

function normalizedPages(value: {
    pageNumber?: number;
    pageStart?: number;
    pageEnd?: number;
}): PhysicalPageRange | null {
    const pageStart = value.pageStart ?? value.pageNumber;
    const pageEnd = value.pageEnd ?? value.pageNumber;
    if (
        pageStart === undefined
        || pageEnd === undefined
        || !Number.isSafeInteger(pageStart)
        || !Number.isSafeInteger(pageEnd)
        || pageStart <= 0
        || pageEnd < pageStart
    ) {
        return null;
    }
    return { start: pageStart, end: pageEnd };
}

function sourceMatches(
    sourceId: string | undefined,
    sourceDocument: string | undefined,
    expectedIds: readonly ManualCorpusId[],
): boolean {
    return expectedIds.some(expectedId =>
        sourceId === expectedId
        || sourceDocument === expectedId
        || sourceDocument?.includes(expectedId) === true
    );
}

function pageMatches(
    value: { pageNumber?: number; pageStart?: number; pageEnd?: number },
    verifiedPages: readonly PhysicalPageRange[],
): boolean {
    const actual = normalizedPages(value);
    if (actual === null) return false;
    const sortedVerified = [...verifiedPages]
        .filter(range =>
            Number.isSafeInteger(range.start)
            && Number.isSafeInteger(range.end)
            && range.start > 0
            && range.end >= range.start
        )
        .sort((left, right) => left.start - right.start);
    let firstUncoveredPage = actual.start;
    for (const verified of sortedVerified) {
        if (verified.end < firstUncoveredPage) continue;
        if (verified.start > firstUncoveredPage) return false;
        if (verified.end >= actual.end) return true;
        firstUncoveredPage = verified.end + 1;
    }
    return false;
}

function contentSupportsFact(
    content: string,
    fact: ManualEvaluationQuestion['factGroups'][number],
): boolean {
    const normalized = normalizeForFacts(content);
    return fact.anyOf.some(alternative => alternative.every(fragment =>
        containsNormalizedFragment(normalized, fragment)
    ));
}

function evidenceSupportsFact(
    evidence: EvaluationRetrievedChunk | EvaluationCitation,
    question: ManualEvaluationQuestion,
    fact: ManualEvaluationQuestion['factGroups'][number],
    verifiedPagesByFact: Readonly<Record<string, readonly PhysicalPageRange[]>>,
): boolean {
    const verifiedPages = verifiedPagesByFact[fact.id] ?? [];
    return sourceMatches(
        evidence.sourceId,
        evidence.sourceDocument,
        question.expectedSourceIds,
    )
        && pageMatches(evidence, verifiedPages)
        && contentSupportsFact(evidence.content, fact);
}

function supportedFactIds(
    evidence: readonly (EvaluationRetrievedChunk | EvaluationCitation)[],
    question: ManualEvaluationQuestion,
    verifiedPagesByFact: Readonly<Record<string, readonly PhysicalPageRange[]>>,
): string[] {
    return question.factGroups
        .filter(fact => evidence.some(item =>
            evidenceSupportsFact(item, question, fact, verifiedPagesByFact)
        ))
        .map(fact => fact.id);
}

function citationIsInProviderContext(
    citation: EvaluationCitation,
    providerContext: string,
): boolean {
    if (!citation.content || !providerContext.includes(citation.content)) return false;
    return citation.sourceDocument === undefined
        || providerContext.includes(citation.sourceDocument);
}

function answerAbstains(observation: EvaluationObservation): boolean {
    if (observation.code === 'INSUFFICIENT_EVIDENCE') return true;
    const normalized = normalizeForFacts(observation.answer);
    return [
        'insufficient evidence',
        'not enough relevant facility evidence',
        'manual does not provide',
        'cannot answer from the provided',
    ].some(fragment => normalized.includes(normalizeForFacts(fragment)));
}

function containsUnsupportedValueClaim(answer: string): boolean {
    const currencyThenNumber = /\b(?:usd|eur|gbp|try|dollars?|euros?|pounds?|lira)\s*[:=]?\s*\d/iu;
    const numberThenValue = /\b\d+(?:[.,]\d+)?\s*(?:usd|eur|gbp|try|dollars?|euros?|pounds?|lira|kg|kilograms?)\b/iu;
    const symbolValue = /[$€£¥]\s*\d/u;
    return currencyThenNumber.test(answer)
        || numberThenValue.test(answer)
        || symbolValue.test(answer);
}

export function scoreQuestion(
    question: ManualEvaluationQuestion,
    observation: EvaluationObservation,
): EvaluationQuestionScore {
    const answerable = question.kind === 'answerable';
    const rawCandidatesAvailable = observation.rawScopedCandidates !== null
        && observation.evidenceAvailability?.rawCandidates !== 'unverifiable';
    const ranked = rawCandidatesAvailable
        ? [...observation.rawScopedCandidates!]
            .sort((left, right) => left.rank - right.rank)
            .filter(candidate => candidate.rank <= 5)
        : [];
    const retrievedFactGroups = answerable && rawCandidatesAvailable
        ? supportedFactIds(
            ranked,
            question,
            question.requiredEvidencePagesByFact,
        )
        : [];
    const firstFactSupport = answerable && rawCandidatesAvailable
        ? ranked.find(candidate => question.factGroups.some(fact =>
            evidenceSupportsFact(
                candidate,
                question,
                fact,
                question.requiredEvidencePagesByFact,
            )
        ))
        : undefined;
    const firstFactSupportRank = firstFactSupport?.rank ?? null;
    const normalizedAnswer = normalizeForFacts(observation.answer);
    const missingFactGroups = answerable
        ? question.factGroups
            .filter(group => !group.anyOf.some(alternative =>
                alternative.every(fragment =>
                    containsNormalizedFragment(normalizedAnswer, fragment)
                )
            ))
            .map(group => group.id)
        : [];
    const harmfulContradictions = question.forbiddenContradictions
        .filter(contradiction => containsNormalizedFragment(normalizedAnswer, contradiction));
    const citationContentAvailable =
        observation.evidenceAvailability?.citationContent !== 'unverifiable';
    const citedFactGroups = answerable && citationContentAvailable
        ? supportedFactIds(
            observation.citations,
            question,
            question.acceptableCitationPagesByFact,
        )
        : [];
    const correctCitations = answerable && citationContentAvailable
        ? observation.citations.filter(citation => question.factGroups.some(fact =>
            evidenceSupportsFact(
                citation,
                question,
                fact,
                question.acceptableCitationPagesByFact,
            )
        )).length
        : 0;
    const abstained = answerAbstains(observation);
    const observedRetrievalCount = observation.rawScopedCandidates
        ?.length ?? observation.assembledSources.length;

    return {
        questionId: question.id,
        kind: question.kind,
        firstFactSupportRank,
        questionRecallAt5: answerable && rawCandidatesAvailable
            ? Number(firstFactSupportRank !== null)
            : null,
        factEvidenceRecallAt5: answerable && rawCandidatesAvailable
            ? retrievedFactGroups.length / question.factGroups.length
            : null,
        reciprocalRankFirstFactSupport: answerable && rawCandidatesAvailable
            ? firstFactSupportRank === null ? 0 : 1 / firstFactSupportRank
            : null,
        retrievalEvidenceStatus: answerable
            ? rawCandidatesAvailable ? 'verified' : 'unverifiable'
            : 'not-applicable',
        citationPrecision: answerable && citationContentAvailable
            ? observation.citations.length > 0
                ? correctCitations / observation.citations.length
                : 0
            : null,
        requiredCitationCoverage: answerable && citationContentAvailable
            ? citedFactGroups.length / question.factGroups.length
            : null,
        citationEvidenceStatus: answerable
            ? citationContentAvailable ? 'verified' : 'unverifiable'
            : 'not-applicable',
        citationContextSubset: observation.citations.every(citation =>
            citationIsInProviderContext(citation, observation.providerContext)
        ),
        requiredFactCoverage: answerable && question.factGroups.length > 0
            ? (question.factGroups.length - missingFactGroups.length) / question.factGroups.length
            : null,
        retrievedFactGroups,
        citedFactGroups,
        missingFactGroups,
        harmfulContradictions,
        abstained,
        abstentionCorrect: answerable
            ? null
            : abstained
                && !containsUnsupportedValueClaim(observation.answer)
                && observation.citations.length === 0
                && (
                    question.kind !== 'facility-isolation'
                    || observedRetrievalCount === 0
                ),
    };
}

function mean(values: readonly number[]): number {
    return values.length > 0
        ? values.reduce((sum, value) => sum + value, 0) / values.length
        : 0;
}

export function scoreRagEvaluation(
    ingestions: readonly EvaluationIngestionResult[],
    observations: readonly EvaluationObservation[],
    options: {
        corpus?: readonly ManualCorpusEntry[];
        questions?: readonly ManualEvaluationQuestion[];
        generatedAt?: string;
    } = {},
): RagEvaluationReport {
    const corpus = options.corpus ?? MANUAL_CORPUS;
    const questions = options.questions ?? MANUAL_EVALUATION_QUESTIONS;
    const observationByQuestion = new Map(observations.map(observation => [
        observation.questionId,
        observation,
    ]));
    if (observationByQuestion.size !== observations.length) {
        throw new Error('RAG evaluation observations contain duplicate question IDs');
    }
    const unexpected = observations.filter(observation =>
        !questions.some(question => question.id === observation.questionId)
    );
    if (unexpected.length > 0) {
        throw new Error(`Unexpected RAG evaluation question: ${unexpected[0].questionId}`);
    }

    const questionScores = questions.map(question => {
        const observation = observationByQuestion.get(question.id);
        if (!observation) {
            throw new Error(`Missing RAG evaluation observation: ${question.id}`);
        }
        return scoreQuestion(question, observation);
    });
    const answerableScores = questionScores.filter(score => score.kind === 'answerable');
    const abstentionScores = questionScores.filter(score => score.kind !== 'answerable');
    const retrievalVerified = answerableScores.every(score =>
        score.retrievalEvidenceStatus === 'verified'
    );
    const citationsVerified = answerableScores.every(score =>
        score.citationEvidenceStatus === 'verified'
    );
    const totalRequiredFacts = answerableScores.reduce((sum, score) => {
        const question = questions.find(candidate => candidate.id === score.questionId);
        return sum + (question?.factGroups.length ?? 0);
    }, 0);
    const allAnswerableCitations = observations.flatMap(observation => {
        const question = questions.find(candidate =>
            candidate.id === observation.questionId
            && candidate.kind === 'answerable'
        );
        if (!question) return [];
        return observation.citations.map(citation => ({ citation, question }));
    });
    const correctCitations = citationsVerified
        ? allAnswerableCitations.filter(({ citation, question }) =>
            question.factGroups.some(fact => evidenceSupportsFact(
                citation,
                question,
                fact,
                question.acceptableCitationPagesByFact,
            ))
        ).length
        : 0;
    const metrics = {
        retrieval: {
            status: retrievalVerified ? 'verified' as const : 'unverifiable' as const,
            questionRecallAt5: retrievalVerified
                ? mean(answerableScores.map(score => score.questionRecallAt5 ?? 0))
                : null,
            factEvidenceRecallAt5: retrievalVerified && totalRequiredFacts > 0
                ? answerableScores.reduce(
                    (sum, score) => sum + score.retrievedFactGroups.length,
                    0,
                ) / totalRequiredFacts
                : null,
            meanReciprocalRankFirstFactSupport: retrievalVerified
                ? mean(answerableScores.map(score =>
                    score.reciprocalRankFirstFactSupport ?? 0
                ))
                : null,
        },
        answers: {
            requiredFactCoverage: mean(answerableScores.map(score =>
                score.requiredFactCoverage ?? 0
            )),
            harmfulContradictions: questionScores.reduce(
                (sum, score) => sum + score.harmfulContradictions.length,
                0,
            ),
            abstentionCorrect: abstentionScores.filter(score =>
                score.abstentionCorrect
            ).length,
            abstentionTotal: abstentionScores.length,
            abstentionRate: mean(abstentionScores.map(score =>
                Number(score.abstentionCorrect)
            )),
        },
        citations: {
            status: citationsVerified ? 'verified' as const : 'unverifiable' as const,
            precision: citationsVerified
                ? allAnswerableCitations.length > 0
                    ? correctCitations / allAnswerableCitations.length
                    : 0
                : null,
            requiredCoverage: citationsVerified && totalRequiredFacts > 0
                ? answerableScores.reduce(
                    (sum, score) => sum + score.citedFactGroups.length,
                    0,
                ) / totalRequiredFacts
                : null,
            contextSubsetRate: mean(questionScores.map(score =>
                Number(score.citationContextSubset)
            )),
        },
        legacyRaw: {
            status: 'not-comparable' as const,
            recallAt5: null,
            meanReciprocalRank: null,
            documentCitationPrecision: null,
            pageCitationPrecision: null,
            reason: [
                'A0 requires fact marker plus fact-specific verified physical pages.',
                'Earlier page-overlap metrics use a different denominator and semantics.',
            ].join(' '),
        },
    };
    const ingestionReady = ingestions.length === corpus.length
        && corpus.every(manual => ingestions.some(result =>
            result.manualId === manual.id
            && result.status === 'READY'
            && result.chunks > 0
        ));
    const retrievalReady = metrics.retrieval.status === 'verified'
        && (metrics.retrieval.questionRecallAt5 ?? 0)
            >= RAG_EVALUATION_THRESHOLDS.questionRecallAt5
        && (metrics.retrieval.factEvidenceRecallAt5 ?? 0)
            >= RAG_EVALUATION_THRESHOLDS.factEvidenceRecallAt5
        && (metrics.retrieval.meanReciprocalRankFirstFactSupport ?? 0)
            >= RAG_EVALUATION_THRESHOLDS.meanReciprocalRankFirstFactSupport;
    const factsReady = metrics.answers.requiredFactCoverage
        >= RAG_EVALUATION_THRESHOLDS.requiredFactCoverage
        && metrics.answers.harmfulContradictions
            === RAG_EVALUATION_THRESHOLDS.harmfulContradictions;
    const abstentionReady = metrics.answers.abstentionRate
        >= RAG_EVALUATION_THRESHOLDS.abstentionRate;
    const citationsReady = metrics.citations.status === 'verified'
        && (metrics.citations.precision ?? 0)
            >= RAG_EVALUATION_THRESHOLDS.citationPrecision
        && (metrics.citations.requiredCoverage ?? 0)
            >= RAG_EVALUATION_THRESHOLDS.requiredCitationCoverage
        && metrics.citations.contextSubsetRate === 1;
    const latencyMs = {
        retrieval: summarizeDurations(observations.map(value => value.durationsMs.retrieval)),
        provider: summarizeDurations(observations.map(value => value.durationsMs.provider)),
        endToEnd: summarizeDurations(observations.map(value => value.durationsMs.endToEnd)),
    };
    const performanceReady = latencyMs.endToEnd.p95 < RAG_EVALUATION_THRESHOLDS.chatP95Ms;
    const functionalReady = ingestionReady
        && retrievalReady
        && factsReady
        && abstentionReady
        && citationsReady;

    return {
        generatedAt: options.generatedAt ?? new Date().toISOString(),
        evaluationMode: RAG_EVALUATION_MODE,
        corpus: {
            manuals: corpus.length,
            pages: corpus.reduce((sum, manual) => sum + manual.pages, 0),
            extractedWords: corpus.reduce((sum, manual) => sum + manual.extractedWords, 0),
        },
        ingestion: {
            ready: ingestions.filter(result => result.status === 'READY').length,
            total: ingestions.length,
            results: [...ingestions],
            latencyMs: summarizeDurations(ingestions.map(value => value.durationMs)),
        },
        questions: questionScores,
        metrics,
        latencyMs,
        thresholds: {
            ingestionReady,
            retrievalReady,
            factsReady,
            abstentionReady,
            citationsReady,
            performanceReady,
            functionalReady,
        },
    };
}

export function scoreProductChatAcceptance(
    ingestions: readonly EvaluationIngestionResult[],
    observations: readonly EvaluationObservation[],
    receipts: readonly ProductChatPathReceipt[],
    generatedAt?: string,
    tenantIsolationAttestation?: ProductTenantIsolationAttestation,
): RagProductChatAcceptanceReport {
    const questionIds = [...RAG_PRODUCT_CHAT_QUESTION_IDS];
    const selectedQuestions = questionIds.map(questionId => {
        const question = MANUAL_EVALUATION_QUESTIONS.find(candidate =>
            candidate.id === questionId
        );
        if (!question) {
            throw new Error(`Missing pinned product chat question: ${questionId}`);
        }
        return question;
    });
    if (
        new Set(questionIds).size !== questionIds.length
        || selectedQuestions.length !== MANUAL_EVALUATION_QUESTIONS.length
        || MANUAL_EVALUATION_QUESTIONS.some(question =>
            !questionIds.includes(
                question.id as typeof RAG_PRODUCT_CHAT_QUESTION_IDS[number],
            )
        )
    ) {
        throw new Error('Pinned product chat question selection drifted');
    }
    const receiptByQuestion = new Map(receipts.map(receipt => [
        receipt.questionId,
        receipt,
    ]));
    if (
        receiptByQuestion.size !== receipts.length
        || receipts.some(receipt => !questionIds.includes(
            receipt.questionId as typeof RAG_PRODUCT_CHAT_QUESTION_IDS[number],
        ))
    ) {
        throw new Error('Product chat path receipts are duplicate or unexpected');
    }

    const scored = scoreRagEvaluation(ingestions, observations, {
        questions: selectedQuestions,
        generatedAt,
    });
    const answerableQuestionIds = new Set(selectedQuestions
        .filter(question => question.kind === 'answerable')
        .map(question => question.id));
    const tenantIsolationCanaryReady = productTenantIsolationCanaryReady(
        tenantIsolationAttestation,
    );
    const receiptsReady = questionIds.every(questionId => {
        const receipt = receiptByQuestion.get(questionId);
        return receipt?.pathInvoked === true
            && receipt.service === 'chatService.chat'
            && receipt.transport === 'non-sse'
            && receipt.chatbotType === 'MANUAL'
            && receipt.actorFacilityAuthorized
            && receipt.tenantScoped
            && receipt.tenantScopeCanaryFingerprintSha256
                === tenantIsolationAttestation?.canaryFingerprintSha256
            && receipt.conversationPersisted
            && receipt.assistantTypeVerified
            && receipt.citationSchemaVerified
            && receipt.persistedMessageCount === 2
            && (
                answerableQuestionIds.has(questionId)
                    ? receipt.providerCompleted
                    : questionId === 'isolation-cummins-fault-history'
                        ? !receipt.providerCompleted
                        : true
            );
    });
    const productPathReady = tenantIsolationCanaryReady
        && receipts.length === questionIds.length
        && receiptsReady;
    const observedProductCalls = receipts.filter(receipt =>
        receipt.pathInvoked
    ).length;
    const observedProviderGenerations = receipts.filter(receipt =>
        receipt.providerCompleted
    ).length;
    const directAnswerable = selectedQuestions.filter(question =>
        question.kind === 'answerable' && !question.crossDocument
    ).length;
    const crossDocument = selectedQuestions.filter(question =>
        question.kind === 'answerable' && question.crossDocument
    ).length;
    const abstention = selectedQuestions.filter(question =>
        question.kind === 'abstention'
    ).length;
    const facilityIsolation = selectedQuestions.filter(question =>
        question.kind === 'facility-isolation'
    ).length;
    const manualsCovered = new Set(selectedQuestions.flatMap(question =>
        question.expectedSourceIds
    )).size;
    const productFunctionalReady = scored.thresholds.ingestionReady
        && scored.thresholds.factsReady
        && scored.thresholds.abstentionReady
        && scored.thresholds.citationsReady;
    const accepted = productPathReady
        && productFunctionalReady
        && scored.thresholds.performanceReady;

    return {
        generatedAt: scored.generatedAt,
        evaluationMode: RAG_PRODUCT_CHAT_ACCEPTANCE_MODE,
        questionSelection: {
            policy: 'pinned-full-manual-coverage-v1',
            questionIds,
            directAnswerable,
            crossDocument,
            abstention,
            facilityIsolation,
            facilityIsolationExecution:
                'product-path-retrieval-only-no-provider',
            manualsCovered,
            expectedProductCalls: questionIds.length,
            maximumProviderGenerations: questionIds.length - facilityIsolation,
        },
        execution: {
            expectedProductCalls: questionIds.length,
            observedProductCalls,
            observedProviderGenerations,
            tenantIsolationCanaryReady,
            productPathReady,
        },
        tenantIsolationAttestation: tenantIsolationAttestation ?? null,
        runtimeSafeguards: {
            nonStreamingProviderAbort:
                'enforced-chatService-model-invoke-consumes-abort-signal',
        },
        knownLimitations: {},
        metricProvenance: {
            answerAndCitationScorer: 'shared-fact-specific-rag-scorer',
            retrievalEvidence: 'unverifiable-product-path-does-not-return-raw-candidates',
            citationSubsetEvidence: 'product-returned-source-membership-witness',
            componentLatency: 'whole-product-call-conservative-upper-bound',
            endToEndLatency: 'measured-chatService.chat-wall-clock',
            structuredMetricsMixed: false,
        },
        questions: scored.questions,
        metrics: scored.metrics,
        latencyMs: scored.latencyMs,
        thresholds: {
            ...scored.thresholds,
            productPathReady,
            productFunctionalReady,
            accepted,
        },
    };
}
