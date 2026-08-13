# Neryth_prod_12Aug — final risk register

**Final implementation checkpoint:** `14efdd674b57d282a1585b3059f91cc2099481d2`

**Final backend/frontend coverage checkpoint:** `6cd5a89f1c2424f5ebd74b2cb47a7f7f20d1c6e2`

**Disposition:** no P0/P1 is accepted; `accepted-by = NONE`.
**Review deadline:** before any Task 42 approval artifact is considered.

| ID | Severity | Likelihood | Impact | Detection / current evidence | Mitigation / closure | Rollback | Accepted-by |
|---|---|---:|---|---|---|---|---|
| R-001 | P0 gate closed locally | Low | Cross-tenant/facility/RBAC leak on the integrated schema | Exact `14efdd6` applied 63 migrations and passed 120/120 under a non-owner/non-super/non-BYPASSRLS app role with cleanup zero | Keep this exact hostile/app-role gate mandatory on every candidate; production-like staging remains separate | Destroy disposable DB; do not approve on regression | NONE |
| R-002 | P0 | Medium | Failed migration/deploy cannot recover | No exact-final staging backup/restore/rollback/forward-fix receipt | Production-like non-prod rehearsal with signed backup and immutable image IDs | Restore signed backup or approved forward-fix | NONE |
| R-003 | P0 | High | Unsigned/unverified native binary reaches users | No emulator/physical-device/signed AAB/IPA/store evidence | Node22 clean build, emulator+physical matrix, signed artifact readback, staged store review | Withdraw build; no submission | NONE |
| R-004 | P1 gate closed locally | Low | Browser/auth/a11y/integration regression hidden by static collection | Exact `14efdd6` browser runtime passed 48/48 with zero skips and global/resource cleanup zero | Keep guarded exact-SHA browser execution mandatory; physical assistive-tech remains external | Hold release and discard fixture on regression | NONE |
| R-005 | P1 gate closed locally | Low | Final production deltas outpace the immutable coverage receipt | Exact `6cd5a89` backend coverage passed at 82.92% global lines and 91.09% changed lines; frontend passed at 94.60% changed lines; all per-file and anti-gaming gates passed | Regenerate both LCOV files and immutable policy receipts for every new candidate | Revert uncovered change or add tests | NONE |
| R-006 | P1 | Low | Satellite dependency state differs from live registry intelligence | Vulnerable `extract-zip` graph was removed; exact root/backend/frontend audits are zero; mobile/Zapier networked audits remain pending | Networked Node22 full/omit-dev audits for every remaining package; record lock hashes | Pin/revert dependency change | NONE |
| R-007 | P1 | Low | AI answer crosses facility or becomes unsupported under a live provider/corpus | Exact `14efdd6` passed 38/38 AI/RAG including real pgvector facility isolation and guarded deterministic-provider abstention; live provider/outage evidence is absent | Run production-like poisoned/equal-vector corpus and provider-outage recovery | Disable AI and retain abstention | NONE |
| R-008 | P1 | Medium | Malware/RAG evidence is promoted without an approved scan writer | Compliance reads fail closed, but approved state-writer is absent | Implement/attest scanner writer; prove CLEAN transition and malicious/quarantine paths | Keep evidence non-CLEAN and excluded | NONE |
| R-009 | P1 | Medium | Capacity/recovery claims are inferred from a local regression run | `ca07aa3` local 100-VU profile passed 30,000 requests at 100 RPS with p95 11.978 ms, zero drops/failures/429; it is GET-heavy and has no p99/pool/queue/outage proof | External production-like capacity/fault rehearsal with full observability | No SLA/capacity claim; hold release | NONE |
| R-010 | P1 | Medium | Custom-domain/provider behavior fails outside unit contracts | No DNS/TLS/object-store/SendGrid/WAF readback | Disposable staging provider paths, TTL/cache/origin and rollback evidence | Disable provider feature and restore pointer | NONE |
| R-011 | P1 | Low | Approval is mistaken for implementation evidence | No approval exists; candidate branch is not materialized in the product worktree; signed verifier and time bounds are code-proven only | Keep Task42 separate; only external 0600 signed approval after all blockers close; max +5m clock skew and 1h lifetime | Hard stop before deploy | NONE |
| R-012 | P2 | Medium | Native mobile/server contracts drift | Client 472/472 and server contracts passed on separate SHAs, not one device run | Bind exact server/client SHAs; run convergence, replay, attachment and revocation on devices | Keep native write disabled | NONE |
| R-013 | P2 | Medium | Shift timezone binding disappears when all shifts are removed | Facility has no canonical timezone column; derived binding remains | Product/schema decision plus migration and concurrency tests | Disable shift mutation or require explicit timezone | NONE |
| R-014 | P2 gate closed locally | Low | Guarded runtime result is mistaken for production readiness | Exact `14efdd6` all-suite runtime passed 211/211 with zero skip and cleanup zero | Preserve local-vs-staging wording; do not infer provider/device/rollback proof | No release claim beyond the measured envelope | NONE |
| R-015 | P1 gate closed locally | Low | PDF runtime fails after the Puppeteer security upgrade | Exact `14efdd6` production image, default `USER node`, network none/read-only/capability-free runtime generated a bounded one-page PDF and Turkish text readback; artifact SHA-256 is `f8a31a20…b41578` | Retain the positive smoke for future Puppeteer/Chromium/image changes | Revert Puppeteer/Chromium/build pair together on regression | NONE |
| R-016 | P2 quality debt | Medium | Broad explicit-any use weakens compile-time boundary checking | Plan-base checker reports 185 additions; backend/frontend typecheck, runtime isolation and coverage gates pass, so this is not represented as a zero-delta or security PASS | Replace production-boundary occurrences first and then test-fixture casts with typed fakes | Hold any new unbounded additions; fail the checker on regression | NONE |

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
