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
    recallAt5: 0.90,
    meanReciprocalRank: 0.80,
    sourceCorrectness: 0.95,
    requiredFactCoverage: 0.85,
    harmfulContradictions: 0,
    abstentionRate: 1,
    documentCitationPrecision: 0.95,
    pageCitationPrecision: 0.85,
    chatP95Ms: 3_000,
});

export const RAG_EVALUATOR_VERSION = '2026-07-29-r4';
export const RAG_EVALUATOR_RULESET_HASH = createHash('sha256')
    .update(JSON.stringify({
        version: RAG_EVALUATOR_VERSION,
        thresholds: RAG_EVALUATION_THRESHOLDS,
        questions: MANUAL_EVALUATION_QUESTIONS,
        abstentionPolicy: 'marker-without-value-claim-or-citation;isolation-retrieval-zero',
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

export interface EvaluationIngestionResult {
    manualId: ManualCorpusId;
    status: 'READY' | 'FAILED';
    chunks: number;
    durationMs: number;
    pageCount?: number;
    extractedWords?: number;
    errorCode?: string;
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
    retrieval: readonly EvaluationRetrievedChunk[];
    citations: readonly EvaluationCitation[];
    /** Exact provider-visible evidence context; never a full prompt. */
    providerContext: string;
    durationsMs: {
        retrieval: number;
        provider: number;
        endToEnd: number;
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
    firstRelevantRank: number | null;
    recallAt5: number | null;
    reciprocalRank: number | null;
    sourceCorrect: boolean;
    documentCitationPrecision: number | null;
    pageCitationPrecision: number | null;
    citationContextSubset: boolean;
    requiredFactCoverage: number | null;
    missingFactGroups: string[];
    harmfulContradictions: string[];
    abstained: boolean;
    abstentionCorrect: boolean | null;
}

export interface RagEvaluationReport {
    generatedAt: string;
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
        recallAt5: number;
        meanReciprocalRank: number;
        sourceCorrectness: number;
        requiredFactCoverage: number;
        harmfulContradictions: number;
        abstentionCorrect: number;
        abstentionTotal: number;
        abstentionRate: number;
        documentCitationPrecision: number;
        pageCitationPrecision: number;
        citationContextSubsetRate: number;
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
        || !Number.isInteger(pageStart)
        || !Number.isInteger(pageEnd)
        || pageStart <= 0
        || pageEnd < pageStart
    ) {
        return null;
    }
    return { start: pageStart, end: pageEnd };
}

function rangesOverlap(left: PhysicalPageRange, right: PhysicalPageRange): boolean {
    return left.start <= right.end && right.start <= left.end;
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
    expectedPages: readonly PhysicalPageRange[],
): boolean {
    const actual = normalizedPages(value);
    return actual !== null && expectedPages.some(expected => rangesOverlap(actual, expected));
}

function isRelevantChunk(
    chunk: EvaluationRetrievedChunk,
    question: ManualEvaluationQuestion,
): boolean {
    return sourceMatches(chunk.sourceId, chunk.sourceDocument, question.expectedSourceIds)
        && pageMatches(chunk, question.expectedPages);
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
    const ranked = [...observation.retrieval]
        .sort((left, right) => left.rank - right.rank);
    const firstRelevant = answerable
        ? ranked.find(chunk => isRelevantChunk(chunk, question))
        : undefined;
    const firstRelevantRank = firstRelevant?.rank ?? null;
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
    const documentCorrect = observation.citations.filter(citation =>
        sourceMatches(citation.sourceId, citation.sourceDocument, question.expectedSourceIds)
    ).length;
    const pageCorrect = observation.citations.filter(citation =>
        sourceMatches(citation.sourceId, citation.sourceDocument, question.expectedSourceIds)
        && pageMatches(citation, question.expectedPages)
    ).length;
    const abstained = answerAbstains(observation);

    return {
        questionId: question.id,
        kind: question.kind,
        firstRelevantRank,
        recallAt5: answerable ? Number(firstRelevantRank !== null && firstRelevantRank <= 5) : null,
        reciprocalRank: answerable && firstRelevantRank !== null ? 1 / firstRelevantRank : answerable ? 0 : null,
        sourceCorrect: answerable && documentCorrect > 0,
        documentCitationPrecision: observation.citations.length > 0
            ? documentCorrect / observation.citations.length
            : answerable ? 0 : null,
        pageCitationPrecision: observation.citations.length > 0
            ? pageCorrect / observation.citations.length
            : answerable ? 0 : null,
        citationContextSubset: observation.citations.every(citation =>
            citationIsInProviderContext(citation, observation.providerContext)
        ),
        requiredFactCoverage: answerable && question.factGroups.length > 0
            ? (question.factGroups.length - missingFactGroups.length) / question.factGroups.length
            : null,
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
                    || observation.retrieval.length === 0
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
    const allCitations = observations.flatMap(observation => {
        const question = questions.find(candidate => candidate.id === observation.questionId);
        if (!question) return [];
        return observation.citations.map(citation => ({ citation, question }));
    });
    const correctDocumentCitations = allCitations.filter(({ citation, question }) =>
        sourceMatches(citation.sourceId, citation.sourceDocument, question.expectedSourceIds)
    ).length;
    const correctPageCitations = allCitations.filter(({ citation, question }) =>
        sourceMatches(citation.sourceId, citation.sourceDocument, question.expectedSourceIds)
        && pageMatches(citation, question.expectedPages)
    ).length;
    const metrics = {
        recallAt5: mean(answerableScores.map(score => score.recallAt5 ?? 0)),
        meanReciprocalRank: mean(answerableScores.map(score => score.reciprocalRank ?? 0)),
        sourceCorrectness: mean(answerableScores.map(score => Number(score.sourceCorrect))),
        requiredFactCoverage: mean(answerableScores.map(score => score.requiredFactCoverage ?? 0)),
        harmfulContradictions: questionScores.reduce(
            (sum, score) => sum + score.harmfulContradictions.length,
            0,
        ),
        abstentionCorrect: abstentionScores.filter(score => score.abstentionCorrect).length,
        abstentionTotal: abstentionScores.length,
        abstentionRate: mean(abstentionScores.map(score => Number(score.abstentionCorrect))),
        documentCitationPrecision: allCitations.length > 0
            ? correctDocumentCitations / allCitations.length
            : 0,
        pageCitationPrecision: allCitations.length > 0
            ? correctPageCitations / allCitations.length
            : 0,
        citationContextSubsetRate: mean(questionScores.map(score =>
            Number(score.citationContextSubset)
        )),
    };
    const ingestionReady = ingestions.length === corpus.length
        && corpus.every(manual => ingestions.some(result =>
            result.manualId === manual.id
            && result.status === 'READY'
            && result.chunks > 0
        ));
    const retrievalReady = metrics.recallAt5 >= RAG_EVALUATION_THRESHOLDS.recallAt5
        && metrics.meanReciprocalRank >= RAG_EVALUATION_THRESHOLDS.meanReciprocalRank
        && metrics.sourceCorrectness >= RAG_EVALUATION_THRESHOLDS.sourceCorrectness;
    const factsReady = metrics.requiredFactCoverage >= RAG_EVALUATION_THRESHOLDS.requiredFactCoverage
        && metrics.harmfulContradictions === RAG_EVALUATION_THRESHOLDS.harmfulContradictions;
    const abstentionReady = metrics.abstentionRate >= RAG_EVALUATION_THRESHOLDS.abstentionRate;
    const citationsReady = metrics.documentCitationPrecision
        >= RAG_EVALUATION_THRESHOLDS.documentCitationPrecision
        && metrics.pageCitationPrecision >= RAG_EVALUATION_THRESHOLDS.pageCitationPrecision
        && metrics.citationContextSubsetRate === 1;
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
