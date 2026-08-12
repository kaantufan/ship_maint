# Task 28 — Accessibility core state and browser contract

- Implementation parent: `e40f13737af22380571b7d88a69431b8f5d156b9`
- Status: `IMPLEMENTED_BROWSER_ACCEPTANCE_PENDING`
- Product/provider/store mutation: none

## Contract

`tests/e2e/accessibility-core.spec.ts` keeps the static route/state contract and
adds two fail-closed browser claims:

1. Nine authenticated or public core routes run axe with no incomplete result
   or violation, reflow at a 640 CSS-pixel viewport (the 1280-pixel/200% zoom
   equivalent), and move keyboard focus away from `BODY`.
2. Login switches to Arabic in the rendered app, preserves trigger focus,
   exposes `lang=ar`/`dir=rtl`, has no document-level horizontal overflow and
   returns no axe violation.

The real browser branches still refuse non-loopback hosts. Authenticated routes
also require explicit disposable credentials. The guarded release runner now
sets `E2E_ENABLE_ACCESSIBILITY_CORE=1`, and the release manifest requires all
three test titles to pass with `a11y` and `rtl` critical tags. A skip therefore
cannot be promoted as a full release result.

## Evidence before exact-SHA rehearsal

| Gate | Result |
|---|---|
| Release manifest/runner TDD contract | RED: 2/2 failed; GREEN: 2/2 passed |
| Unguarded local Playwright invocation | 1 static pass, 2 expected guarded skips |
| Modal focus-trap regression | passed in focused matrix |
| Language picker keyboard/focus regression | 3/3 passed |
| Full frontend suite | 2,617/2,617 passed |
| Production build and lint | passed |
| Bash syntax and diff check | passed |

## Remaining evidence

Run the committed exact SHA through the disposable guarded `full` rehearsal.
Only a manifest-verified result with all three accessibility titles passed and
zero cleanup residue may change this status to `PROVEN_LOCAL_BROWSER`. Physical
screen-reader, native mobile and signed store evidence remain separate human or
device gates.
