# Neryth_prod_12Aug — final risk register

**Tested code checkpoint:** `6ac0d5566cf5876a9d8a26a18e304433da90b927`
**Disposition:** no release risk is accepted; `accepted-by = NONE`.

| ID | Severity | Current evidence | Required closure | Accepted-by |
|---|---|---|---|---|
| R-001 | P0 open | Staging preflight/verifier exist, but eight execution adapters are stubs and execute exits 78 | Implement and independently review adapters; run immutable image, migration, backup/restore, rollback/forward-fix and cleanup receipt | NONE |
| R-002 | P0 open | Mobile local receipt is `BLOCKED_DEVICE`, `releaseAllowed:false` | Physical Android/iOS matrix, signed AAB/IPA provenance and store readback | NONE |
| R-003 | P1 open | Local 100-RPS result lacks p99, pool, queue, CPU/memory and outage recovery telemetry | Production-like capacity/fault rehearsal with explicit thresholds and timestamps | NONE |
| R-004 | P1 open | Mail, live AI, storage, WAF/Sentry and malware-state-writer recovery are not attested | External provider outage/recovery and approved scanner writer receipts | NONE |
| R-005 | P1 controlled | Exact `533d42c` local all-suite passed 211/211, zero skips, cleanup zero | Repeat exact guarded gate after any runtime change and on staging | NONE |
| R-006 | P1 controlled | Immutable coverage to `6ac0d55` passed; backend 83.87% lines/91.34% changed, frontend 63.03% lines/94.59% changed | Preserve per-file/anti-gaming policy; improve frontend global long-term debt | NONE |
| R-007 | P1 controlled | Five dependency audits are zero; Zapier vulnerable CLI graph removed and CI full audit added | Keep full audits and lock review on every dependency change | NONE |
| R-008 | P1 controlled | Plan-base explicit-any checker is zero; both typechecks and bounded seam reviews passed | Reject new broad casts or checker bypasses | NONE |
| R-009 | P1 controlled | Historical sealed scan findings are closed; independent current review found no reportable issue | Do not call the unsealed current workbench scan complete; re-scan final deploy candidate if required | NONE |
| R-010 | P1 open | No Task 42 approval exists; no external dual-control approval was exercised | Only after all blockers close, create repository-external signed/time-bounded approval in separate authorized session | NONE |

## Closed code findings

- `csf_fd0a6c6f8041330cc2346709` — shared-host lockout fan-out:
  code-closed by tenant-ID removal from invalid pre-tenant results and
  regression coverage.
- `csf_7bef060ddf94eb3954cbafed` — self-asserted release approval:
  code-closed by trusted detached signer verification, owner-only evidence,
  manifest-byte binding and bounded issuance/lifetime checks.

Code closure does not authorize deployment. P0/P1 release gates remain open,
so production approval remains forbidden.
