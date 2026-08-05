# Mobile V1 Task 7 — Security, Privacy, Store, Load, and Production-Plan Report

Date: 2026-08-05

Task scope: non-runtime documentation and tooling only

Intake evidence revision: `6f71179960bc596d4813c8be1217688943f249b1`

Base repository HEAD at dependency follow-up: `d1b0a203291fbd0b75880c7c156355988b79ca1d`

Overall state: **ARTIFACTS IMPLEMENTED; RELEASE NOT READY**

## What was implemented

### Security and privacy

- Added an evidence-bounded OWASP MASVS 2.1 / MASTG 2.0 control map. It distinguishes source/test evidence from physical-device evidence and makes no compliance claim.
- Added a threat model covering cross-company and cross-facility access, offline lease abuse, lost/stolen devices, SQLCipher key loss, attachment poisoning/privacy, deep links, push, reconnect/DoS, replica inconsistency, privacy drift, and supply-chain compromise.
- Added data-flow, Apple Privacy Manifest/Nutrition Label, and Google Data Safety drafts with explicit retention/deletion/processor decisions still blocking release.
- Added a fail-closed expected iOS privacy manifest and cross-platform diff helper. A follow-up Expo app-config change now produces the reviewed collected-data inventory during clean CNG prebuild.
- Added incident/kill-switch/recovery and lost-device/RPO runbooks. They preserve the distinction between device-saved, syncing, server-accepted, and server-applied work and document that locally pending work can be unrecoverable after device/key loss.

### Store and rollout

- Added closed-schema Apple/Google metadata for English, Turkish, and Arabic plus a human-transcreation strategy for German, Spanish, French, Japanese, Korean, Portuguese, Russian, and Chinese.
- Copy is bounded to public listing + invite-only B2B access. It makes no IAP, advertising, tracking, sensor, or universal-connectivity claim.
- Added screenshot truth requirements that visibly distinguish “Saved on this device” from “Server received”.
- Added synthetic demo-tenant, protected reviewer-credential, TestFlight/internal/closed pilot, first-release, update rollout, pause/halt, recovery, and support gates.
- Recorded that Apple phased release and Google staged rollout apply to updates; they are not controls for pretending the first public release was staged.

### Supply chain and production planning

- Added immutable commit/artifact SHA-256/SBOM/privacy/store-input attestation schema, generator, and verifier. The helper fails truthfully to `UNSIGNED_DRAFT` unless a proof exists and the tracked tree is clean; it cannot manufacture signature validity.
- Added dependency audit, CycloneDX SBOM, high-signal secret scan, store metadata, artifact, privacy drift, and aggregate static-check helpers.
- Applied the Codex security hardening portfolio format to the mobile production state boundary, including integrity-bound context, machine-readable analysis, three fair options, before/after diagrams, a conditional recommendation, and an implementation handoff.
- Added the separate production plan for stateless replicas, Socket.IO Redis adapter semantics, per-tenant/global budgets, PgBouncer transaction pooling, HA Redis, bounded workers, private versioned object storage, observability, phased delivery, rollback, and explicit unknowns. No infrastructure file was edited.

### Capacity harness

- Added a runnable k6 profile with:
  - 25,000 constant authenticated session VUs;
  - 5,000 reconnect arrivals/minute via constant-arrival-rate;
  - runtime-only, external ephemeral synthetic credentials;
  - at least ten balanced synthetic tenants and unique principal/device tuples;
  - hard denial of known production hostnames and exact acknowledgements for remote/distributed execution;
  - scoped `/me` and `/sync/changes` assertions for company/facility identity;
  - WebSocket-only Socket.IO `/mobile` namespace authentication without tokens in URLs;
  - zero cross-scope, duplicate-event, malformed-backpressure, and unexpected-response thresholds;
  - bounded `429 Retry-After` behavior with no same-iteration retry;
  - tenant-tagged attempt/acceptance metrics plus sanitized summary fairness analysis;
  - execution-segment support for multiple generators.

## Files added

- `docs/mobile-v1/**`: 24 security/privacy/store/release/infrastructure documents and machine-readable artifacts.
- `stress-test/mobile-v1/**`: 8 harness, schema, runner, analyzer, validator, result-policy, and documentation files.
- `scripts/mobile-security/**`: 9 privacy, metadata, attestation, dependency, SBOM, secret, and aggregate validation helpers.
- `.superpowers/sdd/mobile-task-7-security-store-report.md`: this report.

No `mobile/src`, `backend/src`, `shared`, package manifest, lockfile, CI, migration, compose, Caddy, Docker, tenant resolver, or god-dashboard file was edited by Task 7.

## Verification evidence

| Check | Result | Meaning |
|---|---|---|
| `node scripts/mobile-security/validate-task7-artifacts.mjs` | PASS — 41 artifacts before this report; all JSON parsed, no unapproved placeholder/live-secret pattern | Static artifact shape/content gate |
| `node scripts/mobile-security/validate-store-metadata.mjs` | PASS | Closed metadata contract, EN/TR/AR completeness, 11-locale strategy, Unicode code-point limits, placeholder and secret checks |
| Official app-store skill validator, once per EN/TR/AR Apple copy | PASS — all Apple fields under 30/170/100/4000 limits | Independent Apple character-limit confirmation |
| `node stress-test/mobile-v1/validate-harness.mjs` | PASS | Required target, guards, scoping, duplicate, backpressure, external credential, and tenant metric contracts exist |
| `k6 inspect stress-test/mobile-v1/mobile-capacity.js` | PASS with k6 v2.1.0 | k6 parses the committed dry profile and scenarios; no traffic/capacity proof |
| `stress-test/mobile-v1/run.sh dry-run` without credentials | Expected fail-closed, exit 2 | Runner refuses to invent/use embedded credentials |
| `bash -n scripts/mobile-security/*.sh stress-test/mobile-v1/run.sh` | PASS | Shell syntax |
| `npx eslint scripts/mobile-security/*.mjs --config scripts/eslint.config.cjs --max-warnings 0` | PASS | Owned Node validator lint; stress-test tooling is intentionally excluded by repository lint config and covered by its contract/k6 parse gates |
| `plutil -lint docs/mobile-v1/privacy/PrivacyInfo.expected.xcprivacy` | PASS | Expected privacy plist syntax |
| `npx expo prebuild --clean --no-install && scripts/mobile-security/privacy-diff.sh` | PASS — canonical SHA-256 `b9773a0c19e36bfc9de604451678aed2dd095dd0cc6f9f6ee2a64c002c1e99db` | Source-configured native manifest matches the reviewed inventory; signed-archive reconciliation remains external |
| `scripts/mobile-security/scan-secrets.sh` | PASS — 2,339 tracked/unignored files; values suppressed | No high-signal live secret; one exact existing synthetic AI-test fixture is hash-allowlisted rather than skipping files |
| `scripts/mobile-security/generate-sbom.sh <temp>` | PASS — CycloneDX, 1,034 components | Helper creates and validates a non-empty mobile SBOM |
| Attestation generator + verifier against a temporary test subject | PASS as `UNSIGNED_DRAFT`, 6 input digests | Shape/digest helper works and does not claim signed provenance |
| Markdown local-link check | PASS — 14 Markdown files | All relative artifact links resolve |
| `npm --prefix mobile audit --audit-level=high` | PASS threshold — 0 high/critical; 11 moderate | Mobile high/critical gate clean; Expo/xcode→uuid moderate chain remains |
| `scripts/mobile-security/dependency-audit.sh` | PASS threshold — root/backend 0 vulnerabilities; frontend 0 high/critical plus 2 moderate; mobile 0 high/critical plus 11 moderate | Fresh `d1b0a20` audit confirms all high/critical dependency gates are clean. Remaining frontend React Router remediation requires a major v7 migration; mobile Expo/xcode→uuid remediation also requires a reviewed breaking upgrade |

## NOT RUN / BLOCKED

- **NOT RUN:** a credentialed local dry run. No approved ephemeral synthetic local credential file/API fixture was supplied. The runner's missing-credential guard was tested instead.
- **NOT RUN:** 25,000-session / 5,000-reconnect distributed execution. No approved isolated environment, 25,000 synthetic credentials, multiple load generators, topology, thresholds, or cost/on-call authorization was supplied. No capacity claim is made.
- **NOT RUN:** physical iOS/Android MASVS/MASTG device matrix, SQLCipher-at-rest inspection, SecureStore/key invalidation, backup extraction, camera cleanup, deep-link/push hostility, RTL, accessibility, crash/recovery, or lost-device drill.
- **NOT RUN:** App Store Connect/Play Console privacy/data-safety forms, TestFlight/Play pilot, screenshots, review demo tenant, deletion URL, listing submission, review, phased/staged rollout, or halt.
- **NOT RUN:** signed `.ipa`/`.aab`, Apple/Google signing, GitHub artifact attestation generation/verification, notarization/store processing, SBOM retention, or immutable artifact upload. Only an unsigned helper contract test ran.
- **NOT RUN:** Redis adapter, redundant replicas, PgBouncer, HA Redis, object storage/scanner, worker failover, DB/Redis/object restore, or infrastructure deployment. The output is a reviewed plan only.
- **NOT RUN:** signed-archive privacy reconciliation. The clean source prebuild matches the expected manifest, but the signed IPA privacy report and embedded SDK manifests remain external evidence.
- **OPEN MODERATE RISK:** all high/critical dependency gates are clean. Frontend retains two moderate React Router findings requiring a planned major v7 migration; mobile retains 11 moderate Expo/xcode→uuid findings requiring a reviewed breaking upgrade. Task 7 does not own these package migrations.
- **BLOCKED:** exact data retention periods, APNs/FCM processor classification, public account-deletion URL, fleet-wide kill switch/operator UI, production RPO/RTO/SLOs, provider/topology, and human/legal review.

## Risks and limits

- Source drift is present: other agents advanced HEAD and changed mobile/backend boundaries after the hardening evidence cut. The portfolio records this and requires a fresh digest/diff review before implementation.
- k6 per-tenant fairness is measured from tagged summary submetrics; a multi-generator decision must aggregate all segment outputs rather than accepting each segment in isolation.
- Socket.IO Redis Pub/Sub is not durable connection-state recovery. Redis interruption can make packets node-local, so the planned design requires explicit degraded-mode rejection/reconciliation.
- The committed privacy/store inventory is a draft derived from source and policy, not legal advice or store-console truth. The signed binary, SDK manifests, server processing, vendors, and final forms must be reconciled together.
- Secret scanning is intentionally high-signal and does not replace a production secret-scanning service, history scan, credential inventory, or rotation.

## Self-review

- Rechecked scope: only the four owned path groups are included; shared dirty work remains untouched.
- Rechecked claims: local parse/static/helper evidence is labeled separately from device, store, distributed, signing, infrastructure, and production proof.
- Rechecked destructive/credential behavior: no secrets are committed or printed; distributed credentials must remain outside the repo; known production hosts are denied; no deploy/submission/migration occurred.
- Rechecked failure semantics: high/critical dependency audits pass; privacy diff still fails on empty or divergent generated manifests and now passes only because app config declares the reviewed inventory.

## Required next steps

1. Export the signed IPA privacy report and reconcile embedded SDK manifests, App Privacy answers, packet-capture domains and this reviewed inventory.
2. Plan the frontend React Router v7 migration and assess the mobile Expo/xcode→uuid moderate chain through a reviewed SDK upgrade; do not apply breaking force fixes blindly.
3. Refresh hardening evidence hashes/diffs at the implementation commit, approve Option 2 assumptions, and implement through separately approved source/infrastructure changes.
4. Commission ephemeral synthetic tenants/credentials and a production-like isolated topology; run credentialed dry, distributed, fairness, failover, and recovery gates.
5. Complete physical-device MASVS/MASTG/privacy/accessibility tests and signed artifact/provenance/SBOM verification.
6. Obtain privacy/legal/processor/retention/deletion decisions, human-review all 11 locale listings/screenshots, provision review demo access, then run named store pilots and staged release gates.
