# Motion implementation evidence

## Scope

- `mobile/src/design/motionPolicy.ts` keeps motion reduced until both
  accessibility preferences are known, combines app/system/screen-reader
  preferences, uses independent per-signal and lifecycle epochs, listens for
  live React Native accessibility events, and unsubscribes on background.
- `mobile/src/components/motion/index.tsx` provides the presentation-only
  `MotionProvider`, `MotionPressable`, `StateTransition`, and
  `ContainerTransition`. `motionDuration` exposes the prescribed
  press/state/step/panel/container ladder. State opacity changes from `.85` to
  `1`; container radius and opacity both use the native Animated driver.
  The initial mixed-driver implementation was rejected by a regression test.
  Busy controls are disabled with native accessibility state from either supported prop;
  transitions retain children, snap authority identity changes, cancel on
  background/reduction, and do not expose domain callbacks.
- `mobile/src/design/responsive.ts` accepts positive finite compact dimensions
  below the former 320 x 480 guard and clamps presentation bounds to zero.
- `mobile/src/app/_layout.tsx` mounts the provider inside existing runtime and
  security guards. Android native-stack animation remains `none`.

## Evidence

- RED: `npx jest --runInBand tests/components/responsive-matrix.test.tsx tests/components/motion-policy.test.ts tests/components/motion-components.test.tsx`
  failed before implementation because compact dimensions were rejected and
  motion modules were absent.
- GREEN: `npx jest --runInBand tests/components/motion-policy.test.ts tests/components/motion-components.test.tsx tests/components/responsive-matrix.test.tsx`
  — 3 suites passed, 27 tests passed.
- GREEN: `npx tsc --noEmit` — exit 0.
- GREEN: targeted `npx eslint ... --max-warnings=0` over changed source/tests —
  exit 0.

## Limitations

The commands/counts above are historical worker checks, not the latest integrated gate. Latest source43ca9ae passed the complete mobile suite (6 unit/1,375 kernel/443 component/182 contract) and347 harness checks. Eight canonical runs are detailed in native-runs.md; Android tablet passed10 UI stages but final DB verification failed. This is not a native animation/performance PASS. The implementation remains presentation-only; route/native-stack authority and domain lifecycle are unchanged.
