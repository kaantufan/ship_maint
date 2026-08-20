# Neryth Open Gate Register — Mainline Reconciliation

**Date:** 2026-08-20

**Mainline content baseline:** `bde8a4f467294ad89d1df07d1d4497e8d41cca01`

**Deployed runtime:** `f9d9f84973f433ae81057b396408dce113006d4b`

**Scope:** Supported web/PWA pilot for the first 3–5 closely supported customers. This is not a broad/GA release declaration.

## Decision vocabulary

- `CLOSED`: satisfied by current immutable evidence.
- `ACTION_TIME`: must be rechecked immediately before the customer or release action.
- `INTENTIONALLY_OPEN`: consciously excluded, deferred or separately governed.
- `BLOCKS_GA`: does not block the bounded pilot but blocks a broader self-service/GA claim.
- `SEPARATE_PROGRAM`: must not be inferred from the web/PWA release.

## Gates that remain open by design

| Priority | Gate | State | Why it remains open | Closure evidence |
|---|---|---|---|---|
| P0 per customer | Legal, privacy, cookies and DPA approval | `ACTION_TIME` | Repo tests cannot approve a customer's contractual and personal-data basis. | Owner/legal approval recorded before real customer or personal data is entered. |
| P0 per customer | Tenant, facility and RBAC smoke | `ACTION_TIME` | Isolation is tested globally, but each created customer/facility/role mapping is new state. | Cross-tenant and cross-facility negative checks plus role matrix PASS for the new tenant. |
| P0 per customer | Named support and escalation owner | `ACTION_TIME` | A 3–5 customer pilot depends on close support; there is no honest unattended SLA yet. | Named owner, contact path, response window and stop/rollback authority. |
| P0 per deploy | Backup, monitor, migration and rollback reattestation | `ACTION_TIME` | Historical green receipts age; they are not perpetual authority. | Fresh exact-SHA encrypted backup, owner-Mac acknowledgement, health/queue receipt and rollback SHA. |
| P1 operations | Availability alarm separated from backup/release readiness | `BLOCKS_GA` | The current heartbeat can mark the service “down” when the site is healthy but an off-site backup/release-readiness gate is stale. This explains most observed daytime false-down events. | Independent availability heartbeat and independent backup/readiness heartbeat, each with its own alert text and receipt. |
| P1 operations | Independent no-cost alarm delivery | `BLOCKS_GA` | The internal monitor and logs work, but no separately proven external delivery SLA exists without a paid provider. | Owner-approved free channel with a real outage delivery/readback test. |
| P1 engineering | GitHub-hosted CI execution | `BLOCKS_GA` | Main push run `32345805681` at source-bearing main SHA `a84b526…` was stopped by GitHub account billing before any runner or repository step started. Paying to clear it is not authorized. | Free account recovery by GitHub or a later owner-approved no-cost runner; until then, exact local CI-replica receipts remain explicit and hosted CI is not claimed. |
| P1 quality | Frontend global coverage reaches the long-term target | `BLOCKS_GA` | The exact source-bearing receipt passes the no-regression ratchet, but global frontend coverage remains 63.07% lines, 57.88% functions and 79.25% branches against the 80% long-term target. | Raise real behavioral coverage incrementally without exclusions, skipped tests or lowered thresholds; retain immutable-base ratchet PASS on every change. |
| P1 email | Autonomous transactional email delivery | `INTENTIONALLY_OPEN` | SendGrid payment/activation is explicitly not authorized. Invitations and recovery remain owner-supported. | Only a later explicit owner decision or a verified free alternative changes this. |
| P1 product | System Knowledge Base closure | `INTENTIONALLY_OPEN` | Content, tenant/facility authority and retrieval acceptance lack a final independent receipt. | Scope-safe ingestion and retrieval acceptance receipt. |
| P2 infrastructure | External production-like staging rehearsal | `INTENTIONALLY_OPEN` | Repository contracts are complete, but real isolated provider credentials/resources are absent. Paid provisioning is forbidden. | Free, isolated resources; v6 contract; cleanup-zero signed receipt. |
| P2 observability | Optional Sentry project/release pipeline | `INTENTIONALLY_OPEN` | Useful, but not required for the closely supported pilot and must not trigger paid activation. | Free-plan project, release/source-map readback and cost guard. |
| Separate | Native mobile release | `SEPARATE_PROGRAM` | Web/PWA evidence does not prove device, store or signing readiness. | Real device/emulator, signed artifact and store/provider evidence. |
| Separate | V8 implementation | `SEPARATE_PROGRAM` | V8 remains planning-only and requires a fresh G0 decision. | Explicit owner start plus current-baseline G0 PASS. |
| Separate | Historical server-switch branch | `INTENTIONALLY_OPEN` | `release/server-switch-20260805` has 43 old unique patches on a divergent line. Blind merge would regress current auth/storage/deploy behavior. | Patch-by-patch applicability review against current main; accepted items reimplemented or cherry-picked with current tests. |

## Gates closed for the bounded pilot

| Area | Evidence | State |
|---|---|---|
| Runtime | Production backend/worker/db/redis/ClamAV healthy; frontend running; public health 200 | `CLOSED` |
| AI | OpenAI `gpt-4o-mini` and `text-embedding-3-small` live smoke; AI enabled with existing limits | `CLOSED` |
| Backup | Latest exact-SHA predeploy set encrypted, owner-Mac verified and acknowledged | `CLOSED`, recheck at action time |
| Malware quarantine | ClamAV lifecycle, download trust, RAG quarantine and isolation gates | `CLOSED` |
| Tenant/facility/RBAC code contract | Guarded PostgreSQL/browser and scope gates | `CLOSED`, per-customer smoke still required |
| Mainline ancestry | Old main is a strict ancestor of the validated closure line | `CLOSED` |
| Mobile dependency consistency | Expo 57 package set, lockfile, policy receipt and contract expectations align; Expo Doctor 20/20 | `CLOSED` for source consistency; native release remains separate |

## Stop conditions

Stop onboarding or deployment when any of these occurs:

1. production HEAD/runtime marker/image identity disagree;
2. backup receipt or owner-Mac acknowledgement is missing/stale;
3. tenant/facility negative smoke fails;
4. AI usage/cost guard is missing while AI remains enabled;
5. monitor reports a real public/API failure rather than only a backup-readiness failure;
6. a paid-provider screen requires payment not explicitly approved by the owner;
7. a proposed merge contains a divergent branch without current-main patch review.
