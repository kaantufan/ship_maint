# Customer Pilot Risk Register — 2026-08-19

| ID | Severity | Risk | Current control | Pilot decision |
|---|---|---|---|---|
| R-01 | P1 | Transactional email is unavailable because SendGrid is disabled. | Provider-disabled truth, owner-supported provisioning, no email delivery claims. | ACCEPTED for 3–5 supported customers; no paid activation. |
| R-02 | P1 | Public privacy/terms/cookies/security/DPA routes are intentionally 404 pending approved legal text. | Landing release gate prevents draft publication. | External owner/legal approval required before personal/customer data onboarding. |
| R-03 | CLOSED | Final exact clean-tree guarded rehearsal was required. | `43f99fa…`: exact 67 migrations, browser 5+48, PostgreSQL 120 and AI/RAG 38; zero skip; global-zero cleanup. | Closed before pilot GO. |
| R-04 | P2 | Sentry probe is not configured. | Production monitor, container health, queue checks, logs and independent uptime heartbeat. | Accepted for closely supported pilot; revisit within free-tier boundary only. |
| R-05 | P2 | Mobile has separate incomplete release evidence. | Explicit exclusion from web readiness and customer promise. | Web/PWA only. |
| R-06 | P2 | Many historical plans and dirty worktrees exist. | Canonical catalogs, decision registry, disposition record and metadata-only prune. | No impact on deployed SHA; preserve dirty/user-owned trees. |
| R-07 | P2 | OpenAI creates variable spend. | Existing balance, application rate/usage controls, bounded models and low-cost smoke. | Accepted; AI remains enabled. |
| R-08 | CLOSED | Owner Mac is the zero-cost off-site backup target; a newly deployed SHA previously caused a committed set to be acknowledged twice. | Metadata v2 distinguishes pending/committed state; committed sets are locally reverified without a second ACK. LaunchAgent interval 1800s, last exit 0; monitor receipt fresh. | Closed at `f9d9f84…`; retain action-time exact-SHA backup check. |
| R-09 | P2 | SendGrid is disabled, so application email and monitor alert delivery do not have a paid provider SLA. | Owner-supported onboarding/recovery, production logs, monitor receipt and independent heartbeat. | Accepted for supported pilot; no paid activation. Add a separately approved no-cost alarm path before GA. |
| R-10 | P1 CUSTOMER GATE | Technical readiness does not supply customer-specific privacy/terms/DPA approval. | Operating-envelope checklist stops onboarding without approved paperwork. | Must close per customer before real customer/personal data. |
| R-11 | P2 | External staging v6 live rehearsal still needs isolated real provider resources. | Repository contract and hostile tests remain fail-closed; production exact-SHA monitor/backup gates are independent. | Does not block bounded live pilot; required before broad release automation claims. |
