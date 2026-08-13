# Pilot, Staged Rollout, and Halt Matrix

Status: **DRAFT — NO STORE ACTION AUTHORIZED**

## Release invariants

- The immutable signed artifact, commit, SBOM, privacy inventory, metadata, and demo evidence must refer to the same candidate.
- Apple phased release and Google staged rollout apply to updates, not the initial public release. The first release is constrained through store availability, invite-only authentication, named pilot groups, and server-side company feature flags.
- Pausing a store rollout does not remove or downgrade a build already installed by a recipient. Backend containment and a compatible recovery build are separate controls.
- `mobileAccessDisabled`, `mobileOfflineWritesDisabled`, and `mobilePushRegistrationDisabled` are company-scoped controls evidenced in current source. A fleet-wide operator control and tested operator UI are not evidenced; this is a production blocker, not something the runbook may pretend into existence.

## Gates and observation windows

| Stage | Audience | Minimum observation | Entry gate | Promote only if | Halt immediately if |
|---|---:|---:|---|---|---|
| Security/internal build | Release team | 48 h | Signed artifact, attestation verified, privacy diff clean, static gates green | No cross-scope finding; device-loss and revocation drills pass | Any tenant/facility leak, secret exposure, signature mismatch, corrupt local DB, or unbounded retry storm |
| Apple TestFlight internal / Play internal | ≤100 per platform | 5 business days | Internal gate plus synthetic demo tenant and support coverage | Crash-free and sync targets approved in private SLO; zero privacy/authorization incident | Same security stops; repeated lost update/duplicate apply; unusable accessibility; support cannot revoke |
| Named external/closed pilot | Approved crews only | 14 days and two voyage/connectivity cycles | External review complete, contractual pilot consent, rollback rehearsal | Per-tenant fairness, offline recovery, deletion, support, and telemetry evidence accepted | Scope leak; unexplained evidence loss; valid work marked server-received before acknowledgement; per-tenant starvation; material privacy mismatch |
| Initial production | Invite-only accounts, controlled territories | 7 days before expansion | All blockers closed; on-call staffed; first-release plan approved | No stop trigger and SLO/error budget within signed release criteria | Any P0/P1; inability to disable affected company; evidence corruption; auth bypass; server capacity saturation without backpressure |
| Update 1% | Eligible update users | 24 h | Apple/Google update rollout supported; recovery version ready | No stop trigger | Same |
| Update 5% | Eligible update users | 24 h | 1% evidence accepted | No stop trigger | Same |
| Update 10% | Eligible update users | 48 h | 5% evidence accepted | No stop trigger | Same |
| Update 25% | Eligible update users | 48 h | 10% evidence accepted | No stop trigger | Same |
| Update 50% | Eligible update users | 72 h | 25% evidence accepted | No stop trigger | Same |
| Update 100% | All eligible update users | Ongoing | Release owner + security + operations approval | Post-release review scheduled | Same |

Store consoles may impose their own percentage/timing controls. Apple documents a seven-day phased-update sequence of 1%, 2%, 5%, 10%, 20%, 50%, and 100%; the internal risk stages above are a governance envelope, not a claim that App Store Connect exposes arbitrary percentages.

## Halt decision

1. Declare severity and name an incident commander.
2. Halt the store rollout/update where supported.
3. Apply the narrowest evidenced company-scoped server switch; if impact is fleet-wide and a global control is still absent, isolate affected ingress using an approved operations procedure rather than editing infrastructure ad hoc.
4. Revoke affected sessions/devices, preserve audit evidence, and stop evidence processing only where integrity cannot be guaranteed.
5. Confirm that installed clients receive a compatible error and do not retry without bound.
6. Decide recover-forward versus store removal only after privacy, legal, security, and operations owners agree.

## Resume criteria

- root cause and affected tenant/facility/device/time window are bounded;
- cross-scope and duplicate-apply regression tests pass;
- artifact and provenance chain is reverified;
- server recovery and offline-queue reconciliation are rehearsed;
- support messaging is ready and affected customers are notified when required;
- security, privacy, mobile, backend, operations, and release owners sign the decision record.

## Official references

- [Apple phased release for version updates](https://developer.apple.com/help/app-store-connect/update-your-app/release-a-version-update-in-phases)
- [Google Play staged rollouts](https://support.google.com/googleplay/android-developer/answer/6346149)
- [Apple TestFlight overview](https://developer.apple.com/help/app-store-connect/test-a-beta-version/testflight-overview/)
- [Google Play testing tracks](https://support.google.com/googleplay/android-developer/answer/9845334)
