# Zero-Cost Customer Pilot Runbook

This runbook is the release authority for the first three to five real Neryth
customers when no new paid provider, deposit, plan upgrade, or automatic credit
purchase is authorized. The owner's existing prepaid OpenAI balance is the only
approved paid-resource exception: AI stays enabled inside the fixed pilot
budget, without auto-recharge. This runbook does not override the exact-SHA
deployment, tenant isolation, malware scanning, AI quality, or rollback gates.

## Runtime policy

- `AI_ENABLED=true` and `VITE_AI_ENABLED=true`. OpenAI uses the already-funded
  owner account with `gpt-4o-mini` and `text-embedding-3-small`; the credential
  is injected only at runtime. Auto-recharge and new credit purchases remain
  forbidden. AI fails closed when its credential, configuration, daily token
  budget, retrieval-quality threshold, or tenant/facility evidence gate fails.
- `SENDGRID_INVITATION_SMTP_ENABLED=false` and
  `SENDGRID_EVENT_WEBHOOK_ENABLED=false`. Default mail goes through Resend SMTP
  (free tier) from `noreply@neryth.com`, never from a free-mail mailbox; no
  SendGrid subscription or credit purchase is permitted. Setup and checks:
  `docs/runbooks/eposta-kendi-alan-adindan-gonderim.md`.
- Application object storage uses the shared, owner-only Docker `uploads`
  volume with `STORAGE_PROVIDER=local`. The backend and worker share the same
  filesystem lock and enforce `STORAGE_BUDGET_HARD_LIMIT_BYTES=536870912`
  before every no-follow, exclusive object write. The volume is included in
  every encrypted owner-Mac backup; no application upload calls Backblaze.
- `BACKUP_OFFSITE_MODE=owner-mac-pull`. Production backups are
  encrypted and signed locally, then pulled onto the FileVault owner Mac. The
  backup, WAL, and PITR writers must never call the B2 remote in this mode. The
  legacy `B2_BUCKET` name remains configured only as the startup bucket-separation
  identity and for explicitly invoked historical restore tooling.
- `CUTOVER_WRITE_MODE=blocked` and
  `CUTOVER_CONTROL_PLANE_COMMISSIONING=false` remain in force until every gate
  below is recorded for one immutable release SHA.

## Required production environment

```dotenv
AI_ENABLED=true
OPENAI_API_KEY=<runtime-injected existing prepaid account key>
VITE_AI_ENABLED=true
AI_PROVIDER=openai
OPENAI_CHAT_MODEL=gpt-4o-mini
OPENAI_EMBEDDING_MODEL=text-embedding-3-small
EMBEDDING_DIMENSIONS=1536
AI_MAX_CONCURRENT=5
AI_MAX_REQUESTS_PER_MINUTE=60
AI_TOKEN_BUDGET_PER_DAY=100000

SMTP_HOST=<Resend SMTP host, confirmed in the dashboard>
SMTP_PORT=<465 with SMTP_SECURE=true, or 587 with SMTP_SECURE=false>
SMTP_SECURE=<true for 465, false for 587>
SMTP_USER=<Resend SMTP user, confirmed in the dashboard>
SMTP_PASS=<Resend API key with sending access only>
EMAIL_FROM=Neryth <noreply@neryth.com>
EMAIL_FROM_NAME=Neryth
EMAIL_REPLY_TO=support.neryth@gmail.com
EMAIL_ENVELOPE_FROM=

SENDGRID_INVITATION_SMTP_ENABLED=false
SENDGRID_INVITATION_SMTP_API_KEY=
SENDGRID_EVENT_WEBHOOK_ENABLED=false
SENDGRID_EVENT_WEBHOOK_PUBLIC_KEY_CURRENT=
SENDGRID_EVENT_WEBHOOK_PUBLIC_KEY_PREVIOUS=

STORAGE_BUDGET_HARD_LIMIT_BYTES=536870912
STORAGE_PROVIDER=local
LOCAL_STORAGE_PRODUCTION_ENABLED=true
UPLOAD_DIR=/app/uploads
STORAGE_MIGRATION_SOURCE_RELEASE_SHA=<first local-storage release SHA>
STORAGE_MIGRATION_SOURCE_BUCKET_SHA256=<SHA-256 of the legacy application bucket name>
S3_ACCESS_KEY_ID=
S3_SECRET_ACCESS_KEY=
S3_BUCKET=
S3_ENDPOINT=
S3_REGION=
BACKUP_OFFSITE_MODE=owner-mac-pull
B2_BUCKET=<existing locked recovery bucket identity>
NERYTH_SCHEDULE_OWNER=legacy-cron
BACKUP_SCHEDULED_MAX_SETS=28
BACKUP_MAX_AGE_SECONDS=25200
```

Do not print, paste into a receipt, or commit any credential value. Production
startup must pass the existing secret-isolation validator.

## Owner-Mac recovery setup

The encryption private key must exist off the production host before the first
customer write. The production host may hold only the encryption public key and
its separate manifest-signing private key. Install the puller from the exact
release checkout:

```bash
# Obtain this full fingerprint from the reviewed production signing public key;
# do not copy it from the remote backup metadata being verified.
bash scripts/install-owner-mac-recovery-toolchain.sh \
  --expected-sha <full-40-hex-release-sha>
bash scripts/install-owner-mac-backup-pull.sh \
  --signer-fingerprint <full-40-or-64-hex-signing-fingerprint>
launchctl print "gui/$(id -u)/com.neryth.owner-backup-pull"
```

The recovery-toolchain installer must run first from the exact clean release
checkout. It verifies hash-pinned official sources, builds the dependency-closed
GPG/Node/PostgreSQL runtime, and publishes the canonical root-owned authority
used by every subsequent pull and restore verification.

The installer publishes that independent authority once at
`~/Library/Application Support/NerythBackupPull/backup-signing-fingerprint`
as an owner-only, single-link file. Pulls fail closed if the file is missing,
replaced, made readable by another account, or disagrees with production
metadata. Reinstalling with a different fingerprint is intentionally rejected;
signing-key rotation requires a separately reviewed recovery procedure.

The owner-Mac recovery key is kept in the dedicated, owner-only
`~/Library/Application Support/NerythBackupRecovery/gnupg` keyring. Its
passphrase is stored under the macOS Keychain service
`com.neryth.backup-recovery-key`; it must never be copied to production or
written into `.env`. Export only
`~/Library/Application Support/NerythBackupRecovery/recovery-public-key.asc`
to production, then pin the exact primary and encryption-subkey fingerprints in
the production backup configuration. Before enabling customer writes, decrypt
one copied database ciphertext with that dedicated keyring and require
`pg_restore --list` to accept the result; similarly decrypt the uploads archive
and require the existing safe tar-entry policy before extraction into an empty
temporary directory.

The LaunchAgent runs at load and every 30 minutes. The production backup still
runs every six hours; the shorter, zero-cost owner-Mac poll keeps its worst-case
acknowledgement delay inside the seven-hour freshness budget. A successful pull
performs:

1. exact remote marker and filename validation;
2. owner-only local publication under `~/NerythOffsiteBackups`;
3. local detached-signature and ciphertext-hash verification;
4. exact remote acknowledgement of the manifest SHA and release SHA.

The acknowledgement publishes both `last-backup.json` and the durable
`last-offsite-backup.json` recovery marker. A newer scheduled backup may remain
pending without invalidating the previously verified recovery point; monitoring
fails only when the latest committed off-site point itself exceeds the configured
freshness budget. This removes the expected false-red window without weakening
the deploy gate, which still requires the exact newest predeploy set.

Repeated runs reverify the existing set and acknowledge it idempotently; they
do not redownload or overwrite the set.

## Release sequence

1. Freeze and commit the release branch. Record the full 40-character SHA.
2. Run the non-mobile build, lint, typecheck, Vitest, Prisma, raw SQL, upsert,
   API-contract, i18n, ops-security, and staging-gate suites under Node 22.13.0.
3. Import only the dedicated recovery **public** key on production. Keep the
   running production storage variables and credentials on `s3`, set
   `BACKUP_OFFSITE_MODE=owner-mac-pull`, `AI_ENABLED=true`, and
   `VITE_AI_ENABLED=true`; inject the existing OpenAI credential without
   enabling auto-recharge, and do not clear the old application credentials yet.
4. The first transition to this release needs the new free-backup code before
   the application deploy. Fetch the exact release branch and switch the clean
   source checkout to its immutable candidate SHA while leaving every running
   container untouched. The durable `deployed-sha` marker must still name the
   old running release. Run `backup.sh` with
   `BACKUP_KIND=predeploy` and `BACKUP_SOURCE_RELEASE_SHA` set to that marker.
   The script rejects a Git-HEAD substitution and performs no B2 call.
5. Pull that exact encrypted set to the FileVault owner Mac. Require local
   signature/hash verification and a server marker with
   `offsite_provider=owner-mac-encrypted-pull`, `kind=predeploy`, and
   `source_sha` equal to the still-running release. Do not invoke `deploy.sh`
   yet when the live database is PostgreSQL 15.
6. If the live database is PostgreSQL 15, do not point the PG16 image at its
   data directory. Set `POSTGRES_DATA_VOLUME` and
   `POSTGRES_WAL_ARCHIVE_VOLUME` to the exact SHA-bound names required by
   `scripts/upgrade-postgres-major.sh`, run its read-only preflight, obtain the
   action-time token, and then apply it. The tool stops writers, creates a
   custom logical dump, preserves the original PG15 data/WAL volumes, restores
   into fresh PG16 volumes, compares every table/sequence/extension fingerprint,
   and restarts the old write-blocked application against PG16. Keep its dump,
   journal, receipt, rollback Compose file, and both PG15 volumes until the
   pilot retention window is explicitly closed. Never run `docker volume rm`
   as part of this transition.
   The exact command boundary is:

   ```bash
   bash scripts/upgrade-postgres-major.sh --expected-sha "$CANDIDATE_SHA"
   ACTION_TIME_APPROVAL='<exact token printed above>' \
     bash scripts/upgrade-postgres-major.sh --expected-sha "$CANDIDATE_SHA" --apply
   ```

   Before the application deploy, an operator can run the same script with
   `--rollback` to obtain a state-bound rollback token and then add `--apply`.
   The recovery accepts every durable pre-deploy journal phase, including a
   SIGKILL between source freeze and target restore, but refuses replaced app
   containers or any unbound PG15/PG16 image, volume, env, or Compose state.
7. With the exact PG16 receipt present and the old write-blocked application
   healthy against PG16, invoke `deploy.sh --skip-backup` with the exact
   candidate SHA and branch. The deploy gate validates the backup against the
   still-running source marker rather than the advanced source checkout. If a
   pre-created pull was not required, a normal owner-Mac-mode deploy waits up to
   15 minutes for that acknowledgement before it fetches, builds, migrates, or
   replaces a container.
8. After the new release is healthy, run that deployed image's
   `dist/scripts/migrateS3StorageToLocal.js` once against the legacy application
   bucket and the shared `uploads` volume. Set both
   `NERYTH_RELEASE_SHA` and `STORAGE_MIGRATION_SOURCE_RELEASE_SHA` to the exact
   deployed SHA, set `STORAGE_MIGRATION_SOURCE_BUCKET_SHA256` to SHA-256 of the
   exact legacy application bucket name, and bind `/state` to
   `NERYTH_STATE_DIR`. The command must
   produce the owner-only `app-storage-local-migration.json` receipt; it never
   deletes or writes a provider object. Run the same command with
   `--verify-local` and require the live volume inventory to match the receipt.
9. Only after that verification, atomically switch the new release to
   `STORAGE_PROVIDER=local`, set `LOCAL_STORAGE_PRODUCTION_ENABLED=true`, clear
   the five application S3 variables while retaining the runtime-injected
   OpenAI credential, then recreate only backend and worker without rebuilding.
   If either readiness check fails,
   restore the owner-only pre-cutover env snapshot and recreate the same new
   release with S3; do not roll back to the old image across this config boundary.
10. Create a fresh `predeploy_*` encrypted set from the running production
   database and uploads volume. Pull it to the owner Mac and verify the live
   marker reports `offsite_provider=owner-mac-encrypted-pull` for the currently
   running SHA.
11. Verify ClamAV with safe content and EICAR, then reconcile legacy document
   malware scans to zero remaining work. Run the AI/RAG evaluation gate against
   the exact candidate and require every configured retrieval, citation,
   abstention, contradiction, latency, tenant, and facility threshold to pass
   before serving pilot traffic. Do not lower a threshold to obtain a green run.
12. Send one reviewed Resend delivery to the owner-controlled pilot sink and
   confirm the durable outbox state without enabling SendGrid.
13. Exercise one isolated pilot tenant through login, facility creation, asset,
   work-order create/update/complete, document upload/download, notification,
   export, and logout. Prove a second tenant cannot read any of those IDs.
14. Use the cutover control to enable writes only after a fresh dry-run approval
   is bound to the exact environment and image state. Commissioning remains
   false unless its separate evidence packet is explicitly approved.

## Terminal GO conditions

GO requires all of the following at the same time:

- public landing, application, API live/readiness, and worker readiness pass;
- database migrations are current and the app role remains least-privilege;
- a fresh owner-Mac encrypted backup is acknowledged and a sample decrypt plus
  database/uploads validation succeeds;
- Resend SMTP from `noreply@neryth.com` succeeds with SPF, DKIM (`neryth.com`)
  and DMARC passing, while both SendGrid flags remain false;
- AI is enabled, auto-recharge is disabled at the provider account, the daily
  token ceiling is enforced, and the exact-candidate AI/RAG quality gate passes;
- malware scanner signatures are fresh and safe/EICAR behavior is correct;
- application storage remains below its hard ceiling;
- exact tenant/facility/RBAC smoke and rollback evidence pass;
- no uncommitted source or unbound production image remains.

Any missing item is NO-GO. A green unit suite, a public HTTP 200, or an unsigned
backup by itself is not customer readiness.
