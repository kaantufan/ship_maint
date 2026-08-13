# Neryth_prod_12Aug — final feature matrix

**Final implementation checkpoint:** `14efdd674b57d282a1585b3059f91cc2099481d2`

**Exact guarded runtime checkpoint:** `14efdd674b57d282a1585b3059f91cc2099481d2`

**Local load checkpoint:** `ca07aa3b67e625966ee2808167aef20c9862ac7d`

**Final backend/frontend coverage checkpoint:** `6cd5a89f1c2424f5ebd74b2cb47a7f7f20d1c6e2`

**Candidate branch:** `codex/Neryth_prod_12Aug`

**Decision:** `NOT_PROD_READY` / `APPROVAL_FORBIDDEN`
**Rule:** a unit, static, or historical feature-SHA result is not promoted to an
exact-candidate database, browser, device, provider, capacity, or staging proof.

| Feature / task | Scope | Status | Exact evidence | Unit / static | Integration / E2E | Live / rollback | Owner | Remaining gate |
|---|---|---|---|---|---|---|---|---|
| Baseline and scope (1–3) | Immutable base, dirty-tree preservation, exclusions | `PASS` | base `a6e9ad24`; final implementation `14efdd6` | Scope checker PASS; protected tenant resolver equals baseline | N/A | No mutation | Release owner | Preserve the original dirty `server_switch` worktree |
| Shared-host workspace login (4) | Enumeration-safe selection and lockout | `LOCAL_SECURITY_PASS` | fix `12ff91b`; independent re-gate PASS | Auth/service focused 119/119; final focused matrix 126/127 with only PG opt-in skip | Exact final browser not rerun | No provider mutation | Identity owner | Guarded exact-SHA browser + capacity burst |
| Identity/email lifecycle (5, 7) | Invite, verify, reset, change, deactivate, outbox | `LOCAL_RUNTIME_PASS / PROVIDER_PENDING` | lifecycle chain; exact runtime `14efdd6` | Backend/frontend focused gates PASS; complaint scratch harness `29617c0` | Invitation PG and 48-title browser phase passed under exact all-suite | Live provider/inbox absent | Identity owner | Provider feedback and production-like recovery |
| Platform admin passkey (6) | Passkey enrollment/session/revoke | `LOCAL_BROWSER_PASS / PHYSICAL_KEY_PENDING` | exact runtime `14efdd6` | Focused backend/frontend PASS | Guarded browser phase passed 48/48 | Physical key absent | Platform owner | Physical-key/device readback |
| Branding/custom domain (8–9) | Host-bound assets and ownership/TLS state | `LOCAL_PASS / EXTERNAL_PENDING` | source and contract reports retained | Validation, host and SSRF contracts PASS | No exact-final DNS/TLS/browser run | DNS/TLS rollback absent | Platform owner | Disposable staging DNS/TLS and cache rollback |
| AI/System KB/RAG/copilot/prediction (10–14) | Citation, abstention, facility scope and truthfulness | `LOCAL_PGVECTOR_PASS / LIVE_PROVIDER_PENDING` | exact runtime `14efdd6` | Focused AI gates PASS | 38/38 AI/RAG passed with real pgvector and guarded deterministic provider | Live provider outage/rollback absent | AI owner | Production-like corpus/provider outage and quality receipt |
| Web offline/PWA (15, 18) | Safe read snapshots/drafts; writes online-required | `LOCAL_SAFE_SLICE_GREEN` | browser/local-store contracts in candidate | Frontend full 2,680/2,680 PASS | Exact-final browser offline journey not run | No native convergence | Web owner | Exact browser storage cleanup and native handoff |
| Mobile server protocol (16–17) | Auth/device, sync, attachment fencing, field boundary | `LOCAL_APP_ROLE_PG_PASS / DEVICE_PENDING` | lineage plus exact runtime `14efdd6` | Server/shared focused gates PASS | 63 migrations, attachment trigger and hostile mobile seams passed under app role | Rollback/device absent | Mobile/backend owners | Exact server+client device convergence |
| Native mobile client (19–24) | Offline vault/sync/evidence/RTL and fail-closed approval UI | `LOCAL_CLIENT_PASS / RELEASE_BLOCKED` | code `64a0bc0`; evidence `21d39f2`; dependency hardening `ce88cc2` | 472/472, type/lint/assets/export gates on mobile lane | No exact server+client device convergence | Signed AAB/IPA/store absent | Mobile owner | Node22 reproducibility, emulator + physical device, signing/store |
| API keys/webhooks/Zapier (25–26) | Scoped key rotation/revoke; HMAC/replay/SSRF; private beta | `LOCAL_BROWSER_PASS / PROVIDER_PENDING` | `916a77b`, `b27b52e`; exact runtime `14efdd6` | Backend focused and Zapier contracts PASS | API/webhook guarded browser journey passed in 48/48 phase | Publish/rollback absent | Integrations owner | Worker retry/DLQ and private-beta provider review |
| Arabic RTL/accessibility (27–28) | 11-locale RTL and WCAG browser matrix | `LOCAL_BROWSER_PASS / PHYSICAL_AT_PENDING` | exact runtime `14efdd6` | Frontend 2,680/2,680; strict 2,875×11 | 48/48 browser phase passed with zero skips | Physical screen reader/device absent | UX owner | Physical assistive-tech check |
| Core inventories/lifecycles (29–31) | Work execution, PM/checklist/QR, inventory/procurement | `LOCAL_COMBINED_RUNTIME_PASS / STAGING_PENDING` | exact runtime `14efdd6` | Feature-focused and full feature-SHA suites PASS | 63 migrations, 120/120 isolation and 48/48 browser passed together | Staging rollback absent | Product owner | Production-like rollback/forward-fix |
| Compliance evidence (32) | Certificate lineage, findings, evidence truth, malware/RAG states | `LOCAL_PG_BROWSER_PASS / SCANNER_PENDING` | exact runtime `14efdd6` | Compliance contracts PASS | Compliance PG + browser lifecycle passed in all-suite | Approved malware state-writer absent | Compliance owner | Scanner writer and legacy impact readback |
| Shift handover (33) | Facility/RBAC/idempotency/concurrency | `LOCAL_APP_ROLE_PG_PASS / PRODUCT_DECISION_PENDING` | integrated chain plus exact runtime `14efdd6` | Feature-SHA suites PASS | Shift PG race suite passed under app role | Native shift writes disabled | Product owner | Facility canonical timezone decision and native gate |
| Notifications/reports/exports (34) | Action-time auth, socket scope, bounded export | `LOCAL_PG_BROWSER_PDF_PASS / PROVIDER_PENDING` | exact runtime/PDF `14efdd6` | Focused 143/143; static gates PASS | Operations PG, notification/report browser and positive PDF container smoke passed | Object-store/provider rollback absent | Operations owner | Storage TTL/provider readback |
| Repository quality (35) | Type/build/lint/scope/i18n/API | `LOCAL_CODE_AND_COVERAGE_GREEN / TYPING_DEBT / EXTERNAL_RELEASE_BLOCKED` | final coverage `6cd5a89`; runtime `14efdd6` | Type/build/lint/raw-SQL/upsert/API/scope/i18n/audits passed; backend changed-line 11,283/12,387 (91.09%); frontend changed-line 1,806/1,909 (94.60%); all file and anti-gaming gates passed | Exact all-suite 211/211 and cleanup zero | Plan-base explicit-any checker reports 185 additions; external staging/device/provider gates remain | Release owner | Type the remaining boundaries; repeat immutable coverage on every candidate |
| Hostile PostgreSQL (36) | Non-owner app role, 2×2×6 isolation, mobile, pgvector | `LOCAL_RUNTIME_PASS / STAGING_PENDING` | exact runtime `14efdd6` | Bootstrap 23/23; runner contracts PASS | 120/120, app role all owner/super/bypass/create flags false, cleanup zero | Production-like readback absent | Security/release owners | Repeat on disposable staging target |
| Release E2E manifest (37) | Browser + integration identity binding | `LOCAL_RUNTIME_PASS / NATIVE_EXTERNAL` | exact runtime `14efdd6` | 43 groups / 211 titles / 0 expected skips | focused 5, browser 48, isolation 120, AI/RAG 38; all passed | Cleanup global/resource zero | Release owner | Native signed/device journeys |
| Security/dependencies (38) | Diff scan, audits, ops gates | `SECURITY_FINDINGS_CLOSED / SATELLITE_AUDITS_PENDING` | scan `53aa1b31`; fixes `12ff91b`, `1356eb9`, `337d2e3`, `14efdd6` | 160/160 scan, both findings closed, root/backend/frontend audits 0, ops security 176/176 | Network-disabled non-root Docker PDF smoke PASS | Mobile/Zapier networked audits absent | Security owner | Networked satellite audits |
| Performance/recovery (39) | 100-VU/load/fault recovery | `LOCAL_REGRESSION_PASS / CAPACITY_EXTERNAL` | `ca07aa3` release-100vu | Contracts PASS | 30,000 requests, 100 RPS/5m, p95 11.978 ms, zero drop/failure/429 | No p99/pool/queue/outage proof | SRE owner | Production-like capacity/fault run |
| Staging rehearsal (40) | Images, migration, backup/restore, rollback, Sentry/WAF | `LOCAL_DISPOSABLE_PASS / EXTERNAL_STAGING_BLOCKED` | all-suite `14efdd6`; load `ca07aa3` | Local build/migration contracts PASS | Local disposable runtime and cleanup zero | No signed backup/restore/rollback/provider/WAF receipt | Release/SRE owners | Disposable non-prod host and external readbacks |
| Final packet (41) | Matrix, risk, owner runbook | `COMPLETE_AS_BLOCKED_PACKET` | this report set; final implementation `14efdd6` | Evidence reconciled | No approval created | No deploy | Human owner | Close remaining external P0/P1 gates |
| Explicit exclusions | Payment/billing/paywall, WhatsApp, sensor/edge, external telemetry, OCR | `OUT_OF_SCOPE` | immutable scope checker PASS | Negative scope fixtures PASS | N/A | Must stay disabled | Product owner | Any enablement requires a new plan |

## Conclusion

The candidate is materially stronger, both reportable diff-scan findings are
closed, and the complete local guarded runtime plus PDF container smoke passed.
Production-like staging, recovery/provider observability and signed physical
mobile/store evidence remain absent. The only defensible terminal state is
**`NOT_PROD_READY`**. Task 42 approval and all production operations remain
forbidden.
