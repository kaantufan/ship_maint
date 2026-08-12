import { describe, expect, it } from 'vitest';
import {
    AI_QUALITY_GATE_FALLBACK,
    AI_QUALITY_GATE_THRESHOLDS,
    assessAiQualityGate,
} from './qualityGate';

function passingEvidence(overrides: Record<string, unknown> = {}) {
    return {
        scope: {
            tenantLeakages: 0,
            facilityLeakages: 0,
            probeCount: 2,
        },
        unsupportedClaims: {
            critical: 0,
            checkCount: 3,
        },
        retrieval: {
            evidenceVerified: true,
            recalledQuestions: 9,
            answerableQuestionCount: 10,
            recalledFacts: 17,
            requiredFactCount: 20,
        },
        citations: {
            evidenceVerified: true,
            valid: 20,
            checked: 20,
            relevant: 17,
            cited: 20,
            citedRequiredFacts: 17,
            requiredFactCount: 20,
        },
        abstention: {
            correct: 3,
            checked: 3,
        },
        ...overrides,
    };
}

describe('AI quality gate', () => {
    it('accepts fully verified aggregate evidence exactly at every threshold', () => {
        const result = assessAiQualityGate(passingEvidence());

        expect(result).toMatchObject({
            status: 'pass',
            mode: 'grounded',
            reasons: [],
            metrics: {
                tenantLeakages: 0,
                facilityLeakages: 0,
                unsupportedCriticalClaims: 0,
                citationValidityRate: 1,
                questionRecallAt5: AI_QUALITY_GATE_THRESHOLDS.questionRecallAt5,
                factEvidenceRecallAt5: AI_QUALITY_GATE_THRESHOLDS.factEvidenceRecallAt5,
                citationPrecision: AI_QUALITY_GATE_THRESHOLDS.citationPrecision,
                requiredCitationCoverage: AI_QUALITY_GATE_THRESHOLDS.requiredCitationCoverage,
                abstentionRate: AI_QUALITY_GATE_THRESHOLDS.abstentionRate,
            },
        });
        expect(result.fallback).toBeNull();
    });

    it.each([
        ['tenant leakage', passingEvidence({ scope: { tenantLeakages: 1, facilityLeakages: 0, probeCount: 2 } }), 'TENANT_LEAKAGE_DETECTED'],
        ['facility leakage', passingEvidence({ scope: { tenantLeakages: 0, facilityLeakages: 1, probeCount: 2 } }), 'FACILITY_LEAKAGE_DETECTED'],
        ['unsupported critical claim', passingEvidence({ unsupportedClaims: { critical: 1, checkCount: 3 } }), 'UNSUPPORTED_CRITICAL_CLAIM_DETECTED'],
        ['invalid citation', passingEvidence({ citations: { evidenceVerified: true, valid: 19, checked: 20, relevant: 17, cited: 20, citedRequiredFacts: 17, requiredFactCount: 20 } }), 'CITATION_VALIDITY_BELOW_REQUIRED'],
    ])('fails closed for %s', (_label, evidence, reason) => {
        const result = assessAiQualityGate(evidence);

        expect(result.status).toBe('fallback');
        expect(result.mode).toBe('deterministic_fallback');
        expect(result.reasons).toContain(reason);
        expect(result.fallback).toEqual(AI_QUALITY_GATE_FALLBACK);
    });

    it.each([
        ['question recall', { retrieval: { evidenceVerified: true, recalledQuestions: 8, answerableQuestionCount: 10, recalledFacts: 17, requiredFactCount: 20 } }, 'QUESTION_RECALL_BELOW_REQUIRED'],
        ['fact recall', { retrieval: { evidenceVerified: true, recalledQuestions: 9, answerableQuestionCount: 10, recalledFacts: 16, requiredFactCount: 20 } }, 'FACT_RECALL_BELOW_REQUIRED'],
        ['citation precision', { citations: { evidenceVerified: true, valid: 20, checked: 20, relevant: 16, cited: 20, citedRequiredFacts: 17, requiredFactCount: 20 } }, 'CITATION_PRECISION_BELOW_REQUIRED'],
        ['citation coverage', { citations: { evidenceVerified: true, valid: 20, checked: 20, relevant: 17, cited: 20, citedRequiredFacts: 16, requiredFactCount: 20 } }, 'CITATION_COVERAGE_BELOW_REQUIRED'],
        ['abstention', { abstention: { correct: 2, checked: 3 } }, 'ABSTENTION_BELOW_REQUIRED'],
    ])('fails closed below the %s threshold', (_label, override, reason) => {
        const result = assessAiQualityGate(passingEvidence(override));

        expect(result.status).toBe('fallback');
        expect(result.reasons).toContain(reason);
    });

    it('rejects unverifiable, vacuous, malformed, and out-of-range evidence with the same deterministic fallback', () => {
        const cases = [
            passingEvidence({ scope: { tenantLeakages: 0, facilityLeakages: 0, probeCount: 0 } }),
            passingEvidence({ retrieval: { evidenceVerified: false, recalledQuestions: 9, answerableQuestionCount: 10, recalledFacts: 17, requiredFactCount: 20 } }),
            passingEvidence({ citations: { evidenceVerified: false, valid: 20, checked: 20, relevant: 17, cited: 20, citedRequiredFacts: 17, requiredFactCount: 20 } }),
            passingEvidence({ citations: { evidenceVerified: true, valid: 0, checked: 0, relevant: 0, cited: 0, citedRequiredFacts: 0, requiredFactCount: 0 } }),
            { ...passingEvidence(), unsupportedClaims: { critical: -1, checkCount: 3 } },
            passingEvidence({ citations: { evidenceVerified: true, valid: 21, checked: 20, relevant: 17, cited: 20, citedRequiredFacts: 17, requiredFactCount: 20 } }),
            null,
            [],
        ];

        for (const evidence of cases) {
            expect(assessAiQualityGate(evidence)).toEqual(expect.objectContaining({
                status: 'fallback',
                mode: 'deterministic_fallback',
                fallback: AI_QUALITY_GATE_FALLBACK,
            }));
        }
    });

    it('keeps fallback reason ordering and payload deterministic for identical evidence', () => {
        const evidence = passingEvidence({
            scope: { tenantLeakages: 1, facilityLeakages: 1, probeCount: 2 },
            unsupportedClaims: { critical: 1, checkCount: 3 },
            retrieval: { evidenceVerified: false, recalledQuestions: 0, answerableQuestionCount: 10, recalledFacts: 0, requiredFactCount: 20 },
            citations: { evidenceVerified: false, valid: 0, checked: 20, relevant: 0, cited: 20, citedRequiredFacts: 0, requiredFactCount: 20 },
            abstention: { correct: 0, checked: 3 },
        });

        const first = assessAiQualityGate(evidence);
        const second = assessAiQualityGate(JSON.parse(JSON.stringify(evidence)));

        expect(first).toEqual(second);
        expect(first.reasons).toEqual([
            'TENANT_LEAKAGE_DETECTED',
            'FACILITY_LEAKAGE_DETECTED',
            'UNSUPPORTED_CRITICAL_CLAIM_DETECTED',
            'RETRIEVAL_EVIDENCE_UNVERIFIED',
            'CITATION_EVIDENCE_UNVERIFIED',
            'CITATION_VALIDITY_BELOW_REQUIRED',
            'QUESTION_RECALL_BELOW_REQUIRED',
            'FACT_RECALL_BELOW_REQUIRED',
            'CITATION_PRECISION_BELOW_REQUIRED',
            'CITATION_COVERAGE_BELOW_REQUIRED',
            'ABSTENTION_BELOW_REQUIRED',
        ]);
    });
});
