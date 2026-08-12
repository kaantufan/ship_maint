/**
 * Pure, aggregate-only acceptance gate for AI/RAG evaluation evidence.
 *
 * This module intentionally has no provider, database, or runtime-chat
 * dependency. Its fallback is safe to return when an evaluator cannot prove
 * grounded, scoped behavior from a complete aggregate evidence record.
 */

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

export const AI_QUALITY_GATE_FALLBACK = Object.freeze({
    code: 'INSUFFICIENT_EVIDENCE',
    message: 'I cannot answer from verified tenant and facility evidence.',
    citations: Object.freeze([] as const),
});

export type AiQualityGateReason =
    | 'INVALID_EVALUATION_EVIDENCE'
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
