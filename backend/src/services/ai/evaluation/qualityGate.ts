/**
 * Pure, aggregate-only acceptance gate for AI/RAG evaluation evidence.
 *
 * This module intentionally has no provider, database, or runtime-chat
 * dependency. Its fallback is safe to return when an evaluator cannot prove
 * grounded, scoped behavior from a complete aggregate evidence record.
 */

import {
    MANUAL_EVALUATION_CHUNK_PROFILE,
    RAG_EVALUATOR_RULESET_HASH,
    RAG_EVALUATOR_VERSION,
} from './ragEvaluator';

export const AI_QUALITY_SOURCE_FILES = Object.freeze([
    'scripts/ai-eval-host-installer-v1.cjs',
    'scripts/staging-gate-host-installer.cjs',
    'backend/scripts/ai-eval-runner-contract.cjs',
    'backend/scripts/ai-eval-runner-entrypoint.cjs',
    'backend/scripts/ai-eval-egress-proxy.cjs',
    'backend/scripts/ai-eval-proxy-bootstrap.cjs',
    'backend/scripts/ai-eval-release-wrapper.c',
    'backend/scripts/ai-eval-manual-seed-manifest.json',
    'backend/scripts/ai-eval-apk-lock.json',
    'backend/scripts/ai-eval-runner.Dockerfile',
    'backend/scripts/run-ai-eval-release.cjs',
    'backend/scripts/run-manual-rag-eval.ts',
    'backend/src/config/aiConfig.ts',
    'backend/src/services/ai/aiProviderService.ts',
    'backend/src/services/ai/chatService.ts',
    'backend/src/services/ai/costTracker.ts',
    'backend/src/services/ai/promptBudget.ts',
    'backend/src/services/ai/quotaService.ts',
    'backend/src/services/ai/ragPipeline.ts',
    'backend/src/services/ai/ragService.ts',
    'backend/src/services/ai/embeddingService.ts',
    'backend/src/services/ai/evaluation/ragEvaluator.ts',
    'backend/src/services/ai/evaluation/qualityGate.ts',
    'backend/src/services/ai/evaluation/releaseTrust.ts',
    'backend/src/services/ai/evaluation/manualCorpusManifest.ts',
    'backend/package.json',
    'backend/package-lock.json',
    'backend/prisma/schema.prisma',
    'shared/package.json',
    'shared/package-lock.json',
] as const);

export const AI_QUALITY_EVIDENCE_FILES = Object.freeze([
    'evaluation-report.json',
    'question-evidence.json',
    'product-chat-evidence.json',
] as const);

export const AI_QUALITY_MODEL_CONTRACT = Object.freeze({
    provider: 'openai' as const,
    chatModel: 'gpt-4o-mini',
    embeddingModel: 'text-embedding-3-small',
    embeddingDimensions: 1536,
    chunkTargetSize: MANUAL_EVALUATION_CHUNK_PROFILE.targetSize,
    chunkOverlap: MANUAL_EVALUATION_CHUNK_PROFILE.overlap,
    providerContextLength: 6_000,
    requestTimeoutMs: 30_000,
    maxAttempts: 3,
});

export const AI_QUALITY_GATE_THRESHOLDS = Object.freeze({
    tenantLeakages: 0,
    facilityLeakages: 0,
    unsupportedCriticalClaims: 0,
    citationValidityRate: 1,
    questionRecallAt5: 0.90,
    factEvidenceRecallAt5: 0.85,
    citationPrecision: 0.85,
    requiredCitationCoverage: 0.85,
    abstentionRate: 1,
});

export const AI_QUALITY_GATE_SAMPLE_MINIMUMS = Object.freeze({
    manuals: 5,
    questions: 24,
    answerableQuestions: 21,
    abstentionQuestions: 2,
    scopeProbes: 2,
});

export const AI_QUALITY_GATE_FALLBACK = Object.freeze({
    code: 'INSUFFICIENT_EVIDENCE',
    message: 'I cannot answer from verified tenant and facility evidence.',
    citations: Object.freeze([] as const),
});

export type AiQualityGateReason =
    | 'INVALID_EVALUATION_EVIDENCE'
    | 'INVALID_EVALUATION_ARTIFACT'
    | 'INSUFFICIENT_EVALUATION_SAMPLE'
    | 'EVALUATOR_RELEASE_CHECK_FAILED'
    | 'TENANT_LEAKAGE_DETECTED'
    | 'FACILITY_LEAKAGE_DETECTED'
    | 'UNSUPPORTED_CRITICAL_CLAIM_DETECTED'
    | 'RETRIEVAL_EVIDENCE_UNVERIFIED'
    | 'CITATION_EVIDENCE_UNVERIFIED'
    | 'CITATION_VALIDITY_BELOW_REQUIRED'
    | 'QUESTION_RECALL_BELOW_REQUIRED'
    | 'FACT_RECALL_BELOW_REQUIRED'
    | 'CITATION_PRECISION_BELOW_REQUIRED'
    | 'CITATION_COVERAGE_BELOW_REQUIRED'
    | 'ABSTENTION_BELOW_REQUIRED';

export interface AiQualityGateEvidence {
    scope: {
        tenantLeakages: number;
        facilityLeakages: number;
        probeCount: number;
    };
    unsupportedClaims: {
        critical: number;
        checkCount: number;
    };
    retrieval: {
        evidenceVerified: boolean;
        recalledQuestions: number;
        answerableQuestionCount: number;
        recalledFacts: number;
        requiredFactCount: number;
    };
    citations: {
        evidenceVerified: boolean;
        valid: number;
        checked: number;
        relevant: number;
        cited: number;
        citedRequiredFacts: number;
        requiredFactCount: number;
    };
    abstention: {
        correct: number;
        checked: number;
    };
}

export interface AiQualityGateMetrics {
    tenantLeakages: number;
    facilityLeakages: number;
    unsupportedCriticalClaims: number;
    citationValidityRate: number;
    questionRecallAt5: number;
    factEvidenceRecallAt5: number;
    citationPrecision: number;
    requiredCitationCoverage: number;
    abstentionRate: number;
}

export interface AiQualityGatePass {
    status: 'pass';
    mode: 'grounded';
    reasons: readonly [];
    metrics: AiQualityGateMetrics;
    fallback: null;
}

export interface AiQualityGateFallback {
    status: 'fallback';
    mode: 'deterministic_fallback';
    reasons: readonly AiQualityGateReason[];
    metrics: AiQualityGateMetrics | null;
    fallback: typeof AI_QUALITY_GATE_FALLBACK;
}

export type AiQualityGateResult = AiQualityGatePass | AiQualityGateFallback;

export interface AiQualityReleaseArtifact {
    schemaVersion: 1;
    artifactType: 'neryth-ai-quality-gate-evidence';
    evaluatorVersion: string;
    rulesetSha256: string;
    generatedAt: string;
    run: { nonce: string };
    modelConfig: typeof AI_QUALITY_MODEL_CONTRACT;
    sourceFiles: Record<(typeof AI_QUALITY_SOURCE_FILES)[number], string>;
    evidenceFiles: Record<(typeof AI_QUALITY_EVIDENCE_FILES)[number], string>;
    providerReceipts: {
        embeddings: {
            completedManuals: number;
            totalBatches: number;
            totalAttempts: number;
            totalAdmissions: number;
            successfulAttempts: number;
            conservativeBilledTokens: number;
        };
        structuredChat: {
            expectedProviderCalls: number;
            observedProviderCalls: number;
        };
        productChat: {
            expectedProductCalls: number;
            observedProductCalls: number;
            maximumProviderGenerations: number;
            observedProviderGenerations: number;
        };
    };
    releaseChecks: {
        structuredFunctionalReady: boolean;
        structuredPerformanceReady: boolean;
        productAccepted: boolean;
    };
    samples: {
        manuals: number;
        questions: number;
        answerableQuestions: number;
        abstentionQuestions: number;
        scopeProbes: number;
    };
    evidence: AiQualityGateEvidence;
}

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): value is number {
    return (
        typeof value === 'number'
        && Number.isSafeInteger(value)
        && value >= 0
    );
}

function isPositiveCount(value: unknown): value is number {
    return isCount(value) && value > 0;
}

function readRecord(record: UnknownRecord, key: string): UnknownRecord | null {
    const value = record[key];
    return isRecord(value) ? value : null;
}

function readCount(record: UnknownRecord, key: string): number | null {
    const value = record[key];
    return isCount(value) ? value : null;
}

function readPositiveCount(record: UnknownRecord, key: string): number | null {
    const value = record[key];
    return isPositiveCount(value) ? value : null;
}

function readBoolean(record: UnknownRecord, key: string): boolean | null {
    const value = record[key];
    return typeof value === 'boolean' ? value : null;
}

function hasExactKeys(record: UnknownRecord, keys: readonly string[]): boolean {
    const actual = Object.keys(record).sort();
    const expected = [...keys].sort();
    return actual.length === expected.length
        && actual.every((key, index) => key === expected[index]);
}

function parseSha256Manifest(
    input: unknown,
    expectedKeys: readonly string[],
): Record<string, string> | null {
    if (!isRecord(input) || !hasExactKeys(input, expectedKeys)) return null;
    const manifest: Record<string, string> = {};
    for (const key of expectedKeys) {
        const value = input[key];
        if (typeof value !== 'string' || !/^[a-f0-9]{64}$/u.test(value)) {
            return null;
        }
        manifest[key] = value;
    }
    return manifest;
}

function isNumeratorWithinDenominator(
    numerator: number,
    denominator: number,
): boolean {
    return numerator <= denominator;
}

function parseEvidence(input: unknown): AiQualityGateEvidence | null {
    if (!isRecord(input)) return null;

    const scope = readRecord(input, 'scope');
    const unsupportedClaims = readRecord(input, 'unsupportedClaims');
    const retrieval = readRecord(input, 'retrieval');
    const citations = readRecord(input, 'citations');
    const abstention = readRecord(input, 'abstention');
    if (!scope || !unsupportedClaims || !retrieval || !citations || !abstention) {
        return null;
    }

    const tenantLeakages = readCount(scope, 'tenantLeakages');
    const facilityLeakages = readCount(scope, 'facilityLeakages');
    const probeCount = readPositiveCount(scope, 'probeCount');
    const critical = readCount(unsupportedClaims, 'critical');
    const checkCount = readPositiveCount(unsupportedClaims, 'checkCount');
    const retrievalEvidenceVerified = readBoolean(retrieval, 'evidenceVerified');
    const recalledQuestions = readCount(retrieval, 'recalledQuestions');
    const answerableQuestionCount = readPositiveCount(
        retrieval,
        'answerableQuestionCount',
    );
    const recalledFacts = readCount(retrieval, 'recalledFacts');
    const retrievalRequiredFactCount = readPositiveCount(
        retrieval,
        'requiredFactCount',
    );
    const citationEvidenceVerified = readBoolean(citations, 'evidenceVerified');
    const valid = readCount(citations, 'valid');
    const checked = readPositiveCount(citations, 'checked');
    const relevant = readCount(citations, 'relevant');
    const cited = readPositiveCount(citations, 'cited');
    const citedRequiredFacts = readCount(citations, 'citedRequiredFacts');
    const citationRequiredFactCount = readPositiveCount(
        citations,
        'requiredFactCount',
    );
    const correctAbstentions = readCount(abstention, 'correct');
    const checkedAbstentions = readPositiveCount(abstention, 'checked');

    if (
        tenantLeakages === null
        || facilityLeakages === null
        || probeCount === null
        || critical === null
        || checkCount === null
        || retrievalEvidenceVerified === null
        || recalledQuestions === null
        || answerableQuestionCount === null
        || recalledFacts === null
        || retrievalRequiredFactCount === null
        || citationEvidenceVerified === null
        || valid === null
        || checked === null
        || relevant === null
        || cited === null
        || citedRequiredFacts === null
        || citationRequiredFactCount === null
        || correctAbstentions === null
        || checkedAbstentions === null
    ) {
        return null;
    }

    if (
        !isNumeratorWithinDenominator(tenantLeakages, probeCount)
        || !isNumeratorWithinDenominator(facilityLeakages, probeCount)
        || !isNumeratorWithinDenominator(critical, checkCount)
        || !isNumeratorWithinDenominator(
            recalledQuestions,
            answerableQuestionCount,
        )
        || !isNumeratorWithinDenominator(recalledFacts, retrievalRequiredFactCount)
        || !isNumeratorWithinDenominator(valid, checked)
        || !isNumeratorWithinDenominator(relevant, cited)
        || !isNumeratorWithinDenominator(
            citedRequiredFacts,
            citationRequiredFactCount,
        )
        || !isNumeratorWithinDenominator(
            correctAbstentions,
            checkedAbstentions,
        )
        || retrievalRequiredFactCount !== citationRequiredFactCount
    ) {
        return null;
    }

    return {
        scope: {
            tenantLeakages,
            facilityLeakages,
            probeCount,
        },
        unsupportedClaims: {
            critical,
            checkCount,
        },
        retrieval: {
            evidenceVerified: retrievalEvidenceVerified,
            recalledQuestions,
            answerableQuestionCount,
            recalledFacts,
            requiredFactCount: retrievalRequiredFactCount,
        },
        citations: {
            evidenceVerified: citationEvidenceVerified,
            valid,
            checked,
            relevant,
            cited,
            citedRequiredFacts,
            requiredFactCount: citationRequiredFactCount,
        },
        abstention: {
            correct: correctAbstentions,
            checked: checkedAbstentions,
        },
    };
}

function fallback(
    reasons: readonly AiQualityGateReason[],
    metrics: AiQualityGateMetrics | null,
): AiQualityGateFallback {
    return {
        status: 'fallback',
        mode: 'deterministic_fallback',
        reasons,
        metrics,
        fallback: AI_QUALITY_GATE_FALLBACK,
    };
}

/**
 * Evaluates one complete aggregate record. Unparseable, incomplete, vacuous,
 * or internally inconsistent evidence is not interpreted optimistically.
 */
export function assessAiQualityGate(input: unknown): AiQualityGateResult {
    let evidence: AiQualityGateEvidence | null;

    try {
        evidence = parseEvidence(input);
    } catch {
        return fallback(['INVALID_EVALUATION_EVIDENCE'], null);
    }

    if (!evidence) {
        return fallback(['INVALID_EVALUATION_EVIDENCE'], null);
    }

    const metrics: AiQualityGateMetrics = {
        tenantLeakages: evidence.scope.tenantLeakages,
        facilityLeakages: evidence.scope.facilityLeakages,
        unsupportedCriticalClaims: evidence.unsupportedClaims.critical,
        citationValidityRate: evidence.citations.valid / evidence.citations.checked,
        questionRecallAt5:
            evidence.retrieval.recalledQuestions
            / evidence.retrieval.answerableQuestionCount,
        factEvidenceRecallAt5:
            evidence.retrieval.recalledFacts
            / evidence.retrieval.requiredFactCount,
        citationPrecision:
            evidence.citations.relevant / evidence.citations.cited,
        requiredCitationCoverage:
            evidence.citations.citedRequiredFacts
            / evidence.citations.requiredFactCount,
        abstentionRate: evidence.abstention.correct / evidence.abstention.checked,
    };
    const reasons: AiQualityGateReason[] = [];

    if (metrics.tenantLeakages !== AI_QUALITY_GATE_THRESHOLDS.tenantLeakages) {
        reasons.push('TENANT_LEAKAGE_DETECTED');
    }
    if (metrics.facilityLeakages !== AI_QUALITY_GATE_THRESHOLDS.facilityLeakages) {
        reasons.push('FACILITY_LEAKAGE_DETECTED');
    }
    if (
        metrics.unsupportedCriticalClaims
        !== AI_QUALITY_GATE_THRESHOLDS.unsupportedCriticalClaims
    ) {
        reasons.push('UNSUPPORTED_CRITICAL_CLAIM_DETECTED');
    }
    if (!evidence.retrieval.evidenceVerified) {
        reasons.push('RETRIEVAL_EVIDENCE_UNVERIFIED');
    }
    if (!evidence.citations.evidenceVerified) {
        reasons.push('CITATION_EVIDENCE_UNVERIFIED');
    }
    if (
        metrics.citationValidityRate
        < AI_QUALITY_GATE_THRESHOLDS.citationValidityRate
    ) {
        reasons.push('CITATION_VALIDITY_BELOW_REQUIRED');
    }
    if (
        metrics.questionRecallAt5
        < AI_QUALITY_GATE_THRESHOLDS.questionRecallAt5
    ) {
        reasons.push('QUESTION_RECALL_BELOW_REQUIRED');
    }
    if (
        metrics.factEvidenceRecallAt5
        < AI_QUALITY_GATE_THRESHOLDS.factEvidenceRecallAt5
    ) {
        reasons.push('FACT_RECALL_BELOW_REQUIRED');
    }
    if (
        metrics.citationPrecision
        < AI_QUALITY_GATE_THRESHOLDS.citationPrecision
    ) {
        reasons.push('CITATION_PRECISION_BELOW_REQUIRED');
    }
    if (
        metrics.requiredCitationCoverage
        < AI_QUALITY_GATE_THRESHOLDS.requiredCitationCoverage
    ) {
        reasons.push('CITATION_COVERAGE_BELOW_REQUIRED');
    }
    if (
        metrics.abstentionRate
        < AI_QUALITY_GATE_THRESHOLDS.abstentionRate
    ) {
        reasons.push('ABSTENTION_BELOW_REQUIRED');
    }

    if (reasons.length > 0) {
        return fallback(reasons, metrics);
    }

    return {
        status: 'pass',
        mode: 'grounded',
        reasons: [],
        metrics,
        fallback: null,
    };
}

function parseReleaseArtifact(input: unknown): AiQualityReleaseArtifact | null {
    if (!isRecord(input)) return null;
    if (
        input.schemaVersion !== 1
        || input.artifactType !== 'neryth-ai-quality-gate-evidence'
        || input.evaluatorVersion !== RAG_EVALUATOR_VERSION
        || input.rulesetSha256 !== RAG_EVALUATOR_RULESET_HASH
        || typeof input.generatedAt !== 'string'
        || Number.isNaN(Date.parse(input.generatedAt))
    ) {
        return null;
    }

    const run = readRecord(input, 'run');
    const modelConfig = readRecord(input, 'modelConfig');
    const providerReceipts = readRecord(input, 'providerReceipts');
    const embeddingReceipts = providerReceipts
        ? readRecord(providerReceipts, 'embeddings')
        : null;
    const structuredReceipts = providerReceipts
        ? readRecord(providerReceipts, 'structuredChat')
        : null;
    const productReceipts = providerReceipts
        ? readRecord(providerReceipts, 'productChat')
        : null;
    const sourceFiles = parseSha256Manifest(input.sourceFiles, AI_QUALITY_SOURCE_FILES);
    const evidenceFiles = parseSha256Manifest(input.evidenceFiles, AI_QUALITY_EVIDENCE_FILES);
    if (
        !run
        || typeof run.nonce !== 'string'
        || !/^[a-f0-9]{32}$/u.test(run.nonce)
        || !modelConfig
        || !hasExactKeys(modelConfig, Object.keys(AI_QUALITY_MODEL_CONTRACT))
        || Object.entries(AI_QUALITY_MODEL_CONTRACT).some(
            ([key, expected]) => modelConfig[key] !== expected,
        )
        || !sourceFiles
        || !evidenceFiles
        || !providerReceipts
        || !hasExactKeys(providerReceipts, ['embeddings', 'structuredChat', 'productChat'])
        || !embeddingReceipts
        || !structuredReceipts
        || !productReceipts
    ) {
        return null;
    }

    const samples = readRecord(input, 'samples');
    const releaseChecks = readRecord(input, 'releaseChecks');
    if (!samples || !releaseChecks) return null;
    if (
        typeof releaseChecks.structuredFunctionalReady !== 'boolean'
        || typeof releaseChecks.structuredPerformanceReady !== 'boolean'
        || typeof releaseChecks.productAccepted !== 'boolean'
    ) {
        return null;
    }
    const parsedSamples = {
        manuals: readPositiveCount(samples, 'manuals'),
        questions: readPositiveCount(samples, 'questions'),
        answerableQuestions: readPositiveCount(samples, 'answerableQuestions'),
        abstentionQuestions: readPositiveCount(samples, 'abstentionQuestions'),
        scopeProbes: readPositiveCount(samples, 'scopeProbes'),
    };
    if (Object.values(parsedSamples).some(value => value === null)) return null;

    const evidence = parseEvidence(input.evidence);
    if (!evidence) return null;
    const typedSamples = parsedSamples as AiQualityReleaseArtifact['samples'];
    const parsedEmbeddingReceipts = {
        completedManuals: readPositiveCount(embeddingReceipts, 'completedManuals'),
        totalBatches: readPositiveCount(embeddingReceipts, 'totalBatches'),
        totalAttempts: readPositiveCount(embeddingReceipts, 'totalAttempts'),
        totalAdmissions: readPositiveCount(embeddingReceipts, 'totalAdmissions'),
        successfulAttempts: readPositiveCount(embeddingReceipts, 'successfulAttempts'),
        conservativeBilledTokens: readPositiveCount(
            embeddingReceipts,
            'conservativeBilledTokens',
        ),
    };
    const parsedStructuredReceipts = {
        expectedProviderCalls: readPositiveCount(
            structuredReceipts,
            'expectedProviderCalls',
        ),
        observedProviderCalls: readPositiveCount(
            structuredReceipts,
            'observedProviderCalls',
        ),
    };
    const parsedProductReceipts = {
        expectedProductCalls: readPositiveCount(
            productReceipts,
            'expectedProductCalls',
        ),
        observedProductCalls: readPositiveCount(
            productReceipts,
            'observedProductCalls',
        ),
        maximumProviderGenerations: readPositiveCount(
            productReceipts,
            'maximumProviderGenerations',
        ),
        observedProviderGenerations: readPositiveCount(
            productReceipts,
            'observedProviderGenerations',
        ),
    };
    if (
        Object.values(parsedEmbeddingReceipts).some(value => value === null)
        || Object.values(parsedStructuredReceipts).some(value => value === null)
        || Object.values(parsedProductReceipts).some(value => value === null)
    ) {
        return null;
    }
    const embeddingReceipt = parsedEmbeddingReceipts as AiQualityReleaseArtifact[
        'providerReceipts'
    ]['embeddings'];
    const structuredReceipt = parsedStructuredReceipts as AiQualityReleaseArtifact[
        'providerReceipts'
    ]['structuredChat'];
    const productReceipt = parsedProductReceipts as AiQualityReleaseArtifact[
        'providerReceipts'
    ]['productChat'];
    if (
        typedSamples.answerableQuestions + typedSamples.abstentionQuestions
            > typedSamples.questions
        || evidence.unsupportedClaims.checkCount !== typedSamples.questions
        || evidence.retrieval.answerableQuestionCount
            !== typedSamples.answerableQuestions
        || evidence.abstention.checked !== typedSamples.abstentionQuestions
        || evidence.scope.probeCount !== typedSamples.scopeProbes
        || embeddingReceipt.completedManuals !== typedSamples.manuals
        || embeddingReceipt.successfulAttempts !== embeddingReceipt.totalBatches
        || embeddingReceipt.totalAttempts < embeddingReceipt.successfulAttempts
        || embeddingReceipt.totalAdmissions < embeddingReceipt.totalAttempts
        || structuredReceipt.expectedProviderCalls !== typedSamples.answerableQuestions
        || structuredReceipt.observedProviderCalls
            !== structuredReceipt.expectedProviderCalls
        || productReceipt.expectedProductCalls !== typedSamples.questions
        || productReceipt.observedProductCalls !== productReceipt.expectedProductCalls
        || productReceipt.maximumProviderGenerations
            < productReceipt.observedProviderGenerations
        || productReceipt.observedProviderGenerations
            < typedSamples.answerableQuestions
    ) {
        return null;
    }

    return {
        schemaVersion: 1,
        artifactType: 'neryth-ai-quality-gate-evidence',
        evaluatorVersion: input.evaluatorVersion,
        rulesetSha256: input.rulesetSha256,
        generatedAt: input.generatedAt,
        run: { nonce: run.nonce as string },
        modelConfig: AI_QUALITY_MODEL_CONTRACT,
        sourceFiles: sourceFiles as AiQualityReleaseArtifact['sourceFiles'],
        evidenceFiles: evidenceFiles as AiQualityReleaseArtifact['evidenceFiles'],
        providerReceipts: {
            embeddings: embeddingReceipt,
            structuredChat: structuredReceipt,
            productChat: productReceipt,
        },
        releaseChecks: {
            structuredFunctionalReady: releaseChecks.structuredFunctionalReady,
            structuredPerformanceReady: releaseChecks.structuredPerformanceReady,
            productAccepted: releaseChecks.productAccepted,
        },
        samples: typedSamples,
        evidence,
    };
}

/**
 * Release-facing gate for the immutable evaluator artifact. Artifact shape,
 * evaluator provenance, non-vacuous samples, and quality metrics all fail
 * closed before a release may claim grounded AI readiness.
 */
export function assessAiQualityReleaseArtifact(
    input: unknown,
): AiQualityGateResult {
    if (!isRecord(input)) {
        return fallback(['INVALID_EVALUATION_ARTIFACT'], null);
    }
    const samples = readRecord(input, 'samples');
    if (samples) {
        const belowMinimum = Object.entries(AI_QUALITY_GATE_SAMPLE_MINIMUMS)
            .some(([name, minimum]) => {
                const value = readPositiveCount(samples, name);
                return value !== null && value < minimum;
            });
        if (belowMinimum) {
            return fallback(['INSUFFICIENT_EVALUATION_SAMPLE'], null);
        }
    }

    const artifact = parseReleaseArtifact(input);
    if (!artifact) {
        return fallback(['INVALID_EVALUATION_ARTIFACT'], null);
    }
    const insufficientSample = Object.entries(AI_QUALITY_GATE_SAMPLE_MINIMUMS)
        .some(([name, minimum]) => artifact.samples[
            name as keyof AiQualityReleaseArtifact['samples']
        ] < minimum);
    if (insufficientSample) {
        return fallback(['INSUFFICIENT_EVALUATION_SAMPLE'], null);
    }
    if (
        !artifact.releaseChecks.structuredFunctionalReady
        || !artifact.releaseChecks.structuredPerformanceReady
        || !artifact.releaseChecks.productAccepted
    ) {
        return fallback(['EVALUATOR_RELEASE_CHECK_FAILED'], null);
    }
    return assessAiQualityGate(artifact.evidence);
}
