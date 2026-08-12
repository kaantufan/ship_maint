# Task 27 — Arabic RTL core workflows

- Implementation parent: `e40f13737af22380571b7d88a69431b8f5d156b9`
- Status: `IMPLEMENTED_BROWSER_ACCEPTANCE_PENDING`
- Product/provider/store mutation: none

## Implemented boundary

Arabic remains one of the eleven parity-checked web locales and controls the
document `lang` and `dir` attributes centrally. Core web flows now use logical
direction classes for borders, inset positions, spacing and text alignment:
login, workspace selection, registration, verification/reset, work orders,
checklists, personnel/access management, settings, offline status and AI chat.
Directional table pagination icons mirror in RTL without reversing DOM focus
order. The language menu exposes `menuitemradio` state, closes with Escape and
restores focus after selection.

Native/mobile RTL is not claimed by this web commit. It remains part of the
separate Task 22 mobile integration gate.

## RED → GREEN evidence

| Gate | Result |
|---|---|
| New logical-direction source contract | RED: 16/18 failed; GREEN: 18/18 passed |
| Language picker behavior | RED: 3/3 failed; GREEN: 3/3 passed |
| Focused affected frontend matrix | 169/169 passed |
| Full frontend suite | 136 files, 2,617/2,617 passed |
| Frontend production build and lint | passed |
| Strict i18n parity | 11 locales, 2,851 keys, zero delta |
| i18n sector leak gate | passed |
| Product scope gate | passed against `a6e9ad24cc10c7eddc79c5607b00a7fc3ddd5054` |

One full-suite run exposed the pre-existing Login test timing gap after the API
assertion. The test now waits atomically for workspace state and navigation; ten
isolated repeats and the subsequent full suite passed.

## Remaining evidence

The guarded exact-SHA loopback rehearsal must render the Arabic login, assert
`lang=ar`, `dir=rtl`, focus restoration, 200% reflow and zero axe violations.
This report does not claim native device RTL, screen-reader output or store
readiness.
