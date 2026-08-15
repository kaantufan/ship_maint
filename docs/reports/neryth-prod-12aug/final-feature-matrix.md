# Neryth_prod_12Aug — final feature matrix

**Tested non-mobile code checkpoint:** `926fff0b46e306a6ffb474c4de908d664b663669`
**Decision:** `NOT_PROD_READY / APPROVAL_FORBIDDEN`

A local/static/disposable result is never promoted to real staging, provider,
device, store or production evidence.

| Area | Current evidence | Status | Remaining gate |
|---|---|---|---|
| Tenant/facility/RBAC | Scope guards, raw-SQL/upsert policy, guarded PostgreSQL coverage | `LOCAL_PASS` | Repeat on signed production-like staging |
| Document safety | ClamAV authority, content-hash quarantine, download bulkhead and durable generation-fenced object cleanup | `LOCAL_PASS` | Real scanner freshness/outage/recovery receipt |
| Core backend/frontend | Build, lint, typecheck and full suites green | `LOCAL_PASS` | Signed staging runtime receipt |
| AI/RAG | Malware trust blocks stale/unsafe indexing; local suites green | `LOCAL_PASS` | Dedicated OpenAI project outage/readback |
| Web/PWA/i18n | 2,685 frontend tests; 2,875 keys × 11 locales | `LOCAL_PASS` | Production-like browser/capacity evidence |
| API and supply chain | API 332↔443; raw SQL 73/12; upsert 8/0; audits zero | `LOCAL_PASS` | Repeat on immutable deploy candidate |
| Security | Sealed 64-file exact diff scan; complete coverage; 0 findings | `LOCAL_SECURITY_PASS` | External systems remain unmutated/unattested |
| Staging orchestrator | Rehearsal v6, 25 isolated credential roles, eight direct adapters, crash recovery, signed receipt verification | `ENGINE_IMPLEMENTED_LOCAL` | Install root trust/tools and real staging inputs; execute all eight gates |
| Performance/recovery | Ops/server-switch contracts green; historical local load remains regression-only | `LOCAL_CONTRACT_PASS` | Production-like p99/resource/fault measurement |
| Mobile/native/store | Explicitly untouched and excluded | `FROZEN_EXTERNAL` | Separate physical device, signing and store workflow |
| Final approval | No approval artifact; receipt says `releaseAllowed:false` | `FORBIDDEN` | External staging receipt, owner approval and same-candidate re-gate |

The non-mobile code doors are closed locally. The deliberately unprovisioned
external staging/provider boundary remains fail-closed, so the defensible
terminal state is still `NOT_PROD_READY`.
