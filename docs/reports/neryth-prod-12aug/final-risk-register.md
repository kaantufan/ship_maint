# Neryth_prod_12Aug — final risk register

**Final implementation checkpoint:** `1356eb9fef93a4547819d1cccffa6ddc1dc302ea`

**Full frontend coverage checkpoint:** `c84c0123085705a8ef90cc7b15d7924be7dd1a26`

**Disposition:** no P0/P1 is accepted; `accepted-by = NONE`.
**Review deadline:** before any Task 42 approval artifact is considered.

| ID | Severity | Likelihood | Impact | Detection / current evidence | Mitigation / closure | Rollback | Accepted-by |
|---|---|---:|---|---|---|---|---|
| R-001 | P0 | Medium | Cross-tenant/facility/RBAC leak on the integrated schema | Task36 code gate exists, but exact 63-migration non-super PG execution was blocked by Docker sandbox | Run `suite isolation`/`suite all`; require app-role receipt, 120/120, foreign rows unchanged and cleanup zero | Destroy disposable DB; do not approve | NONE |
| R-002 | P0 | Medium | Failed migration/deploy cannot recover | No exact-final staging backup/restore/rollback/forward-fix receipt | Production-like non-prod rehearsal with signed backup and immutable image IDs | Restore signed backup or approved forward-fix | NONE |
| R-003 | P0 | High | Unsigned/unverified native binary reaches users | No emulator/physical-device/signed AAB/IPA/store evidence | Node22 clean build, emulator+physical matrix, signed artifact readback, staged store review | Withdraw build; no submission | NONE |
| R-004 | P1 | Medium | Browser/auth/a11y/integration regression hidden by static collection | Exact final has 47 collected browser tests but no 47/47 runtime receipt | Guarded `suite all`; require zero skips and exact cleanup | Hold release and discard fixture | NONE |
| R-005 | P1 | Medium | Backend coverage or listener-backed regressions remain undetected | Exact frontend coverage is closed at 94.45% changed-line with all file thresholds/anti-gaming PASS; backend coverage run is incomplete because 51 listener tests hit sandbox `EPERM`/timeouts | Run exact backend full coverage in a listener-capable clean environment and retain LCOV plus immutable checker output | Revert uncovered change or add tests | NONE |
| R-006 | P1 | Low | Satellite dependency state differs from live registry intelligence | Vulnerable `extract-zip` graph was removed; exact root/backend/frontend audits are zero; mobile/Zapier networked audits remain pending | Networked Node22 full/omit-dev audits for every remaining package; record lock hashes | Pin/revert dependency change | NONE |
| R-007 | P1 | Medium | AI answer crosses facility or becomes unsupported under real corpus/provider | Static/direct gates only at exact final | Non-super pgvector, poisoned/equal-vector corpus, authenticated HTTP abstention and provider outage run | Disable AI and retain abstention | NONE |
| R-008 | P1 | Medium | Malware/RAG evidence is promoted without an approved scan writer | Compliance reads fail closed, but approved state-writer is absent | Implement/attest scanner writer; prove CLEAN transition and malicious/quarantine paths | Keep evidence non-CLEAN and excluded | NONE |
| R-009 | P1 | Medium | Capacity/recovery claims are inferred from tests | No p95/p99, pool, queue, CPU/memory, outage or recovery run | Guarded 100-VU local regression plus external production-like capacity/fault rehearsal | No SLA/capacity claim; hold release | NONE |
| R-010 | P1 | Medium | Custom-domain/provider behavior fails outside unit contracts | No DNS/TLS/object-store/SendGrid/WAF readback | Disposable staging provider paths, TTL/cache/origin and rollback evidence | Disable provider feature and restore pointer | NONE |
| R-011 | P1 | Low | Approval is mistaken for implementation evidence | No approval exists; candidate branch is not materialized in the product worktree; signed verifier and time bounds are code-proven only | Keep Task42 separate; only external 0600 signed approval after all blockers close; max +5m clock skew and 1h lifetime | Hard stop before deploy | NONE |
| R-012 | P2 | Medium | Native mobile/server contracts drift | Client 472/472 and server contracts passed on separate SHAs, not one device run | Bind exact server/client SHAs; run convergence, replay, attachment and revocation on devices | Keep native write disabled | NONE |
| R-013 | P2 | Medium | Shift timezone binding disappears when all shifts are removed | Facility has no canonical timezone column; derived binding remains | Product/schema decision plus migration and concurrency tests | Disable shift mutation or require explicit timezone | NONE |
| R-014 | P2 | Low | Full backend result is misread as a product failure or a green release | At exact final, 4,542 tests passed and 51 failed only through listener `EPERM` or its timeout cascade; 121 were skipped | Rerun exact final outside managed sandbox and retain raw JSON | No release claim from this run | NONE |
| R-015 | P1 | Medium | PDF runtime fails after the Puppeteer security upgrade | Typecheck and selected PDF/dependency security contracts pass, but Puppeteer 25 and the pinned Chromium 143 artifact were not launched together in Docker | Generate and inspect bounded PDFs in the release container; reject crash, timeout, blank output and browser leaks | Revert the pair together or hold PDF worker deployment | NONE |

## Closed security items

`csf_fd0a6c6f8041330cc2346709` (Medium/P2 shared-host lockout fan-out)
is closed by `12ff91b`. Focused tests passed and an independent security re-gate
returned SPEC/SECURITY/QUALITY PASS. It is not carried as an open risk.

`csf_7bef060ddf94eb3954cbafed` (Low/P3 self-asserted release approval)
is closed by the detached SSH signer allowlist, deploy-user-owned 0600 approval
and image manifest binding, pre-mutation deploy integration, and the final
future-issuance/one-hour-lifetime checks in `1356eb9`. The exact focused matrix
passed 14/14 and the independent final re-gate returned
SPEC/SECURITY/QUALITY PASS. This closes the code finding; it does not create or
authorize a real Task 42 approval.

## Decision

P0/P1 release risks remain. The candidate is **not eligible for production
approval** and no risk is accepted by implication.
