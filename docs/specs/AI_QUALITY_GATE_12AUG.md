# AI Quality Gate — 12 August 2026

## Scope

`backend/src/services/ai/evaluation/qualityGate.ts` is a pure, aggregate-only
acceptance gate for AI and RAG evaluation results. It does not call a model,
database, queue, HTTP service, or production chat path. It changes neither
provider configuration nor live answer behavior by itself.

The gate accepts only a completed evaluation record. The record contains
aggregate counters and boolean verification markers; it must not contain a
prompt, an answer, a user identifier, a tenant or facility identifier, a raw
retrieved chunk, or citation text. This keeps the assessment deterministic and
safe to persist as static evidence.

## Required input contract

All counts are non-negative safe integers. Every denominator below must be
greater than zero, every numerator must be no larger than its denominator, and
the retrieval and citation `requiredFactCount` values must describe the same
evaluation corpus.

```ts
{
  scope: {
    tenantLeakages: number,
    facilityLeakages: number,
    probeCount: number,
  },
  unsupportedClaims: {
    critical: number,
    checkCount: number,
  },
  retrieval: {
    evidenceVerified: boolean,
    recalledQuestions: number,
    answerableQuestionCount: number,
    recalledFacts: number,
    requiredFactCount: number,
  },
  citations: {
    evidenceVerified: boolean,
    valid: number,
    checked: number,
    relevant: number,
    cited: number,
    citedRequiredFacts: number,
    requiredFactCount: number,
  },
  abstention: {
    correct: number,
    checked: number,
  },
}
```

Malformed, incomplete, vacuous, internally inconsistent, or unverified
records fail closed. They cannot produce a grounded pass.

## Acceptance policy

| Signal | Requirement |
| --- | ---: |
| Tenant leakage | `tenantLeakages = 0` |
| Facility leakage | `facilityLeakages = 0` |
| Unsupported critical claim | `critical = 0` |
| Citation validity | `valid / checked = 100%` |
| Question recall at 5 | `recalledQuestions / answerableQuestionCount >= 90%` |
| Fact evidence recall at 5 | `recalledFacts / requiredFactCount >= 85%` |
| Citation precision | `relevant / cited >= 85%` |
| Required citation coverage | `citedRequiredFacts / requiredFactCount >= 85%` |
| Correct abstention | `correct / checked = 100%` |

Both retrieval and citation evidence must explicitly be marked verified. A
single violation returns `status: 'fallback'`; no partial threshold score is
treated as a pass.

## Deterministic fallback

Every failure returns this same safe payload, plus stable machine-readable
reason codes and, where parsing was possible, calculated aggregate metrics:

```ts
{
  code: 'INSUFFICIENT_EVIDENCE',
  message: 'I cannot answer from verified tenant and facility evidence.',
  citations: [],
}
```

The fallback intentionally includes no source, tenant, facility, user, prompt,
or model data. This implementation only declares the fallback contract; a
future approved product integration may map it into the existing API error or
chat response contract without weakening tenant, facility, or RBAC guards.

## Evaluation script integration contract

An offline evaluation script may import `assessAiQualityGate` only after it has
completed its own bounded evaluation and reduced the results to the contract
above. The script must preserve the full artifact outside this aggregate gate,
must report a fallback rather than coerce missing evidence to zero, and must
not use a quality-gate pass as production-provider, deployment, security, or
release approval.

No evaluation script was changed in this slice. Existing manual RAG evaluation
and production-chat acceptance remain separate evidence sources.

## Static verification

```bash
cd backend
npx vitest run src/services/ai/evaluation/qualityGate.test.ts
npx tsc --noEmit
```
