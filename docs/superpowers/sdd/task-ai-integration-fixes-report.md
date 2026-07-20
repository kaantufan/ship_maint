# Remaining AI Integration Fixes Report

## Commit identity

- Original implementation base SHA: `8954be8f15f54c0eb8c2b4e758a466f6e0e89de2`
- Independent-review follow-up base SHA: `c9f25ce8a52646f52e7cd74e667d85307b6d67c2`
- Final re-review follow-up base SHA: `5ac2a7b2fb682ad5cd513dfad0a128e541da9a7a`
- Branch: `codex/remaining-ai-integration-fixes`
- Final commit SHA: recorded in the controller handoff after this report is committed (a commit cannot embed its own content-derived SHA).
- Worktree: `/private/tmp/neryth-remaining-ai-integration-fixes`

## Findings closed

### 1. Streaming provider admission owns the complete iteration and reacts to aborts

- `backend/src/services/ai/aiProviderService.ts`
  - Uses one idempotent lease for the concurrency slot and daily-token reservation.
  - Holds that lease until the provider iterable completes, throws, is aborted, or is closed by consumer `return()`.
  - Makes queued admission `AbortSignal`-aware: an aborted waiter is removed from its exact FIFO position, its timer/listener is detached, and later waiters keep their order.
  - Races an active provider `next()` against abort without creating an ignored promise chain. A later provider rejection remains observed, so it cannot become an unhandled rejection.
  - Requests provider iterator closure on abort without waiting forever for a transport whose `iterator.return()` hangs. Application admission settles promptly while the late close failure remains observed.
  - Races the provider factory/setup promise against the same abort signal. This covers LangChain implementations whose `stream()` call waits for the first network chunk before returning an iterable.
  - If setup resolves after abort, its iterable is closed asynchronously without reclaiming the already released lease; setup and cleanup rejections are always observed.
  - Commits the estimate only after complete provider iteration; all incomplete paths release it exactly once.
- `backend/src/services/ai/aiProviderService.test.ts`
  - Covers bounded FIFO admission, queue overflow/timeout, queued abort, active abort, provider failure, early return, released token capacity, and clean counters.
  - Includes the hostile combination of a hanging `iterator.return()` and a late rejected `next()` and asserts prompt settlement with no `unhandledRejection`.
  - Includes hung setup followed by late iterable resolve and late setup rejection. Both prove prompt `activeRequests=0` and `reservedTokensToday=0`, exact late close, and no unhandled rejection.

### 2. SSE reservation ownership starts before quota acquisition

- `backend/src/routes/ai.ts`
  - Registers the response `close` listener before starting the asynchronous monthly-quota reservation.
  - Tracks whether the reservation is still route-owned or has been handed to `streamChat`.
  - If the client disconnects while quota acquisition is pending, the eventual reservation is released once and provider streaming never starts.
  - Header setup and `flushHeaders()` are inside the same ownership boundary. A synchronous header/flush failure releases the route-owned reservation once and does not leak raw error content.
  - Cleanup is idempotent, clears the heartbeat, removes the close listener, closes the service iterator, and avoids writes/end calls after confirmed disconnect.
- `backend/src/routes/aiStatusStream.test.ts`
  - Covers disconnect during quota acquisition, `setHeader` failure, `flushHeaders` failure, disconnect after handoff, terminal `done`, exact release, and content-free logging.

### 3. Quota-backed chat requires durable cost accounting before release

- `backend/src/services/ai/costTracker.ts`
  - Keeps the existing best-effort mode for non-quota callers.
  - Adds strict mode for quota-backed chat. A rejected or ambiguous database insert raises a constant, content-free `AI_COST_PERSISTENCE_FAILED` error.
  - Does not retry the insert because the current ledger has no idempotency key; a blind retry could double-charge usage.
- `backend/src/services/ai/quotaService.ts`
  - Adds an idempotent `retainUntilExpiry()` settlement state.
  - A retained reservation cannot later be released accidentally; Redis expiry at the monthly boundary remains the bounded fail-closed fallback.
- `backend/src/services/ai/chatService.ts`
  - Persists conversation and cost before yielding terminal `done`.
  - Releases quota for failures before provider completion, provider errors, and early provider-stream cancellation.
  - Releases quota through the async-generator `finally` when abort wins during provider setup, before the provider iterable exists.
  - Retains quota until expiry when the provider has completed but durable cost accounting has not, including conversation-persistence failure, strict cost-write failure, and consumer cancellation in the post-provider/pre-persistence warning phase.
  - Releases quota after durable cost persistence. Settlement is centralized in `finally` and remains exact once.
- Tests prove best-effort versus strict cost behavior, exact release/retention transitions, no terminal `done` on persistence failure, and the full provider/persistence/cancellation matrix.

### 4. OpenAI-compatible embedding and chat base URLs follow real LangChain contracts

- `backend/src/services/ai/aiProviderService.ts`
  - Both direct OpenAI embeddings and Anthropic's OpenAI embedding fallback pass the configured proxy through `configuration: { baseURL }`.
  - OpenAI chat uses the same typed `configuration: { baseURL }` client option.
  - Anthropic chat uses the package's typed `anthropicApiUrl` field rather than an ignored top-level `baseURL` property.
  - This matches `@langchain/openai` 0.5.18; the previously reviewed top-level `baseURL` shape is ignored by that runtime.
- `backend/src/services/ai/aiProviderOpenAIContract.test.ts`
  - Does not mock `@langchain/openai` or `@langchain/anthropic`.
  - Instantiates the actual OpenAI 0.5.18 and Anthropic 0.3.34 constructors and verifies their runtime client/API URL state.
  - Sets conflicting vendor environment fallbacks and proves explicit chat configuration wins.

### 5. Status polling, privacy boundaries, and legacy estimates remain bounded

- Provider status uses a five-second configuration-keyed single-flight cache, shared admission, failure caching, constant errors, and credential-presence-only cache selectors.
- The authenticated per-user status route remains limited to 12 requests per minute and returns no tenant/user data.
- Provider-bound masking and company/facility RAG filters remain unchanged and covered by the focused boundary tests.
- Dormant direct Ollama chat/embedding calls continue to use conservative, minimum-one token estimates through the shared controller.

## Failure modes handled

- A provider iterable cannot escape admission while still producing chunks.
- Queue timeout, overflow, and queued abort do not call the provider factory or strand a token reservation.
- Abort settles application capacity even when provider cleanup hangs; late provider rejection is still observed.
- Abort during provider setup immediately releases admission and reserved daily tokens; late factory resolution/rejection cannot reopen or reject the completed request.
- SSE disconnect can happen before, during, or after quota acquisition without leaking a reservation or starting unwanted provider work.
- Header initialization failure cannot strand a route-owned reservation.
- A client cannot observe terminal `done` before conversation and cost persistence complete.
- Pre-provider/provider-error/early-provider-cancel paths release quota; post-provider missing-durability paths retain it until bounded expiry.
- Ambiguous cost inserts are not retried without an idempotency contract.
- Provider, persistence, stream, and route failures do not reflect exception text or request content into logs/responses.
- Configured OpenAI and Anthropic proxies are honored by the real embedding/chat constructors independently of vendor environment fallbacks.

## Verification evidence

All commands ran in `/private/tmp/neryth-remaining-ai-integration-fixes` or its `backend` directory. No verification command called production or an external AI provider.

1. Focused AI/config/route regression:

   ```bash
   cd backend && npx vitest run \
     src/config/config.test.ts \
     src/services/ai/aiProviderOpenAIContract.test.ts \
     src/services/ai/aiProviderService.test.ts \
     src/services/ai/providerDataBoundary.test.ts \
     src/services/ai/chatService.test.ts \
     src/services/ai/costTracker.test.ts \
     src/services/ai/quotaService.test.ts \
     src/services/ai/ragPipeline.test.ts \
     src/services/ai/embeddingService.test.ts \
     src/services/ai/ollamaService.test.ts \
     src/routes/aiStatusStream.test.ts
   ```

   Exit `0`: 11 files and 246 tests passed.

2. Full backend suite:

   ```bash
   cd backend && npm test
   ```

   Exit `0`: 148 files passed, 1 suite skipped; 3,129 tests passed and 37 were intentionally skipped.

3. Backend typecheck, build, and lint:

   ```bash
   cd backend && npx tsc --noEmit
   cd backend && npm run build
   cd backend && npm run lint
   ```

   All exited `0` with no diagnostics.

4. Tenant-scope static gates and dependency audit:

   ```bash
   npm run check:raw-sql
   npm run check:upsert
   npm audit --prefix backend --audit-level=high
   ```

   All exited `0`. Raw SQL scanned 327 TypeScript files and all 13 call sites were scoped or explicitly exempted. Upsert scanned 327 files and all 6 call sites contained `companyId` in `where` and `create`. The backend audit reported 0 vulnerabilities.

5. Live security verifier:

   ```bash
   cd backend && npm run verify:security
   ```

   This was invoked but is not a valid pass/fail signal in the isolated worktree because no backend was listening on `http://localhost:3001`. HTTP-dependent probes returned status `0`; its generated output was not retained and the repository's tracked snapshot was restored unchanged. No security claim is based on this unavailable live target.

6. Diff hygiene and secret scan:

   ```bash
   git diff --check
   git diff --binary 5ac2a7b2fb682ad5cd513dfad0a128e541da9a7a | gitleaks stdin --no-banner --redact
   ```

   Both exited `0`; the diff had no whitespace errors and Gitleaks scanned the complete follow-up patch with no leaks found.

The worktree uses an isolated `backend/node_modules` installed with `npm ci` and a locally generated Prisma Client. The main checkout's dependencies and source tree were not modified.

## Self-review

- Confirmed each admission waiter detaches its abort listener on admit, timeout, reset, or abort.
- Confirmed active abort has no ignored promise chain and does not await a potentially unbounded provider close.
- Confirmed setup abort detaches its listener, releases the admission/token lease before late settlement, and observes both late setup and late cleanup failures.
- Confirmed a late-resolved iterable is closed only by detached setup cleanup and cannot also reach the main iterator cleanup path.
- Confirmed every SSE reservation has exactly one current owner and the ownership transfer occurs only after the service iterable is created.
- Confirmed route cleanup remains idempotent across close, header failure, stream failure, and normal completion.
- Confirmed quota settlement distinguishes provider completion from durable persistence instead of treating all exceptions alike.
- Confirmed retention also runs when async-generator `return()` jumps directly to `finally` after provider completion.
- Confirmed strict persistence errors and all new logs are constant/content-free.
- Confirmed no insert retry was introduced without an idempotency key or schema migration.
- Confirmed the real installed `@langchain/openai` and `@langchain/anthropic` constructors, not only permissive mocks, prove explicit proxy configuration over conflicting environment fallback.
- Confirmed provider-bound privacy masking, tenant/facility RAG scope, RBAC, schema, migrations, and infrastructure remain untouched.

## Residual risks and limits

- Admission counters and the five-second health cache are process-local. A multi-process deployment still multiplies provider concurrency and probes by process count; a distributed limiter/cache is a separate architecture change.
- Retaining a reservation after an ambiguous cost insert can temporarily overcount quota if the database committed but the client observed failure. This is the intentional fail-closed choice until the ledger gains an idempotency key; retention is bounded by the reservation's monthly Redis expiry.
- Provider health retains embedding-probe semantics and does not prove a separate Anthropic chat endpoint is reachable.
- On abort, application capacity is released promptly even if the provider transport ignores `AbortSignal`; that transport may continue consuming its own network resources until it notices cancellation or times out.
- Character-based token estimates are conservative approximations, not tokenizer-exact billing.
- `verify:security` requires a running local backend and could not be evaluated in this isolated verification pass.
- No frontend files or user-facing strings changed, so frontend/i18n gates were outside this backend-only scope.
- Verification used Node `v24.6.0`; the repository's supported floor and CI runtime remain Node `22.13`.

## Forbidden-action confirmation

No production command, deployment, push, external provider mutation, database migration, schema edit, infrastructure edit, tenant/facility authorization change, secret output, or destructive external operation occurred. All implementation and generated dependency artifacts remained in the isolated worktree.
