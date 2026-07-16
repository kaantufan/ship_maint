# Remaining AI Limiter Task Report

## Commit scope

- Base SHA: `023ac8f69f700a558bbd97d68e0f4f4d3ac5d568`
- Branch: `codex/remaining-ai-limiter`
- Final commit SHA: recorded in the controller handoff after this report is committed (a commit cannot embed its own content-derived SHA).
- Worktree: `/private/tmp/neryth-remaining-limiter`

## Files changed and design decisions

- `backend/src/config/aiConfig.ts`
  - Added `AI_MAX_QUEUED_REQUESTS` with a default of `100`.
  - Added `AI_MAX_QUEUE_WAIT_MS` with a default of `30000` milliseconds.
  - Both values are parsed as strict positive safe integers. Queue depth has a documented hard ceiling of `10000`; queue wait is capped at Node's maximum reliable timer delay (`2147483647` milliseconds), so an oversized value cannot silently become a near-immediate timer.
  - Extracted a queue-only environment validator so startup can fail fast on invalid admission settings without eagerly loading provider credentials.
- `backend/src/config/index.ts`
  - Added eager validation of the two queue environment values to the existing application startup validation path.
  - Kept AI provider credential validation lazy: startup still does not require the selected provider's API key before an AI provider is used.
- `backend/src/config/config.test.ts`
  - Added startup coverage proving both queue variables fail fast when out of bounds.
  - Added a regression test proving missing OpenAI credentials remain accepted by general startup validation.
- `backend/src/services/ai/aiProviderService.ts`
  - Replaced recursive slot reacquisition with a bounded FIFO admission queue.
  - Added explicit waiter states (`queued`, `admitted`, `timed_out`) so a waiter is settled and removed once.
  - Added one wake-up scheduler and one wake timer. The scheduler handles synchronous concurrency releases plus timed queue expiry and minute-window rollover.
  - The scheduler timer is unreferenced so queued waiters do not keep an otherwise idle Node.js process alive during shutdown.
  - The scheduler reserves admission before resolving a waiter and drains all currently eligible FIFO waiters without exceeding the concurrency or minute limit.
  - Added immediate `AIProviderError` / `RATE_LIMITED` rejection on queue overflow and timed `RATE_LIMITED` rejection on queue expiry.
  - Added queue depth and queue limits to aggregate status output without request content or identity data.
  - Reset the daily window before checking the next token estimate, preventing stale prior-day usage from rejecting the first request of a new day.
  - Replaced the non-atomic daily check/update with synchronous, window-bound token reservations. Active and queued requests reserve budget before admission; successful calls commit it, while admission failures, timeouts, overflow, and provider failures release it.
  - Bound each reservation to a monotonically increasing daily-window identity. A queued request admitted after midnight cannot charge its old reservation to the new day.
- `backend/src/services/ai/ollamaService.ts`
  - Confirmed and removed the independent unbounded semaphore queue.
  - Routed legacy direct Ollama embedding and chat calls through the shared bounded controller.
- `backend/src/services/ai/aiProviderService.test.ts`
  - Added deterministic fake-timer coverage for minute-budget starvation, FIFO order, overflow, timeout removal/no late admission, provider callback rejection, simultaneous releases, day rollover, clean state reset, aggregate status, real configuration defaults, and invalid queue configuration.
  - Added regression coverage for concurrent daily-budget admission, budget held by queued callers, reservation release on timeout/overflow/provider failure, and a queued reservation crossing midnight.
  - Added a legacy Ollama integration test proving direct embedding and chat calls share the same bounded concurrency controller.

## Failure modes handled

- Queue memory growth is capped by configuration; excess callers fail immediately.
- A caller cannot wait forever: the shared scheduler expires it at its deadline.
- A timed-out waiter is removed and marked before rejection, so a later release or rollover cannot consume a slot on its behalf.
- Saturating the minute budget no longer starves the queue when there are no active requests to release; the minute rollover has an explicit wake-up.
- Rejected provider callbacks release their reserved slot in `finally` and wake queued work.
- Daily-token admission is atomic within the process: concurrent and queued estimates cannot collectively exceed the configured daily budget.
- Admission timeout, queue overflow, and provider failure release their daily reservation; successful completion commits it exactly once.
- Reservations from an elapsed day are invalidated by window identity and never debit the new day's counter.
- Concurrent releases drain up to all available capacity while preserving FIFO admission.
- Active request state is defensively prevented from becoming negative, and every admission is guarded by both concurrency and minute capacity.
- Invalid zero, negative, fractional, non-numeric, unsafe, hard-ceiling, or timer-overflow queue settings fail during application startup.

## Verification evidence

All commands ran in `/private/tmp/neryth-remaining-limiter` or its `backend` directory.

1. `npm ci` — exit `0`; 1009 packages installed, audit reported 0 vulnerabilities.
2. Baseline `npx vitest run src/services/ai/aiProviderService.test.ts` — exit `0`; 19 tests passed before changes.
3. TDD red run after adding the new contract tests — exit `1` as expected; missing reset API, queue limits, and validation produced 19 failures.
4. Independent-review red run for atomic daily reservations/startup validation — startup invalid-queue coverage failed and the concurrent over-budget case remained pending under the old check/update behavior, confirming both regressions before the fix.
5. Final `npx vitest run src/services/ai/aiProviderService.test.ts src/config/config.test.ts` — exit `0`; 106 tests passed across 2 files, including reservation races, midnight rollover, queue failure release, startup bounds, lazy credentials, and Ollama shared-controller integration.
6. `npx tsc --noEmit` — exit `0`; no diagnostics.
7. `npm run lint -- --quiet` — exit `0`; no diagnostics.
8. `git diff --check` — exit `0`; no whitespace errors.

## Self-review

- Confirmed every admission increments `activeRequests` and `requestsThisMinute` exactly once and every admitted callback has one `finally` release.
- Confirmed scheduler ordering is reset elapsed windows, expire deadlines, drain eligible FIFO waiters, then schedule the next earliest timeout or minute rollover.
- Confirmed queue status contains only counters and configured limits.
- Confirmed direct Ollama calls no longer retain a second queue.
- Confirmed reservations include queued waiters, are committed only after provider success, and are released on every rejected path.
- Confirmed daily-window rollover clears aggregate reservations and prevents an old-window completion from charging the new window.
- Confirmed startup queue validation is isolated from lazy provider configuration and credential loading.
- Found and fixed a scalability issue during review: earliest-deadline selection originally spread the entire bounded queue into `Math.min`; it now scans iteratively and cannot hit the JavaScript argument-count limit.
- Confirmed the additional startup files were limited to the parent-authorized queue-validation path and its regression tests.

## Remaining risks

- The limiter remains process-local, as it was before this task. Multiple backend processes do not share counters; a distributed limiter would require a separate cross-process design and was outside Task 3.
- Full backend and integration suites are intentionally deferred to the integration branch's Task 7 gates; this task ran the required focused suite, typecheck, and lint.

## Forbidden-action confirmation

No production command, deployment, push, provider mutation, endpoint/tenant/facility access change, secret output, destructive operation, or edit to `/Users/kaantufan/Desktop/neryth` occurred.
