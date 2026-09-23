# Android recovery visibility implementation plan

**Goal:** Diagnose and fix the phone recovery-action visibility failure, then rerun the iOS Maestro preflight.
**Architecture:** Preserve the production recovery panel and security transitions. Test the post-revoke component behavior, then correct only the native flow's assumption that a footer action is already in the viewport. Native acceptance, not a component mock, decides whether this explains the observed failure.
**Tech stack:** Node22.13.0, React Native0.86.3, Jest, Node test runner, Maestro2.8.0, canonical owned emulator/simulator harness.

## Constraints

- Use only `codex/mobile-sync-exact-json-20260923`; starting source6104675.
- No production/existing-data changes, security bypass, fixed sleeps, coordinate taps, optional final assertions, or physical-device operations.
- Preserve the original failed reports; only canonical run-owned fixtures/devices may be created and cleaned.
- Prior authorization permits local commits; no push or deploy.

## Evidence and hypotheses

The original canonical phone command failed in device-delivery on source2a895a9, run7f5f9cc836c195db3399a3533b3faeb1. Sanitized hierarchy shows a scroll container spanning y132–2400, the recovery boundary at the top, and successive card-like resource bounds y386–1170, y1202–1986 and y2018–2400. The sign-out selector is absent from that visible hierarchy. The panel renders sign-out unconditionally after the device cards; the flow currently asserts its visibility without scrolling after revoke.

1. Footer outside the phone viewport: an exact bounded scroll should resolve the native failure with no runtime change.
2. Async list/revoke transition: a controlled post-revoke component regression checks that the action remains rendered and enabled.
3. Native selector or route loss: if the bounded scroll still fails, retain native evidence and reject the viewport-only explanation rather than relaxing the assertion.

## Steps

- [x] Add a component regression in `mobile/tests/components/device-delivery-recovery.test.tsx`: confirm the remote target, resolve revoke, rerender the current-device-only list, assert the removed target is absent and `device-recovery-sign-out` remains enabled.
- [x] Add a failing source-contract test in `scripts/mobile-e2e/wave3-runner-contract.test.mjs` requiring this exact bounded sequence after the unchanged target-absence assertion:

```yaml
- scrollUntilVisible:
    element:
      id: device-recovery-sign-out
    direction: DOWN
    timeout: 30000
    visibilityPercentage: 100
    centerElement: true
- assertVisible:
    id: device-recovery-sign-out
```

- [x] Run `node --test --test-name-pattern="device recovery" scripts/mobile-e2e/wave3-runner-contract.test.mjs` before changing the flow; expect failure for the missing scroll. This is a flow-contract regression, not native geometry proof.
- [x] Insert that sequence in `mobile/e2e/maestro/08-device-deep-link-push.yaml`; rerun the focused contract and component tests, mobile typecheck/lint, and complete harness tests.
- [x] Review and locally commit only intended files; run `scripts/mobile-e2e/run-local.sh --android-emulator --device-profile phone` and independently validate its receipt/cleanup. A later unrelated stage failure is not full acceptance.
- [x] Only afterwards rerun `JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home scripts/mobile-e2e/run-local.sh --ios-simulator --device-profile phone`; retain the truthful preflight or later failure, without a version/ownership bypass.
- [x] Record exact tested commits, outcomes and residual limits. Physical devices remain unavailable and outside this task.

## Source checkpoint

The new flow-contract test failed before the scroll change and passed afterwards. The post-revoke component test passed without production changes (focused12/12, full component444/444). Mobile typecheck/lint, all182 mobile contract tests and all350 harness tests passed on Node22.13.0. The pre-existing contiguous arm/confirm/absence/sign-out contract now excludes only the exact newly tested bounded scroll before checking the unchanged mandatory sequence. Native viewport proof is still pending at this checkpoint.

## Completion

The scoped steps above are complete on source `6d3a27cac86504b17adc422c4b8d516a0c792d19`: Android phone run `c820be7c056a707f02327110a6618d37` passed all10 UI and DB/receipt/cleanup gates, independently verified with `--require-pass`. The subsequent iOS run `7f9705b654edd4d5dec1e675143171a2` verified Maestro/AutoFill setup but failed later at screenshot-path handling and receipt platform classification. See [the result report](device-recovery-fix-results.md); full iOS acceptance remains unproven.
