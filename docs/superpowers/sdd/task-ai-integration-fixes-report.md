# Remaining AI Integration Fixes Report

## Commit identity

- Base SHA: `8954be8f15f54c0eb8c2b4e758a466f6e0e89de2`
- Branch: `codex/remaining-ai-integration-fixes`
- Final commit SHA: recorded in the controller handoff after this report is committed (a commit cannot embed its own content-derived SHA).
- Worktree: `/private/tmp/neryth-remaining-ai-integration-fixes`

## Findings closed

### 1. Streaming provider admission now owns the complete iteration

- `backend/src/services/ai/aiProviderService.ts`
  - Extracted an idempotent shared admission lease that owns the concurrency slot and daily-token reservation together.
  - Added `withRateLimitAsyncIterable`, which acquires before creating the provider iterable and holds the lease until the iterable finishes, throws, or is closed by `return()` after consumer cancellation.
  - Successful full consumption commits the estimate exactly once. Provider factory/iteration failure, queue overflow, queue timeout, and consumer cancellation release the reservation exactly once.
  - Preserved bounded FIFO admission, minute-window scheduling, and aggregate content-free status.
- `backend/src/services/ai/aiProviderService.test.ts`
  - Proves a queued request cannot enter while a stream is between chunks.
  - Proves FIFO wake-up after full completion, queue overflow, queue timeout, provider throw, early consumer `return()`, provider-generator closure, released token capacity, and zero pending waiters/active slots.

### 2. Streaming persistence, cost, and quota finalization are ordered safely

- `backend/src/services/ai/chatService.ts`
  - Routes provider streaming through `withRateLimitAsyncIterable` with one prompt-derived token estimate.
  - Persists the conversation and AI cost record before yielding the terminal `done` chunk. A route/client that stops on `done` can no longer skip required side effects.
  - Moved monthly quota release to one outer `finally`; success, provider error, persistence error, cost error, route break, and early consumer cancellation share the same single release site.
  - Added an internal abort signal option and kept stream failure logs content-free.
- `backend/src/routes/ai.ts`
  - Uses an `AbortController` tied to the response `close` event. A disconnected SSE client aborts provider work and closes the service iterator.
  - Cleanup is idempotent, removes the listener, clears the heartbeat, and avoids writes after a confirmed disconnect.
  - Stream-route failures use a constant event code rather than reflecting provider error text.
- `backend/src/services/ai/chatService.test.ts`
  - Proves save and cost logging are complete before `done` is observed.
  - Proves quota release exactly once on route-style break, provider failure, persistence failure, and early iterator cancellation.
  - Proves an early cancellation closes the underlying provider iterable and provider error content does not enter logs.
- `backend/src/routes/aiStatusStream.test.ts`
  - Proves the route breaks on `done`, closes the iterator, does not write later chunks, and releases the passed reservation through service finalization.
  - Proves early SSE disconnect aborts the signal, closes the iterator, releases once, and suppresses the terminal event on the dead connection.

### 3. AI status polling is bounded, single-flight, and content-free

- `backend/src/routes/ai.ts`
  - Added an authenticated per-user status limiter: 12 requests per minute with the existing API error envelope.
  - Uses provider health metadata for both model names and returns no tenant/user data.
  - Status failures log only a constant event code and return the existing `{ error: { code, message } }` contract.
- `backend/src/services/ai/aiProviderService.ts`
  - Added a five-second provider-config-keyed cache and one in-flight promise per active configuration, including brief failure caching.
  - Routes the static `health check` embedding through the shared admission controller with a three-token estimate.
  - Returns a constant failure message; provider endpoints, credentials, response bodies, and exception text are not exposed.
  - Cache keys contain provider/model/base-URL selectors and only a credential-presence boolean, never credential values.
- `backend/src/services/ai/chatService.ts`
  - Propagates the actual configured embedding model into the status response.
- Tests prove concurrent probe coalescing, rapid success caching, TTL expiry/re-probe, brief failure caching, shared slot/token accounting, content-free failures, per-user route limiting, error-contract preservation, and absence of tenant/user identifiers.

### 4. Embedding fallback configuration and dormant Ollama estimates are consistent

- `backend/src/services/ai/aiProviderService.ts`
  - Anthropic's OpenAI embedding fallback now forwards the configured OpenAI `baseURL` exactly, matching the direct OpenAI path.
- `backend/src/services/ai/ollamaService.ts`
  - The dormant direct Ollama embedding/chat exports now provide conservative character-based estimates to the shared controller.
  - Empty/minimal calls reserve at least one token; chat includes both the optional system prompt and all message content.
- `backend/src/services/ai/aiProviderService.test.ts`
  - Proves the exact fallback proxy URL is passed to `OpenAIEmbeddings`.
  - Proves legacy Ollama calls share bounded concurrency and commit the expected six estimated tokens for the test payloads.
- `backend/src/services/ai/index.ts`
  - Exports the streaming-safe shared admission helper with the existing AI service surface.

## Failure modes handled

- A provider `AsyncIterable` cannot escape the shared controller while it is still producing chunks.
- Queue overflow and timeout never call the stream factory and release their daily reservation.
- Provider throw and consumer `return()` close the provider iterator, release the slot, and leave no waiter behind.
- A client cannot observe terminal `done` before conversation persistence and cost logging succeed.
- Persistence failure withholds `done`; every generator exit still releases monthly quota once.
- SSE disconnect aborts the provider signal and does not attempt an `end` or error event on the closed response.
- Rapid or concurrent status polling cannot create unbounded provider probes.
- Failed health probes are briefly cached and cannot reflect provider exception content.
- Status responses contain global provider/model availability only, with no tenant or user payload.
- Anthropic embedding fallback cannot silently bypass a configured OpenAI-compatible proxy.
- Legacy Ollama calls no longer bypass daily token accounting with a missing estimate.

## Verification evidence

All commands ran in `/private/tmp/neryth-remaining-ai-integration-fixes` or its `backend` directory. No verification command used production services.

1. Isolated dependencies and generated client:

   ```bash
   cd backend && npm ci && npx prisma generate
   ```

   Exit `0`; 1,009 packages installed, audit reported 0 vulnerabilities, and Prisma Client 5.22.0 was generated inside the isolated worktree.

2. Final combined AI regression:

   ```bash
   cd backend && npm test -- --run \
     src/config/config.test.ts \
     src/services/ai/aiProviderService.test.ts \
     src/services/ai/providerDataBoundary.test.ts \
     src/services/ai/chatService.test.ts \
     src/services/ai/ragPipeline.test.ts \
     src/services/ai/embeddingService.test.ts \
     src/services/ai/ollamaService.test.ts \
     src/routes/aiStatusStream.test.ts
   ```

   Exit `0`: 8 files, 222 tests passed.

3. Full backend suite:

   ```bash
   cd backend && npm test
   ```

   Exit `0`: 146 files passed, 1 suite skipped; 3,108 tests passed and 37 were intentionally skipped.

4. Backend typecheck and production build:

   ```bash
   cd backend && npx tsc --noEmit
   cd backend && npm run build
   ```

   Both exited `0` with no diagnostics.

5. Backend lint:

   ```bash
   cd backend && npm run lint
   ```

   Exit `0`; no diagnostics.

6. Tenant-scope static gates:

   ```bash
   npm run check:raw-sql
   npm run check:upsert
   ```

   Both exited `0`. Raw SQL scanned 325 TypeScript files and all 13 call sites were scoped or explicitly exempted. Upsert scanned 325 files and all 6 call sites contained `companyId` in `where` and `create`.

7. Diff hygiene:

   ```bash
   git diff --check
   ```

   Exit `0`; no whitespace errors.

The first full-suite/build attempt deliberately reused the main checkout's installed dependencies and exposed that they were stale relative to this branch's schema and package lock (`@simplewebauthn/server` missing and generated Prisma enums/models absent). No application assertion in the AI scope failed. The symlink was replaced with an isolated `npm ci` plus local `prisma generate`; the final full suite and build above then passed. The main checkout's dependency tree was not modified.

## Self-review

- Confirmed every acquired shared lease has one idempotent settlement path and every async iterable exit reaches it.
- Confirmed a stream's daily estimate is committed only after full provider iteration; cancellation and provider failure return the reservation.
- Confirmed `streamChat` has one monthly quota release statement in its outer `finally` and no earlier release remains.
- Confirmed persistence and cost logging precede the terminal chunk and failure prevents `done`.
- Confirmed the route passes the abort signal into the service, listens on the response rather than request-body completion, and removes its close listener during cleanup.
- Confirmed health cache keys never include API-key values and cached values contain no tenant/user fields.
- Confirmed health failures, stream failures, and route failures do not log raw provider exceptions or request/response content.
- Confirmed provider-boundary masking and company/facility RAG filters remain unchanged; all prior boundary/RAG/embedding suites are included in the 222-test combined gate.
- Confirmed Anthropic fallback forwards `baseURL` without normalization or rewriting.
- Confirmed legacy Ollama retained the reviewed privacy boundary while adding only conservative estimates to the already shared controller.
- Fixed two test-only static typing issues found during the first build review, then reran typecheck, build, focused tests, and the full suite.

## Residual risks and limits

- Admission counters and the five-second health cache are process-local. A multi-process deployment still multiplies provider concurrency and status probes by process count; a distributed limiter/cache is a separate architecture change.
- Provider health retains its existing embedding-probe semantics; it does not perform a paid chat completion. A healthy embedding backend therefore does not prove that a separate Anthropic chat endpoint is reachable.
- SSE cancellation requests provider abort through LangChain and also closes the iterator. A transport that ignores `AbortSignal` may take longer to release its own network resources, although application admission/quota cleanup still follows iterator closure.
- Character-based token estimates are intentionally conservative approximations, not tokenizer-exact billing.
- No frontend files or user-facing translations changed, so frontend/i18n gates were not part of this backend-only task.
- Verification used Node `v24.6.0`; the repository's supported floor and CI runtime remain Node `22.13`.

## Forbidden-action confirmation

No production command, deployment, push, external provider mutation, database migration, schema edit, infrastructure edit, tenant/facility authorization change, secret output, destructive external operation, or modification of `/Users/kaantufan/Desktop/neryth` occurred. All implementation and generated dependency artifacts remained in the isolated worktree.
