# Neryth Mobile V1 Task 7 commissioning packet

Status: **DRAFT / DO NOT SUBMIT / DO NOT DEPLOY**
Evidence cut: exact committed source and Task 7 tooling at `9f80a077f00acb2f91f97404af059ee23fb1e8fc`. This packet does not include the later documentation reconciliation commit, signed binaries, generated-store evidence, or external execution.
Prepared: 2026-08-10

This directory is the non-runtime half of Task 7. It turns the current source,
tests and prior task reports into commissioning artifacts without claiming that
the app, stores, devices or production capacity have been commissioned.

## What this packet proves

- The controls, risks, data flows, disclosures and release steps have named
  owners, source anchors and evidence requirements.
- The store copy has complete English, Turkish and Arabic drafts and a defined
  strategy for the remaining eight shipped locales.
- The load harness statically validates and encodes the intended
  25,000-session / 5,000-reconnect-per-minute distributed profile. A
  credentialed dry run and the distributed run are both `NOT RUN`.
- Local helpers can validate metadata limits, privacy drift, dependency audit,
  tracked/unignored-file secret indicators, lock-bound SBOM semantics,
  artifact attestation semantics and committed load-contract identity.
- Exact safe dependency overrides are applied. `NERYTH-MOB-DEP-001` is
  remediated without an audit exception by official registry `image-size@2.0.3`
  (SHA-512 SRI bound in the lock and security policy); the prior vendor copy is
  retained as an unused historical archive. Node 22.13 `npm audit` is fully clean.
  React Router's web-only migration history remains outside this mobile graph.
- Expo Doctor 1.20.1 passes all 20 checks on Node 22.13. Metro preserves Expo's
  default extension contract while disabling the affected formats as defense
  in depth. The official parser rejects malformed ICNS/HEIF/JXL metadata and project
  assets remain independently manifest- and magic-bound.

## What this packet does not prove

- MASVS compliance or completion of a MASTG device assessment.
- Physical-device behavior for SQLCipher, SecureStore, biometric invalidation,
  camera cleanup, backup exclusion, RTL, accessibility, push or deep links.
- App Store or Play review acceptance, signing, notarization, Play Integrity,
  App Attest, APNs/FCM delivery, public deletion URLs or reviewer access.
- Production capacity, availability or tenant fairness. A local k6 run is only
  harness evidence. The 25k/5k target needs distributed generators, synthetic
  tenants and production-like infrastructure in an authorized non-production
  environment.
- Production realtime reachability. Backend/mobile use `/ws`, while protected
  Caddy configuration currently proxies `/socket.io/*`; the approved ingress
  change and production-like Caddy/Cloudflare handshake tests are BLOCKED.
- Resistance to invalid-token handshake storms. A global/trusted-proxy-aware
  budget and concurrency semaphore must run before JWT verification before
  `/ws` can be exposed; current claim-scoped controls run after verification.

## Artifact index

| Area | Artifact | Purpose |
| --- | --- | --- |
| Security | [MASVS/MASTG map](security/masvs-mastg-mapping.md) | Control-to-source/test/device-evidence ledger |
| Security | [Threat model](security/threat-model.md) | Tenant, facility, offline, device and supply-chain risks |
| Security | [Hardening portfolio](security/hardening/hardening.md) | Production scaling boundary options and recommendation |
| Privacy | [Data flow and disclosures](privacy/data-flow-and-store-disclosures.md) | Data inventory, Apple labels/manifest and Play Data Safety drafts |
| Runbooks | [Incident and kill switches](runbooks/incident-kill-switch-recovery.md) | Detection, containment, recovery and evidence handling |
| Runbooks | [Lost device and RPO](runbooks/device-loss-rpo.md) | Honest recoverability and device-loss procedure |
| Store | [Metadata](store/metadata.json) | Machine-validatable EN/TR/AR Apple and Play copy |
| Store | [Store commissioning](store/store-commissioning.md) | 11-locale plan, screenshots, review tenant and pilots |
| Store | [Rollout matrix](store/rollout-halt-matrix.md) | Promotion, pause, halt and recovery criteria |
| Release | [Attestation contract](release/artifact-attestation.md) | Immutable commit, artifact SHA and detached signature format |
| Infrastructure | [Production change set](infrastructure/production-change-set.md) | Redis adapter, replicas, PgBouncer, HA Redis and object storage |
| Load | [`stress-test/mobile-v1/README.md`](../../stress-test/mobile-v1/README.md) | Guarded dry run and distributed capacity protocol |

## Evidence states

- `SOURCE-EVIDENCED`: a concrete source path and automated test exist. This is
  not device or production proof.
- `LOCAL-VERIFIED`: the Task 7 helper or harness was executed locally and its
  result is recorded in the Task 7 report.
- `NOT RUN`: the check is possible but was intentionally not executed.
- `BLOCKED`: the check needs credentials, accounts, physical devices,
  production-like infrastructure or approval not available in this task.
- `NOT APPLICABLE`: the current V1 scope does not expose the capability; adding
  it reopens the control.

## Primary standards and policy sources

- [OWASP MASVS 2.1](https://mas.owasp.org/MASVS/)
- [OWASP MASTG 2.0](https://mas.owasp.org/MASTG/)
- [Apple App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/)
- [Apple privacy manifest files](https://developer.apple.com/documentation/bundleresources/privacy-manifest-files)
- [Apple App Privacy details](https://developer.apple.com/app-store/app-privacy-details/)
- [Google Play Data Safety](https://support.google.com/googleplay/android-developer/answer/10787469)
- [Google Play User Data policy](https://support.google.com/googleplay/android-developer/answer/10144311)
