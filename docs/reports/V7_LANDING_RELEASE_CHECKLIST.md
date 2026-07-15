# Neryth Landing V7 — Release checklist

Date: 2026-07-14
Branch: `codex/landing-page`
Decision: **HOLD — local preview only; no production deployment performed.**

This is the measured handoff record for the generated landing artifact. A green
technical check does not override an unresolved media, legal, or manual-review
hold.

## Hard-gate evidence

| Gate | Evidence | Result |
| --- | --- | --- |
| Public routes | 14 generated pages: 7 Turkish + 7 English | PASS |
| Public manifest | Generated allowlist, hashed assets, no archives/source maps/editor files | PASS |
| Leak/CSP scan | `npm run check:landing-release` and release scanner | PASS |
| SEO | `node scripts/landing/seo-check.mjs landing_page`: 14/14 pages, 14/14 sitemap URLs | PASS |
| Unit/contract tests | `npm run test:landing:unit`: 49 passed, 0 failed | PASS |
| Responsive browser matrix | Chromium: 6 projects (360, 390, 430, 768, 1440, 1920 px); 146 passed, 10 conditional skips | PASS* |
| Accessibility semantics | Names, relationships, heading order, no-form contract, hidden-panel focus, 44 px controls, recorded token contrast | PASS* |
| HTML Brotli | Maximum per-page: 3,548 B (budget 30,000 B) | PASS |
| CSS Brotli | Total: 8,053 B (budget 35,000 B) | PASS |
| JavaScript Brotli | Total: 6,657 B (budget 50,000 B) | PASS |
| Fonts | 0 B raw (budget 120,000 B) | PASS |
| Hero media | Maximum encoded variant: 60,777 B (budget 120,000 B) | PASS |
| First viewport | 124,621 B raw at the 390 px mobile selection (budget 750,000 B) | PASS |
| LCP / INP / CLS | Real Lighthouse/field measurements not captured in this local run | HOLD |

`PASS*` means the isolated Chromium contract passed; it is not a substitute
for the manual browser and assistive-technology review listed below.

## Explicit release holds

1. **Media approval is still pending.** `scripts/landing/public-src/img/media-provenance.json`
   records `review.status: "hold"`; Codex visual QA confirmed the local hero
   crop, dimensions, fallback, and metadata, but a human production owner must
   accept the AI-atmospheric hero before it can be shipped as final brand media.
2. **Legal/security evidence is empty by design.** `PUBLIC_CLAIMS` and
   `LEGAL_DOCUMENTS` are empty. The fail-closed gate therefore keeps security,
   privacy, terms, and cookie/storage routes out of both locales and reports
   `HOLD` for each required translation. No unverified certification or
   security promise was added to the public HTML.
3. **Sector imagery is deliberately text-first.** The atlas uses verified
   product behavior and sector vocabulary only; no fabricated customer or
   sector photography is implied. A future media pass needs approved sources,
   alt text, crops, and provenance for each sector before adding imagery.

## Final self-review — 2026-07-14

- Public output is now 37 files (16 hashed assets + 14 HTML routes + generated
  metadata). The internal `media-provenance.json` governance file remains
  source-only and is absent from `landing_page/`.
- No-JavaScript featured-sector links now target the actual `sector-panel-*`
  anchors; the browser matrix covers all five compact cards.
- Desktop navigation exposes one visible language switch. The receipt citation
  is explicitly labeled `Synthetic reference` / `Sentetik kaynak` beside the
  `MAN-DEMO-001` identifier.
- Save-Data now uses the reduced-motion path: decorative scenes are not
  initialized and desktop pinning is disabled. The high-resolution hero still
  needs a field check for bandwidth-aware source selection.
- Local visual review was captured at 1440 px, 390 px, and the sectors/resources
  routes; no horizontal overflow, control collision, or console/page error was
  observed in the automated six-viewport run.

## Manual production-like review still required

- Chrome, Firefox, Safari desktop, iOS Safari, and Chrome Android smoke checks.
- Keyboard-only and VoiceOver checks on home, mobile drawer, sector atlas, and
  contact; confirm focus return and deep-link scroll position.
- Reduced-motion toggle while the page is already open, Save-Data/static-poster
  behavior, slow 4G, image error fallback (including JS-off broken-image UI),
  and no-JavaScript navigation.
- Verify that the production Caddy static matcher gives hashed `/assets/*`
  files long-lived cache headers; this is an infrastructure follow-up outside
  the landing source tree.
- Add a PNG/JPEG social-card fallback if crawler coverage shows weak SVG OG
  rendering.
- CSP console/source-tab/public-asset crawl and final Lighthouse recording for
  LCP, INP lab proxy, CLS, accessibility, and transfer size.
- Human acceptance of the hero media and written legal/security evidence. Only
  after those approvals may this checklist move from HOLD to GO.

## Commands captured

```text
npm run test:landing:unit                 # 49 passed
npm run build:landing                     # preview build; legal HOLD reported
npm run check:landing-release             # manifest/leak scan PASS; legal HOLD reported
node scripts/landing/seo-check.mjs landing_page
                                           # PASS: 14 pages, 14 sitemap URLs
node scripts/landing/performance-budget.mjs landing_page
                                           # PASS budgets; QUALITY HOLD (media/legal)
npm run test:landing                      # 146 passed, 10 conditional skips
```

No backend, frontend, Docker, tenant-isolation, or production deployment files
were changed by this landing quality gate.
