# Neryth Non-Mobile External Gates Closure Implementation Plan

> **For Codex:** Execute this plan with `executing-plans` and `subagent-driven-development`. Keep mobile/native/store work frozen. Never route staging mutations to either production Neryth host or the unrelated DataHost VDS.

**Goal:** Close every non-mobile external release gate with an immutable, signed, cleanup-zero staging receipt and refreshed final evidence, without mutating production or creating folders directly on the Desktop.

**Architecture:** Run a disposable Neryth staging stack in a dedicated `neryth-staging` Colima VM. Expose only its loopback HTTP origin through one exact Cloudflare Tunnel hostname. Bind Cloudflare mutations to that hostname inside the existing parent zone, and use a distinct Sentry staging project. Eight reviewed adapters own isolated resources, prove their semantic assertions, clean up only run-labeled resources, and publish a signed receipt through the existing fail-closed orchestrator.

**Tech Stack:** Node 22.13, Bash, Docker Compose/Colima, PostgreSQL 16 + pgvector, Redis 7, Cloudflare Tunnel/WAF/R2 APIs, Sentry API, Vitest/Node test runner, SSH Ed25519 signatures.

---

## Safety invariants

- Mobile, Apple, Google Play, native signing, device, and store paths are excluded.
- Do not use `ssh neryth`, `ssh neryth-candidate`, `ssh neryth-hostinger`, `86.105.4.3`, `186.240.150.172`, or `86.105.4.244` for staging mutations.
- Do not reuse production `.env`, DSNs, OpenAI keys, SMTP credentials, storage keys, Sentry projects, Cloudflare rules, volumes, or state roots.
- Do not edit `docker-compose.yml`, `Dockerfile.*`, `Caddyfile*`, `backend/src/middleware/tenantResolver.ts`, test setup files, `god-dashboard/`, or the Prisma baseline migration. The sole infrastructure exception is the scanner implementation's narrow `docker-compose.prod.yml` change: add only a digest-pinned, internal-only ClamAV service and the minimum ClamAV environment/dependency wiring required by existing application services. It must publish no host port and must not alter unrelated services, networks, volumes or production infrastructure behavior.
- All staging resources require exact run/gate labels and cleanup-zero readback. No `docker system prune`, wildcard DNS, wildcard WAF, broad zone mutation, or unscoped provider token.
- No production deploy or owner approval is inferred from a staging PASS.

## Task 1: Contract v2 for parent-zone hostname isolation

**Files:**

- Modify: `scripts/lib/staging-gate-contract.cjs`
- Modify: `scripts/lib/verify-staging-receipt.cjs`
- Modify: `scripts/lib/staging-gate-contract.test.cjs`
- Modify: `scripts/staging-gate-contract.test.cjs`
- Modify: `scripts/lib/staging-adapter-runtime.test.cjs`
- Modify: `scripts/staging-gate-orchestrator.test.cjs`
- Modify: `scripts/verify-staging-gate-receipt.test.cjs`
- Modify: `docs/runbooks/production-like-staging-gates.md`

1. Add RED cases for manifest/config schema v2, strict `hostname` child-of-`cloudflareParentZone`, distinct staging Sentry project, exact target parity, and hostname-scoped WAF evidence.
2. Replace the logical `cloudflareZone` target with ordered fields `cloudflareParentZone`, `sentryOrganization`, and `sentryProject`; require a staging hostname strict beneath the parent zone.
3. Rename the Cloudflare assertion to `hostnameScopedWafVerified`; reject manifest/config v1 on the real path.
4. Keep approval v2 and receipt v1 because both already bind the full manifest bytes/hash.
5. Run Node 22 focused contract/orchestrator/verifier suites, `node --check`, `bash -n`, ShellCheck, and `git diff --check`.
6. Independent spec/security review; commit `refactor(release): bind staging provider scope`.

## Task 1.5: Contract v3 for external provider identities and production-secret exclusion

**Files:**

- Modify: `scripts/lib/staging-gate-contract.cjs`
- Modify: `scripts/lib/verify-staging-receipt.cjs`
- Modify: `scripts/lib/staging-gate-contract.test.cjs`
- Modify: `scripts/staging-gate-contract.test.cjs`
- Modify: `scripts/lib/staging-adapter-runtime.test.cjs`
- Modify: `scripts/staging-gate-orchestrator.test.cjs`
- Modify: `scripts/verify-staging-gate-receipt.test.cjs`
- Modify: `docs/runbooks/production-like-staging-gates.md`
- Modify: `docs/superpowers/plans/2026-08-14-neryth-non-mobile-external-gates-closure.md`

1. Add hostile RED cases for legacy v2 manifests/configs, missing/reordered/extra/nested provider fields, wrong account/project/bucket/scanner identities, legacy credential roles, shared decoded secrets, production denylist matches, skipped assertions, and raw response/secret leakage.
2. Upgrade only rehearsal manifests and adapter configs to schema v3; keep approval v2, credential-file v1, evidence/receipt v1, and the complete byte/hash chain.
3. Bind Cloudflare account, Sentry project ID, and exact ordered mail/OpenAI/R2/ClamAV identities into the sole target descriptor. Require strict staging-only names, Cloudflare account equivalence, fixed model/writer contracts, pinned scanner digests, and no endpoint selector.
4. Replace provider/Sentry/Cloudflare inputs with 12 exact credential roles. Bind a canonical `0600` exact role-to-SHA-256 denylist policy; require all decoded staging secrets to be pairwise distinct and unequal to every forbidden production digest.
5. Expand provider, Sentry, and Cloudflare assertion sets to prove scope, route/model/digest identity, outage/recovery, production exclusion, source-map readback, production-rule immutability, and cleanup.
6. Run all five staging suites on exact Node 22.13, static syntax/security checks, `git diff --check`, and self-review; commit `refactor(release): bind external provider identities`.

## Task 2: Real adapter suite and isolated staging composition

**Files:**

- Add: `scripts/staging-adapters/lib/adapter-core.cjs`
- Add: `scripts/staging-adapters/backup-restore.cjs`
- Add: `scripts/staging-adapters/failed-deploy.cjs`
- Add: `scripts/staging-adapters/forward-fix.cjs`
- Add: `scripts/staging-adapters/redis-outage.cjs`
- Add: `scripts/staging-adapters/provider-outage.cjs`
- Add: `scripts/staging-adapters/secret-rotation.cjs`
- Add: `scripts/staging-adapters/sentry.cjs`
- Add: `scripts/staging-adapters/cloudflare-waf.cjs`
- Add: `scripts/staging-adapters/staging-compose.cjs`
- Add: `scripts/staging-adapters/*.test.cjs`
- Modify: `package.json`

1. Write hostile RED tests for fixed argv, empty environment, exact hash binding, private files, exact `neryth-staging-*` Compose projects, loopback-only published origin, label-owned cleanup, and no broad Docker operation.
2. Implement a reviewed core that derives selectors only from the bound v3 target; credential files remain opaque secret material.
3. Generate a staging-only Compose model using pinned images and private networks. Publish only `127.0.0.1:18080`; never publish PostgreSQL or Redis.
4. Implement backup/restore, failed-deploy rollback, forward-fix, Redis outage/drain, provider outage/recovery, credential rotation, Sentry readback, and hostname-scoped Cloudflare WAF/tunnel proof.
5. Every error/signal/timeout must clean only exact run/gate-labeled objects and refuse PASS unless cleanup readback is zero.
6. Run unit tests against fake Docker/HTTPS providers, then protocol integration against an isolated disposable Compose project.
7. Independent spec/security review; commit `feat(release): implement staging evidence adapters`.

## Task 3: Provision isolated runtime and immutable images

**External state only; no repo secret files.**

1. Read back existing Colima profiles/ports/labels. Create a separate `neryth-staging` profile with bounded CPU, memory, disk, and no collision with the default profile.
2. Inside that VM, install root-owned `/opt/neryth/bin/node-22.13.0` plus exact digest, reviewed Git, `/usr/bin/ssh-keygen`, Docker Compose, and root-owned `/etc/neryth/staging-gate/allowed_signers`.
3. Generate a run-only Ed25519 signing key under a canonical owner-only `0700` run directory; install only its public principal in the root trust file.
4. Build candidate backend/frontend/worker images from the clean exact SHA. Read back OCI labels and embedded release SHA. Create canonical `0600` image manifest bytes.
5. Run the staging adapter protocol integration suite in the new profile. Require zero unrelated objects touched and zero residual run labels.

## Task 4: Provision scoped Cloudflare, Sentry, AI, mail, storage, and scanner identities

**External state; store generated secrets only in the owner-only run directory.**

1. Confirm `staging.neryth.com` is unused. Create a non-wildcard Cloudflare Tunnel/DNS mapping only to the staging loopback origin.
2. Create a Cloudflare token scoped to the `neryth.com` zone and the minimum Tunnel/DNS/WAF permissions. Create only hostname-scoped run rules; no apex or production host expression.
3. Create a distinct Sentry project `neryth-staging`; create the minimum project/org read token and DSN needed for event/release/environment readback.
4. Create a staging-only R2 bucket/token for storage tests, a staging-only mail sandbox identity, and a staging-only AI project/key if the provider account permits it. Where the account requires interactive login/2FA, pause only at that exact browser prompt and resume immediately after completion.
5. Pin Trivy/scanner database/image digests and record the candidate image scan hashes.
6. Store only opaque token material in canonical `0600` credential files; bind all hashes into the manifest/config chain. Never print tokens or persist them in the repository.

## Task 5: Dry-run, execute, independently verify, and clean

1. Generate canonical manifest v3, approval v2, eight config-v3 files, 12 credential-v1 files, one exact role-to-production-digest policy, image manifest, and signing bindings for one exact run ID/SHA.
2. Run default dry-run in the pinned Linux runtime. Require `STAGING_GATE_PREFLIGHT ... result=READY` and no evidence files.
3. Run `--execute`. Require eight semantic PASS evidence files, all cleanup assertions true, and signed `staging-gate.json` plus `.sig`.
4. Run `verify-staging-gate-receipt.sh` with exact SHA, approval bytes, image manifest bytes, rehearsal manifest bytes, receipt, signature, and root-owned allowed signers. Require `STAGING_GATE_RECEIPT_VALID`.
5. Verify Cloudflare temporary rules/tunnel route, provider fixtures, temporary credentials, Docker containers/networks/volumes/images, PIDs/process groups, and staging test rows are zero unless explicitly retained as dedicated staging infrastructure.

## Task 6: Capacity/fault evidence and final non-mobile gate

1. Against the isolated staging origin, run the guarded 100-VU/100-RPS/5-minute load profile and fault matrix. Require zero dropped iterations, failures, unauthorized 429s, cross-tenant/facility leaks, and bounded recovery.
2. Re-run backend/frontend typecheck, lint, builds, audits, full coverage governance, tenant/facility/RBAC/AI focused suites, raw-SQL/upsert/API/i18n gates, staging focused tests, and ops-security.
3. Update `docs/reports/neryth-prod-12aug/final-approval-packet.md`, `final-risk-register.md`, and machine evidence to bind the signed receipt and external readbacks. Keep mobile explicitly frozen/excluded.
4. Independent quality/security/truthfulness review; commit `docs(release): close non-mobile external gates`.
5. Final state may be `NON_MOBILE_RELEASE_GATES_PASS`; production deployment remains a separate owner-authorized action.

## Completion criteria

- No non-mobile code, security, staging, provider, WAF, Sentry, storage, mail, AI, scanner, backup/restore, rollback, forward-fix, Redis, secret-rotation, capacity, cleanup, or evidence gate remains open.
- One immutable signed receipt independently verifies against a root-owned trust root.
- Mobile remains frozen and is the only intentionally excluded release area.
- Production servers, unrelated VDS, existing Cloudflare production hosts/rules, existing Sentry production projects, and unrelated Colima objects are unchanged.
