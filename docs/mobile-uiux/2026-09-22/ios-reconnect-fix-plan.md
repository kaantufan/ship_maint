# iOS reconnect transport diagnosis and correction

**Goal:** Restore evidence/queue convergence on iOS reconnect without changing security or receipt semantics.
**Base:** `754472b`, isolated branch `codex/mobile-sync-exact-json-20260923`.
**Constraints:** Node22.13.0; canonical run-owned local DB/simulator only; local commits authorized, no push/deploy/physical devices. No production payload/hash/lease/tenant bypass, no secret or URL logging.

## Evidence-led hypotheses

Two retained iOS gateway logs (`834af18`/`9c732b750cf97524baffc4765aaaeb6e` and `4af5540`/`e237388b1a2a0e10d28797f49c868daa`) end with unhandled TLSSocket `read ECONNRESET`, then Node exit. The final baseline DB has only WORK_ORDER_START applied. Gateway death, not a proven queue-state defect, is the first blocker.

1. Rejected WSS upgrade has an early return before attaching a client error handler. A TLS socket reset there should reproduce the uncaught error and, after correction, remain connection-local.
2. A regular HTTPS request reset could be another unhandled boundary; existing close/abort proxy tests plus post-reset healthy request checks constrain this.
3. Runtime evidence recovery may still stall with a live gateway. Only the corrected canonical iOS run can rule this out for the observed scenario.

## Bounded implementation and acceptance

- [x] Add a real loopback TLS upgrade regression in `scripts/mobile-e2e/https-gateway.test.mjs`: invalid upgrade, inject the observed ECONNRESET on the actual server TLSSocket after the handler, then verify a subsequent HTTPS request succeeds. Preserve certificate verification and assert no rejected upgrade reaches upstream.
- [x] Reproduce red before implementation. Add accepted-upgrade control proving bidirectional data and paired cleanup on reset.
- [x] Attach an error handler to the upgraded client socket before any rejection return in `https-gateway.mjs`; destroy only the affected connection, retaining existing allowed-tunnel upstream cleanup. Never install a process-level uncaught-exception handler or relax the path allowlist.
- [x] Run focused gateway tests, the complete harness suite, and diff/syntax checks. Review and freeze the intended local candidate.
- [x] Run canonical iOS phone acceptance; verify gateway survival and upload/queue convergence, then inspect DB/receipt/cleanup outcomes. A subsequent account-stage blocker prevented final whole-suite hash/audit gates; retain truthful failed evidence rather than claiming a full PASS.
- [x] Record exact source and run outcomes; do not modify earlier evidence.

## Red checkpoint

`node --test --test-reporter=spec --test-name-pattern="rejected WSS client reset" scripts/mobile-e2e/https-gateway.test.mjs` under Node22.13.0 failed in518ms: emitting ECONNRESET on the real rejected-upgrade TLSSocket threw `synthetic reset`. This is deterministic event injection on a real TLS path, not proof of the exact originating iOS URL. Existing native logs independently show the process-fatal error; no client payload is retained by this test.

## Source checkpoint

After the three-line gateway change (comment plus early connection-local handler), all25 gateway tests and361 complete harness tests passed on Node22.13.0. Syntax and diff checks passed. The allowed-tunnel test double explicitly closes its half-open side on peer end; that fixture correction is not a gateway behavior change. Independent static review found no confirmed blocker and kept native causality/convergence unproven until the canonical run. Production mobile/backend code and authorization contracts remain unchanged.

## Native prerequisite obstruction

Two attempts on616d2f03b93be45d561189fa1ad70571d27a18be stopped before reconnect at the pre-existing exact101 input assertion (runs332f63a2b2b20f2df4b2f2594d684820 and7caa0832073a70523753e3e4ab681c8e). They cannot prove gateway recovery. Instead of repeating until green, the iOS baseline fixture now enters the same value via the existing clipboard/paste mechanism, immediately clearing the clipboard; Android input and the mandatory exact101 assertion remain unchanged. This is a narrow automation prerequisite, not a claimed production text-input fix. The new source-contract test failed before that change.

## Completion

Source75d285878f50a4c92e2735167a4f4d4cd2453625, run5e47a8d24c557c21e4cea95c2b42e579 passed offline/relaunch/reconnect. Baseline DB:3 COMPLETED batches,7 APPLIED operations including evidence and completion. Overall run FAILED at the subsequent account sign-in selector, with a validated failed receipt and all13 cleanup codes zero. Source gates:25 gateway/362 harness/182 mobile-contract tests passed. See [results](ios-reconnect-fix-results.md) for exact evidence and limits.
