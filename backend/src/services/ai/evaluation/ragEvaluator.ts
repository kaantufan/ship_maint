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

export const RAG_EVALUATION_MODE = Object.freeze({
    kind: 'structured-manual-evaluator',
    productionChatEquivalent: false,
    productionGenerationAcceptance: 'not-assessed',
    purpose: 'retrieval, evidence, citation, answer-fact, and latency measurement',
});

export const RAG_EVALUATOR_VERSION = '2026-07-29-a0';
export const RAG_EVALUATOR_RULESET_HASH = createHash('sha256')
    .update(JSON.stringify({
        version: RAG_EVALUATOR_VERSION,
        thresholds: RAG_EVALUATION_THRESHOLDS,
        chunkProfile: MANUAL_EVALUATION_CHUNK_PROFILE,
        evaluationMode: RAG_EVALUATION_MODE,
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
