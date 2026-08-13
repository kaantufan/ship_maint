# Neryth_prod_12Aug — final feature matrix

**Tested code checkpoint:** `6ac0d5566cf5876a9d8a26a18e304433da90b927`
**Guarded runtime checkpoint:** `533d42cb00ee8fb4e568a82366a7f769af8e1dec`
**Decision:** `NOT_PROD_READY / APPROVAL_FORBIDDEN`

A static, unit or local disposable result is never promoted to staging,
provider, physical-device, store or production evidence.

| Area | Local evidence | Status | Remaining gate |
|---|---|---|---|
| Baseline/scope | Original dirty `server_switch` worktree preserved; isolated branch; protected boundaries checked | `PASS` | Preserve isolation through handoff |
| Tenant/facility/RBAC | 120/120 hostile PostgreSQL isolation; app role non-owner/non-super/non-BYPASSRLS | `LOCAL_RUNTIME_PASS` | Repeat on production-like staging |
| Auth/identity/workspace | Hardened selection, lockout, refresh/device and deletion-pending contracts; guarded browser passed | `LOCAL_RUNTIME_PASS` | Live mail/provider and recovery |
| Core CMMS lifecycles | Work order, PM, checklist, inventory, procurement, compliance and shift suites passed | `LOCAL_RUNTIME_PASS` | Staging rollback/forward-fix |
| AI/System KB/RAG | 38/38 with pgvector isolation, grounding and deterministic-provider abstention | `LOCAL_RUNTIME_PASS` | Live provider/corpus outage receipt |
| Web/PWA/accessibility/i18n | Frontend 2,683/2,683; browser 48/48; 2,875 keys × 11 locales | `LOCAL_RUNTIME_PASS` | Physical assistive-tech validation |
| Mobile server/client | Exact v2 server/client/shared/migration identity; 2/231/55/69 local tests green | `BLOCKED_DEVICE` | Android/iOS physical, signed artifacts, stores |
| API/webhooks/Zapier | API 332↔441; Zapier 7/7; schema valid; audit zero | `LOCAL_CONTRACT_PASS` | Provider private-beta review and recovery |
| Security/dependencies | Historical sealed 160-path scan findings closed; independent current review PASS; five audits zero | `LOCAL_SECURITY_PASS` | Current-head sealed scan is not claimed |
| Repository quality | Build/lint/type/scope/i18n/no-any/coverage governance passed | `LOCAL_QUALITY_PASS` | Re-run after every code delta |
| Guarded release rehearsal | 5 focused + 48 browser + 120 isolation + 38 AI/RAG; zero skips and cleanup zero | `LOCAL_DISPOSABLE_PASS` | Not external staging |
| Staging orchestrator | Identity/path/gate preflight and signed receipt verifier | `ADAPTERS_UNIMPLEMENTED` | Implement/review all eight adapters |
| Performance/recovery | Historical 30,000-request local run, 100 RPS/5m, p95 11.978 ms, zero failure/drop/429 | `LOCAL_REGRESSION_ONLY` | Production-like capacity/fault telemetry |
| Final approval | No approval artifact; no deploy | `FORBIDDEN` | Close every external P0/P1 gate first |

The software and local test envelope are materially stronger, but staging
execution, external recovery and signed native distribution are absent.
Therefore the only defensible terminal state is `NOT_PROD_READY`.
