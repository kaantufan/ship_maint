# Neryth Mobile V1 Task 7 commissioning packet

Status: **DRAFT / DO NOT SUBMIT / DO NOT DEPLOY**
Evidence cut: mobile source commit `6f71179960bc596d4813c8be1217688943f249b1`
Prepared: 2026-08-05

This directory is the non-runtime half of Task 7. It turns the current source,
tests and prior task reports into commissioning artifacts without claiming that
the app, stores, devices or production capacity have been commissioned.

## What this packet proves

- The controls, risks, data flows, disclosures and release steps have named
  owners, source anchors and evidence requirements.
- The store copy has complete English, Turkish and Arabic drafts and a defined
  strategy for the remaining eight shipped locales.
- The load harness is runnable in a guarded dry-run profile and encodes the
  intended 25,000-session / 5,000-reconnect-per-minute distributed profile.
- Local helpers can validate metadata limits, privacy drift, dependency audit,
  tracked-file secret indicators, SBOM shape and artifact attestation shape.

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
