# Phase C RAG Grounding — Static Evidence

**Status:** local, deterministic service and route contract implemented.

## Grounding order

For RAG-enabled chat, tenant retrieval remains the first and authoritative
operation. It calls `retrieveContext(message, companyId, { facilityId })`, so
manual evidence is constrained by both the authenticated company and the
already-authorized facility.

Only when that result is below the evidence threshold does chat read the
platform-owned System KB. The two contexts are never merged. The narrow global
Prisma exception is limited to the `SystemKbDocument` / `SystemKbChunk` query
inside `retrieveSystemKb`; it is not used for tenant or facility data.

## Fallback provenance and safety

- A System KB citation has `sourceType: "SYSTEM_KB"` and its immutable document
  `version`; tenant manual citations cannot acquire these fields through raw
  retrieval context.
- The System KB path goes through the same document sanitization, provider-data
  boundary, exact `[Source N]` citation selection, and no-citation abstention
  rules as tenant manuals.
- A missing, malformed, low-score, unavailable, or uncited fallback cannot
  yield a substantive answer. It returns the existing
  `INSUFFICIENT_EVIDENCE` outcome with no sources.
- System KB fallback telemetry contains only event type, chatbot type, language
  and source count. It contains no message, retrieved chunk, citation content,
  secret, tenant identifier, facility identifier, or provider error string.

## Route boundary

`POST /api/ai/chat` and `POST /api/ai/chat/stream` accept an optional supported
System KB language and reject unsupported values before facility, quota, model,
or stream work. The language only controls a fallback after tenant evidence is
insufficient; it cannot change tenant retrieval scope.

## Static verification

| Check | Result |
| --- | --- |
| `chatService.test.ts` | 53 passed |
| `systemKbRetrievalService.test.ts` | 2 passed |
| `aiStatusStream.test.ts` | 20 passed |
| `aiEmbeddingScope.test.ts` | 5 passed |
| Focused aggregate | 80 passed |
| `npx tsc --noEmit` | passed |
| Targeted ESLint (`chatService.ts`, `systemKbRetrievalService.ts`, `ai.ts`) | passed |

## Deliberate limits

No provider, production route, database migration, embedding, ingestion, or
live System KB readback was performed. This static contract does not certify
production answer quality or release readiness; those need the separately
approved integration environment and artifact-backed evaluation.
