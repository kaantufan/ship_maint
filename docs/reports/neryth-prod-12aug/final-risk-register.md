# Neryth_prod_12Aug — final risk register

**Tested non-mobile code checkpoint:** `926fff0b46e306a6ffb474c4de908d664b663669`
**Disposition:** no release risk is accepted; `accepted-by = NONE`.

| ID | Severity | Current evidence | Required closure | Accepted-by |
|---|---|---|---|---|
| R-001 | P0 open external | Rehearsal v6, 25 credential roles and eight adapters passed deterministic suite 150/150; no real PASS receipt exists | Install root-owned host trust/tools and staging-only inputs; execute all gates; independently verify signed cleanup-zero receipt | NONE |
| R-002 | P0 open external | No owner approval or production authorization exists; receipt governance forces `releaseAllowed:false` | Only after all external blockers close, issue detached, short-lived, repository-external approval for the same SHA | NONE |
| R-003 | P1 open external | Real SendGrid/OpenAI/R2/Sentry/Cloudflare/ClamAV identities and outage/readback evidence are absent | Run provider gates on dedicated staging identities and prove cleanup zero | NONE |
| R-004 | P1 open external | Current production-like capacity, p99 and resource saturation evidence is absent | Timestamped CPU/memory/pool/queue/fault measurements on isolated staging | NONE |
| R-005 | P1 controlled | Exact full backend/frontend suites, build/lint/scope/i18n and disposable PostgreSQL slice passed | Re-run on any code delta and before external execution | NONE |
| R-006 | P1 controlled | Coverage governance passed; backend 84.66% lines and 98.53% changed lines | Preserve patch/per-file/anti-gaming gates | NONE |
| R-007 | P2 controlled | Frontend global coverage is 63.05% lines, 57.84% functions and 79.24% branches | Continue ratchet; raise global coverage without weakening thresholds | NONE |
| R-008 | P1 controlled | Sealed 64-file security diff scan completed with full coverage and zero findings | Re-scan any executable delta before staging/approval | NONE |
| R-009 | External excluded | Mobile/native/store is intentionally frozen and untested in this closure | Separate authorized physical device/signing/store program | NONE |

## Closed code findings

- Storage orphan/live-delete races: pre-upload reservations, bounded
  transactions, canonical reference rechecks and generation-fenced ACK/retry.
- Malware/RAG/download bypasses: full provenance and content hash gates,
  quarantine invalidation and bounded download concurrency.
- Staging target/credential/receipt confusion: exact v6 selectors, distinct
  roles, pinned trust roots, source/artifact reattestation and independent
  signature verification.
- Crash/recovery/provider cleanup ambiguity: run-owned journals, stable process
  identity, bounded delayed-consistency proof and cleanup-zero publication.

Code closure does not authorize deployment. External P0/P1 release gates remain
open and fail-closed, so production approval remains forbidden.
