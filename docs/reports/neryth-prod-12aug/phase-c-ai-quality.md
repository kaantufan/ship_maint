# Phase C AI Quality Gate — Static Evidence

**Status:** implemented as a static, aggregate-only policy gate.

## Delivered boundary

The gate at `backend/src/services/ai/evaluation/qualityGate.ts` accepts only a
complete aggregate evaluation record and returns either a grounded pass or one
fixed deterministic fallback. It has no provider, network, database, queue, or
production chat dependency.

The static policy blocks a pass for:

- any tenant or facility leakage;
- any unsupported critical claim;
- less than 100% citation validity;
- unverified retrieval or citation evidence;
- recall, precision, coverage, or abstention below the documented threshold;
- missing, vacuous, malformed, or internally inconsistent aggregates.

The fallback contains only an `INSUFFICIENT_EVIDENCE` code, a fixed safe
message, and an empty citation list. It does not expose tenant, facility, user,
prompt, retrieved-content, or provider metadata.

## Static verification

| Check | Result |
| --- | --- |
| `npx vitest run src/services/ai/evaluation/qualityGate.test.ts` | 12 passed |
| `npx vitest run src/services/ai/evaluation/qualityGate.test.ts src/services/ai/evaluation/ragEvaluator.test.ts` | 77 passed |
| `npx eslint src/services/ai/evaluation/qualityGate.ts` | passed |
| `npx tsc --noEmit` | blocked by concurrent branding work: `BrandingRecord.emailLogoUrl` missing in `src/routes/branding.ts` |

## Boundaries still outside this slice

This is not provider, production-chat, deployment, security, or release
approval. An approved future integration may supply the documented aggregate
contract to the gate, but must retain existing tenant, facility, and RBAC
enforcement and separately demonstrate runtime behavior.
