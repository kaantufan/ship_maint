# iOS settings action-delivery diagnosis

## Objective and evidence

Run `6f3a1d1a/cfa9b2bbd3f594c221b7f885936146b8` passed all four public startup transitions (two standard text, two maximum accessibility text), then the first nine authenticated scenarios. English selected-state readback failed. The cold-launched screenshot has properly expanded large-text frames, while native readback still reports Turkish selected. This separates successful startup/cold layout from the unresolved settings interaction; it does not prove whether the press was delivered or persistence failed.

## Narrow diagnostic contract

`AccountSettingsCard` records only fixed events through the existing development-E2E boundary: MOUNT; locale PRESS, IGNORED_BUSY, START, APPLIED, FAILED; theme PRESS, APPLIED, FAILED. No locale value, input, exception, timestamp, account/scope ID, URL, or credential is recorded. The existing single-flight guard and state updates precede START. Diagnostic exceptions never affect commands, selected state, or error presentation.

The adapter keeps at most32 sanitized events in one fixed app-cache file; the production adapter is a no-op and the production export scanner rejects the journal marker. Event values are snapshotted once before validation so a getter cannot substitute an unvalidated string during serialization.

On native failure, the collector independently verifies private run-root identity, the live owned simulator, and the exact app-container suffix before reading the fixed cache journal. Reads are bounded to8KiB using no-follow descriptors, ownership/hard-link/inode/content-size checks and physical parent paths. Malformed data emits only UNAVAILABLE; valid data emits fixed enums through the existing redacted stage log. It does not query another Maestro hierarchy or retain raw journals.

## Source validation

- New collector/action tests failed before implementation; a primary adversarial getter test exposed and then fixed an unvalidated-event substitution.
- `npm_config_offline=true npm run quality:mobile` on pinned Node22.13.0: typecheck/lint succeeded;6 unit,1382 kernel,446 component,184 contract tests passed.
- Native evidence remains pending. MOUNT without subsequent action events is a diagnostic lead, not absolute proof that no callback ran, because optional diagnostic I/O can fail. A recorded PRESS/START/FAILED or APPLIED sequence distinguishes additional paths without disclosing data.

No Maestro acceptance checks, source fixture values, session/tenant/lease/hash/privacy guards, or production settings storage semantics were relaxed.

## Native delivery result and next targeting experiment

Source `3d6f4ef3`, run `4f0a239ee935cd9120a45820deca79f7`, passed all four startup transitions and the first nine scenarios, including the fixed meter. English still remained unchecked. The scoped collector captured exactly `[MOUNT]`, with no locale PRESS/START/FAILED event. This supports missed action delivery rather than a recorded persistence failure; optional I/O remains a stated limitation.

Primary inspected installed Maestro2.8.0 `Orchestra.tapOnElement` bytecode using the JDK17 `javap` binary. A selector with `point` calls the coordinate-only `Maestro.tap(IIZZ...)` overload; without `point` it passes the matched `UiElement`, hierarchy, and app context to `tap-HgV9Ck0`. The next experiment removes only the five settings point overrides, restoring the element-aware path while retaining enabled targets, full visibility, animation bounds, re-centering and every selected-state assertion. It adds no retries or alternative auth/navigation path. The embedded-launcher point override remains separately scoped to its already-successful public probe.
