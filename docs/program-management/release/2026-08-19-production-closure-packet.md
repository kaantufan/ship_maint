# Production Closure Packet — 2026-08-19

**Production executable SHA:** `f9d9f84973f433ae81057b396408dce113006d4b`

**Closure branch:** `codex/program-closure-20260819`

**Decision:** `SUPPORTED_CUSTOMER_PILOT_GO_WITH_OPERATING_ENVELOPE`

**Scale:** maximum 3–5 closely supported web/PWA customers. This is not a general-availability, native-mobile, paid-email, legal-approval or formal-class claim.

**Action-time status (2026-08-19T14:36:30Z):** `PILOT_TECHNICAL_GO`. Production identity, runtime, queues, malware scanning, exact-SHA off-site backup and durable monitoring are green.

## Immutable identity

- Server `HEAD`: `f9d9f84973f433ae81057b396408dce113006d4b`.
- Durable deployed marker: `f9d9f84973f433ae81057b396408dce113006d4b`.
- GitHub branch and server bare remote contain the same runtime commit.
- A later documentation-only commit does not alter the deployed application identity.

## Action-time evidence

| Gate | Evidence | Result |
|---|---|---|
| Production monitor | `passed`, completed `2026-08-19T14:36:30Z`, SHA `f9d9f84…` | PASS |
| Runtime | db/redis/clamav/backend/worker healthy; frontend running | PASS |
| Public API | `https://app.neryth.com/api/health` → 200 / `{"status":"ok"}` | PASS |
| Queues | document, malware scan, prediction and PDF waiting/failed counts zero | PASS |
| Malware scanning | ClamAV ready and signatures current | PASS |
| Exact-SHA backup | `predeploy_20260819_172310`, source `775cf77…`, encrypted owner-Mac verification and remote acknowledgement | PASS |
| Backup automation | LaunchAgent `com.neryth.owner-backup-pull`, interval 1800s, last exit 0 | PASS |
| Deploy safety | `--skip-backup` accepted only after fresh exact-SHA off-site evidence | PASS |
| Operations contracts | Node 22.13 serial 201/201, zero fail/skip; ops security contract PASS | PASS |
| Deploy/recovery slice | 73/73 | PASS |
| Owner backup pull slice | 3/3; pending ACK once, committed rerun no ACK | PASS |
| Guarded release rehearsal | browser 5/5 + 48/48, PostgreSQL isolation 120/120, AI/RAG 38/38, zero hidden skip | PASS |
| AI | OpenAI chat and 1536-dimensional embeddings live-smoke verified | PASS |

## What changed in the final release

1. Production backup behavior now recognizes the configured owner-Mac off-site mode even when host `NODE_ENV` is absent.
2. Deployment always requires a fresh exact-SHA off-site proof when `--skip-backup` is requested.
3. Backup metadata records whether an exact set is pending or already committed off-site.
4. The owner-Mac pull process acknowledges pending sets once and re-verifies committed sets without trying to acknowledge them again after a deploy.
5. Malformed state pairs fail closed; no paid provider or SendGrid action was used.

## Pilot operating boundary

- AI remains enabled; rate and usage controls remain authoritative.
- SendGrid is disabled by owner decision. No paid email activation or delivery SLA is claimed.
- Customer provisioning and credential recovery use the controlled owner-support path.
- Native mobile is excluded; customers use the production web/PWA surface.
- Approved commercial/privacy/DPA paperwork is required before real customer data onboarding.
- Sentry is optional and unconfigured; monitor, logs, queue health, off-site backup and independent heartbeat are the current operational controls.

## Stop conditions

Stop onboarding or release work if any of the following becomes true:

- monitor receipt is absent, stale or does not match the deployed SHA;
- newest required backup is not committed off-site;
- database, Redis, ClamAV, backend or worker is unhealthy;
- queue failure thresholds are non-zero beyond the configured allowance;
- AI provider behavior makes an enabled AI claim untrue;
- any tenant/facility isolation anomaly appears;
- customer legal/privacy approval is missing.

## Rollback

`scripts/deploy.sh` retains the prior deployed/image boundary and automatically rolls back on failed health checks. The verified encrypted owner-Mac backup is the off-site recovery point. Documentation-only commits do not require an application redeploy.

## Terminal verdict

The deployed `f9d9f84…` release is technically ready for a controlled first 3–5 customer web/PWA pilot. It is not GA, paid-email readiness, native-mobile readiness, a legal sign-off or a promise of uninterrupted external-provider service.
