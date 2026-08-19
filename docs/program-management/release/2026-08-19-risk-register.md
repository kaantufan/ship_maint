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
| R-08 | P1 ACTION-TIME HOLD | Owner Mac is the zero-cost off-site backup target; independent six-hour backup and pull schedules can leave the newest set temporarily unacknowledged. | Encrypted signed pull, local verification and remote exact acknowledgement; monitor deletes success receipt while newest set is pending. | Do not deploy or onboard while `offsite_committed=false`; align schedules or trigger the bounded pull, then require a fresh monitor receipt. |
