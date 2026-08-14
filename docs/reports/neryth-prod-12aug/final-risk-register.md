# Neryth_prod_12Aug — final risk register

**Exact tested code checkpoint:** `c7eb087ecc0700688625accc49727d5418b709de`
**Disposition:** no release risk is accepted; `accepted-by = NONE`.

| ID | Severity | Current evidence | Required closure | Accepted-by |
|---|---|---|---|---|
| R-001 | P0 open external | Staging engine and eight adapter contracts are locally implemented/reviewed; real execution is fail-closed exit 78 because host/config/credentials/signing trust are absent | Install isolated staging inputs, execute all eight gates, verify signed cleanup-zero receipt against exact SHA | NONE |
| R-002 | P0 open external | Mobile is intentionally frozen; device/artifact/signing/store evidence remains unavailable | Physical Android/iOS matrix, signed AAB/IPA provenance and store readback | NONE |
| R-003 | P1 open external | Exact local 100 VU/100 rps/5m run passed 30,000 iterations, p95 16.1851 ms, failure/dropped/429 all zero; no capacity claim | Production-like p99, pool, queue, CPU/memory and outage thresholds with timestamped evidence | NONE |
| R-004 | P1 open external | Sentry release binding and provider boundaries are code-closed; real mail/AI/storage/WAF/Sentry/scanner recovery is not attested | External outage/recovery, route/readback and approved scanner-writer receipts | NONE |
| R-005 | P1 controlled | Exact `c7eb087` guarded gate passed focused 5, browser 48, isolation 120 and AI/RAG 38; cleanup all zero | Repeat exact guarded gate after any runtime change and on isolated staging | NONE |
| R-006 | P1 controlled | Immutable coverage passed: backend 83.93% lines/91.37% changed; frontend 63.05% lines/94.42% changed; critical worker 90.48% | Preserve per-file/anti-gaming policy; improve frontend global long-term debt | NONE |
| R-007 | P1 controlled | Dependency audit graph was zero in root/backend/frontend/mobile/Zapier; later closure deltas add no dependency package | Keep full audits and lock review on every dependency change | NONE |
| R-008 | P1 controlled | Plan-base explicit-any checker is zero; both typechecks and bounded seam reviews passed | Reject broad casts, reflection escapes and checker bypasses | NONE |
| R-009 | P1 controlled | Sealed scan `a6e9ad24..54811ec5` completed 652/652 paths; its one low Zapier CLI finding is removed in descendants; later Sentry/staging deltas were independently reviewed | Do not represent layered evidence as a sealed current-HEAD scan; scan final deploy candidate if policy requires it | NONE |
| R-010 | P1 open external | No external owner approval or production authorization exists | Only after all blockers close, create repository-external signed/time-bounded approval in a separate authorized session | NONE |

## Closed code findings

- Shared-host lockout fan-out: tenant identity is no longer disclosed or used
  before tenant selection; regression coverage remains green.
- Self-asserted release approval: receipt verification requires trusted detached
  signing, owner-only bounded evidence, exact approval/manifest/image bytes and
  bounded issuance/lifetime.
- Normalized login errors: string and structured backend error envelopes render
  safely without losing the invalid-credential message.
- Worker fatal telemetry: bootstrap and heartbeat failures capture, attempt a
  bounded flush and exit fail-closed even when the telemetry transport rejects.

Code closure does not authorize deployment. P0/P1 external release gates remain
open, so production approval remains forbidden.
