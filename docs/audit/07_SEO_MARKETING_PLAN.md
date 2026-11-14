# 07 SEO, positioning and marketing plan

- Date: 2026-11-14
- Branch: `audit/full-system-audit-20261114`, cut from `53d6ee9f`
- Landing fix commit referenced here: `8bd9ec41`
- Sources consolidated: `_raw/seo-marketing.md` (technical SEO, content, keywords, CRO, go-to-market, measurement, sources), `_raw/fix-landing-seo.md` (what changed on the landing site), `_raw/lead-decisions.md` (tie-breaker), and, for claims discipline, the functional and security backlog items named in `lead-decisions.md`
- Companion document: `06_UI_UX_AUDIT.md` (landing accessibility items A11Y-13, A11Y-14, A11Y-15, A11Y-18 and landing UX items UX-21 to UX-24 are registered there)

**Status vocabulary** (exactly these six): `FIXED & VERIFIED`, `IMPLEMENTED — AWAITING VERIFICATION`, `IDENTIFIED — NOT FIXED`, `BLOCKED — ACCESS REQUIRED`, `REQUIRES APPROVAL`, `RECOMMENDATION ONLY`.

**Convention for partly fixed findings.** One row per finding. The status of the delivered work comes first, the open remainder follows a `+`, each in the vocabulary above. Counts use the first status.

**Nothing was deployed.** All landing changes are in the audit branch. The public `neryth.com` still carries the old copy until a landing release is made. "Live" statements about the old site describe what was observed on 2026-11-14.

---

## 1. Scope, method, limits

What was done:
- Repo evidence: `landing_page/`, `scripts/landing/`, the `Caddyfile`, and product truth from `backend/prisma/schema.prisma`, `backend/src/config/sectorPresets.ts`, `backend/src/routes/`, `frontend/src/pages/`, `mobile/README.md`, `shared/commercial/catalog.mjs`, `V7.5_FEATURE_AUDIT.md`, `docs/business/`, `docs/marketing/`, `docs/reports/V76_*`.
- Live evidence: about 34 polite requests to `neryth.com` (5 pages, header probes, asset and meta probes, 4 private-surface probes, compression probes). No form was submitted. The app and admin hosts got one `GET /` (HEAD) and one `GET /robots.txt` each. Five sampled files were byte-identical to `landing_page/`; no repo-to-live drift was found in the sampled set.
- The repo's own gates were run read-only (`seo-check.mjs`: PASS, 26 pages and 26 sitemap URLs; `performance-budget.mjs`: PASS). They pass, but they did not measure what matters for search (keywords, compression on the wire, real hero images), which is why several findings exist.

Limits, stated plainly:
- **No Google Search Console, Ahrefs, Semrush or Google Keyword Planner access.** Demand and difficulty in section 6 are qualitative judgments from SERP composition (who ranks, what content type). **No search volumes or difficulty scores are given.** Every volume must be validated in Keyword Planner (English and Turkish; Türkiye, Greece, Cyprus and UK locations) and, once the site is verified, in Search Console.
- **Turkish SERPs were observed through a non-Turkish locale.** WebSearch returned US-locale results, so Turkish results are an indicative proxy. A real `google.com.tr` check is still needed (in particular for a Türkiye-based PMS vendor that appeared in research).
- **No ranking guarantees** are made anywhere in this document. Nothing here predicts rankings.
- Ads presence and ad costs were not observable. No budgets or CPCs are guessed.
- **Nothing was purchased or published.** No account was created, no tag was installed, no DNS or Cloudflare setting was changed, no Caddy change was made.
- Competitor feature, approval and price claims are vendor-reported. The internal competitor documents in `docs/marketing/` are stale (dated April 2026; they list purchase orders and the assistant as missing, and both now exist).
- Not measured: Core Web Vitals and Lighthouse (SEO-17); Google Rich Results Test and Schema Validator (SEO-02); field data of any kind.
- Not verified and marked **[verify]** where used: whether ISM/SOLAS/MARPOL/MLC framework content is pre-seeded in production; PDF report export; mobile-app release status and the exact offline scope; evaluation approval turnaround; import capability; support languages.
- Landing test counts below come from the fixer report; `09_TEST_RESULTS.md` lists the same results (unit 205 of 205; e2e 146 passed, 4 skipped, 0 failed). The baseline unit run had one environmental failure (`listen EPERM` in the sandbox), so "195 existing plus 10 new" is not a like-for-like pass count.

---

## 2. Technical SEO

### 2.1 What was verified good (before the fixes)

26 canonical URLs (13 TR + 13 EN) all returning 200 and all in the sitemap; self-referencing absolute canonicals; reciprocal hreflang on every page; correct `<html lang>`; one H1 per page; http to https 301; `www` to apex 301 preserving the path; no-slash to slash 308; unknown paths 404 (no SPA fallback), `/EN/` 404; every internal link resolves and no page is an orphan; HSTS preload, nosniff, X-Frame-Options, strict CSP and referrer policy; hashed assets cached `public, max-age=31536000, immutable`; three self-hosted WOFF2 fonts (91 KB) with `font-display: swap`; mobile viewport, skip link, no-JS nav fallback; app and admin hosts send `X-Robots-Tag` noindex and `robots.txt` `Disallow: /` (admin is not linked from any public page); legal pages (Privacy, Terms, Cookies, Refunds, Security, DPA) in both languages, indexable; `robots.txt` allows everything and names the sitemap.

### 2.2 Findings register

Severity: **High** materially limits organic acquisition or measurement; **Medium** is real but bounded; **Low** is hygiene. "Low-Med" is kept as the audit wrote it.

| ID | Severity | Description | Status |
|---|---|---|---|
| SEO-01 | High | No keyword fit: no title, H1, description or body copy mentioned ship, vessel, PMS, ISM, class, survey or certificate | FIXED & VERIFIED (`8bd9ec41`) |
| SEO-02 | High | No structured data on any of 26 pages | FIXED & VERIFIED (`8bd9ec41`; Rich Results Test not run) |
| SEO-03 | High | HTML served uncompressed: 53,900 B on the wire for `/en/` against about 9,900 B gzip | REQUIRES APPROVAL |
| SEO-04 | Medium | Every HTML response `no-store` at browser and CDN | REQUIRES APPROVAL |
| SEO-05 | Medium | Both languages in every page's DOM, one hidden by CSS | FIXED & VERIFIED (`8bd9ec41`) |
| SEO-06 | Medium | Turkish `alt` and `aria-label` on English pages; 12 images without `width` and `height` | FIXED & VERIFIED (`8bd9ec41`) |
| SEO-07 | Medium | Root `/` and `/landing.html`: `noindex`, canonical to `/tr/`, yet the `x-default` target | FIXED & VERIFIED (`8bd9ec41`: `x-default`, canonical) + REQUIRES APPROVAL (server-side language redirect) |
| SEO-08 | Medium | Sitemap lacked `lastmod` and hreflang alternates | FIXED & VERIFIED (`8bd9ec41`) |
| SEO-09 | Medium | No Search Console, Bing Webmaster or analytics | BLOCKED — ACCESS REQUIRED |
| SEO-10 | Low | 404 has an empty body; `/favicon.ico` returned 404 | FIXED & VERIFIED (`8bd9ec41`: favicon) + REQUIRES APPROVAL (404 page) |
| SEO-11 | Low | 12 legacy `.html` URLs are 200 meta-refresh stubs, not 301s | REQUIRES APPROVAL |
| SEO-12 | Low-Med | Weak social cards: one unbranded AI-atmospheric image, missing OG tags | FIXED & VERIFIED (`8bd9ec41`: tags) + REQUIRES APPROVAL (branded image) |
| SEO-13 | Low | Thin favicon coverage (one 32 px ICO, no `apple-touch-icon`) | FIXED & VERIFIED (`8bd9ec41`) |
| SEO-14 | Low | Manifest mismatches (Turkish-only description, `/tr/` start, standalone display) | FIXED & VERIFIED (`8bd9ec41`) |
| SEO-15 | Medium | Image weight and formats; `fetchpriority` on the wrong element; performance gate measured nothing | FIXED & VERIFIED (`8bd9ec41`: markup and gate) + REQUIRES APPROVAL (AVIF/WebP and `srcset`) |
| SEO-16 | Low | Render-blocking chain: three stylesheets, sync bootstrap script, mono font preload | IDENTIFIED — NOT FIXED |
| SEO-17 | Low | Core Web Vitals unmeasured | IDENTIFIED — NOT FIXED |
| SEO-18 | Low | App and admin hosts are noindexed but also robots-blocked, so the noindex header cannot be read | REQUIRES APPROVAL |
| SEO-19 | Low | Thin trust identity for B2B (individual operator, webmail contact, no KVKK information notice found) | REQUIRES APPROVAL |
| SEO-20 | Low | Thin content architecture: 7 core pages, no guides, glossary or articles | IDENTIFIED — NOT FIXED |
| SEO-21 | Low | Turkish anchor slugs (`#denizcilik`) on English pages | FIXED & VERIFIED (`8bd9ec41`) |
| SEO-22 | Low | Source and pipeline drift: two media pipelines, stale content modules, an older full copy of the landing | IDENTIFIED — NOT FIXED |

| Severity | FIXED & VERIFIED | IMPLEMENTED — AWAITING VERIFICATION | IDENTIFIED — NOT FIXED | BLOCKED — ACCESS REQUIRED | REQUIRES APPROVAL | RECOMMENDATION ONLY | Total |
|---|---|---|---|---|---|---|---|
| High | 2 | 0 | 0 | 0 | 1 | 0 | 3 |
| Medium | 5 | 0 | 0 | 1 | 1 | 0 | 7 |
| Low-Med | 1 | 0 | 0 | 0 | 0 | 0 | 1 |
| Low | 4 | 0 | 4 | 0 | 3 | 0 | 11 |
| **SEO total** | **12** | **0** | **4** | **1** | **5** | **0** | **22** |

Of the 12 first-status `FIXED & VERIFIED`, four keep an open remainder (SEO-07, SEO-10, SEO-12, SEO-15).

Commit-scope note: `lead-decisions.md` lists the landing commit `8bd9ec41` as "SEO-01, 02, 05, 06, 07, 08, 13, 14, 21, A11Y-14". The landing fix report also records SEO-10 (favicon), SEO-12 (tags), SEO-15 (markup and gate), SEO-22 (comment) and A11Y-13 (same change as SEO-06) as done in the same landing tree. This document attributes those to `8bd9ec41` on that basis; the commit message does not name them.

### 2.3 Detail blocks, High and Medium findings and everything fixed

Format: Problem, Visitor and search impact, Root cause, Change made or proposed, Verification, Status.

#### SEO-01 · High · FIXED & VERIFIED
- **Problem:** titles, H1, descriptions and body used generic wording ("A shared workspace for maintenance work."). None named ship, vessel, maritime, PMS, ISM, class survey, certificate or spare parts. The evidence is in `scripts/landing/config.mjs:71-110` (all 14 title and description pairs) and `landing_page/en/index.html:7-8`.
- **Impact:** a ship manager searching for planned-maintenance software for ships had no reason to land here, and search engines had no signal to send them. The business goal is maritime, the product has a maritime-specific core, and the site presented ten equal sector tiles.
- **Root cause:** public copy had been cut sharply (by 64 %) in an earlier security review for confidentiality; the result was generic.
- **Change made:** new titles and descriptions for all 7 pages in both languages (`config.mjs` `V61_PAGES`); the home hero, value cards, product areas and closing CTA, and the product, solutions, resources, about, contact and pricing headings rewritten (`v61-source/pages/*.html`); nav tag, footer pitch and nav CTA rewritten (`templates/v61-layout.mjs`). Before and after are in section 2.5; the home copy is in section 4.
- **Verification:** `seo-check` asserts every page title and description equals `config.mjs`; `seo-structure.test.mjs` asserts ship, vessel or gemi in the home title and H1; the landing release gate is green (fixer-reported). The effect on rankings is not measured and no ranking is implied.
- **Open:** dedicated maritime and PMS pages (section 6; SEO-20).
- **Commit:** `8bd9ec41`.

#### SEO-02 · High · FIXED & VERIFIED
- **Problem:** 0 `ld+json` blocks in 26 pages.
- **Impact:** no machine-readable statement of what the organisation and product are.
- **Root cause:** the layout had no JSON-LD emitter. Inline JSON-LD is a data block, so `script-src 'self'` does not block it, and `release-check.mjs:361` already allowed exactly one block.
- **Change made:** one `application/ld+json` block per page from `templates/v61-layout.mjs`. Home: `Organization` + `WebSite`. Product: `BreadcrumbList` + `SoftwareApplication` with 8 true features (the built block lists: work orders with checklists, photos and sign-off; planned maintenance by calendar interval and running hours; equipment and system registers per vessel; spare parts inventory, material requests and purchasing; certificate and class survey records with expiry and survey dates; document and manual storage; roles and per-vessel access; English and Turkish interface), with no `offers`, no `aggregateRating`, no `sameAs`. Other inner and legal pages: `BreadcrumbList`. Resources and contact: `FAQPage`, built by reading back the rendered questions and answers.
- **Verification:** `seo-check` parses every block and asserts the type list per page, breadcrumb URLs, absence of `offers`, `aggregateRating`, `review` and `sameAs`, and that FAQ text equals the visible text; `release-check` validates each block as JSON; 26 of 26 pages parse. **Google's Rich Results Test and Schema Validator were not run.** Google shows FAQ rich results rarely now; the value of the FAQ block is machine readability.
- **Claims note:** the `featureList` entry "Planned maintenance by calendar interval and running hours" is subject to the running-hours caveat in section 5.
- **Commit:** `8bd9ec41`.

#### SEO-03 · High · REQUIRES APPROVAL
- **Problem:** `/en/` is 53,900 B on the wire with `Accept-Encoding: br, gzip` (no `content-encoding`); `/en/solutions/` is 67,563 B; `gzip -9` of the live `/en/` bytes is 9,893 B. CSS, ICO, sitemap and manifest are compressed.
- **Impact:** about 44 KB more HTML per first view; the largest effect is on mobile.
- **Root cause:** `no-transform` in the HTML `Cache-Control` (`Caddyfile:241`) makes Caddy's `encode gzip zstd` skip compression. The comment at `Caddyfile:238-240` says it is there to stop Cloudflare rewriting HTML (email decoder, script injection).
- **Proposed change:** see section 2.6, item A.
- **Verification:** none yet. After the change, run the same `curl` with `Accept-Encoding: br, gzip` and compare `content-length`.
- **Status:** REQUIRES APPROVAL. The `Caddyfile` is on the project's "do not touch" list and needs owner approval; the Cloudflare change needs dashboard access.

#### SEO-04 · Medium · REQUIRES APPROVAL
- **Problem:** every HTML response is `cache-control: no-store, no-cache, must-revalidate, no-transform, max-age=0` with `cdn-cache-control: no-store` and `cf-cache-status: DYNAMIC`. An ETag is emitted but no conditional revalidation is possible.
- **Impact:** every visitor and every Googlebot fetch pays the full origin round trip to a single rented server. The probe's edge was AMS; Turkish users sit further away.
- **Root cause:** a freshness-after-release rationale. Only the performance and SEO implication is judged here, not the security trade-off.
- **Proposed change:** section 2.6, item B, after SEO-03.
- **Status:** REQUIRES APPROVAL.

#### SEO-05 · Medium · FIXED & VERIFIED
- **Problem:** 147 `L-tr` and 147 `L-en` nodes on the home page (165 on `/solutions/`, 142 on `/pricing/`); `html[data-lang="tr"] .L-en {display:none !important}` toggled at `site.*.css:116-117`.
- **Impact:** about twice the text weight; mixed-language text in the indexed HTML (Google may discount hidden text, but language detection, Bing and non-JS crawlers still see both).
- **Root cause:** a `bilingual(tr, en)` helper emitted both languages and CSS hid one.
- **Change made:** `keepLocale()` in `templates/v61-layout.mjs` drops the other language's spans (nested spans handled). The language switcher is plain links to the counterpart URL, so it is unaffected. The CSS toggle rules in `v6.css` stay as a harmless fallback.
- **Verification:** `seo-check` fails if any page contains the other language's span class; 26 pages clean. Home HTML 54,003 B to 50,908 B (the rest is shared inline SVG). Layout checked in Chromium: image boxes on solutions, product, pricing and about identical to baseline at 1440 and 390 px; only the closing banner height moved with the new copy.
- **Commit:** `8bd9ec41`.

#### SEO-06 · Medium · FIXED & VERIFIED
- **Problem:** `/en/solutions/` had 11 of 12 images with Turkish alt text; `/en/product/` 5; `en/index.html:175` hero alt Turkish; `aria-label`s on English pages included `Sektörler`, `Ürün turu`. The 12 solution images had no `width` or `height` (layout-shift risk).
- **Impact:** image search, accessibility (English screen-reader users hear Turkish) and language consistency.
- **Change made:** page sources author per-language attribute text as `Türkçe||English`; `build.mjs` `adaptV61Body` resolves it. The 12 solution images plus the closing-banner image on product, about and pricing now carry real pixel `width` and `height` (1500x837 or 1500x844).
- **Verification:** `seo-check`: no Turkish letters in any English `alt` or `aria-label`, no unresolved `||`, every `<img>` has `width`, `height` and `alt`.
- **Commit:** `8bd9ec41`. Same change as A11Y-13 in `06_UI_UX_AUDIT.md`.

#### SEO-07 · Medium · FIXED & VERIFIED + REQUIRES APPROVAL
- **Problem:** the root `/` and `/landing.html` were `noindex,follow` and canonical to `/tr/`, while every page declared `x-default` as `https://neryth.com/`. A `noindex` `x-default` is not a valid cluster member. The locale redirect is client-side JS only (`navigator.language`), so crawlers and bare-domain backlinks reach an empty selector page. `landing.html` duplicates `index.html`.
- **Change made:** `x-default` now points at the English page of each cluster (home: `/en/`). The gateway `/` and `/landing.html` stay `noindex,follow` and canonical to `/en/` (was `/tr/`). URLs and the JS root redirect are unchanged. Files: `templates/v61-layout.mjs`, `templates/gateway.mjs`, `seo-check.mjs`.
- **Decision notes:** `x-default` follows the English page of each cluster, not the English home for every page, because pointing every page at `/en/` would put an unrelated URL in each inner cluster, which hreflang's reciprocity rule ignores. If the owner later makes `/` an indexable selector page, change its canonical to self and `x-default` back to `/`.
- **Verification:** `seo-check` and `seo-structure.test.mjs` on all 26 pages and both gateway files.
- **Open:** a server-side 302 by `Accept-Language` for humans (Googlebot sends no language preference) needs a Caddy change, and removing or 301-ing `/landing.html` (REQUIRES APPROVAL).
- **Commit:** `8bd9ec41`.

#### SEO-08 · Medium · FIXED & VERIFIED
- **Problem:** 26 `<loc>` only, no `lastmod`, no `xhtml:link` alternates.
- **Change made:** `build.mjs` emits `lastmod` plus `xhtml:link` `tr`, `en` and `x-default` per URL. `lastmod` comes from `PAGE_LASTMOD` in `config.mjs` for commercial pages (all seven are 2026-11-14 because this pass rewrote their copy) or the document `effectiveDate` for legal pages (2026-08-24); never the clock. Bump the entry whenever a page's copy changes. `release-check.mjs` now allows the xhtml namespace.
- **Verification:** `seo-check` compares every entry's loc, lastmod and alternates with the route table; a unit test proves the sitemap is byte-identical across builds. The sitemap grew from 1,609 B to 9,958 B.
- **Commit:** `8bd9ec41`.

#### SEO-09 · Medium · BLOCKED — ACCESS REQUIRED
- **Problem:** no verification meta tags, no analytics; search performance cannot be observed and the sitemap cannot be submitted.
- **Proposed change:** verify the domain by a **DNS TXT** record in Cloudflare (no HTML or CSP change) as a Domain property, submit `sitemap.xml`, add Bing through the Search Console import.
- **Blocked on:** the owner's Google and Bing accounts and Cloudflare DNS access. Not done by the auditors.

#### SEO-10 · Low · FIXED & VERIFIED + REQUIRES APPROVAL
- **Problem:** 404 returned an empty body (`handle_errors { respond "" {err.status_code} }`, `Caddyfile:259-262`); `/favicon.ico` returned 404 although `Caddyfile:246` lists it.
- **Change made:** `build.mjs` emits an unhashed `favicon.ico` at the root (the path is already whitelisted); `artifact-policy.mjs` allows exactly `favicon.ico`. A `404.html` was not generated because it would be dead weight without a `handle_errors` change.
- **Verification:** release scan and `seo-structure.test.mjs` (ICO header check).
- **Open:** the 404 page, section 2.6, item C.
- **Commit:** `8bd9ec41`.

#### SEO-12 · Low-Med · FIXED & VERIFIED + REQUIRES APPROVAL
- **Problem:** one image for all pages and both locales, `hero.*.jpg` (1500x837), unbranded and not maritime-specific; per the release checklist it is an AI-atmospheric image whose media review status was `hold`. Missing `og:site_name`, `og:image:width` and `height`, `og:locale:alternate`.
- **Change made:** `og:site_name`, `og:image:width` and `height`, `og:locale:alternate` added. `twitter:site` omitted: no verified handle exists.
- **Verification:** `seo-check`; a unit test proves the declared 1500x837 is the real size of `hero.jpg`.
- **Open:** a branded 1200x630 card (wordmark and one-line value proposition, Turkish and English) is an owner decision, as is whether the AI-atmospheric image may be the share image at all (a buyer could read it as a real customer site).
- **Commit:** `8bd9ec41`.

#### SEO-13 · Low · FIXED & VERIFIED
- **Problem:** the only icon link was a 32 px ICO; no `apple-touch-icon`.
- **Change made:** ICO kept; a 192 px PNG `icon` link and `apple-touch-icon` added using the existing hashed 192 px asset. No new art was added (a 180 or 48 px dedicated file is not included).
- **Verification:** `seo-check` asserts the links on all 26 pages.
- **Commit:** `8bd9ec41`.

#### SEO-14 · Low · FIXED & VERIFIED
- **Problem:** manifest `description` Turkish only, `start_url` `/tr/`, `theme_color #0b3b45` against page `#FBF8F1`, `display: standalone` on a marketing site, one icon with combined `any maskable`.
- **Change made:** no Turkish-only description, `display: browser`, `start_url /en/`, theme and background colours aligned to the page colour, icons `purpose: any` only.
- **Verification:** `seo-structure.test.mjs`.
- **Commit:** `8bd9ec41`.

#### SEO-15 · Medium · FIXED & VERIFIED + REQUIRES APPROVAL
- **Problem:** all 16 hero and sector images are single-size 1500x837 JPEGs (108 to 255 KB), no `srcset`, no AVIF or WebP. `fetchpriority="high"` sat on the `hero.jpg` in the second band, not the first-viewport element. `performance-budget.mjs` looked for `home-hero-*` files that are not shipped, so its hero gate evaluated to 0 and was vacuous.
- **Change made:** the first-viewport LCP image on desktop, measured with a `largest-contentful-paint` observer, is the first depth-card photo (`denizcilik.jpg`) and now has `fetchpriority="high"`. The below-the-fold band photos went from `eager` to `lazy` and lost the priority hint. Exactly one `fetchpriority=high` per page is enforced. `performance-budget.mjs` now measures the eagerly loaded images of both home pages and fails if it finds none.
- **Verification:** numbers in section 2.8. The LCP element was re-checked against a local server; **this is not a field Core Web Vitals measurement** (SEO-17).
- **Open:** AVIF, WebP and `srcset` (which media pipeline is canonical is an owner decision tied to the media-provenance hold). If the lazy band photos pop in visibly on slow connections, change only those two `loading` attributes back.
- **Commit:** `8bd9ec41`.

#### SEO-21 · Low · FIXED & VERIFIED
- **Problem:** nav and atlas links on English pages used `#denizcilik`, `#havacilik`, `#uretim`.
- **Change made:** `SECTOR_ANCHORS_EN` in `config.mjs`; the layout rewrites ids and fragments to `maritime` and so on on English pages only, including the nav dropdown and drawer.
- **Verification:** `seo-check` resolves every `#fragment` on every page.
- **Commit:** `8bd9ec41`.

### 2.4 Open Low findings (no detail block required)

- **SEO-11.** 12 legacy stubs return 200 with `meta refresh`, `noindex,follow` and a canonical to the target: `/urun.html`, `/cozumler.html`, `/fiyatlandirma.html`, `/kaynaklar.html`, `/hakkimizda.html`, `/iletisim.html`, `/en/product.html`, `/en/sectors.html`, `/en/pricing.html`, `/en/resources.html`, `/en/about.html`, `/en/contact.html`. Proposed: 12 Caddy `redir ... 301` lines, then drop the stubs from `LEGACY_REDIRECTS`. Low impact unless old backlinks exist (the stubs were never in the sitemap). REQUIRES APPROVAL.
- **SEO-16.** Per page: `site.css` (33 KB raw), `motion.css` (45 KB), on inner pages `pages.css` (19 KB), a synchronous 225 B `bootstrap.js`, and a mono font preload used only for eyebrows. Optional: drop the mono preload, split `motion.css`. The audit rates it low value; it changes CSS delivery and fonts. IDENTIFIED — NOT FIXED.
- **SEO-17.** The release checklist records LCP, INP and CLS as HOLD. Risk areas seen in code, not measured: scroll-driven motion and parallax, large inline SVG blueprints, an eager high-priority image below the fold (since moved). Proposed: run PageSpeed Insights or Lighthouse mobile on `/en/`, `/tr/`, `/en/solutions/` after SEO-03 and record in the release checklist. IDENTIFIED — NOT FIXED (needs a measurement run; field data needs SEO-09).
- **SEO-18.** App and admin send `X-Robots-Tag` noindex and `Disallow: /`; because crawling is disallowed, Google cannot read the noindex header, and the public pages link `app.neryth.com/login` and `/register` on every page, so a URL-only listing is possible. Options: accept it (cosmetic), or allow crawl of `/login` and `/register` with the existing noindex header, or add `rel="nofollow"` to the two public links. Needs a Caddyfile or app-host change. REQUIRES APPROVAL.
- **SEO-19.** Every legal page shows an individual operator and a webmail contact; no company registration number, address or domain mailbox; `security.txt` uses the same webmail address (valid until 2027-07-01). The Turkish privacy page has no explicit KVKK Art. 10 information-notice heading or VERBİS reference that the audit could find. Proposed: a domain mailbox and counsel's confirmation of the Turkish notice. REQUIRES APPROVAL (owner decision, counsel).
- **SEO-20.** 7 core pages and 6 legal pages per locale; Resources was a link hub. The Resources FAQ was rewritten to 8 real buyer questions in `8bd9ec41` (and now carries `FAQPage` markup); articles, a glossary and guides are backlog by instruction (section 7). IDENTIFIED — NOT FIXED.
- **SEO-22.** (a) Two media pipelines: the deployed output follows `scripts/landing/v61-source/`, while `scripts/landing/public-src/` still assumes `home-hero-*` AVIF and WebP. (b) `scripts/landing/content/{en,tr}.mjs` hold stale titles. (c) A full older landing copy sits in `landing_page_v7_animation_final_30_07/`. The fix added a comment in `config.mjs` stating that `V61_PAGES` plus `v61-source/pages` are the single source of truth; the stale modules and the old tree were not deleted. IDENTIFIED — NOT FIXED (comment only).

### 2.5 Before and after: title, meta description and H1, every page, EN and TR

All titles are at most 60 characters and all descriptions at most 160 (counts in brackets). Uniqueness across all 26 pages is enforced by `seo-check`. Legal-page titles and descriptions are unchanged. Commit `8bd9ec41`. Nothing is deployed.

#### Titles

| Page | Loc | Before | After |
|---|---|---|---|
| home | TR | `Neryth \| Bakım ekipleri için ortak çalışma alanı` | `Neryth \| Gemiler için planlı bakım yazılımı` (43) |
| home | EN | `Neryth \| A shared workspace for maintenance teams` | `Neryth \| Planned maintenance software for ships` (47) |
| product | TR | `Ürün \| Neryth bakım çalışma alanı` | `Gemi bakım yazılımı özellikleri \| Neryth` (40) |
| product | EN | `Product \| Neryth maintenance workspace` | `Ship maintenance software features \| Neryth` (43) |
| solutions | TR | `Çözümler \| Neryth sektörleri` | `Denizcilik ve diğer sektörler \| Neryth` (38) |
| solutions | EN | `Solutions \| Neryth sectors` | `Maritime and other sectors \| Neryth` (35) |
| pricing | TR | `Fiyatlandırma \| Neryth` | `Fiyatlandırma ve 30 günlük değerlendirme \| Neryth` (49) |
| pricing | EN | `Pricing \| Neryth` | `Pricing and 30-day evaluation \| Neryth` (38) |
| resources | TR | `Kaynaklar \| Neryth’i inceleyin` | `Gemi bakım ekipleri için yanıtlar \| Neryth` (42) |
| resources | EN | `Resources \| Explore Neryth` | `Answers for ship maintenance teams \| Neryth` (43) |
| about | TR | `Hakkımızda \| Neryth` | `Hakkımızda \| Neryth bakım yazılımı ekibi` (40) |
| about | EN | `About \| Neryth` | `About Neryth \| Maintenance software team` (40) |
| contact | TR | `İletişim \| Neryth ile görüşün` | `İletişim \| Tanıtım görüşmesi isteyin \| Neryth` (45) |
| contact | EN | `Contact \| Talk with Neryth` | `Contact \| Request a walkthrough \| Neryth` (40) |

#### Meta descriptions

| Page | Loc | Before | After |
|---|---|---|---|
| home | TR | Bakım işlerini planlayın, ilerlemeyi görün ve ekiplerinizi aynı çalışma alanında buluşturun. | Bakımı takvime ve çalışma saatine göre planlayın; klas sörveylerini, sertifikaları ve yedek parçayı gemi bazında yönetin. 30 günlük değerlendirme başlatın. (155) |
| home | EN | Plan maintenance work, see progress, and bring teams together in one workspace. | Plan maintenance by calendar and running hours, track class surveys and certificates, and manage spares per vessel. Start a 30-day evaluation. (142) |
| product | TR | Bakım işlerini planlamak, koordine etmek ve gözden geçirmek için Neryth’i inceleyin. | İş emirleri, planlı bakım, kontrol listeleri, yedek parça, sertifika ve klas sörvey takibi; gemideki ve ofisteki teknik ekip için tek çalışma alanında. (151) |
| product | EN | Explore Neryth for planning, coordinating, and reviewing maintenance work. | Jobs, planned maintenance, checklists, spares, certificates and class surveys in one workspace for technical teams on board and ashore. (135) |
| solutions | TR | Neryth’in desteklediği sektörleri keşfedin ve ekibiniz için uygunluğu konuşun. | Neryth önce denizcilik için geliştirildi. Gemilerin ve diğer endüstriyel tesislerin planlı bakımı tek çalışma alanında. (119) |
| solutions | EN | Discover the sectors Neryth supports and discuss the fit for your team. | Neryth is built maritime first. See how vessels and other industrial sites run planned maintenance in one workspace. (116) |
| pricing | TR | 30 günlük Evaluation ile Starter, Team, Pro ve Enterprise paketlerinin kapsamlarını karşılaştırın; ücretler daha sonra duyurulacaktır. | Gemi veya tesis için kartsız 30 günlük değerlendirme başlatın. Ücretli paketler henüz açık değil; planlanan paketlerin limitlerini karşılaştırın. (145) |
| pricing | EN | Compare the scope of the 30-day Evaluation and the Starter, Team, Pro, and Enterprise plans; pricing will be announced later. | Start a cardless 30-day evaluation for a vessel or site. Paid plans are not open yet; compare the limits of each planned tier. (126) |
| resources | TR | Neryth’i değerlendirmek için ürün, çözümler ve fiyatlandırma sayfalarını inceleyin. | Planlı bakım, klas sörveyi, sertifika, yedek parça ve 30 günlük değerlendirme hakkında gemi işletmecileri ve teknik ekipler için yanıtlar. (138) |
| resources | EN | Review the product, solutions, and pricing pages to evaluate Neryth. | Answers on planned maintenance, class surveys, certificates, spare parts and the 30-day evaluation, for ship managers and technical teams. (138) |
| about | TR | Neryth, bakım ekiplerinin daha net ve bağlantılı çalışmasına yardımcı olmak için geliştiriliyor. | Neryth, Türkiye’de küçük bir ekip tarafından, teknik ekiplere gemide ve karada yapılan bakım işlerinin net bir kaydını sunmak için geliştiriliyor. (146) |
| about | EN | Neryth is being built to help maintenance teams work with greater clarity and continuity. | Neryth is built by a small team in Türkiye to give technical teams a clearer record of maintenance work on vessels and ashore. (126) |
| contact | TR | Neryth’i değerlendirmek için ekibimizle bir görüşme isteyin. | Filonuzu ve mevcut bakım sürecinizi anlatın. Size uygun olana göre bir tanıtım görüşmesi ya da 30 günlük değerlendirme ile dönelim. (131) |
| contact | EN | Request a conversation with our team to evaluate Neryth. | Tell us about your fleet and current maintenance process. We reply with a walkthrough or a 30-day evaluation, whichever fits. (125) |

The "before" meta descriptions had 56 to 134 characters and carried no query terms; six of seven per locale were under 90.

#### H1

The "before" values are the extracted text of the old pages, which carried both languages in the DOM (SEO-05), so each shows the Turkish and English strings run together.

| Page | Loc | Before | After |
|---|---|---|---|
| home | TR | Bakım işleri için ortak bir çalışma alanı. A shared workspace for maintenance work. | Her gemi için planlı bakım, tek çalışma alanında. |
| home | EN | Bakım işleri için ortak bir çalışma alanı. A shared workspace for maintenance work. | Planned maintenance for every vessel, in one workspace. |
| product | TR | Planlama, saha ve görünürlük. Planning, field work and visibility. | Her gemi için planlı bakım, iş emirleri ve yedek parça. |
| product | EN | Planlama, saha ve görünürlük. Planning, field work and visibility. | Planned maintenance, jobs and spares for every vessel. |
| solutions | TR | Bakım çalışmalarını sektörünüzün bağlamında ele alın. Approach maintenance work in the context of your sector. | Önce denizcilik için, endüstriyel tesislerde de kullanılabilir. |
| solutions | EN | Bakım çalışmalarını sektörünüzün bağlamında ele alın. Approach maintenance work in the context of your sector. | Built maritime first, usable across industrial sites. |
| pricing | TR | Bir operasyon alanında başlayın. Değeri kanıtlayın. Start with one operational site. Prove the value. | Gemi veya tesisle başlayın. Değeri kanıtlayın. |
| pricing | EN | Bir operasyon alanında başlayın. Değeri kanıtlayın. Start with one operational site. Prove the value. | Start with a vessel or site. Prove the value. |
| resources | TR | Neryth’i kendi hızınızda inceleyin. Explore Neryth at your own pace. | Gemi işletmecilerinin değerlendirme öncesi sorduğu sorular. |
| resources | EN | Neryth’i kendi hızınızda inceleyin. Explore Neryth at your own pace. | Questions ship managers ask before they evaluate. |
| about | TR | Bakım ekipleri için daha net bir çalışma alanı. A clearer workspace for maintenance teams. | Gemi ve kara ekipleri için daha net bir bakım kaydı. |
| about | EN | Bakım ekipleri için daha net bir çalışma alanı. A clearer workspace for maintenance teams. | A clearer maintenance record for ships and shore teams. |
| contact | TR | Neryth’in ekibinize uygunluğunu birlikte değerlendirelim. Let’s evaluate whether Neryth fits your team. | Bize filonuzdan söz edin. |
| contact | EN | Neryth’in ekibinize uygunluğunu birlikte değerlendirelim. Let’s evaluate whether Neryth fits your team. | Tell us about your fleet. |

The audit's proposed Resources title promised "guides" (`Gemi bakım ekipleri için rehberler` / `Guides for ship maintenance teams`). Guides do not exist, so the shipped title describes the real FAQ ("Answers for ship maintenance teams"); switch to the audit's wording when the first guides publish (section 7).

### 2.6 Items that REQUIRE APPROVAL: the exact proposed changes

None of these was applied. The `Caddyfile` is on the project's "do not touch" list, and the Cloudflare settings need dashboard access.

**A. Compression (SEO-03).**
1. In the Cloudflare zone for `neryth.com`, turn off **Email Address Obfuscation**, **Rocket Loader** and **Auto Minify** (the three features `no-transform` was guarding against).
2. In `Caddyfile` at line 241, remove `no-transform` from the HTML `Cache-Control`, so that `encode gzip zstd` applies.
3. Verify: `curl -H "Accept-Encoding: br, gzip" -I https://neryth.com/en/` should show a `content-encoding`; the audit measured 53,900 B on the wire against about 9,900 B gzip.

**B. HTML caching (SEO-04), after A.**
1. Change HTML from `no-store` to `Cache-Control: public, max-age=0, must-revalidate` for browsers.
2. Add `CDN-Cache-Control: public, max-age=300, stale-while-revalidate=60` for Cloudflare.
3. Add a Cloudflare purge to the release step, so a deploy is visible immediately.
Trade-off for the owner: the current `no-store` was chosen for freshness after a release; the purge step replaces that guarantee.

**C. Custom 404 (SEO-10).** Add a `handle_errors` branch in the `Caddyfile` (currently `handle_errors { respond "" {err.status_code} }`, lines 259-262) that serves a generated `404.html` (`noindex`, with links to `/en/` and `/tr/`) and keeps the 404 status. The landing build can emit `404.html` as soon as this change is approved.

**D. Legacy `.html` redirects (SEO-11).** Add 12 `redir ... 301` lines for the legacy paths listed in section 2.4, then drop the stubs from `LEGACY_REDIRECTS`.

**E. Root language redirect (SEO-07, UX-23).** An optional server-side 302 on `Accept-Language` for humans. Caveats: Googlebot sends no language preference, and the response must not be cached across languages. Keep the chooser page as the fallback.

**F. Cloudflare and robots (SEO-18).** Decide between accepting URL-only listings of `app.neryth.com/login` and `/register`, allowing crawl of those two paths with the existing noindex header, or `rel="nofollow"` on the two public links.

### 2.7 Items that need owner access

| Item | Needs | IDs |
|---|---|---|
| Google Search Console (Domain property) and Bing Webmaster | Owner's Google and Microsoft accounts; Cloudflare DNS to add a TXT record | SEO-09 |
| Analytics (edge analytics first) | Cloudflare dashboard access (section 11) | SEO-09 |
| Core Web Vitals measurement | A Lighthouse run on the production host; field data later from Search Console | SEO-17 |
| Domain mailbox, KVKK information notice review, company details | Owner decision, legal counsel | SEO-19 |
| Branded social image and media approval | Owner decision | SEO-12, SEO-15 |

### 2.8 Verification summary (fixer-reported)

| Command | Result |
|---|---|
| `npm run test:landing:unit` | 205 tests, 205 pass, 0 fail (195 existing plus 10 new in `seo-structure.test.mjs`; 3 existing tests edited to the new truth) |
| `npm run build:landing` | `LANDING BUILD: GO`; built twice, tree hash identical (74 files); `sitemap.xml` asserted byte-identical |
| `npm run check:landing-release` | `LANDING RELEASE: GO` |
| `node scripts/landing/seo-check.mjs landing_page` | PASS (26 pages, 26 sitemap URLs) |
| `node scripts/landing/performance-budget.mjs landing_page` | PASS, `LANDING QUALITY: GO` |
| `node scripts/landing/source-check.mjs` | PASS (37 source files, 18 text artifacts) |
| `npm run test:landing` (Playwright, 6 viewports) | 146 passed, 4 skipped, 0 failed; 138 pre-existing tests still pass; added an axe scan and a CTA contrast test |
| JSON-LD | 26 blocks, each parsed as JSON by `seo-check` and by the release scanner |

Page weight with the corrected `performance-budget.mjs` (the "before" column is the old tree measured by the new script):

| Metric | Before | After | Budget |
|---|---|---|---|
| HTML Brotli, largest page | 8,417 B | 7,847 B | 30,000 |
| CSS Brotli, total | 19,716 B | 19,830 B | 35,000 |
| JS Brotli, total | 3,422 B | 3,422 B | 50,000 |
| Fonts raw | 91,284 B | 91,284 B | 120,000 |
| Eager hero image, largest | 115,932 B (`hero.jpg`) | 108,676 B (`denizcilik.jpg`) | 120,000 |
| First viewport raw (non-lazy files plus HTML) | 461,314 B | 343,576 B | 750,000 |
| Whole home page including lazy images, raw | 576,663 B | 574,857 B | none |
| Home HTML raw | 54,003 B | 50,908 B | none |

The old script reported a hero gate of 0 B and a 576,663 B first viewport because it counted lazy images. Not re-measured: field or lab Core Web Vitals on production, Rich Results Test, Schema Validator, real Search Console behaviour.

---

## 3. Positioning statement and messaging hierarchy

### 3.1 Does the old site answer the six basic questions?

| Question | Old site | Verdict |
|---|---|---|
| What is Neryth? | "Neryth is a workspace where maintenance work is planned, completed in the field and reviewed afterwards." | Category undefined; "workspace" could be a note-taking tool. No mention of CMMS, PMS, vessels or work orders |
| Who is it for? | "For teams that want to manage maintenance work in a shared workspace." | Any team; no role, industry or fleet size |
| What problem? | "Maintenance records stay visible across teams." | No problem named (missed intervals, lapsed certificates, spares not on board, audit scramble) |
| Core capabilities | Generic labels: Planning, Field, Visibility | Real capabilities not named on the home page |
| Why choose it? | "Three differences": built with your sector in mind, connects field and office, reduces unnecessary complexity | Every vendor says this; not provable |
| Next step? | "Request a conversation" on the home page; the evaluation CTA only on Pricing | The strongest path was hidden |

### 3.2 Positioning statement (recommended; the home hero implements its substance)

- **EN:** Neryth is planned-maintenance software for ship managers and owners: one workspace for jobs, calendar and running-hour maintenance, spare parts, certificates and class surveys on every vessel, built maritime first and available in Turkish and English.
- **TR:** Neryth, gemi işletmecileri ve armatörler için planlı bakım yazılımıdır: her gemide işleri, takvim ve çalışma saatine dayalı bakımı, yedek parçayı, sertifikaları ve klas sörveylerini tek çalışma alanında toplar; önce denizcilik için geliştirildi, Türkçe ve İngilizce kullanılabilir.

What it deliberately does not say: class approved, ISM certified, sensor or IoT, predictive failure detection, ERP or accounting, crewing or payroll, customer counts.

Claims caveat: "running-hour maintenance" in this statement is subject to the qualifier in section 5 (running-hour entries produce in-app due notices; they do not create work orders automatically, FUN-09).

### 3.3 Messaging hierarchy

1. **Promise (one line):** Know what is due on every vessel, close the job properly, and keep the record in one place.
2. **Three pillars:**
   - *Know what is due:* planned maintenance by calendar and running hours; certificates with expiry and endorsement; class surveys by society and type. (Records and dates only, see section 5: no reminders.)
   - *Close the job properly:* jobs with checklists, photos and measurements; spares, requests and purchase orders linked to the work; handover between crews.
   - *Be ready when someone asks:* equipment history, compliance requirement and evidence records, reports.
3. **Proof, only what exists:** the features above; Turkish and English interface; the 30-day cardless evaluation; published DPA and security contact; named founders. The audit's proof list also contained "two-factor authentication"; **that item is removed here** (section 5, AUTHN-05).
4. **Risk reducers:** cardless evaluation; a plain statement of scope ("not a class-approved PMS today"); no sensors needed.
5. **Single CTA family:** "Start a 30-day evaluation" (self-serve) with "Request a walkthrough" as secondary.

### 3.4 Maritime first versus diluted

- Make maritime the home page's frame and the first (and only expanded) sector on `/solutions/`. Collapse the other ten sectors into one "Also used at industrial sites" section with plain-text links, not ten equal tiles. Maritime is the only sector with all four vertical modules (fleet, certificates, surveys, compliance); five of ten non-default sectors have only universal modules and terminology (`sectorPresets.ts:136-298`).
- Keep the multi-sector capability as the **second** message ("a yard, workshop or plant can sit in the same company"), because it differentiates against marine-only suites and Turkish factory-only CMMS.
- Do not publish "11 sectors" (gate-blocked, and not helpful) and do not promise sector-specific functionality beyond what the presets contain.
- `8bd9ec41` implemented the maritime-first frame in the titles, home and solutions copy. The home page still carries the sector index; the collapse of the ten tiles is not reported as done.

---

## 4. Homepage messaging

### 4.1 As now implemented (commit `8bd9ec41`, not yet deployed)

| | EN | TR |
|---|---|---|
| Eyebrow | Planned maintenance for ships | Gemiler için planlı bakım |
| H1 | Planned maintenance for every vessel, in one workspace. | Her gemi için planlı bakım, tek çalışma alanında. |
| Subhead | Neryth keeps jobs, calendar and running-hour maintenance, spare parts, certificates and class surveys together for each ship, so the superintendent, the engineers on board and the office work from the same record. | Neryth; işleri, takvime ve çalışma saatine dayalı bakımı, yedek parçayı, sertifikaları ve klas sörveylerini her gemi için bir arada tutar. Teknik müdür, gemideki mühendisler ve ofis aynı kayıt üzerinden çalışır. |
| Primary CTA (to `app.neryth.com/register`) | Start a 30-day evaluation | 30 günlük değerlendirmeyi başlatın |
| Secondary CTA (to the contact page) | Request a walkthrough | Tanıtım görüşmesi isteyin |
| Micro-line | No card. Turkish and English interface. Our team reviews each evaluation request after email verification. | Kart gerekmez. Türkçe ve İngilizce arayüz. Her değerlendirme başvurusu e-posta doğrulamasından sonra ekibimiz tarafından incelenir. |
| Strip labels | Calendar and running hours / Certificates and surveys / Spares and purchasing | Takvim ve çalışma saati / Sertifika ve sörvey / Yedek parça ve satın alma |
| Value heading | What is due, what is done, what is on board. | Neyin zamanı geldi, ne yapıldı, gemide ne var. |
| Value cards | Know what is due. / Close the job properly. / Keep spares in step with the work. | Neyin zamanı geldiğini bilin. / İşi düzgünce kapatın. / Yedek parça işle birlikte ilerler. |
| Product areas (capability blocks) | Maintenance by calendar and running hours / Jobs with checklists and photos / Certificates and class surveys | Takvime ve çalışma saatine göre bakım / Kontrol listeli ve fotoğraflı işler / Sertifikalar ve klas sörveyleri |
| Closing CTA | Test it on your own vessel. | Kendi geminizde deneyin. |
| Nav CTA (all pages) | Request a walkthrough | Tanıtım görüşmesi isteyin |

Other implemented changes: the Resources FAQ was rewritten to 8 real buyer questions and states plainly that Neryth is not class-approved; the pricing hero TR sentence now says "değerlendirme" (the plan name "Evaluation" in the table and the paragraph under it were left); home and product primary CTAs go to the app register page (pricing already did); contact stays mailto-only.

What was deliberately not carried over from the audit's copy, so as to stay inside the truthfulness list: no offline FAQ; no compliance-framework block (ISM, SOLAS, MARPOL, MLC content is not on the verified list); no mobile-app, "predictive" or "AI" wording; certificates and surveys described as records and dates only, with no reminder, alert or "never miss" wording (a test fails the build if "reminder" or "hatırlatma" appears anywhere); no separate who-it-is-for and trust blocks on the home page; no "tell us your fleet size and we share the plan we intend to offer" promise (owner decision on pricing).

Claims removed or rewritten (nothing on the old site named a customer, logo, certification or class approval, so none of those was removed): the home "01 SECTOR / Built with your sector in mind / Sektörünüzü tanır" block; "Three differences", "Connects field and office work", "Reduces unnecessary complexity"; "Find your sector"; the product page "Team" and "Visibility" modules and the slider copy; per-sector bullets on `/solutions/` that read as sector features the product does not have (examples: aviation "pre flight checklists gathered into one flow", manufacturing "line stoppages and planned maintenance followed side by side", telecommunications "visit records kept together with the location", agriculture "equipment maintenance that flexes with the season", water "audit trails opened together with the sector preset"); the solutions headline "Approach maintenance work in the context of your sector"; FAQ answers "Who is Neryth for? Any team" and the multilingual claim; untranslated "Evaluation", "onboarding" and "checkout" in running Turkish; "Let's evaluate whether Neryth fits your team".

**Open conflict with the backlog (flagged for the owner, not changed here).** The implemented copy states "running-hour maintenance" on the home page and the English product page contains "Calendar intervals and running-hour entries build the maintenance calendar". The JSON-LD `featureList` has "Planned maintenance by calendar interval and running hours". Per FUN-09 (backlog), counter-based running-hour maintenance notifies but never creates a work order, and a threshold fires once. See section 5.

### 4.2 Further suggested copy from the audit: NOT implemented

Items marked **[verify]** must be confirmed before publication. Items marked **[adjusted]** were changed by this consolidation because they conflict with a backlog finding; the original audit wording is not reproduced where it makes a claim section 5 forbids.

**Capability blocks (5)**

| # | EN | TR | Condition |
|---|---|---|---|
| 1 | **Planned maintenance by calendar and running hours.** Set intervals by date or by running hours. Hours are entered by the crew, so no sensors or extra hardware are needed. Neryth builds the maintenance calendar and shows what is coming due and what is late. | **Takvime ve çalışma saatine göre planlı bakım.** Aralıkları tarihe veya çalışma saatine göre tanımlayın. Saatleri personel girer; sensör ya da ek donanım gerekmez. Neryth bakım takvimini oluşturur, yaklaşan ve geciken işleri gösterir. | **[adjusted]** Not publishable as is: "running hours ... Neryth builds the maintenance calendar" implies hours-based planning produces scheduled work. Publish only after FUN-09 is fixed, or limit the claim to date-based intervals plus "running hours are entered by the crew and shown against due values". |
| 2 | **Jobs with checklists and photos.** Assign jobs, work through checklists, attach photos and readings, and keep the history with the equipment, including at crew handover. | **Kontrol listeli ve fotoğraflı işler.** İşleri atayın, kontrol listelerini tamamlayın, fotoğraf ve ölçüm ekleyin; geçmiş ekipmanla birlikte durur, vardiya ve personel devrinde de kaybolmaz. | Verified capability (work orders, checklists, photos, measurements, comments, shifts). |
| 3 | **Spare parts, suppliers and purchasing.** Track parts and stock levels, link spares to equipment, raise material requests and purchase orders, and book received goods back into stock. | **Yedek parça, tedarikçi ve satın alma.** Parça ve stok seviyelerini izleyin, yedek parçayı ekipmana bağlayın, malzeme talebi ve satın alma siparişi oluşturun, gelen malzemeyi stoğa işleyin. | Verified capability (inventory, BOM, suppliers, material requests, purchase orders). |
| 4 | **Certificates and class surveys.** Keep statutory, class and flag certificates with expiry and endorsement dates, and schedule class surveys by society and survey type, with findings and documents attached. | **Sertifikalar ve klas sörveyleri.** Yasal, klas ve bayrak sertifikalarını bitiş ve vize tarihleriyle tutun; klas sörveylerini kuruluşa ve sörvey türüne göre planlayın, bulgu ve belgeleri ekleyin. | Verified as records (category, expiry, endorsement, society including Türk Loydu). No reminder, alert or "never miss" wording (FUN-04). |
| 5 | **Compliance records and reports.** Record requirements and evidence against the frameworks your company works to, such as ISM, SOLAS, MARPOL and MLC, and export reports for the office. | **Uyum kayıtları ve raporlar.** Şirketinizin çalıştığı çerçevelere karşı, örneğin ISM, SOLAS, MARPOL ve MLC, gereklilikleri ve kanıtları kaydedin; ofis için raporları dışa aktarın. | **[verify]** that framework content is pre-seeded and not empty; otherwise say "record requirements you define". Report exports currently format dates and currency in Turkish (FUN-I18N-04, partly fixed). |

**How it works (3 steps)**

| EN | TR |
|---|---|
| 1. Add your vessels and equipment. | 1. Gemilerinizi ve ekipmanlarınızı ekleyin. |
| 2. Set maintenance intervals, certificate dates and surveys. | 2. Bakım aralıklarını, sertifika tarihlerini ve sörveyleri tanımlayın. |
| 3. The crew completes jobs on board; the office sees status, delays and history. | 3. Personel işleri gemide tamamlar; ofis durumu, gecikmeleri ve geçmişi görür. |

**Who it is for**
- EN: Technical managers and superintendents running planned maintenance across a small or mid-sized fleet. Chief engineers and engineers who close the jobs. Owners and DPAs who need certificates, surveys and requirements in one place. One company can also manage a shore workshop or yard next to its vessels.
- TR: Küçük ve orta ölçekli bir filoda planlı bakımı yürüten teknik müdürler ve süperintendanlar. İşleri kapatan başmühendisler ve mühendisler. Sertifika, sörvey ve gereklilikleri tek yerde görmek isteyen armatörler ve atanmış kişiler (DPA). Aynı şirket, gemilerinin yanında bir atölye veya tersane sahasını da yönetebilir.
- The "one company, mixed sites" claim is verified (facility-level sector assignment).

**Trust** (truthful; there are no customers or logos to show, and none should be implied)
- EN: Built by a small team in Türkiye; the two founders are named on the About page. You can test with your own vessel in a free 30-day evaluation, with no card. Our data processing addendum and security contact are public. Neryth is a record-keeping tool; it is not a class-approved PMS today, and your safety management system and class rules still decide how you maintain.
- TR: Türkiye'de küçük bir ekip tarafından geliştirilir; iki kurucu Hakkımızda sayfasında adıyla yer alır. Kendi geminizle 30 günlük ücretsiz değerlendirmede, kart olmadan deneyebilirsiniz. Veri işleme eki ve güvenlik iletişim bilgisi herkese açıktır. Neryth bir kayıt tutma aracıdır; bugün klas onaylı bir PMS değildir, bakımın nasıl yürütüleceğini güvenlik yönetim sisteminiz ve klas kuralları belirler.
- **[adjusted]** The audit's version also said "Two-factor authentication is available" / "İki faktörlü doğrulama kullanılabilir." That sentence is removed: AUTHN-05 records that no tenant user has MFA (TOTP exists only for platform admins; the `User.twoFactor*` columns are dead). Add it back only if tenant MFA ships.
- Add logos, quotes or numbers only after a real customer approves in writing. Do not publish placeholders.

**FAQ (7 real buyer questions)**

| # | EN question and answer | TR question and answer | Condition |
|---|---|---|---|
| 1 | *Is Neryth a class-approved planned maintenance system?* No. Neryth does not hold class society type approval today. It records your maintenance, surveys and certificates. If your class or flag expects an approved PMS, agree the acceptance route with your society first; we will tell you plainly where we stand. | *Neryth klas onaylı bir planlı bakım sistemi mi?* Hayır. Neryth bugün klas kuruluşu tip onayına sahip değildir. Bakımınızı, sörveylerinizi ve sertifikalarınızı kaydeder. Klas veya bayrağınız onaylı PMS bekliyorsa, kabul yolunu önce klas kuruluşunuzla netleştirin; durumumuzu size açıkça söyleriz. | Already reflected in the shipped Resources FAQ. |
| 2 | *Does it work without a connection on board?* Offline support is limited today. Tell us how connected your vessels are and we will say exactly what works without a link before you commit. | *Gemide bağlantı olmadan çalışır mı?* Çevrimdışı destek bugün sınırlıdır. Gemilerinizin bağlantı durumunu anlatın; taahhüt vermeden önce bağlantısız neyin çalıştığını net söyleriz. | **[verify]**. The web app is read-only offline (`OfflineBanner.tsx`), the mobile app owns offline and has no evidence of a store release. Not implemented, by instruction. |
| 3 | *Do we need sensors or extra hardware?* No. Running hours and readings are entered by your crew. | *Sensör veya ek donanım gerekir mi?* Hayır. Çalışma saatlerini ve ölçümleri personeliniz girer. | Verified (software only; manual entry). |
| 4 | *Can we manage several vessels and a shore site in one account?* Yes. Each vessel or site is managed on its own, with its own terminology, inside one company. | *Birden fazla gemiyi ve bir kara tesisini tek hesapta yönetebilir miyim?* Evet. Her gemi veya tesis kendi terminolojisiyle, tek şirket altında ayrı yönetilir. | Verified (facility-level sector model). |
| 5 | *How does the evaluation work?* It runs 30 days with no card and no automatic renewal, for one vessel or site and two users. After you verify your email, our team reviews the request before activation. | *Değerlendirme nasıl işliyor?* Kart istenmez, otomatik yenileme yoktur; bir gemi veya tesis ve iki kullanıcıyla 30 gün sürer. E-postanızı doğruladıktan sonra ekibimiz başvuruyu inceler ve etkinleştirir. | Matches `catalog.mjs` (1 site, 2 users). See section 8.3 on the 2-user limit. |
| 6 | *What does it cost?* Paid plans are not open yet and prices are not published. The evaluation is free. Tell us your fleet size and we will share the plan we intend to offer. | *Ne kadar?* Ücretli paketler henüz açık değil ve fiyat yayımlanmadı. Değerlendirme ücretsizdir. Filo büyüklüğünüzü paylaşın, sunmayı planladığımız paketi iletelim. | Owner decision on pricing (CRO-04); the second half is a promise the owner has not made. |
| 7 | *Who is behind Neryth and in which languages is support offered?* Two founders in Türkiye, named on the About page. Support is in Turkish and English. | *Neryth'in arkasında kim var, destek hangi dillerde?* Türkiye'deki iki kurucu, Hakkımızda sayfasında adıyla yer alır. Destek Türkçe ve İngilizcedir. | **[verify support languages]**. |

A "Can we import our Excel or existing PMS data?" question is the first buyers ask; add it only after the owner confirms what import exists.

**Closing CTA, longer form**
- EN: Test it on your own vessel. Start a 30-day evaluation, or ask for a walkthrough and tell us about your fleet.
- TR: Kendi geminizde deneyin. 30 günlük değerlendirmeyi başlatın ya da tanıtım görüşmesi isteyin ve filonuzu anlatın.
- Only the first sentence ("Test it on your own vessel." / "Kendi geminizde deneyin.") is implemented.

**Turkish naturalness issues the audit listed (for the native-speaker pass, CRO-10).** "Evaluation" left in English inside Turkish prose; "checkout", "onboarding", "Starter", "Team" untranslated; "Aktif operasyon alanı" is a calque of "active operational site"; "Saha" (field) is generic where a maritime reader says "gemide". "Görüşme isteyin" is acceptable but cold; "Tanıtım görüşmesi talep edin" or "Geminiz için görüşme ayarlayın" reads more like a vendor Turkish buyers recognise. The copy gate bans the word "demo" (`release-check.mjs:46`); "tanıtım" and "walkthrough" are the compliant alternatives; consider whether banning a standard B2B term is worth the SEO cost.

**Copy gate constraints** (`release-check.mjs`): blocks provider and stack words (`OpenAI`, `GPT`, `LLM`, `RAG`, `pgvector`, `Prisma`, `Redis`, `JWT`, `RBAC`), exact sector counts, prose dashes and "demo", "synthetic" and "sample" disclaimers. All copy in this document respects them.

---

## 5. Claims discipline

Public copy must not run ahead of the product. Each "must not" below is cross-referenced to a backlog finding in `lead-decisions.md`. If a backlog item is fixed later, revisit the corresponding line.

### 5.1 May be stated today

| Statement | Basis |
|---|---|
| Planned maintenance by calendar interval; planned work orders are generated from dates | Date-based generation exists (`generatePlannedWorkOrders`) |
| Crew enter running hours; no sensors or extra hardware needed | Running-hours log is manual entry; software only |
| Work orders with checklists, photos, measurements, comments and sign-off | Verified routes and models |
| Equipment and system registers per vessel; bill of materials; spare parts inventory; suppliers; material requests; purchase orders; received goods booked into stock | Verified routes |
| Certificates (statutory, class, flag and P&I categories) and class surveys (by society including Türk Loydu, and survey type) kept as records with expiry, endorsement and survey dates, findings and documents | Verified models. Records and dates only |
| Compliance requirement and evidence records with review dates | Verified models; framework content seeding is **[verify]** |
| Document and manual storage; reports exported as CSV | Verified; PDF export is **[verify]** |
| Roles and per-vessel access | Verified (RBAC; non-admin users see only assigned facilities) |
| Vessels and shore sites (yard, workshop, plant) in one company, each with its own terminology | Verified (facility-level sector assignment) |
| Turkish and English interface | Verified |
| 30-day evaluation: no card, no automatic renewal, one site, two users, requests reviewed after email verification | `catalog.mjs` and the pricing page |
| Data processing addendum and security contact are public; the founders are named | Published legal pages and About page |
| Neryth is a record-keeping tool and is **not** a class-approved PMS today | True; recommended wording |

### 5.2 May be stated only with the qualifier

| Statement | Qualifier | Reason |
|---|---|---|
| "Running-hour maintenance" / "planned maintenance by running hours" | Say that the crew enters hours and that due state is shown and notified in the app. Do not say that work orders are created automatically from hours | FUN-09: hours-based due state only produces in-app notifications; the threshold trigger runs only from a manual endpoint with no UI caller, and fires once |
| "Maintenance calendar" | Date-based items only; hours-based items appear as notices | Same |

The implemented home copy ("calendar and running-hour maintenance"), the English product page sentence "Calendar intervals and running-hour entries build the maintenance calendar" and the JSON-LD `featureList` entry already use the unqualified wording. The decision for the owner is to change the wording or to fix FUN-09 before deploying `8bd9ec41`.

### 5.3 Must not be stated

| Do not say | Why | Backlog or audit reference |
|---|---|---|
| Class-approved, type-approved or class-recognised PMS; DNV, Lloyd's Register, Bureau Veritas, ClassNK, RINA acceptance or integration | No approval exists. Competitors lead here. An old internal comparison lists "ClassNK, RINA support" as integrations; that is unfounded | `docs/marketing/neryth_vs_maintainx.html` flagged stale; the audit's competitor table |
| Automatic certificate or survey expiry reminders, alerts, "never miss a certificate", "stay ahead of expiries" | Certificate and survey expiry is never evaluated by a background job; no expiring or expired notification is emitted; stored status can go stale | **FUN-04** (backlog) |
| E-mail alerts or notifications of any operational event (work order assigned or overdue, low stock, certificate or survey due, maintenance overdue); notification preferences | The operational e-mail senders have no callers; preferences have no frontend or mobile consumer | **FUN-05** (backlog) |
| Automatic work-order creation from running hours or meter readings | See 5.2 | **FUN-09** (backlog) |
| SLA tracking, SLA breach alerts or SLA reporting | SLA configurations are never attached to work orders | **FUN-01** (backlog) |
| Webhooks, outbound events, "integrates with" or **Zapier** | Outbound webhooks never fire; `V7.5_FEATURE_AUDIT.md` itself flags the Zapier mention as unfounded | **INT-01** (backlog) |
| Offline sync, "works offline at sea", an offline-capable mobile app | The web app is read-only offline; the mobile app is an Expo development build with a scoped offline queue and no evidence of a store release | `OfflineBanner.tsx`; `mobile/README.md` |
| A mobile app on the stores | Not released | as above |
| Sensors, IoT, condition monitoring, "predicts failures", predictive maintenance, "AI" capabilities | Software only; predictive AI v1 is heuristic; AI status unconfirmed | `V7.5_FEATURE_AUDIT.md` |
| Two-factor or multi-factor authentication for customers | No MFA for any tenant user, including administrators; TOTP exists only for platform administrators | **AUTHN-05** (backlog) |
| API keys that expire, or any API-key lifecycle assurance | No expiry by default, no re-auth, keys survive user deactivation | **AUTHN-07** (backlog) |
| Customer logos, testimonials, quotes, usage numbers, "trusted by" | There are no customers: all 56 companies and 74 users in production are test accounts (owner statement, 2026-11-14) | `lead-decisions.md` baseline |
| Certifications: ISO 27001, SOC 2, any class or flag recognition, "ISM certified" | None held | `PUBLIC_CLAIMS` is empty by design |
| "11 sectors", "15 sektör", "25 tam çalışan modül" | Gate-blocked and wrong (stale internal documents) | `release-check.mjs`; `NERYTH_COMPETITIVE_ANALYSIS_REPORT.html` flagged stale |
| Sector-specific functionality beyond the presets (for example pre-flight checklists, line stoppages, visit records) | Only maritime has the four vertical modules; the API does not enforce sector feature gating | `sectorPresets.ts`; `V7.5_FEATURE_AUDIT.md` |
| Reports "in your language and currency" | Report export hard-codes `tr-TR` and `TRY` (exporter takes locale and currency, company has no such fields, `routes/reports.ts:548` still `tr-TR`) | **FUN-I18N-04** (partial) |
| A price, a per-vessel price range, "free forever", "from X" | Paid plans are not open; two conflicting internal pricing models; billing provider not wired | `lead-decisions.md` product-decision list; CRO-04 |
| Imagery that reads as a real customer site | The photographs are AI-atmospheric; media review status is `hold` | SEO-12; the V76 release checklist |

### 5.4 Why this matters for the landing site

The shipped Resources FAQ and the implemented copy avoid reminder, alert and "never miss" wording; a test fails the build if "reminder" or "hatırlatma" appears. Two places in this plan's own source needed correction and were adjusted: the Ads ad-group headline "Never miss a certificate or class survey on any vessel" (section 9) and the "two-factor authentication" trust line (section 4.2).

---

## 6. SEO keyword map

Demand and difficulty are **qualitative and unvalidated**: no volumes, no difficulty scores. "Who ranks" is from US-locale SERP observations on 2026-11-14 (vendor pages are self-reported). "Relevance" is relevance to verified capabilities, after the section 5 caveats.

### 6.1 Clusters and targets

| Cluster | Intent | Who ranks today (observed) | Difficulty (qualitative) | Relevance to verified capability | Priority | Target page | Content type |
|---|---|---|---|---|---|---|---|
| **C1** Ship planned maintenance system: planned maintenance system for ships, ship PMS software, marine PMS software, vessel maintenance software / gemi planlı bakım sistemi, gemi PMS yazılımı | Commercial investigation | EN: DNV ShipManager, MariApps smartPAL, Kongsberg K-Fleet, NOZZLE, Navatom, PRIME Marine, Fleet Rabbit, listicles. TR: thin; vendor pages in English or translated, theses | EN head terms very high; long-tail ("small fleet", "tugboat", "Turkey") medium. TR low to medium (validate) | High (calendar PM, jobs, checklists). Running-hours wording per section 5.2 | **P1** | New: `/en/maritime/` and `/tr/denizcilik/` (also the Ads landing page); new pillar `/en/planned-maintenance-system/` and `/tr/planli-bakim-sistemi/` | Commercial landing page; pillar guide (1,500 to 2,200 words) with CTA |
| **C2** Ship maintenance management software / gemi bakım yönetimi: ship maintenance management software or system, maintenance management system for vessels, gemi bakım yönetim yazılımı, gemi bakım programı | Commercial | Same vendors plus DNV and Lloyd's List articles, Arribatec Infoship | High (EN), low to medium (TR) | High | **P1** | `/en/maritime/`, `/tr/denizcilik/` | Commercial landing page |
| **C3** Marine or maritime CMMS; CMMS vs PMS | Informational to commercial | Navatom blog, marineinspection.app, ranked listicles (mostly generated), horizontal CMMS pages | Medium | High (Neryth is CMMS-origin with maritime modules; an explainer positions it honestly) | **P1** (content) | New: `/en/guides/cmms-vs-pms/`, `/tr/rehber/cmms-pms-farki/` | Explainer with a candid "where Neryth fits and where it does not" |
| **C4** Running-hour based maintenance: running hours maintenance software ship, engine running hours tracking / çalışma saatine göre bakım, gemi makine çalışma saati takibi | Informational, commercial | Fleet Rabbit programmatic pages, Navatom, YMS360 | Low to medium | High as a topic, but **the guide must not promise automatic work orders** (FUN-09) | **P1** (long-tail) | New: `/en/guides/running-hours-maintenance/`, `/tr/rehber/calisma-saati-bakim/` | Practical guide and checklist |
| **C5** Class survey and certificate tracking: ship certificate tracking software, class survey tracking, survey due dates / gemi sertifika takip programı, klas sörvey takibi | Commercial, informational | Fleet Rabbit, marine inspection apps, OneOcean, DNV | Medium | High as records; **no reminder claims** (FUN-04) | **P2** (strong wedge) | New: `/en/guides/class-survey-certificate-tracking/`, `/tr/rehber/klas-sorvey-sertifika-takibi/` | Guide plus feature section |
| **C6** ISM Code maintenance (informational): ISM Code section 10, critical equipment list, IACS Rec 74 / ISM Kodu bakım, kritik ekipman | Informational | AMSA, IIMS, P&I clubs, Safety4Sea, IMO text, training providers | High authority bar; template long-tail medium | Medium (supports records; Neryth does not certify compliance) | **P2** | New: `/en/guides/ism-code-maintenance/`, `/tr/rehber/ism-kodu-bakim/` | Authoritative explainer, reviewed by a marine engineer |
| **C8** Spare parts and procurement for vessels / gemi yedek parça stok takibi, gemi satın alma programı | Commercial | NOZZLE, MariApps, ShipServ, PRIME Marine, CODie | Medium to high | Medium to high (inventory, BOM, suppliers, requests, POs) | **P3** | New: `/en/guides/ship-spare-parts-inventory/`, `/tr/rehber/gemi-yedek-parca-stok/` | Guide |
| **C11** Turkish market modifiers: gemi bakım yazılımı Türkçe, denizcilik yazılımı Türkiye, armatör bakım programı, tersane bakım yazılımı | Commercial | Thin; one Istanbul-based ERP with a PMS module, imported vendors | Low to medium (validate) | High | **P1** (TR) | `/tr/denizcilik/` | Commercial landing page |
| Excel vs PMS (cross C1 and C9) | Commercial, informational | not assessed separately | not assessed | High | P2 | New: `/en/compare/spreadsheet-vs-pms/`, `/tr/rehber/excel-vs-pms/` | Comparison in own category, no competitor claims |
| Glossary: PMS, CMMS, ISM, DPA, TMSA, class survey, critical equipment, dry dock, endorsement | Informational | not assessed | not assessed | Supporting | P3 | New: `/en/glossary/`, `/tr/sozluk/` (15 to 25 terms, each linked to a guide) | Glossary |
| Brand and product | Navigational | | | | Existing | `/en/product/`, `/tr/urun/` | Feature page |
| Multi-sector | Commercial | | | | Existing | `/en/solutions/`, `/tr/cozumler/` | Hub |
| Pricing and evaluation | Commercial | | | | Existing | `/en/pricing/`, `/tr/fiyatlandirma/` | Pricing |
| Alternatives ("AMOS alternative", "NOZZLE alternative") | Commercial | | | | **Defer** | `/en/alternatives/` (later) | Only after real customers and proof; factual, dated, referenced comparisons; competitor trademarks in copy need review |

URL principle: parallel `/en/` and `/tr/` trees with localised slugs; every new page needs its counterpart in `ROUTES` (`config.mjs`), the sitemap and `seo-check`, and strict hreflang pairs.

### 6.2 Clusters to avoid, and why

| Cluster | Terms | Reason |
|---|---|---|
| **C7** Class-approved PMS | class approved PMS, DNV type approved PMS, BV approved PMS | High competition and **not winnable honestly**: Neryth has no approval. Use only as a "what to ask your class" explainer; do not bid on it |
| **C9** Ship management software / technical ship management | ship management software, technical ship management software | Very high competition; Neryth has no crewing, payroll, accounting or HSEQ suite. P4: do not use as a primary target; use in alternative pages later |
| **C10** Fleet maintenance (trucking ambiguity) | fleet maintenance software, fleet maintenance management | Results are 100 % road-vehicle vendors; wrong audience. Always qualify with ship or vessel; add negative keywords in Ads (truck, trucking, vehicle, DOT, car) |
| **C12** Horizontal CMMS in Turkish | bakım yönetim yazılımı, CMMS nedir, üretim bakım yazılımı | Factory CMMS vendors rank; wrong buyer for the maritime goal. P4 |
| Programmatic vessel-type pages | container, bulk, tug and cargo pages on the model of a competitor's SEO approach | Do not mass-produce until a pillar and the guides exist |

---

## 7. 90-day content plan, sized for a very small team

Capacity assumption: two founders, one writer-hat, about one asset per week in English and Turkish, with Turkish written natively and not translated. All content on ISM and class matters needs review by someone with real marine engineering experience: wrong regulatory content costs credibility. Revised from the audit to reflect what `8bd9ec41` already delivered.

| Weeks | Deliverable | Notes |
|---|---|---|
| 1-2 | Foundation. **Done in `8bd9ec41` (not deployed):** SEO-01, 02, 05, 06, 07, 08, 12 (tags), 13, 14, 21. **Remaining:** deploy the landing release; SEO-09 (Search Console and Bing by DNS TXT); edge analytics (section 11); decide the Caddy and Cloudflare items in section 2.6; resolve the running-hours wording (section 5.2) | Nothing to rank without it |
| 3-4 | `/maritime/` landing (EN and TR) with real product screenshots (CRO-02), FAQ and the single CTA | Also the Ads landing page; needs owner-supplied screenshots |
| 5-6 | Pillar: planned maintenance system for ships (EN and TR), plus "Excel vs PMS" | Highest-intent informational query set |
| 7 | "ISM Code maintenance requirements explained" (EN and TR) | Link authoritative sources (IMO ISM Code text, IACS Rec 74); do not claim compliance |
| 8 | "CMMS vs PMS for ships" (EN and TR) | Candid "where Neryth fits and where it does not" |
| 9 | Glossary hub, first 15 terms (EN and TR) | Handwritten, each term with a use example |
| 10 | "Class survey and certificate tracking" guide (EN and TR) | Maps to the Survey and Certificate modules; **no reminder wording** |
| 11 | "Running hours based maintenance" guide (EN and TR) | Maps to a core feature; **no automatic work-order wording** unless FUN-09 is fixed |
| 12 | Review: Search Console queries, impressions, indexed pages, internal-linking pass, refresh the weakest page; plan the next 90 days | Report non-brand impressions and clicks, not rankings |

Rules for all content: a single H1; the first 100 words answer the query; a visible "last reviewed" date; each guide links to the product page and the CTA; no invented statistics; cite IMO, IACS and P&I sources; one human reviewer for regulatory text. Switch the Resources title to the "Guides" wording when the first guides are published.

---

## 8. Conversion optimisation

### 8.1 CRO findings register

| ID | Severity | Description | Status |
|---|---|---|---|
| CRO-01 | High | Contact is `mailto:` only, to a webmail address; no form; completion cannot be measured | REQUIRES APPROVAL |
| CRO-02 | High | No product demonstration: decorative dashboard shapes and atmospheric photos, no real screenshot anywhere | REQUIRES APPROVAL |
| CRO-03 | High | Value proposition and hero were generic; "this is ship maintenance software" could not be understood from the hero | IMPLEMENTED — AWAITING VERIFICATION (`8bd9ec41`) |
| CRO-04 | Medium | Pricing page: clear limits but no price, four "to be announced" cells; non-maritime metric; evaluation allows 2 users | REQUIRES APPROVAL |
| CRO-05 | Medium | CTA placement and wording: the best path (cardless evaluation) appeared only on Pricing; "Request a conversation" sets no expectation | IMPLEMENTED — AWAITING VERIFICATION (`8bd9ec41`: CTA hierarchy) + RECOMMENDATION ONLY (stated duration, demoting "Log in") |
| CRO-06 | Medium | Trust signals absent or weak: no customers, individual operator, webmail address, no security overview page | REQUIRES APPROVAL |
| CRO-07 | Medium | Evaluation friction: email verification plus administrator approval, no stated turnaround | REQUIRES APPROVAL |
| CRO-08 | Low-Med | Mobile experience: heavy scroll-driven motion and parallax may hurt low-end Android; not measured | IDENTIFIED — NOT FIXED |
| CRO-09 | Low | Language switch is in the nav; the gateway picks by `navigator.language` with no memory (by design) | RECOMMENDATION ONLY |
| CRO-10 | Low | Turkish copy quality: mixed English terms, calques | IMPLEMENTED — AWAITING VERIFICATION (`8bd9ec41`) + IDENTIFIED — NOT FIXED (plan name "Evaluation" in the pricing table and its paragraph) |

| Severity | FIXED & VERIFIED | IMPLEMENTED — AWAITING VERIFICATION | IDENTIFIED — NOT FIXED | BLOCKED — ACCESS REQUIRED | REQUIRES APPROVAL | RECOMMENDATION ONLY | Total |
|---|---|---|---|---|---|---|---|
| High | 0 | 1 | 0 | 0 | 2 | 0 | 3 |
| Medium | 0 | 1 | 0 | 0 | 3 | 0 | 4 |
| Low-Med | 0 | 0 | 1 | 0 | 0 | 0 | 1 |
| Low | 0 | 1 | 0 | 0 | 0 | 1 | 2 |
| **CRO total** | **0** | **3** | **1** | **0** | **5** | **1** | **10** |

CRO-03, CRO-05 and CRO-10 are `IMPLEMENTED — AWAITING VERIFICATION` rather than fixed because the copy shipped in the repo and is asserted by tests, but its effect on understanding and conversion cannot be verified: there is no analytics (SEO-09) and the native Turkish review recorded for CRO-10 is missing. The CRO IDs do not appear in the landing fix report; the attribution is from the match between the audit's recommendation and the implemented copy.

Detail:

- **CRO-01.** Home CTA leads to `/en/contact/`, which offers a `mailto` button (subject mixes Turkish and English). Many desktop visitors have no configured mail client; completion cannot be measured; an individual webmail address undermines B2B credibility. Evidence: `en/contact/index.html:168`, `scripts/landing/mailto.mjs`, `release-check.mjs:376`, live CSP. Deliberate: the V76 audit item LS-04 and `release-check.mjs` forbid `<form>`; CSP has `form-action 'none'`. See 8.2.
- **CRO-02.** The brand spec forbids fake Neryth UI, which is right, but real screenshots are not used either. Recommendation: 3 to 5 real screenshots (work order with checklist, maintenance calendar, certificates and surveys list, inventory) with realistic but fictional vessel names and written alt text; later a 60 to 90 second self-hosted screen recording (needs `media-src 'self'`). The copy gate bans "demo", "sample" and "synthetic", so images carry the demonstration and captions must not use those words.
- **CRO-03.** Resolved in copy by the section 4.1 hero.
- **CRO-04.** Evidence: `catalog.mjs` (`operationalUsersPerActiveFacility: 2`), `docs/business/2026-08-23-*.md`. See 8.3.
- **CRO-05.** One primary CTA per section: "Start a 30-day evaluation", secondary "Request a walkthrough (20 minutes)", with the response time stated only if it is true; "Log in" becomes a smaller text link. The implemented copy follows the first half; the "20 minutes" label and the "Log in" demotion are not reported as done.
- **CRO-06.** Add founder photos and professional-profile links (owner supplies), a domain mailbox, Turkish company details once a legal entity exists, a plain "what we are and are not" box (including "not class-approved today"), and one real pilot quote only with written approval.
- **CRO-07.** Promise and meet a response time (for example "within one business day", only if staffed), send an acknowledgement e-mail, offer a calendar link to speed up approval for qualified fleets.
- **CRO-08.** Test on a mid-range Android on 4G; keep the existing reduced-motion path.
- **CRO-09.** Fine as is; mention both languages in the hero micro-line (done: "Turkish and English interface").
- **CRO-10.** The audit's Turkish copy is implemented; a native-speaker edit pass is still needed (section 4.2 lists the specific issues).

### 8.2 The contact flow: a deliberate security choice, with a trade-off

**What exists and why.** Contact is a `mailto:` link only. The V76 security review (LS-04) and the release gate forbid `<form>` on the public site and the CSP sets `form-action 'none'`. This removes a public data-collection endpoint from the marketing host: no spam target, no stored personal data, no endpoint to attack, no KVKK retention duty for contact data on the landing site. It is the cause of the measurement and trust gaps, and it is the owner's call whether to trade some of that away.

**Cost of keeping it:** conversions cannot be counted; visitors without a configured mail client hit a dead end; a webmail address as the only business contact lowers trust; nothing can be pre-qualified (fleet size, current system).

**Options**

| Option | What changes | Security and privacy cost | Conversion and measurement gain | Notes |
|---|---|---|---|---|
| **A. Keep mailto, fix the edges** | Domain mailbox instead of webmail; add a phone or WhatsApp link (a Turkish B2B expectation) and an external scheduling-page link (a link, not an embed, because of the CSP); count outbound clicks | None to the CSP | Medium: calls and calendar bookings; `mailto_click` over-counts intent | Smallest change; needs a domain mailbox and a decision on phone numbers |
| **B. Route interest to the evaluation signup** | The primary CTA is already the app register page; make it the main lead path and treat contact as secondary | The app host already has its own CSP and abuse controls (email verification, approval) | High for self-serve; the lead is a real account | Already implemented as the primary CTA in `8bd9ec41`; depends on the evaluation limits (8.3) and a stated turnaround |
| **C. A minimal first-party form** | Name, work email, company, number of vessels, current system, one free-text field; honeypot; server-side validation and rate limiting; a KVKK notice; a confirmation page; needs `form-action 'self'` and a relaxed form rule in `release-check.mjs` | New public endpoint, stored personal data, retention and deletion duties, spam handling, a changed CSP | High: measurable, pre-qualified leads | Do this only with a named owner for the inbox and the retention policy; reversible |
| **D. A third-party hosted form or scheduling page linked from the site** | A normal outbound link to a hosted page | Personal data processed by a third party (DPA needed); the CSP is unchanged because it is a link | Medium to high; measurement partly outside the site | Cheapest way to get a form without a public endpoint on the landing host; adds a processor to the privacy notice |

**Lean (a recommendation, for the owner to accept or reject):** A and B first, because they need no policy change and the evaluation CTA already exists; D or C when the pilot flow exists and someone owns the inbox. Not "just add a form": the form option is a security-posture change with a data-protection cost, and it only pays off if there is enough traffic and a person to answer within the promised time.

### 8.3 Pricing and evaluation clarity

- **Metric mismatch.** The public catalog (`catalog.mjs`: Starter, Team, Pro, Enterprise, price null, per active facility) uses "active operational site: vessel, facility, factory or field site". The internal maritime model uses "per active vessel".
- **Conflicting internal pricing models.** `docs/business/2026-08-24-...` has USD 45, 100 and 180 per facility; `docs/business/2026-08-23-maritime-pricing-paddle-tax-model.md` has Core, Complete and Fleet at EUR 149 and 249 per active vessel. The public site follows the first. Reconcile before any public number. Billing is not wired and checkout is disabled (internal docs show tax and finance gates open).
- **The evaluation's 2-user limit against a vessel crew.** The evaluation allows one site, two operational users and 25 AI-assisted actions (`catalog.mjs`). A vessel crew plus a superintendent is more than two people, so "test it on your own vessel" (the implemented closing CTA) invites a trial that cannot represent the use case, and a bad trial is worse than none. Options for the owner: (a) raise the evaluation's users for vessel pilots; (b) offer a manual-override pilot (section 10); (c) say plainly on the pricing page that the evaluation covers two users and that a larger pilot is arranged by request.
- **Do now.** Keep "no card, no automatic renewal" prominent; when paid plans open, publish an indicative per-vessel range or a pilot price; until then do not state a price.
- **Evaluation friction (CRO-07).** Email verification plus administrator approval with no stated turnaround loses buyers who sign up and hear nothing for a day.

---

## 9. Suggested Google Ads landing-page structure

**A recommendation only.** Nothing is to be bought or published. Use new `/en/maritime/` and `/tr/denizcilik/` pages as dedicated landing pages (no `noindex` needed; do not link them from the nav until stable), one page per language and per ad-group theme through headline swaps on the same template.

| Section | Content | Message-match rule |
|---|---|---|
| 1. Header | Logo, language switch, one CTA button; no main navigation | Remove escape routes |
| 2. Hero | H1 repeats the ad-group keyword in plain words; one-sentence outcome; the CTA; micro-line "No card. 30 days. Turkish and English." | H1 contains the searched phrase |
| 3. Proof strip | Three verifiable facts: calendar maintenance and running-hour logging; certificates and class surveys as records; spares and purchasing | No numbers or logos you cannot support |
| 4. Product visual | A real screenshot matching the ad group (calendar for PMS, surveys list for surveys, inventory for spares) | Needs owner-supplied screenshots |
| 5. How it works | The three steps from section 4.2 | |
| 6. Capabilities | Only the 2 to 3 blocks relevant to the ad group, the others collapsed | |
| 7. Fit and non-fit | "Best for 1 to 25 vessels; not a class-approved PMS today; no crewing or accounting" | Honesty improves lead quality. The "1 to 25 vessels" range is the audit's; no fleet-size evidence is in the inputs, so the owner should confirm it |
| 8. Trust | Founders, DPA, security contact, evaluation terms | No customer claims |
| 9. FAQ (5 to 7) | Class approval, offline, hardware, price, import, evaluation | Objection handling; offline and import answers **[verify]** |
| 10. Final CTA and form | The one conversion: "Request a 30-day evaluation for one vessel" (name, work email, company, vessels, current system); response by e-mail within the promised time | Single CTA, same wording as the hero. A form here is option C or D from section 8.2: an owner decision |
| 11. Footer | Legal links only | |

**Ad groups and message match** (starter set; validate in Keyword Planner). The Certificates headline was reworded by this consolidation.

| Ad group | Example keywords (phrase or exact) | H1 on the landing page | Negative keywords |
|---|---|---|---|
| EN-PMS | planned maintenance system ship, ship PMS software, marine PMS software | Planned maintenance system for ships | free, pdf, template, course, jobs, truck, vehicle, car |
| EN-Vessel | vessel maintenance software, ship maintenance management software | Vessel maintenance software your whole team can use | truck, trucking, DOT, fleet tracking, GPS |
| EN-Certificates | ship certificate tracking software, class survey tracking | Every certificate and class survey date on one record per vessel **[adjusted]** | course, training |
| EN-Spares | ship spare parts inventory software, marine procurement software | Spare parts and purchasing, linked to the job | marketplace, buy parts online |
| TR-PMS | gemi planlı bakım sistemi, gemi bakım yazılımı, gemi bakım programı | Gemi planlı bakım sistemi: her gemi için tek çalışma alanı | ücretsiz indir, pdf, tez, ödev, araç filo |
| TR-Sertifika | gemi sertifika takip programı, klas sörvey takibi | Her gemi için sertifika ve klas sörvey tarihleri tek kayıtta **[adjusted]** | kurs, eğitim |

The audit's original headlines were "Never miss a certificate or class survey on any vessel" and "Gemi sertifikalarını ve klas sörveylerini kaçırmayın". They promise reminders, which are not wired (FUN-04), and were replaced. The two replacement headlines are the consolidator's wording and need a native-speaker review. Bidding on the "certificate" group is also unwise until the reminder feature exists, because the search intent is usually about being warned.

Campaign notes: do not guess budgets or CPCs; start with a learning budget the owner chooses; bid on exact and phrase only; geo-target Türkiye first (Turkish), then Greece, Cyprus and UK (English) as a test; review search-term reports weekly. Competitor-name keywords are allowed in Ads but not trademarks in ad text; review the policy before use. Google Ads conversion tracking needs consent handling (section 11). Do not bid on class-approved terms (C7).

---

## 10. Initial B2B maritime marketing strategy

**Stated plainly: Neryth has no customers and no reference customers.** The owner's statement of 2026-11-14 is that all 56 companies and 74 users in production are test accounts. Nothing in this plan may imply otherwise (section 5.3). **The first pilots are the priority asset**: one well-run pilot yields the only things the site cannot currently show (a reference, a quote, a screenshot of real use, a measured result). Everything below is sized for two founders and is a recommendation.

### 10.1 Ideal customer profile

1. **Tier 1:** Turkish and Eastern Mediterranean ship managers and owners with about 3 to 30 vessels, still on spreadsheets, paper or an old PMS, no dedicated IT team. (Internal market sizing cites about 2,150 Turkish-owned ships as of June 2025 from sector press; not verified by the auditors.)
2. **Tier 2:** towage, offshore support, short-sea, ferry and workboat operators; ship repair yards and technical service providers.
3. **Tier 3:** yacht managers and superyacht technical teams (the facility types include Yacht).
4. **Tier 4:** non-maritime pilots (facility, energy, water), opportunistic only.

Do not target large-fleet buyers where class-approved suites are a procurement requirement.

### 10.2 Buyer roles

| Role | Needs | Message |
|---|---|---|
| Technical superintendent or technical manager (champion, daily user) | Know what is due across vessels, fewer chasing e-mails, cleaner records | "See what is due on every vessel in one view" |
| Fleet manager or operations manager | Fewer surprises, readiness for port and class events | "Certificates, surveys and maintenance in one calendar" (records and dates, no alerts) |
| DPA or QHSE manager | Evidence for audits and ISM expectations | "Requirements, evidence and review dates in one place; reports for the office" (no compliance guarantee) |
| Owner or managing director (economic buyer in small companies) | Cost, risk, simple rollout | "Test on one vessel for 30 days, no card" |
| Chief engineer and engineers (influencers, end users) | Simple, fast job completion on board | "Checklists, photos and readings in a few taps" |
| Procurement or purchasing | Order trail, stock visibility | "Requests, purchase orders and stock linked to jobs" |

### 10.3 Channels (in order of expected return for a two-person team)

- **Founder-led outbound (highest return).** Build a list of 100 named ship managers and owners. Sources: Turkish Chamber of Shipping member lists, trade directories, the Equasis registry (free; respect its terms for commercial use), Europort Istanbul 2026 exhibitor and attendee lists, and professional networks. Message the technical superintendent first and offer a 20-minute walkthrough on their own vessel list. Turkish by default, English for Greek and Cypriot contacts.
- **Founders' professional profiles** as the main publishing channel: product progress, short ISM and maintenance explainers, screenshots. Organic first. Paid targeting by job title (technical superintendent, technical manager, fleet manager, DPA) in Türkiye, Greece and Cyprus only after the landing page and a form exist.
- **Trade media.** Pitch useful explainers and a founder story to Turkish maritime outlets (one such outlet appeared in research) and to Hellenic Shipping News, Cyprus Shipping News and Safety4Sea. Avoid paid advertorials until there is a customer story.
- **Events: attend as a visitor first; do not exhibit this year.** Europort Istanbul ran 4 to 6 November 2026 (just ended): follow up contacts and review the exhibitor list; the next edition date is to be confirmed. Next confirmed dates: Nor-Shipping 7 to 11 June 2027 (Lillestrøm and Oslo); SMM Hamburg 5 to 8 September 2028 (official). Posidonia Athens is reported for 5 to 9 June 2028 (unconfirmed); Posidonia and SMM 2026 already took place (Posidonia 1 to 5 June 2026).
- **Partnerships.** Class-adjacent consultants and ISM and DPA service providers, ship agencies, marine electronics resellers, shipyards' technical service teams, P&I correspondents. A partner that manages many small vessels for owners is worth more than ten direct leads.
- **Referral loop.** Each pilot customer gets an early-adopter price and in return a reference call or quote, only with their written consent.

### 10.4 Pilot and evaluation offer (owner decision)

- **Offer:** a 60 to 90 day design-partner pilot on one to two vessels with hands-on onboarding (equipment list entry, intervals, certificates and surveys set up by Neryth), five or more user seats, a weekly check-in, and a fixed early-adopter price afterwards.
- **Success criteria agreed up front:** share of due jobs completed on time, certificates with correct dates, number of jobs closed with checklist and photo, time to find the history of one piece of equipment. (Do not use "reminders sent" or "alerts" as criteria: not wired.)
- **Constraint:** today's self-serve evaluation limits (one site, two users, 25 AI-assisted actions) cannot demonstrate this; the pilot needs a manual override or a new tier (section 8.3).
- **Be explicit with pilot customers about gaps** that would otherwise surprise them: no certificate or survey reminders and no operational e-mail alerts (FUN-04, FUN-05); running-hour thresholds notify but do not create work orders (FUN-09); the web app does not write offline; no MFA for tenant users (AUTHN-05). The "not class-approved" answer comes first.

### 10.5 Turkish market versus international

- **Turkish market first.** Language advantage, relationships, quick response, TRY-aware pricing, WhatsApp and phone preferences. Constraint: payments depend on Paddle as Merchant of Record, and internal documents show checkout disabled and tax and finance gates open.
- **International (Greece, Cyprus, UK, Northern Europe) second.** An English landing page and a proof requirement (references, security, a class-acceptance answer). Treat as a second-phase test through search ads and professional-network ads once a pilot reference exists.
- **Sequencing:** (1) deploy the landing release and verify Search Console; (2) founder-led outbound to Turkish Tier 1 using the walkthrough offer; (3) first pilot; (4) a case-study page and the `/maritime/` page with a real screenshot; (5) the content plan; (6) paid search in Türkiye on exact and phrase terms only after a form or evaluation path is measurable; (7) the English test in Greece, Cyprus and UK.

### 10.6 Pre-launch checklist

1. Owner decides the disclosure boundary for public copy (which feature nouns are acceptable) and approves the section 4 text, including the section 5.2 running-hours wording.
2. A domain mailbox, WhatsApp Business or a phone number, and a scheduling page (external; not embedded, because of the CSP).
3. The contact-form decision (section 8.2).
4. Real screenshots, and consent from any pilot for quotes.
5. Search Console and Bing verified; edge analytics on.
6. Evaluation capacity (users per vessel) and a response-time promise.

---

## 11. Measurement plan

**Principle.** The site stores nothing today (V76: no analytics, no browser storage, no forms), so no consent banner is needed now. Keep it that way for as long as possible; add consent before any non-essential tracking. The app host's CSP differs from the landing's (the app already allows Cloudflare Insights, Cloudflare challenges and the error-reporting service; the landing is deliberately stricter).

### 11.1 Events and conversions

Names are a proposed convention; keep them in one tracking-plan document.

| Event | Trigger | Type | Notes |
|---|---|---|---|
| `page_view` | each page | Automatic | Referrer, UTM, language, path |
| `cta_click` | click on a primary or secondary CTA | Micro | Properties: `cta_id` (hero, nav, final), `page`, `lang` |
| `pricing_view` | `/pricing/` view | Micro | |
| `evaluation_start` | click to `app.neryth.com/register` | **Macro (lead)** | Cross-domain; record `utm_*` into the register URL query if the app supports it |
| `evaluation_signup_completed` | server-side event in the app after email verification | **Macro** | Count in the app, not on the landing; deduplicate by user id |
| `contact_submit` | form post success (or `mailto_click` if no form) | **Macro (lead)** | `mailto_click` over-counts intent; label it so |
| `walkthrough_booked` | scheduling confirmation | **Macro** | |
| `evaluation_approved`, `first_job_created`, `week2_active` | in the app | Activation | The metrics that matter after the lead |
| `scroll_75` | 75 % scroll on home, maritime and guide pages | Micro | A cookieless tool can count it with a small first-party script |
| `outbound_login_click` | click to `/login` | Segment | Exclude existing customers from funnel analysis |
| `faq_open`, `guide_read_end` | accordion or section end | Micro | Helps content prioritisation |

### 11.2 Consent: KVKK and GDPR/ePrivacy

- Turkish law (KVKK and the Data Protection Authority's cookie guidance) and ePrivacy and GDPR in the EU require prior consent for non-essential cookies and similar storage (analytics and advertising), with refusing as easy as accepting. Practitioner summaries also describe a narrow route for strictly first-party, anonymous, short-lived analytics, but the final status of the Turkish guidance is unclear in the sources used. **Confirm with counsel before relying on any exemption.** The existing cookie and privacy pages already say optional analytics and advertising rely on separate consent.
- While no cookies or localStorage are set and no persistent identifier is created, there is nothing to consent to.
- Before Google Ads, GA4 or a professional-network tag goes live, add a consent management layer: default denied for EEA, UK and Türkiye visitors, and Consent Mode v2 for Google tags. This means loosening the CSP and updating the cookie page.
- **Cookieless option.** Server-log or edge analytics, or cookieless first-party tools that use no cookies, no localStorage, no cross-site identifiers and drop the IP after use, avoid the consent trigger in many interpretations but not all (some regulators read audience measurement narrowly). Do not ship one without counsel's sign-off on that tool's data flow.

### 11.3 Tooling compatible with the strict CSP

The landing CSP is `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; manifest-src 'self'` (`Caddyfile:126`). Anything third party is blocked: Google Tag Manager and GA4, a Google Ads tag, LinkedIn Insight, Meta Pixel, Hotjar, Clarity, Calendly or HubSpot embeds, Turnstile, the Cloudflare Web Analytics beacon. There is no `media-src`, so self-hosted video needs `media-src 'self'`. JSON-LD is unaffected.

| Option | CSP impact | Gives | Limits |
|---|---|---|---|
| 1. Cloudflare edge analytics (zone analytics, GraphQL), already in front of the site | None (no script) | Pageviews, approximate uniques, countries, referrers, status codes, bot share | No events, no conversions, no UTM breakdown beyond referrers |
| 2. Self-hosted privacy analytics (for example Umami or Plausible CE) served from `neryth.com` through a Caddy reverse-proxy path (first-party script and event endpoint) | None if both are proxied under `'self'` | Events, UTM, goals, funnels, no cookies | Needs hosting and upkeep on the same single server; backup and patching |
| 3. Hosted privacy analytics (EU) with a proxy | Unchanged only if proxied under `'self'`; otherwise add its host to `script-src` and `connect-src` | Same as 2 without the ops | Subscription; confirm data location in its DPA |
| 4. GA4 and Google Tag with consent mode | Requires Google hosts in the CSP and a consent banner | Ads attribution, audiences | Heavier, consent required, loosens the strict CSP; adopt only when ad spend starts |

Recommended order: option 1 now (no cost, no risk) plus Search Console; add option 2 or 3 when a contact path exists that can be measured; add option 4 only when paid acquisition starts, with a consent layer. For Google Ads attribution without cookies, capture `gclid` from the landing URL into the form submission (first-party, no cookie) and upload it as an offline conversion; verify the current Google Ads consent and data-use requirements first. Nothing was purchased or installed.

### 11.4 UTM convention

Lowercase, hyphenated, no spaces, no personal data.

| Parameter | Rule | Example |
|---|---|---|
| `utm_source` | platform | `google`, `linkedin`, `hellenic-shipping-news`, `europort-2026`, `newsletter`, `founder-dm` |
| `utm_medium` | channel type | `cpc`, `paid-social`, `organic-social`, `email`, `referral`, `event`, `outbound` |
| `utm_campaign` | goal, market, quarter | `pms-tr-2027q1`, `certificates-en-2027q1`, `europort-follow-up` |
| `utm_content` | creative or ad group | `ag-tr-pms`, `hero-screenshot`, `post-ism-guide` |
| `utm_term` | paid keyword (auto-tagged for Google Ads; manual elsewhere) | `gemi-planli-bakim-sistemi` |

Do not put UTMs on internal links. Do not pass e-mail addresses or names in URLs.

### 11.5 KPI definitions

Set targets only after a 4 to 6 week baseline; no benchmarks are asserted here.

| KPI | Definition | Source |
|---|---|---|
| Qualified visitors | Sessions to maritime, product, pricing and guide pages, excluding bots and `/login` clicks | Analytics |
| Lead | `evaluation_start` completed (verified email) or `contact_submit` | App and form |
| Qualified lead (SQL) | A lead from the ICP: maritime, 3 or more vessels (or intent to grow), a role in the buyer table, a reachable work e-mail | Manual review |
| Visit-to-lead rate | Leads divided by qualified visitors, by channel | |
| Lead-to-activation rate | Approved evaluations with a first job created within 7 days, divided by leads | App |
| Week-2 retention | Evaluations with 3 or more jobs created or closed in days 8 to 14, divided by activated | App |
| Time to first response | Lead timestamp to the first human reply | Inbox or CRM |
| Cost per qualified lead | Paid spend divided by qualified leads (when paid starts) | Ads and CRM |
| Organic | Non-brand impressions, clicks and average position by cluster | Search Console, filtered to non-brand queries |
| Pilot conversion | Pilots that sign a paid plan or a letter of intent, divided by pilots started | Sales log |

---

## 12. Sources

All research used WebSearch with a US locale on 2026-11-14; vendor pages are self-reported. Live checks were polite GET and HEAD requests.

**Live pages and files checked (14 November 2026):** https://neryth.com/ , /en/ , /tr/ , /robots.txt , /sitemap.xml , /site.webmanifest , /.well-known/security.txt , /landing.html , /urun.html , /en/product , /en/product.html , /tr/urun , /EN/ , /favicon.ico , /en/privacy/ , /en/solutions/ , /assets/site.bc39301b6c.css , /assets/hero.31c818210f.jpg , /assets/neryth-display-latin-ext.571b840666.woff2 , /assets/favicon.4809a4b9c3.ico , http://neryth.com/ , https://www.neryth.com/en/product/ , the root and `/robots.txt` of the app and admin hosts.

**Competitors and category**
- https://dnv.com/services/planned-maintenance-system-for-technical-ship-management-shipmanager-technical-1509
- https://dnv.com/ca/services-from-dnv/shipmanager-hull---service
- https://www.dnv.com/services/marine-fleet-management-software-and-ship-management-systems-shipmanager-114260/
- https://mariapps.com/planned-maintenance-system
- https://www.mariapps.com/smartpal/marine-procurement-software/
- https://kongsberg.com/maritime/products/information-management-system/applications/K-Fleet-Maintenance
- https://nozzlesoft.com/solutions/pms-planned-maintenance-system/
- https://nozzlesoft.com/tr/solutions/pms-planned-maintenance-system/
- https://nozzlesoft.com/solutions/maritime-procurement-management-software/
- https://nozzlesoft.com/blog/best-ship-management-software-for-fleet-operators-in-2026/
- https://navatom.com/products/planned-maintenance-system
- https://navatom.com/blog/maritime-cmms-vs-pms-difference
- https://www.primemarine.com/ship-fleet-management-software/
- https://www.primemarine.com/bureau-veritas-approved-pms-from-prime-marine-and-regulatory-compliance/
- https://fleetrabbit.com/industry/vessel-fleet/commercial-vessel-planned-maintenance-system-software-pms-running-hour-scheduling
- https://oneocean.com/pillars/manage/ship-management/technical-management
- https://www.shipnet.no/ship-vessel-fleet-management-software/
- https://marine.arribatec.com/?p=3416
- https://www.hellenicshippingnews.com/?p=896953 (DNV type approval for CrewSmart PMS)
- https://marinelink.com/news/dnv-gl-approves-ibms-maximo-software-484641
- https://marine-offshore.bureauveritas.com/finding-right-machinery-maintenance-system-ship-owners
- https://marine-offshore.bureauveritas.com/digital/digital-applications/machinery-maintenance
- https://marineinspection.app/article/marine-cmms-vs-general-cmms-why-land-based-software-fails-at-sea
- https://www.fabrico.io/tr/blog/best-cmms-shipyards-marine-manufacturing/
- https://www.yachtwave.com/compare and https://www.sourceforge.net/software/compare/Seahub-Yacht-Maintenance-vs-ShipNet
- https://gitnux.org/best/ship-planned-maintenance-software/ and https://zipdo.co/best/ship-maintenance-software/
- https://www.softwareadvice.com/fleet-management/maintenance-comparison/ and https://upkeep.com/blog/fleet-maintenance-management-software/ (fleet-maintenance ambiguity)

**ISM Code and maintenance regulation**
- https://www.amsa.gov.au/about/regulations-and-standards/102022-planned-maintenance-ships
- https://www.steamshipmutual.com/sites/default/files/medialibrary/files/Guide%20to%20managing%20maintenance%20in%20accordance%20with%20ISM%20-%20rec74rev2%20%281%29.pdf
- https://www.iims.org.uk/aamsa-effective-vessel-maintenance-can-prevent-machine-failures/

**Turkish market and events**
- https://posidonia-events.com/press-releases/exhibitors-press/article/159/caretta-erp-positions-its-all-in-one-platform-at-the-center-of-modern-fleet-operations-at-posidonia-2026/ (an Istanbul-based ERP with a PMS module)
- https://www.hellenicshippingnews.com/kongsberg-digital-to-deliver-vessel-insight-to-gungen-fleet/ (Turkish owner digitalisation)
- https://cyprusshippingnews.com/2024/09/30/columbia-group-eyes-turkish-shipping-for-growth-driving-digitalisation-and-partnerships/
- https://www.b2match.com/e/marimatch-europort-istanbul-2026 and https://maritime-professionals.com/event/europort-istanbul/ (Europort Istanbul, 4 to 6 November 2026)
- https://nor-shipping.com/ (7 to 11 June 2027); https://www.smm-hamburg.com/exhibit-visit/exhibit (SMM 5 to 8 September 2028); https://www.seatrade-maritime.com/events/posidonia (Posidonia 2028, unconfirmed); https://www.lr.org/en/events/2026/posidonia2/

**Pricing snippets (third-party, unverified)**
- https://www.g2.com/products/helm-connect-jobs/pricing and https://www.capterra.com/p/118878/Helm-Marine-Operations/

**Consent and cookies (practitioner summaries; status of the guidance unclear)**
- https://koksal.av.tr/?p=47358
- https://www.dataguidance.com/opinion/turkey-guidelines-cookies-applications-what-you-need
- https://secureprivacy.ai/blog/turk-data-protection-authority-published-draft-cookie-guidelines

**Repo evidence (paths under the repo root):** `landing_page/**`, `scripts/landing/config.mjs`, `scripts/landing/templates/{v61-layout,gateway}.mjs`, `scripts/landing/{release-check,seo-check,performance-budget,build}.mjs`, `scripts/landing/v61-source/pages/*.html`, `scripts/landing/content/{en,tr,claims}.mjs`, `Caddyfile`, `shared/commercial/catalog.mjs`, `backend/prisma/schema.prisma` (Survey, ClassSociety, Certificate, ComplianceFramework), `backend/src/config/sectorPresets.ts`, `backend/src/routes/`, `mobile/README.md`, `V7.5_FEATURE_AUDIT.md`, `docs/marketing/*`, `docs/business/*`, `docs/reports/V76_LANDING_COPY_SECURITY_AUDIT_2026-07-16.md`, `docs/reports/V7_LANDING_RELEASE_CHECKLIST.md`, and the audit files `docs/audit/_raw/{seo-marketing,fix-landing-seo,lead-decisions,functional,sec-authn}.md`.
