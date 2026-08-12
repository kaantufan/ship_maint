# Task 27 — Arabic RTL core locale

- Status: `PARTIAL_STATIC_ONLY`
- Implementation source SHA: `28bbf95d01c5d521658721af53b856bdd930f2ba`
- Scope: frontend locale registration, selector exposure, document direction metadata

## Contract

Arabic (`ar`) is now an active locale with the same 2,833-key bundle parity as the
other ten locales. Selecting Arabic sets `document.documentElement.lang=ar` and
`dir=rtl`; selecting another locale restores `dir=ltr`. No server, mobile bundle,
store, provider, or production configuration was changed.

## Evidence

| Check | Result |
|---|---|
| `npx vitest run src/i18n/index.test.ts` | 23/23 passed |
| `npx tsc --noEmit` (frontend) | passed |
| targeted ESLint (`index.ts`, `LanguageSelector.tsx`) | passed; existing ignored-test warning only |
| `node scripts/check-i18n-parity.js --strict` | 11 locales, 2,833 keys, 0 missing/extra/empty |

## Limits and risks

The test proves locale loading and direction metadata, not a real browser screenshot,
keyboard traversal, screen-reader output, or every core route's physical CSS mirroring.
Those remain Task 28/browser evidence gates. Arabic remains unclaimed as release-ready
until the accessibility journey and real browser checks pass.
