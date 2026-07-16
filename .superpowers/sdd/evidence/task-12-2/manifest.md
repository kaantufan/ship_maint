# Task 12.2 final evidence manifest

- Evidence date: 2026-07-14 (Europe/Istanbul)
- Source base commit: `dfe2444d767a94beab1856ae5e4cd215af4fcc66`
- Branch: `codex/maintenance-inventory-procurement-audit-plan`
- Production build completed: `2026-07-14T19:18:52+0300`
- Product-source digest: SHA-256 `0f8f64b4862af6dcfc701699eb007bf67a04b0c49cec728fec2c806e621cf63e` (SHA-256 over the sorted `shasum -a 256` lines for every changed file under `frontend/src`)

## Final production assets

- `frontend/dist/assets/index-DRDVRfMJ.js` — 570,439 bytes; SHA-256 `c097fcb725463bc0621300edd7febb49c64ecbd27e9c54460fb2bd68145a9054`
- `frontend/dist/assets/Inventory-BynCfdhw.js` — 30,037 bytes; SHA-256 `cc1c36daf449b9361e844429d9997e62e858aa2352dd0e738ef7bc55ab0655a6`
- `frontend/dist/assets/index-CBLN2Apy.css` — 115,577 bytes; SHA-256 `81cbc2a2775f19fcfd10aca8c65cefb71571fbde8af640c7dd1f3594c222bf4e`

## Tracked semantic captures

- `offline-ready-360.yml` — `24690afb55e4c648fe6507989b981ca59289de50a3bc172a9460f39043fcfe7f`
- `normal-360.yml` — `883ce585071557a55e69a4b286c6cd74bb56dfe354088c7dd9d378d1305a4e0d`
- `adjustment-360.yml` — `8a4cfe3a341c6c1081f716ce53b1321513ac24f4c1b14b114cdc27a725319903`
- `normal-390.yml` — `3ce619ff221cf6b02eebd67842450d9aa1929cf3643179daddb63cb385842177`
- `normal-1440.yml` — `c687d30517b3ff2a020c6323fedb70d1358c0006367bd55a70bfbd38df13cd60`
- `legacy-1440.yml` — `a189ff690f1e609360dc9e08868e2825373ba5dd0d22092bc752dfb34b22efd4`
- `capability-error-1440.yml` — `0876e13ca3ef1a9a18566e3157dff2ba37b955cfacf7f8202bec21003e0767bd`
- `facility-error-1440.yml` — `e18cff949db983ec379d62289f328a3be586839ac27b0b220d9f108ad659cb9d`
- `console-transcript.json` — `fd834742db03ae2c05281aee10f50f7260b7d1ec0bf165aeaa7064eb0f45e9ce`
- `image-integrity.json` — `2c85197984a577b89ba24f92163e7b683a3b5bd8ca8cf0c9f4f59444f46a04c7`

## Visually inspected screenshots

The gitignored final screenshots are under `output/playwright/task-12-2-r3/`. Eight screenshots were inspected. `image-integrity.json` binds each filename to dimensions, opacity, exact/near-black pixel counts, mean RGB, and SHA-256. Every image is fully opaque and has zero exact-black and zero near-black pixels.

`console-transcript.json` preserves the exact expected HTTP 503 browser messages and proves the restored phase ended at 0 errors and 0 warnings.
