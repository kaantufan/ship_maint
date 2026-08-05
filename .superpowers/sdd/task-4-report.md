# Task 4 report — fresh-host bootstrap, cutover guard, and initial admin

Status: **DONE_WITH_CONCERNS**

## Delivered

- Added `scripts/bootstrap-host.sh` plus a strict inventory example and contract tests. The Ubuntu 24.04 apply path is root-only, inventory-bound, flocked before package/service mutation, resumable through owner-only pending/final markers, and refuses unmanaged Docker/UFW state before `apt` can restart services. SSH activation is deliberately two-phase: phase one installs packages, the deploy user, and authorized keys, then exits `10` before SSH/firewall hardening; phase two requires `--confirm-ssh-access`, a fresh exact-inventory owner-controlled confirmation from a separate SSH/TTY session, and matching independent `sshd` successful-public-key journal evidence. It then configures SSH, UFW plus IPv4/IPv6 `DOCKER-USER`, fail2ban, chrony, unattended upgrades, Docker log rotation, a daily baseline timer, rclone, and local `mail`/`sendmail` transport binaries (`msmtp-mta`, `bsd-mailx`, `ca-certificates`). It deliberately does not create an msmtp credential/config file.
- Added `deploy.sh --bootstrap-empty-host`. It refuses every existing release/recovery marker, Compose container, labelled volume, or legacy Neryth volume name; validates a full branch/SHA; provisions the least-privilege application database role; migrates as the PostgreSQL owner; verifies health and exact runtime image IDs; then atomically commits `release-image-digests.json` before `deployed-sha`.
- Added the release-image manifest contract: exact schema `{version:1,sha,images:{backend,worker,frontend}}`, owner-only mode `0600`, atomic replacement, validation, and restoration if the deployed-SHA marker commit fails. The cutover switch binds to both the SHA marker and all three live image IDs.
- Pinned production PostgreSQL to the immutable multi-platform manifest `pgvector/pgvector:0.8.1-pg16@sha256:33198da2828a14c30348d2ccb4750833d5ed9a44c88d840a0e523d7417120337`; added `archive_mode=on`, the exact archive copy command, `archive_timeout=300s`, and the shared `postgres_wal_archive` named volume. A one-shot service sets the spool to `postgres:postgres`/`0700`. Deploy validates rendered Compose JSON before Git/build, validates an existing production DB before any mutation, and validates a fresh DB plus spool before roles/migrations.
- Added fail-closed `CUTOVER_WRITE_MODE=blocked|enabled`. Production defaults to blocked; POST/PUT/PATCH/DELETE return canonical retryable 503 before callbacks/body parsing, while health/read methods remain available. API schedulers, Socket.IO writers, BullMQ consumers, maintenance jobs, and the dedicated worker registry remain quiesced. The dedicated worker still publishes a health heartbeat without claiming work.
- Added `scripts/set-cutover-write-mode.sh`: mandatory `--dry-run|--apply`, a single-use 15-minute approval request bound to exact SHA, current/target mode, `.env`, release manifest, and all three live image identities; flock, owner/mode checks, atomic `.env` backup/replacement, backend/worker-only recreation, live runtime mode and health checks, signal cleanup, and automatic environment/runtime rollback. Apply rechecks every approved state immediately before consuming the token and mutating runtime.
- Made recurring schedule ownership explicit. Fresh-host deploy requires `NERYTH_SCHEDULE_OWNER=systemd` and never creates legacy cron. Normal deploy proves all four Task 5 timers enabled and active before retiring exact legacy monitor/backup entries; legacy-cron mode refuses active systemd monitor/backup timers. Runtime tests prove successful migration, incomplete-timer no-delete behavior, and mixed-owner rejection.
- Added a compiled initial platform-admin CLI. Password and confirmation are accepted only through a hidden controlling TTY; password argv/env flags are rejected. A serializable transaction plus PostgreSQL advisory lock makes the empty-control-plane check race-safe. Creation is audited without credential material, retries are idempotent only for the same normalized first admin, and every admin control-plane route stays closed until a passkey and unused recovery code exist. The pre-auth policy endpoint is static and non-enumerating.
- Extended the ops security checker and runtime/failure-injection harnesses for fresh deploy, WAL drift/permissions, hostile env controls, signal rollback, marker ordering, and cutover image/mode drift.

## Critical decisions

- Production write mode defaults to blocked rather than inferring readiness from deployment state.
- Host-bootstrap signals have dedicated non-zero exits (`HUP=129`, `INT=130`, `TERM=143`); cleanup runs only through the EXIT trap and execution cannot resume after a signal.
- Root login, SSH port/allow-list, Docker group membership, and firewall policy are not changed until a separate deploy-user public-key login is proved through both the confirmation contract and `sshd` journal.
- Empty-host bootstrap is a distinct explicit mode; it never reuses `--skip-backup` or historical marker overrides.
- `.env` is parsed as data and cannot override shell/deploy/Compose/Docker control variables.
- The durable release commit point is two linked owner-only markers: runtime image digests first, exact deployed SHA second.
- PostgreSQL major/WAL prerequisites are checked before mutating an existing deployment. A pre-PG16 or non-archiving old server must use the separately controlled final-transfer/restore workflow; this deploy path will refuse it.
- PostgreSQL/pgvector is pinned by immutable OCI manifest digest, not only a mutable tag; both Compose services and deploy validation require the same exact reference.
- Systemd is the server-switch schedule owner. Existing-host migration proves all four timers before deploy removes legacy entries; fresh hosts never receive the legacy entries.
- Changing cutover write mode is a two-command transaction: read-only production/runtime preflight first, fresh action-time owner approval second, then explicit apply with the exact short-lived token.
- WAL spool access stays inside the DB container and shared named volume. Task 5 can transfer it with `docker compose exec db`; no host bind path or secret-bearing mail config is introduced.

## Verification

- `npm run check:ops-security` — **PASS, 168/168**, `285.5s`; final static checker also passed. Two earlier full attempts exposed the B2 SIGTERM fixture's 3-second process-start wait as concurrency-sensitive. The production contract was unchanged, the single hostile wait remained bounded at 15 seconds, the B2 file passed **39/39** in isolation, and the final full parallel run passed **39/39** for that file.
- `node --test scripts/deploy-email-quiesce.test.cjs scripts/deploy-forward-recovery.test.cjs` — **PASS, 72/72**.
- WAL/fresh-host focused suite — **PASS, 14/14** before the final localized lock/mode assertions.
- Hardened host/deploy/schedule/cutover focused suite — **PASS, 36/36**.
- Schedule-owner runtime suite after the final fail-closed crontab-inventory assertion — **PASS, 4/4**.
- Backend focused Vitest — **PASS, 40/40** across cutover config/guard, worker bootstrap, admin bootstrap service/CLI/routes.
- `npm run build` in `backend/` — **PASS**.
- `npm run bootstrap:platform-admin -- --help` after build — **PASS** using the compiled production entrypoint.
- `docker compose ... config --quiet` with non-secret fixture variables — **PASS**.
- Docker Hub registry manifest HEAD plus `docker manifest inspect --verbose pgvector/pgvector:0.8.1-pg16` — **PASS**; resolved multi-platform digest `sha256:33198da2828a14c30348d2ccb4750833d5ed9a44c88d840a0e523d7417120337`.
- `node scripts/check-ops-security.cjs`, shell syntax checks, and `git diff --check` — **PASS**.

## Concerns and boundaries

- No external host, DNS, database, provider, or production deployment was mutated.
- The Ubuntu 24.04 root `--apply` path and clean-host Docker/PG restore were verified hermetically, not executed on a real replacement server. Base-image `python3` and `flock` are explicit bootstrap prerequisites.
- No real two-terminal SSH confirmation/journald cycle, real systemd schedule migration, or live cutover write-mode switch was executed; hermetic hostile tests cover the contracts, while the replacement-host rehearsal remains a release gate.
- The old-server write freeze and final database transfer/restore contract are intentionally outside Task 4 and are owned by the integration workflow.
- Host mail binaries are installed, but `/etc/msmtprc`/SMTP credentials must be provisioned separately from the operator secret store before alarm delivery can pass.
- npm installation reported four existing high-severity dependency audit findings; this task did not change dependency locks or claim to remediate them.

## Integration notes

1. Copy and customize `ops/host-bootstrap.inventory.example.json`; root-own it at mode `0600` or `0640` under `/etc/neryth` or `/root`.
2. Run host dry-run. Run phase-one `--apply` and require exit `10` plus `SSH_ACCESS_CONFIRMATION_REQUIRED`; do not interpret it as completed bootstrap.
3. Keep the privileged session open. From a separate terminal use `ssh -t <deploy-user>@<host> /usr/local/sbin/neryth-confirm-ssh-access`.
4. Within 30 minutes rerun the privileged apply with `--confirm-ssh-access` and the exact same inventory; require `APPLY_OK` before closing the first session.
5. Keep `CUTOVER_WRITE_MODE=blocked` and set `NERYTH_SCHEDULE_OWNER=systemd`; run `deploy.sh --bootstrap-empty-host` only after the target is proved empty. Require the immutable pgvector manifest digest in rendered Compose.
6. Complete the separately reviewed source freeze and final DB/uploads transfer/restore.
7. Create the initial platform admin only if the restored control plane is truly empty; otherwise the CLI will refuse.
8. Install and prove all four Task 5 systemd timers; no user crontab may call `monitor.sh` or `backup.sh` concurrently.
9. Validate passkey/recovery enrollment, edge health, backups, WAL transfer, monitoring, and alarm delivery.
10. Run `set-cutover-write-mode.sh --dry-run`, show its exact evidence and rollback point to the owner, obtain fresh action-time approval, then use `--apply` with the emitted token within 15 minutes.
