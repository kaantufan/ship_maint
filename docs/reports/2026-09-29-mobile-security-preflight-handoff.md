# Mobile security preflight — overall work handoff

**As of:** 2026-09-29

**Source snapshot:** `75b88e8e31f569ca93e2c70ba09e6aabb0b8a326` on `codex/mobile-sync-exact-json-20260923`

**Last remotely checked main:** `3226ebc707b6d3e43894d72ea76e49a4b55ae126`

**Decision:** test-branch documentation/publication is separate from deployment; deployment/release remains **NO-GO**. Native evidence below is source-snapshot evidence, not a receipt for the documentation commit. This report is written before publication; the verified remote ref is authoritative for subsequent delivery status.

## Executive summary

The source snapshot was recovered and verified clean. The source checkout is shallow and lacks an `origin` entry; the old private publication repository also lost its Git metadata. Rather than altering either repository's shared configuration/history, a new isolated, self-contained, non-shallow publication repository was prepared and passed strict Git object validation. Its verified source has 1,853 commits and is **443 commits ahead, zero behind** the remotely verified main. Publishing this branch therefore includes the accumulated mobile work, not only the eight recent commits or this report. The user authorizes test-branch publication only; no main merge, deployment, or credential rotation is authorized.

The clean source baseline is `75b88e8e31f569ca93e2c70ba09e6aabb0b8a326`. Evidence for the iOS and Android runs below belongs only to that SHA. A later docs-only commit has a different SHA and inherits none of those native PASS results. The [portable evidence summary](evidence/2026-09-29-mobile-security-preflight.json) records sanitized observations; it is not a replacement for the original cryptographically bound receipts.

## Work completed

Across the overall session and its accumulated source history, implementation and hardening covered these groups:

- **Exact-JSON mobile sync and optimistic UI fences:** align first persistence and replay with canonical exact-JSON payload/hash semantics; keep meter/comment/quantity presentation responsive while serializing durable writes and fencing stale session/authority responses. The supported legacy v1 drain separately preserves its original wire/hash/signature without resealing.
- **Authorization and typed contracts:** propagate typed account/session policy and enforce deny-by-default authorization at route, service/transaction, attachment/provider, lease, sync, polling, and worker boundaries while retaining the explicitly supported legacy drain behavior.
- **Dependency, SBOM, and provenance hardening:** use the reviewed official dependency resolution, enforce fail-closed audit/SBOM/provenance contracts and hostile-input checks, and distinguish local unsigned contract evidence from signed release provenance.
- **Native logout, RTL, and camera evidence:** preserve logout durability and recovery boundaries; improve translated-layout reacquisition and native evidence/redaction boundaries. These are implementation/evidence categories, not claims that all real-device or store checks are complete.

The eight most recent implementation commits are:

| Commit | Bounded change |
| --- | --- |
| `ad0589b3` | Dependency remediation, official package resolution, strict SBOM/audit and provenance contracts |
| `1db01d17` | Align CNG evidence consumers with locked Expo versions |
| `3b194f7f` | Tighten authorization/quota contracts; remove 73 reviewed explicit-any instances without weakening assertions |
| `dd60d7d7` | Private fixed-enum sign-out delivery diagnostics |
| `fddc3baa` | Retain account diagnostics before actor switching |
| `c3d678ad` | Stable handover loading test mocks/assertions |
| `55d0f460` | Require fully visible actor-boundary sign-out controls |
| `75b88e8e` | Reacquire Arabic selection after Android layout reflow |

Dependency work included Expo 57.0.25 and matched SDK patches, official image-size 2.0.3, backend dependency updates and a bounded `.kilo` TOML lock update. The npm 10.9.2 SBOM producer was retained because the observed npm 11.5.1 output lost duplicate-package graph edges; the strict validator was not weakened. Prior eight-lock-target Trivy checks reported zero HIGH/CRITICAL findings; the backend production audit retained three MODERATE findings. These are prior source-snapshot observations, not a newly refreshed release-time vulnerability scan. The session-fence package and camera expectations remain byte/platform-bound; failures were not used to mechanically repin camera hashes.

Restoration: 224 missing tracked files were restored in two separately owner-approved scopes (160 and 64). Each scope verified exact Git blob and mode; no existing tracked file was overwritten. Final restoration verification found the index and working tree clean and HEAD unchanged at the source snapshot.

## Validation and native evidence — source SHA only

### Local quality and bounded reproductions

- The initial fresh quality batch ran 29 commands: 27 exited successfully. The backend coverage invocation had one failing `fleet.test.ts` case (6,146 passed, 1 failed, 139 skipped); the coverage ratchet also failed in that initial batch. The wrapper did not retain the exact assertion. The original failed batch remains preserved.
- On the unchanged source SHA, the focused fleet test subsequently passed 13/13. Three fixed full-backend runs with the JSON reporter each passed 6,147 and skipped 139. Separately, three runs with the original/default reporter each passed 6,147, skipped 139, and passed two dependency contracts. These bounded reproductions did not reproduce the failure; source behavior was unchanged, so they do **not** prove a defect fix or explain the earlier failure.
- A subsequent coverage ratchet passed: backend lines 85.66%; frontend lines 64.70%. Frontend is below its long-term 80% target; that target is not met. Skipped tests remain skips, not passes.
- In the initial batch, the other successful commands included backend/frontend builds, lint, mobile typecheck/lint/tests/contracts, native harness tests, raw-SQL/upsert/API checks, CI-supply-chain and document/operations contracts, server-switch/Zapier checks, i18n strict parity/leak, no-new-`any`, current secret scan contracts, and diff whitespace. This summarizes that run only and is not a green overall batch.
- The isolated PostgreSQL major-upgrade/recovery/migration/rollback test passed. Its owned profile was stopped afterward; the shared Docker context remained unchanged.
- The main-only Docker image-build job was not run. Live provider, signing, store, physical-device, and production acceptance were not run.

### Native receipts

- iOS simulator phone run `797b6a6461b6859555a1716625c5e7ea` passed on source SHA `75b88e8e31f569ca93e2c70ba09e6aabb0b8a326`, including two cold starts at each of large and largest accessibility font; its receipt independently validated with `--require-pass`.
- Earlier iOS run `3be13f699c255bf128c23795a171d959` failed its embedded startup probe and remains preserved as FAILED. The cause is not established; the later pass does not erase or explain it.
- Android phone `7d90a17a4231c577b503e52250aecaae` and tablet `ddcb530e45bcc41d5e63c63894be095d` receipts were independently revalidated with `--require-pass` on the same source SHA. They were **not rerun** in this continuation.
- These simulator/emulator receipts are not physical-device acceptance, store acceptance, or proof for any later documentation commit/source SHA.

## Full-history and credential-response status

The full-history review retained **76 findings across 1,853 commits**: 74 have static non-secret explanations, while two operational questions remain unknown. The review is not a zero-finding scan, live-provider validation, or clearance based on current-source absence. The conditional credential-response plan remains nonexecuted.

Both unresolved historical case commits were verified as ancestors of the already-published remote main. This does not resolve their operational risk, but distinguishes existing remote history from new outgoing exposure. The exact outgoing commit range still requires its own candidate-bound review before push; no ignore policy is broadened.

Static context clarifies that one historical seed path concerned a `PLATFORM_ADMIN` `AdminUser` record whose upsert has an empty update; rerunning seed is not a password rotation. A separate legacy staging JSON example uses a v1 generic credential envelope, while the current owner credential contract is v2 and role/target-bound. Neither fact establishes live provisioning, ownership, use, or retirement. No historical credential was used, verified against a live system, rotated, revoked, or disclosed. The precise target and accountable owner must be established through a trusted approved channel before any separately authorized change.

Hostinger access remains blocked/unverified: SSH timed out before TCP establishment and the available browser session showed a login form. A public HTTPS HEAD response does not identify the origin, host, or credential owner. Do not infer live ownership or target from remembered routing, repository history, or that public response.

## Remaining gates — suggested order and acceptance evidence

1. **Verify publication packaging.** The portable JSON and project memory are now included. Validate JSON, relative links and the exact staged documentation-only diff. Keep raw logs, credential material, private routing data, and absolute local paths out of tracked files.
2. **Review exact outgoing history.** The isolated full-history repository is reconstructed and source ancestry verified. Scan the final outgoing range, account for every finding, and confirm that no unresolved credential case is newly introduced by publication. Stop if provenance, ancestry, target, or secret safety is ambiguous.
3. **Re-run candidate-bound gates for the exact publication candidate.** Once an authorized immutable documentation commit exists, run appropriate quality/diff and history/security checks against that exact SHA. The 75b native evidence does not transfer to it; documentation-only scope does not justify claiming a new native PASS.
4. **Publish only after publication gates and review.** Push only to the explicitly authorized test branch, then verify remote branch SHA and publication history. This is not deployment clearance. Keep GitHub-signed provenance, physical-device/store, live-provider, and production gates distinct; none is established by local preflight.
5. **Resolve operational ownership before release.** Obtain an independently trusted Hostinger access/host-key and environment/owner inventory through an accessible authorized channel. Only after exact target resolution and separate mutation authorization may owners decide whether any targeted credential action is needed. For the historical platform account, use the audited, step-up-protected `AdminUser` reset boundary with security-version increment and session invalidation, not tenant-user reset or re-seeding; inventory MFA/passkey factors separately. For staging, identify the exact database role and consumers before changing a role password, bindings or sessions. Current access failure is not proof of non-use. Do not merge to main or deploy as part of this handoff.
6. **Close release-only gaps before deployment.** Capture the fleet/iOS failure if it recurs, retaining enough redacted evidence to establish its cause rather than retrying until green. Refresh vulnerability data, build/sign the intended release artifact, verify CI provenance, and complete physical-device accessibility/biometric/screenshot, store, provider and capacity checks against that release candidate. Do not count environment-gated skipped tests as executed checks.

Deployment/release remains **NO-GO** until required security/operational questions and the appropriate release evidence are resolved. Do not report tests or production as complete by inference.

## Evidence references and privacy boundary

Prior plans: `docs/superpowers/plans/2026-09-26-security-remediation.md`, `docs/superpowers/plans/2026-09-27-preflight-completion.md`. Sanitized external evidence was reviewed from the owner-approved evidence set: `RESULT.md`, `continuation-verification.json`, `diagnostic-followup.json`, `restoration-160.json`, `restoration-64.json`, and `docs/superpowers/plans/2026-09-27-credential-response.md`; quality and original-reporter follow-ups were also reviewed. Those source artifacts are not copied into this report. Keep the published summary value-free: no secrets or hashes, email selectors, host addresses/fingerprints, private URLs, raw logs, account payloads, or machine-specific absolute paths.
