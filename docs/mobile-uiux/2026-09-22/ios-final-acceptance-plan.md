# iOS remaining acceptance and authorized branch publication

**Goal:** Complete remaining iOS native acceptance and publish only the approved test branch, never main or production.
**Base:** f8a0e2f, `codex/mobile-sync-exact-json-20260923`.

## Scope and safety

User approved the GitHub KaanTufan/ship_maint test-branch target and separately approved publication despite the initially disconnected snapshot history. Inspection subsequently established this checkout is shallow, so lack of a common ancestor is not proof of independent root history. Main fetch and unshallow attempts have not resolved the local boundary; missing boundary/parent refs were not available remotely. Do not rewrite protected history or force-push. Secret scanning and complete publish-history review are mandatory before any push. No production deploy, store action, or unavailable physical-device acceptance.

## iOS actor isolation

The sign-in component renders its container and disabled fields during STARTING, then redirects when a session is restored. The account flow relies on clearState between signed-in actors; iOS Keychain persistence makes this an unsafe test-isolation assumption. Existing gateway evidence shows bootstrap requests before the missing-field failure, but does not expose a step index or original account payload.

Use supported UI logout after completed iOS scenarios03,05,06b and07, before the next flow signs in a different actor. Preserve all original work/receipt/conflict assertions, the same-actor offline/relaunch and08–09 chains, Android behavior and application security code. Require enabled sign-in-workspace after logout. iOS actor launches must not clear paired encrypted vault files while Keychain keys remain; Android retains clearState. No arbitrary Keychain wipe, direct credential deletion, integrity bypass or optional authentication assertions.

## Acceptance sequence

- [ ] Add a failing source-contract test for explicit iOS actor boundaries; apply only flow changes and rerun harness/mobile contracts.
- [ ] Canonical iOS phone run on clean committed source; follow each surfaced blocker with a red-capable regression, not a bypass.
- [ ] Reproduce current source gates and independent exact receipt/cleanup checks.
- [ ] Resolve shallow-history publication and classify every outbound secret-scan candidate without logging values. If either remains unresolved, report push BLOCKED rather than upload potentially sensitive or incomplete history.
- [ ] Push only the approved test branch and read back its exact remote commit. No main merge, deployment, force push or secret allowlist blanket.

## Checkpoint

Local changes reached source-tested candidate22e01f0b5c49c314f16e10958b209fe38d206f41. Full iOS acceptance remains unproven because the latest two attempts stopped in setup/embedded launch; push remains BLOCKED by missing shallow ancestry and incomplete boundary secret-candidate triage. Recent85-commit scan is clean, but does not clear the boundary snapshot. See [the exact results and required inputs](ios-final-acceptance-results.md). No push occurred.
