# Neryth public site: technical SEO, content, keyword, CRO and GTM audit (raw slice)

- Date: 2026-11-14
- Repo: `neryth-audit-20261114.nosync`, branch `audit/full-system-audit-20261114` @ 53d6ee9f (read-only; not a git checkout in this sandbox, so the SHA is as briefed, not re-verified)
- Live target: https://neryth.com (about 34 polite requests: 5 pages, 12 header probes, 7 asset/meta probes, 4 private-surface probes, 2 compression probes, plus 4 repeat checks). No form was submitted. app./admin. got one GET of `/` (HEAD) and one GET of `/robots.txt` each.
- Author scope: technical SEO and B2B SaaS marketing only. No code was changed. Only this file was written.

## 0. Method and data-quality statement

- Repo evidence: `landing_page/` (deployed output), `scripts/landing/` (build, config, templates, v61-source pages, checks), `Caddyfile`, plus product truth from `backend/prisma/schema.prisma`, `backend/src/config/sectorPresets.ts`, `backend/src/routes/`, `frontend/src/pages/`, `mobile/README.md`, `shared/commercial/catalog.mjs`, `V7.5_FEATURE_AUDIT.md`, and `docs/business/`, `docs/marketing/`, `docs/reports/V76_*`.
- Live evidence: `curl` against neryth.com. Five sampled files (`/`, `/en/`, `/tr/`, `/robots.txt`, `/sitemap.xml`) are byte-identical to `landing_page/`; `/en/privacy/` is identical in size (23,503 B). **No repo/live drift was found in the sampled set.** The two built-vs-source drifts that do exist are listed in SEO-22.
- Ran the repo's own read-only gates: `node scripts/landing/seo-check.mjs landing_page` returned PASS (26 pages, 26 sitemap URLs); `performance-budget.mjs` returned PASS, "LANDING QUALITY: GO" (HTML 8,417 B, CSS 19,716 B, JS 3,422 B Brotli; first viewport 576,663 B raw). These gates pass but, as shown below, they do not measure what matters most for search (keywords, compression on the wire, real hero images).
- **Keyword research data quality:** I have no Ahrefs, Semrush, Google Keyword Planner or Search Console access. WebSearch is US-locale only, so Turkish SERPs are an indicative proxy, not a measurement. **No search volumes or difficulty scores are given.** Demand and difficulty are qualitative judgments from SERP composition (who ranks, what content types, presence of programmatic/listicle pages). Ads presence is not observable with the tools used. All volumes must be validated in Google Keyword Planner (EN and TR, Türkiye and Greece/Cyprus/UK locations) and, once verified, Search Console.
- No ranking guarantees are made anywhere in this document.

## 1. Executive summary (read this first)

1. The site is technically clean (valid hreflang pairs, canonicals, one H1 per page, sitemap equals the canonical set, strong headers, immutable hashed assets, no broken internal links, no orphans) but **semantically empty for search**. No title, H1, meta description or page copy mentions ship, vessel, PMS, ISM, class, survey or certificate. The hero says "A shared workspace for maintenance work." A maritime buyer searching "planned maintenance system for ships" has no reason to land here, and Google has no signal to send them (SEO-01).
2. The business goal is maritime, the product has a genuinely maritime-specific core (class survey model with Türk Loydu among 11 societies, certificates by statutory/class/flag/P&I category, ISM/SOLAS/MARPOL/MLC compliance frameworks, ranks, Fleet dashboard), yet the site shows ten equal sector tiles and says nothing about it. Maritime is the only sector with all four vertical modules. Five of the ten non-default sectors have only universal modules plus terminology (`sectorPresets.ts` lines 136-298).
3. No structured data exists (SEO-02). The release scanner already tolerates a single valid `application/ld+json` block (`scripts/landing/release-check.mjs:361`), so adding it is a small, safe change. Ready-to-paste JSON-LD is in section 1.4.
4. HTML is served **uncompressed**: 53,900 B for `/en/` on the wire versus about 9,900 B gzip (SEO-03). Cause: `no-transform` in the HTML `Cache-Control` (`Caddyfile:241`) suppresses Caddy `encode`. Combined with `no-store` on every HTML response (SEO-04), every first view pays full origin latency and 5x the bytes. This is the single biggest measurable performance cost I found.
5. Every page ships both languages in the DOM and hides one with CSS (`html[data-lang] .L-xx {display:none}`). Image `alt` and many `aria-label` values are Turkish on English pages (SEO-05, SEO-06).
6. The root `/` gateway is `noindex`, canonicalises to `/tr/`, is the `x-default` hreflang target, and redirects with client-side JS only (SEO-07). Contradictory signals on the most-linked URL of the domain.
7. Contact is `mailto:` to a Gmail address, there is no form, no analytics and no Search Console. Conversions cannot be measured (CRO-01, SEO-09). This is the main go-to-market blocker, and it is a deliberate security stance (V76 audit LS-04, `release-check.mjs` forbids `<form>`), so it is an owner decision, not a bug.
8. Copy is intentionally minimal (V76 audit cut public copy by 64% for confidentiality). That is a defensible security call but it is the root cause of the SEO and conversion gap. Section 2 proposes copy that stays inside the existing disclosure gate (no provider names, no role counts, no "demo", no "11 sectors", no dashes).
9. Competitor reality: the maritime PMS market is led by class-type-approved suites (DNV ShipManager, MariApps smartPAL, Kongsberg K-Fleet, SpecTec AMOS, Navatom, NOZZLE, PRIME Marine). Neryth's `docs/marketing` competitive reports compare only against horizontal CMMS (UpKeep, MaintainX) and Turkish factory CMMS and are stale (dated April 2026; they call PO and RAG missing, both now exist). **Neryth cannot claim class approval** and must say so plainly; the credible wedge is Turkish-first, modern cloud UX, mixed fleet plus shore sites in one tenant, low-friction cardless evaluation.
10. Unsubstantiated or at-risk public claims are listed in section 2.7.

## 2. Part 1: Technical SEO

### 2.0 What is verified good

| Check | Result | Evidence |
|---|---|---|
| Indexable page set | 26 canonical URLs (13 TR + 13 EN) all 200, all in sitemap, none noindex | sitemap.xml (live = repo), seo-check PASS |
| Canonical | Self-referencing, absolute, trailing-slash form, matches sitemap | `scripts/landing/templates/v61-layout.mjs:191`, all 26 pages |
| hreflang | TR and EN present on every page, reciprocal, self-referencing | all 26 pages; `v61-layout.mjs:192-194` |
| `<html lang>` | Correct per locale (`tr` / `en`) | all pages |
| H1 | Exactly one per page; h2/h3 order is logical | extracted from 26 pages |
| Redirects | http to https 301 (Cloudflare); www to apex 301 path-preserving (`https://www.neryth.com/en/product/` returns 301 to apex); no-slash to slash 308 (`/en/product` to `/en/product/`) | live HEAD; `Caddyfile:271-277` |
| Status codes | Unknown path 404 (no SPA fallback), `/EN/` 404 (case-sensitive) | live; `Caddyfile:253-257` |
| Internal links | 26 pages, every internal link resolves; each page has 14 inbound links (nav/footer); no orphans; only external hosts are `app.neryth.com/login` and `/register` | link-graph script over `landing_page/**` |
| Security headers | HSTS preload, nosniff, X-Frame-Options, strict CSP, referrer policy | live headers |
| Asset caching | `/assets/*` `public, max-age=31536000, immutable`; missing asset returns uncached 404 | live HEAD; `Caddyfile:202-219` |
| Fonts | 3 self-hosted WOFF2 (91 KB), `font-display: swap`, preloaded | `site.*.css`, `en/index.html:20-22` |
| Viewport and mobile shell | `width=device-width, initial-scale=1, viewport-fit=cover`, skip link, mobile drawer, no-JS nav fallback | `en/index.html:5` |
| Private surfaces | app. and admin. send `X-Robots-Tag` (noindex) and `robots.txt` `Disallow: /`; admin is not linked from any public page | live (see SEO-18) |
| Legal pages | Privacy, Terms, Cookies, Refunds, Security, DPA exist in TR and EN, indexable, in sitemap | sitemap; `en/privacy/index.html` |
| robots.txt | `Allow: /` plus Sitemap line; does not block `/assets/` | live |

### 2.1 Findings

Severity scale: High = materially limits organic acquisition or measurement; Medium = real but bounded; Low = hygiene.

| ID | Sev | Finding | Evidence | Fix | Who |
|---|---|---|---|---|---|
| SEO-01 | High | **No keyword fit anywhere.** Titles, H1, meta descriptions and body copy are generic ("shared workspace for maintenance teams") and contain none of: ship, vessel, maritime, PMS, planned maintenance system, ISM, class survey, certificate, spare parts. Hero H1 `A shared workspace for maintenance work.`; EN home title `Neryth \| A shared workspace for maintenance teams` (49 chars); meta description 79 chars. | `scripts/landing/config.mjs:71-110` (all 14 title/description pairs); `landing_page/en/index.html:7-8`; page copy extracted from all pages | Re-write titles, meta, H1 and body per section 3.5 and 3.6. Make maritime the primary frame; keep other sectors on `/solutions/`. Add dedicated maritime and PMS pages (section 4). | **Safe repo fix now** for metadata: edit `scripts/landing/config.mjs` `V61_PAGES` (the seo-check expects metadata to equal this file, so edit it, then rebuild) and the page bodies in `scripts/landing/v61-source/pages/*.html`. Copy approval is an owner decision. |
| SEO-02 | High | **No structured data on any page** (0 `ld+json` blocks in 26 pages). No Organization, WebSite, SoftwareApplication, BreadcrumbList or FAQPage. | grep of `landing_page/**`; `scripts/landing/templates/v61-layout.mjs:173-211` has no JSON-LD emitter | Add JSON-LD in `renderV61Layout` head. Inline JSON-LD is a data block, not executable script, so `script-src 'self'` does not block it. `release-check.mjs:361` already allows exactly one `type="application/ld+json"` attribute and validates the JSON. See 2.4 for paste-ready blocks. Confirm in Rich Results Test and Schema Validator after deploy. | **Safe repo fix now**: `scripts/landing/templates/v61-layout.mjs` (+ a test in `scripts/landing/v61-adapter.test.mjs`). |
| SEO-03 | High | **HTML is served uncompressed.** `/en/` wire size 53,900 B with `Accept-Encoding: br, gzip` (no `content-encoding`); `/en/solutions/` 67,563 B; local `gzip -9` of the live `/en/` bytes is 9,893 B. CSS, ICO, sitemap and manifest are compressed. Cause: HTML `Cache-Control` includes `no-transform`, which Caddy's `encode gzip zstd` honours by skipping compression (and Cloudflare also leaves it untouched). The comment at `Caddyfile:238-240` says `no-transform` is there to stop Cloudflare rewriting HTML (email decoder, JS injection). | live: `curl -H "Accept-Encoding: br, gzip" https://neryth.com/en/` returned `content-length: 53900`, `download=53900`; `Caddyfile:241` | Keep Cloudflare from injecting by turning off Email Address Obfuscation, Rocket Loader and Auto Minify for the zone (dashboard), then drop `no-transform` from the HTML `Cache-Control` so Caddy/Cloudflare compress. Expected gain: about 44 KB less HTML on the wire per first view; the effect on LCP will be largest on mobile. Verify afterwards with the same curl. | **Needs owner decision/access**: Cloudflare dashboard + `Caddyfile` (listed in CLAUDE.md "do not touch"; owner must approve). |
| SEO-04 | Medium | **Every HTML response is `no-store` at browser and CDN** (`cache-control: no-store, no-cache, must-revalidate, no-transform, max-age=0`, `cdn-cache-control: no-store`, `cf-cache-status: DYNAMIC`). Each visitor and each Googlebot fetch goes to the origin; no conditional revalidation is possible even though an ETag is emitted. Implication: TTFB equals full origin round trip (edge was AMS in my probe; Turkish users sit further from an origin that is a single rented server). Rationale in repo is freshness after release. | live headers on `/`, `/en/`, `/tr/`; `Caddyfile:237-243` | After SEO-03, move to `Cache-Control: public, max-age=0, must-revalidate` for browsers and `CDN-Cache-Control: public, max-age=300, stale-while-revalidate=60` for Cloudflare, with a purge-on-deploy step in the release script. Only the performance/SEO implication is judged here, not the security trade-off. | **Needs owner decision/access**: Caddyfile + Cloudflare purge workflow. |
| SEO-05 | Medium | **Both languages are in every page's DOM; CSS hides one.** 147 `L-tr` and 147 `L-en` nodes on the home page (165 on `/solutions/`, 142 on `/pricing/`). `html[data-lang="tr"] .L-en {display:none !important}` toggles at `landing_page/assets/site.bc39301b6c.css:116-117`. Effects: about 2x text weight in HTML (home 53.9 KB), mixed-language text in the indexed HTML (Google may discount `display:none` text but language detection, Bing and non-JS crawlers still see both), and any extraction tool reads both. The per-page `<title>` and meta are correctly single-language. | `landing_page/en/index.html` (e.g. lines 41-51 nav, 108-146 hero); `scripts/landing/templates/v61-layout.mjs:20` (`bilingual()` helper) | Render single-language HTML per locale in the build (the pages are already generated per locale, so `bilingual(tr, en)` can emit only the active string) and drop the CSS toggle. This also cuts the 2x payload. | **Safe repo fix now** but wide: `scripts/landing/templates/v61-layout.mjs` and the `L-tr/L-en` spans in `scripts/landing/v61-source/pages/*.html`; needs the full browser test matrix. Treat as a planned refactor, not a hot fix. |
| SEO-06 | Medium | **Image `alt` and `aria-label` text is Turkish on English pages.** `/en/solutions/`: 11 of 12 images have Turkish alt (`Kuru yük gemisi, şafak ışığında`, `Jet motoru türbini...`); `/en/product/`: 5 Turkish alts; `/en/index.html:175` hero alt `Liman sahası ve rafineri, yumuşak şafak ışığında`. aria-labels on EN pages include `Sektörler`, `Ürün turu`, and the bilingual `Paket karşılaştırma tablosu / Plan comparison table`. Hurts image search, accessibility (screen readers read TR alt in EN), and language consistency. 12 `/solutions/` images carry no `width`/`height` (layout-shift risk). | `scripts/landing/v61-source/pages/home.html:68,78`, `product.html:60,84,99,114,129`, `solutions.html:46-376`, `pricing.html:39` | Make `alt` locale-aware (a `bilingualAttr` helper in the layout) and add `width`/`height` to the 12 solution images. | **Safe repo fix now**: `scripts/landing/v61-source/pages/{home,product,solutions,pricing}.html` + `templates/v61-layout.mjs`. |
| SEO-07 | Medium | **Root `/` and `/landing.html` send mixed signals.** Both are `noindex,follow`, canonical to `/tr/`, while every page declares `hreflang="x-default" href="https://neryth.com/"`. A `noindex` x-default is not a valid cluster member, and `/` canonical to `/tr/` contradicts x-default pointing at `/`. Locale redirect is client-side JS only (`assets/gateway.f26c22063a.js`: `location.replace` by `navigator.language`), so crawlers and link-equity from bare `neryth.com` backlinks see an empty selector page. `landing.html` is a byte duplicate of `index.html` (diff identical). | `landing_page/index.html:3-6`, `scripts/landing/templates/gateway.mjs:5-22`, `scripts/landing/config.mjs:46-49`, live `/` (674 B, 200) | Cleanest low-risk option: point `x-default` at `/en/` (an indexable page) and leave `/` as the noindex selector with a self-referencing or `/en/` canonical (never `/tr/`). Alternative: make `/` an indexable, self-canonical language-selector page with real text and keep `x-default` = `/`. Optional: a server-side redirect by `Accept-Language` for humans only, if the owner accepts the caching and crawler caveats (Googlebot sends no language preference). Remove `/landing.html` from the public tree or 301 it to `/`. | x-default change is a **safe repo fix now** (`v61-layout.mjs:194` and the assertion at `seo-check.mjs:97`). Server redirect **needs owner decision** (Caddyfile). |
| SEO-08 | Medium | **Sitemap lacks `lastmod` and hreflang alternates.** 26 `<loc>` only; no `<lastmod>`, no `xhtml:link` pairs. Not harmful, but alternates in the sitemap are the cheapest reinforcement for a bilingual site, and `lastmod` helps recrawl after copy changes (which will be frequent in the coming 90 days). The file is also served `no-store`. | `landing_page/sitemap.xml` (live = repo); `scripts/landing/build.mjs` (generator) | Emit `<xhtml:link rel="alternate" hreflang="tr|en|x-default">` per URL and a truthful `lastmod` (release date constant or per-page source mtime; never a fake date). Update `seo-check.mjs` sitemap assertion. | **Safe repo fix now**: `scripts/landing/build.mjs` + `scripts/landing/seo-check.mjs`. |
| SEO-09 | Medium | **No Search Console, Bing Webmaster or analytics evidence on the site.** No verification meta tags, no analytics (consistent with V76 "no analytics"). Search performance cannot be observed or sitemap submitted. CSP also blocks any third-party tag (see 2.5). | grep for `google-site-verification`, `msvalidate`, `gtag`, `plausible`: none; `Caddyfile:126` CSP | Verify the domain with a **DNS TXT** record in Cloudflare (no HTML or CSP change), submit `sitemap.xml` for `neryth.com` as a Domain property, add Bing via Search Console import. | **Needs owner decision/access** (Google and Bing accounts, Cloudflare DNS). |
| SEO-10 | Low | **404 has an empty body** (`content-length: 0`; `handle_errors { respond "" {err.status_code} }`) and `/favicon.ico` returns 404 although `Caddyfile:246` lists it as served. Real 404 status is correct for SEO, but visitors who mistype see a blank page, and the favicon path that many agents request is missing (the hashed `.ico` is linked from `<head>` so browsers are fine). | live `/this-page-does-not-exist-xyz` 404, 0 bytes; live `/favicon.ico` 404; `Caddyfile:259-262` | Emit a lightweight `404.html` (noindex, links to `/en/` and `/tr/`) and serve it from `handle_errors`; ship an unhashed `/favicon.ico` copy (it is whitelisted in `@landing_meta`). | **Needs owner decision** for `Caddyfile`; `404.html` source can be a **safe repo fix now** in the build. |
| SEO-11 | Low | **Legacy `.html` URLs are soft redirects**, not 301s: `/urun.html`, `/cozumler.html`, `/fiyatlandirma.html`, `/kaynaklar.html`, `/hakkimizda.html`, `/iletisim.html`, `/en/product.html`, `/en/sectors.html`, `/en/pricing.html`, `/en/resources.html`, `/en/about.html`, `/en/contact.html` return 200 with `<meta http-equiv="refresh" content="0;url=...">`, `noindex,follow` and a canonical to the target. `noindex` plus canonical-to-other is a mixed signal and a 200 is a weaker redirect than 301. Low impact (these were never in the sitemap) unless old backlinks exist. | live `/urun.html` 200 (454 B), `/en/product.html` 200 (463 B); `scripts/landing/config.mjs:51-64`, `templates/gateway.mjs:25-36` | Replace with Caddy `redir ... 301` for the 12 paths, then delete the stubs. | **Needs owner decision** (Caddyfile). |
| SEO-12 | Low-Med | **Social cards are weak.** One image for all pages and both locales: `hero.31c818210f.jpg` (1500x837, 116 KB), a dawn photo of "port facilities and refinery". It is not branded (no logo/wordmark), not maritime-specific, and per `V7_LANDING_RELEASE_CHECKLIST.md` it is an AI-atmospheric hero whose media review status was `hold`. Missing: `og:image:width`/`height`, `og:site_name`, per-page images, `og:locale:alternate`. Aspect 1.79 vs the 1.91 (1200x630) convention. | `scripts/landing/templates/v61-layout.mjs:195-206`; `landing_page/en/index.html:18-24` | Create a 1200x630 branded card (wordmark + one-line value prop, TR and EN), add `og:image:width/height`, `og:site_name`, `og:locale:alternate`. Check owner approval of AI imagery before using it as the share image (SEO-/brand risk if a buyer reads it as a real customer site). | **Safe repo fix now** for tags (`v61-layout.mjs`); image asset is an owner decision. |
| SEO-13 | Low | **Favicon coverage is thin.** `<link rel="icon">` points only to a 32x32 ICO (`assets/favicon.4809a4b9c3.ico`, 219 B). Google's favicon guideline asks for a multiple of 48 px, so the SERP favicon may fall back to a default. 192/512 PNGs exist but are referenced only from the manifest; no `apple-touch-icon`. | `v61-layout.mjs:207`; `sips` on the ICO; `en/index.html:25` | Add `<link rel="icon" type="image/png" sizes="192x192" ...>` (asset already hashed), an `apple-touch-icon`, and consider a 48 px icon. | **Safe repo fix now**: `v61-layout.mjs`; assets `favicon-192.*.png` already exist. |
| SEO-14 | Low | **Manifest mismatches.** `description` is Turkish only ("Bakım operasyonları için kayıt zinciri."), `start_url` is `/tr/`, `theme_color #0b3b45` vs page `theme-color #FBF8F1`, `display: standalone` makes a marketing site "installable", and one icon uses `purpose: "any maskable"` combined. | `landing_page/site.webmanifest` (live `content-length 20` after gzip; same content) | Drop the manifest from the marketing host or make it neutral (name only, `display: browser`), align colours. | **Safe repo fix now**: manifest generator in `scripts/landing/build.mjs`. |
| SEO-15 | Medium | **Image weight and formats.** All 16 hero/sector images are single-size 1500x837 JPEGs (108-255 KB; e.g. `tarim` 254,771 B, `product-engineering` 235,781 B); no `srcset`, no AVIF/WebP. `/solutions/` lazy-loads 12 of them (about 1.7 MB if scrolled). `fetchpriority="high"` + `loading="eager"` is on the `hero.jpg` in the second band (`en/index.html:175`), not on the first-viewport element, and the same file is also lazy-loaded earlier in the DOM. The repo has a better pipeline (`scripts/landing/public-src/media/home-hero-{480,768,1200,1500}.{avif,webp,jpg}`) that is **not** in the deployed output. `performance-budget.mjs:79,90` looks for `home-hero-*` files, finds none, so `heroImageRaw` is `Math.max(0)` = 0 and the hero-size gate is vacuous. | `ls landing_page/assets`; `en/index.html:175`; `scripts/landing/performance-budget.mjs:17,79,90`; `scripts/landing/public-src/media/` | Decide which media pipeline is canonical (v61-source or public-src). Serve AVIF/WebP with `srcset`/`sizes` for the hero and sector images; move `fetchpriority=high` to the actual LCP element; make the budget check the files that are really shipped. | **Safe repo fix now** for markup (`v61-layout`/pages); asset choice is an owner decision (media provenance hold). |
| SEO-16 | Low | **Render-blocking chain.** Per page: `site.css` (33 KB raw), `motion.css` (45 KB raw), and on inner pages `pages.css` (19 KB), plus a synchronous `bootstrap.js` (225 B) in `<head>` (adds the `js` class). Three font preloads including the mono face (21 KB) that is only used for eyebrows. Fine for a static site; no third-party requests. | `en/index.html:20-32` | Optional: drop the mono preload, split `motion.css` so it does not block first paint. | **Safe repo fix now** (low value). |
| SEO-17 | Low | **Core Web Vitals are unmeasured.** The release checklist records LCP/INP/CLS as HOLD ("real Lighthouse/field measurements not captured"). There is no CrUX data for a low-traffic site. Risk areas I can see from the code, not measure: scroll-driven motion and parallax (`data-drive`, `data-plx`), 53 KB uncompressed HTML with large inline SVG blueprints in the sector atlas, un-dimensioned images on `/solutions/` (CLS), eager high-priority image below the fold (LCP). | `docs/reports/V7_LANDING_RELEASE_CHECKLIST.md` ("LCP / INP / CLS ... HOLD"); `en/index.html` | Run PageSpeed Insights / Lighthouse mobile on `/en/`, `/tr/`, `/en/solutions/` after SEO-03 and SEO-15; record in the release checklist. | **Needs owner decision/access** (run and record). |
| SEO-18 | Low | **Private surfaces are noindexed but robots-blocked.** `app.neryth.com/` and `admin.neryth.com/` return `X-Robots-Tag` noindex (`nofollow, noarchive, nosnippet` on app; `noindex, nofollow` on admin) and both `robots.txt` return `Disallow: /`. Because crawling is disallowed, Google cannot read the noindex header; a URL that is linked from outside (the public site links `https://app.neryth.com/login` and `/register` on every page) can appear as a URL-only result. Admin is not linked from any public page (good). | live HEAD `/` and GET `/robots.txt` on both hosts; `Caddyfile:303,360,434`; link graph | Either accept (URL-only listing is cosmetic) or allow crawl of `/login` and `/register` with the existing noindex header so Google can honour it; add `rel="nofollow"` to the two public links if the owner wants zero link signal. | **Needs owner decision** (Caddyfile / app host). |
| SEO-19 | Low | **Trust identity is thin for B2B.** Every legal page shows `Neryth / Kaan Tufan / Türkiye`, "Individual operator", contact `support.neryth@gmail.com`; no company registration number, address or domain mailbox. `security.txt` also uses the Gmail address (valid until 2027-07-01). Legal pages themselves are present and indexable, and TR privacy cites KVKK/GDPR, but I found no explicit KVKK "aydınlatma metni" (information notice) heading or VERBİS reference on the TR privacy page. | `landing_page/en/privacy/index.html:117-122`; `landing_page/.well-known/security.txt`; TR page text search | Move to a domain mailbox (`hello@neryth.com`, `security@neryth.com`) when the owner has one; have counsel confirm the TR notice meets KVKK Art. 10. | **Needs owner decision/access**. |
| SEO-20 | Low | **Thin content architecture.** 7 core pages + 6 legal per locale; the Resources page is a link hub with 8 FAQ items (EN), no articles, no glossary, no guide. The FAQ exists in HTML but is not marked up and not specific to maritime buyers. `scripts/landing/content/en.mjs` still carries a 3-item FAQ and older titles, i.e. the checked-in "content" modules are partly stale. | `landing_page/en/resources/index.html`; `scripts/landing/content/en.mjs:79-90` | See section 4.4 content plan. | Content work (owner decision on disclosure boundary). |
| SEO-21 | Low | **Turkish anchor slugs on English pages.** Nav and atlas links use `/en/solutions/#denizcilik`, `#havacilik`, `#uretim` ... Fragments are not indexed, but they are visible in shared URLs and break the "one language per page" principle. | `landing_page/en/index.html:52`; `scripts/landing/templates/v61-layout.mjs:103` | Use locale-neutral ids (`#maritime` ...), keep Turkish aliases only if old links exist. | **Safe repo fix now** (touches `seo-check` fragment assertions). |
| SEO-22 | Low | **Source/pipeline drift.** (a) Two media/asset pipelines exist: the deployed output follows `scripts/landing/v61-source/` (hashed `site.css`, `motion.css`, `interface.js`), while `scripts/landing/public-src/` and `performance-budget.mjs` still assume `home-hero-*` AVIF/WebP and `css/home.css`. (b) `scripts/landing/content/{en,tr}.mjs` hold stale titles/descriptions that do not match what ships (`en.mjs:3-4` "Neryth \| Maintenance operations" vs built `Neryth \| A shared workspace for maintenance teams`). (c) A full older copy of the landing lives in the repo root: `landing_page_v7_animation_final_30_07/`. Risk: an editor changes the wrong file and nothing visible happens (or the checks pass on the wrong thing). | `scripts/landing/build.mjs:14-27,34`; `scripts/landing/config.mjs:68-110`; directory listing | Document the single source of truth (metadata in `config.mjs` `V61_PAGES`; body in `v61-source/pages/*.html`), delete or archive the unused tree. | **Safe repo fix now** (docs/cleanup) but touches build tooling the owner marked sensitive. |

### 2.2 Current titles and meta descriptions (live = repo)

| Page | Locale | Title (chars) | Meta description (chars) | Unique? | Keyword fit |
|---|---|---|---|---|---|
| Home | EN | `Neryth \| A shared workspace for maintenance teams` (49) | `Plan maintenance work, see progress, and bring teams together in one workspace.` (79) | yes | none (generic) |
| Home | TR | `Neryth \| Bakım ekipleri için ortak çalışma alanı` (48) | `Bakım işlerini planlayın, ilerlemeyi görün ve ekiplerinizi aynı çalışma alanında buluşturun.` (92) | yes | none |
| Product | EN | `Product \| Neryth maintenance workspace` (38) | `Explore Neryth for planning, coordinating, and reviewing maintenance work.` (74) | yes | none |
| Product | TR | `Ürün \| Neryth bakım çalışma alanı` (33) | `Bakım işlerini planlamak, koordine etmek ve gözden geçirmek için Neryth’i inceleyin.` (84) | yes | none |
| Solutions | EN | `Solutions \| Neryth sectors` (26) | `Discover the sectors Neryth supports and discuss the fit for your team.` (71) | yes | none |
| Solutions | TR | `Çözümler \| Neryth sektörleri` (28) | `Neryth’in desteklediği sektörleri keşfedin ve ekibiniz için uygunluğu konuşun.` (78) | yes | none |
| Pricing | EN | `Pricing \| Neryth` (16) | `Compare the scope of the 30-day Evaluation and the Starter, Team, Pro, and Enterprise plans; pricing will be announced later.` (125) | yes | low |
| Pricing | TR | `Fiyatlandırma \| Neryth` (22) | `30 günlük Evaluation ile Starter, Team, Pro ve Enterprise paketlerinin kapsamlarını karşılaştırın; ücretler daha sonra duyurulacaktır.` (134) | yes | low; "Evaluation" untranslated |
| Resources | EN | `Resources \| Explore Neryth` (26) | `Review the product, solutions, and pricing pages to evaluate Neryth.` (68) | yes | none |
| Resources | TR | `Kaynaklar \| Neryth’i inceleyin` (30) | `Neryth’i değerlendirmek için ürün, çözümler ve fiyatlandırma sayfalarını inceleyin.` (83) | yes | none |
| About | EN | `About \| Neryth` (14) | `Neryth is being built to help maintenance teams work with greater clarity and continuity.` (89) | yes | none |
| About | TR | `Hakkımızda \| Neryth` (19) | `Neryth, bakım ekiplerinin daha net ve bağlantılı çalışmasına yardımcı olmak için geliştiriliyor.` (96) | yes | none |
| Contact | EN | `Contact \| Talk with Neryth` (26) | `Request a conversation with our team to evaluate Neryth.` (56) | yes | none |
| Contact | TR | `İletişim \| Neryth ile görüşün` (29) | `Neryth’i değerlendirmek için ekibimizle bir görüşme isteyin.` (60) | yes | none |
| Legal (6 per locale) | EN/TR | `Privacy Notice \| Neryth` ... (14-44) | 89-143 chars, descriptive | yes | n/a (should stay low-profile) |

Reading: titles are well under 60 chars and unique (good), but six of seven meta descriptions per locale are under 90 characters and carry no query terms. Proposed replacements are in section 3.6.

### 2.3 Open Graph, Twitter, icons, manifest

Present: `og:type`, `og:locale`, `og:title`, `og:description`, `og:url`, `og:image` (+alt), `twitter:card=summary_large_image` (+title/description/image/alt) on all 26 pages, all matching `<title>`/description. Missing: `og:site_name`, `og:image:width/height`, `og:locale:alternate`, `twitter:site` (no verified handle exists), branded share image, `apple-touch-icon`. See SEO-12, SEO-13, SEO-14.

### 2.4 Structured data: ready-to-paste JSON-LD (true facts only)

Rules applied: every statement below is on the site today or verifiable in the repo; no ratings, reviews, customers, awards, certifications, price, `sameAs` or social profiles (none verified exist). Place inside `<head>` as `<script type="application/ld+json">...</script>` with **only** the `type` attribute (the release scanner requires exactly that). Use the locale's own language for `description`.

**A. Organization + WebSite (all pages; shown for EN)**

```json
{
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "Organization",
      "@id": "https://neryth.com/#organization",
      "name": "Neryth",
      "url": "https://neryth.com/",
      "logo": "https://neryth.com/assets/favicon-512.569530f86b.png",
      "description": "Maintenance management software for ships, fleets and industrial sites, built maritime first.",
      "email": "support.neryth@gmail.com",
      "address": { "@type": "PostalAddress", "addressCountry": "TR" },
      "founder": [
        { "@type": "Person", "name": "Kaan Tufan", "jobTitle": "Co-founder, Product and Engineering" },
        { "@type": "Person", "name": "Berk Akçakaya", "jobTitle": "Co-founder, Marketing and Growth" }
      ]
    },
    {
      "@type": "WebSite",
      "@id": "https://neryth.com/#website",
      "url": "https://neryth.com/",
      "name": "Neryth",
      "inLanguage": ["tr", "en"],
      "publisher": { "@id": "https://neryth.com/#organization" }
    }
  ]
}
```

Notes: names and roles are already public on `/en/about/`. Swap `email` for the domain mailbox when it exists (SEO-19). No `SearchAction` because the site has no search.

**B. SoftwareApplication (product page `/en/product/`, `/tr/urun/`; later the maritime page)**

```json
{
  "@context": "https://schema.org",
  "@type": "SoftwareApplication",
  "@id": "https://neryth.com/#software",
  "name": "Neryth",
  "url": "https://neryth.com/en/product/",
  "applicationCategory": "BusinessApplication",
  "operatingSystem": "Web browser",
  "inLanguage": ["tr", "en"],
  "description": "Web-based maintenance management software: jobs, planned maintenance by calendar and running hours, checklists, spare parts and purchasing, certificates and class survey tracking, for ships and other industrial sites.",
  "featureList": [
    "Work orders (jobs) with checklists, photos and measurement entries",
    "Planned maintenance by calendar interval and manually entered running hours",
    "Spare parts inventory, suppliers, material requests and purchase orders",
    "Certificate tracking with expiry and endorsement dates",
    "Class survey scheduling by classification society and survey type",
    "Compliance requirement and evidence records",
    "Personnel and rank management; QR codes for equipment",
    "Reports with CSV export"
  ],
  "publisher": { "@id": "https://neryth.com/#organization" }
}
```

Notes: no `offers` (public prices do not exist; the evaluation currency is not stated publicly) and no `aggregateRating` (no reviews exist and none may be invented), so Google will not show a rich result; the value is entity clarity. "Reports with CSV export" is safe; do **not** add "PDF" until confirmed (the V7.5 audit listed a PDF button as a pending item). Each `featureList` line maps to a route or model: `workOrders`, `checklists`, `maintenancePhotos`, `measurements`, `pmThresholds`/`runningHours`, `inventory`/`suppliers`/`materialRequests`/`purchaseOrders`, `Certificate`, `Survey`+`ClassSociety`, `ComplianceFramework`/`ComplianceCheck`, `personnel`/`ranks`/`qrCodes`, `reports`.

**C. BreadcrumbList (inner pages; example `/en/product/`)**

```json
{
  "@context": "https://schema.org",
  "@type": "BreadcrumbList",
  "itemListElement": [
    { "@type": "ListItem", "position": 1, "name": "Neryth", "item": "https://neryth.com/en/" },
    { "@type": "ListItem", "position": 2, "name": "Product", "item": "https://neryth.com/en/product/" }
  ]
}
```

Generate per page from the `ROUTES` table in `config.mjs` (TR names for `/tr/`). Visible breadcrumbs are not required by Google for this markup but are a good UX addition on guide pages.

**D. FAQPage (only where the Q and A are visible text on that page; example from the pricing page)**

```json
{
  "@context": "https://schema.org",
  "@type": "FAQPage",
  "mainEntity": [
    {
      "@type": "Question",
      "name": "Does an Evaluation request activate immediately?",
      "acceptedAnswer": { "@type": "Answer", "text": "No. Administrator approval is required after email verification. No card is requested and there is no automatic renewal." }
    },
    {
      "@type": "Question",
      "name": "Can I move to a paid plan?",
      "acceptedAnswer": { "@type": "Answer", "text": "Not yet. Paid subscriptions, payment and checkout are not active in this release; pricing will be announced later." }
    }
  ]
}
```

Caveat: since 2023 Google shows FAQ rich results mainly for government and health sites, so do not expect a SERP feature. Priority is low; it still helps machine readers. Text must match the visible answer exactly.

Validity check performed: all four blocks are valid JSON (parsed mentally against the release scanner's `JSON.parse` requirement); re-run through `release-check` and Google's Rich Results Test after adding.

### 2.5 CSP, analytics and structured-data compatibility

Live CSP: `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; manifest-src 'self'` (`Caddyfile:126`).

- JSON-LD: not affected (data block, not executed).
- Anything third party is blocked: GA4/GTM, Google Ads tag, LinkedIn Insight, Meta Pixel, Hotjar, Clarity, Calendly/HubSpot embeds, Turnstile, Cloudflare Web Analytics beacon (note: the **app** CSP already allows `static.cloudflareinsights.com`, `challenges.cloudflare.com` and Sentry, `Caddyfile:369`, so the landing is deliberately stricter than the app).
- `form-action 'none'` and no `<form>` allowed by `release-check.mjs`: a contact form requires a deliberate policy change (CRO-01).
- No `media-src`: falls back to `default-src 'none'`, so self-hosted product video needs `media-src 'self'`.
- CSP-friendly measurement options are in section 5.5 (edge analytics needs no CSP change; a first-party reverse-proxied script needs none either).

### 2.6 Language strategy and hreflang assessment

- Structure: `/tr/...` and `/en/...` parallel trees, Turkish slugs for TR (`/tr/urun/`), English slugs for EN. This is a sound subdirectory strategy; Turkish and English are not duplicates (different language, different slug).
- Canonical: each locale page canonicals to itself; the other locale is in `hreflang`. Reciprocal, self-referencing, absolute URLs: correct on all 26 pages.
- Duplicate-content risk: low between locales. Real risk is the in-page bilingual DOM (SEO-05) and the root duplicate `/landing.html` (SEO-07).
- Gap: `x-default` and the gateway (SEO-07). Recommendation: `x-default` = `/en/` unless the owner wants a true selector page that is indexable and self-canonical.
- Future pages must keep strict pairs; every new TR/EN page needs its counterpart in `ROUTES`, the sitemap, and seo-check.

### 2.7 Safe-now fix list (repo only, no infra access, no copy approval needed except where noted)

1. `scripts/landing/templates/v61-layout.mjs`: add JSON-LD (SEO-02); locale-aware `alt`/`aria-label` (SEO-06); `og:site_name`, `og:image:width/height`, `og:locale:alternate` (SEO-12); `icon` PNG and `apple-touch-icon` (SEO-13); `x-default` target (SEO-07).
2. `scripts/landing/v61-source/pages/{home,product,solutions,pricing}.html`: Turkish alts to bilingual-aware, add `width`/`height` to the 12 sector images, move `fetchpriority="high"` to the true first-viewport image (SEO-06, SEO-15); locale-neutral anchor ids (SEO-21).
3. `scripts/landing/config.mjs` `V61_PAGES` (lines 68-110): new titles and descriptions (SEO-01) after owner copy approval.
4. `scripts/landing/build.mjs` and `scripts/landing/seo-check.mjs`: sitemap `lastmod` + `xhtml:link` alternates; assertions updated (SEO-08); neutral manifest (SEO-14).
5. `scripts/landing/performance-budget.mjs`: measure shipped files rather than `home-hero-*` (SEO-15).

Needs owner decision or access: Caddyfile and Cloudflare (SEO-03, SEO-04, SEO-10, SEO-11, SEO-18, SEO-07 server redirect), Search Console/Bing and DNS (SEO-09), media approval (SEO-12, SEO-15), domain mailbox and legal wording (SEO-19), CWV measurement (SEO-17).

## 3. Part 2: Content and positioning

### 3.1 Does the site answer the six basic questions?

| Question | EN | TR | Verdict |
|---|---|---|---|
| What is Neryth? | "Neryth is a workspace where maintenance work is planned, completed in the field and reviewed afterwards." | "Neryth, bakım işlerinin planlandığı, sahada tamamlandığı ve sonradan gözden geçirildiği bir çalışma alanıdır." | Category is undefined. "Workspace" could be Notion. No mention of CMMS, PMS, vessels, work orders. |
| Who is it for? | "For teams that want to manage maintenance work in a shared workspace." (Resources FAQ) | same idea | Any team. No role, no industry, no fleet size. |
| What problem? | "Maintenance records stay visible across teams." "Reduces unnecessary complexity." | "Ekiplerin önemli işe odaklanmasına yardımcı olur." | No problem stated (missed intervals, lapsed certificates, spares not on board, audit scramble). |
| Core capabilities | Home: "Planning / Field / Visibility". Product: four flows (Planning, Field, Team, Visibility), one line each. | same | Generic labels; real capabilities (running-hour triggers, checklists with photos, spares, certificates, class surveys, compliance records) are not named on the home page. |
| Why choose it? | "Three differences": "Built with your sector in mind", "Connects field and office work", "Reduces unnecessary complexity". | "Sektörünüzü tanır", "Saha ile ofisi birleştirir", "Gereksiz karmaşayı azaltır". | Every vendor says this. Not provable, not specific. |
| Next step? | Hero: "Request a conversation" (mailto via contact page) and "Explore Neryth"; Pricing page: "Request an evaluation" (app register). | "Görüşme isteyin" / "Ürünü inceleyin" | Two different CTAs on two pages; the strongest one (cardless 30-day evaluation) is not on the home page. |

### 3.2 Specific problems, with quotes

- **Vague and generic:** "Maintenance operations shaped around your sector." (older `en.mjs` hero) and the live "A shared workspace for maintenance work." Neither names a user, asset or outcome.
- **Jargon-light but meaning-light:** the three sections "Planning, Field, Visibility" repeat on Home (meta-strip), Product (four flows), Resources (three steps), Solutions (labels "Calendar", "Checklist", "Load", "Flow", "Order"). Repetition without added information.
- **Over-claim risk (see 3.8):** "Built with your sector in mind" / "Sektörünüzü tanır" is true for maritime, partly for aviation, energy and water, and mostly terminology and defaults for manufacturing, facility, telecom, agriculture and construction.
- **Dilution:** the nav, the home "Sector index" (11 tiles incl. "General"), and `/solutions/` give maritime the same weight as agriculture. The only maritime-first element is a decorative band captioned "Maritime". The business goal is maritime.
- **TR naturalness issues:** "Evaluation" left in English inside Turkish prose ("30 günlük Evaluation kart istemez", `fiyatlandirma`), plus "checkout", "onboarding", "Starter, Team" untranslated; "Aktif operasyon alanı" is a calque of "active operational site"; "Saha" (field) is generic where a maritime reader says "gemide". "Görüşme isteyin" is acceptable but cold; "Tanıtım görüşmesi talep edin" or "Geminiz için görüşme ayarlayın" reads more like a vendor Turkish buyers recognise. (The copy gate bans the word "demo", `release-check.mjs:46`; "tanıtım/walkthrough" is the compliant alternative. Consider whether banning a standard B2B term is worth the SEO cost.)
- **Constraint to respect:** `release-check.mjs` also blocks provider/stack words (`OpenAI`, `GPT`, `LLM`, `RAG`, `pgvector`, `Prisma`, `Redis`, `JWT`, `RBAC`), exact sector counts ("11 sectors"), prose dashes and "demo/synthetic/sample" disclaimers. The rewrites below comply with all of these.

### 3.3 Positioning statement

- **EN:** Neryth is planned-maintenance software for ship managers and owners: one workspace for jobs, calendar and running-hour maintenance, spare parts, certificates and class surveys on every vessel, built maritime first and available in Turkish and English.
- **TR:** Neryth, gemi işletmecileri ve armatörler için planlı bakım yazılımıdır: her gemide işleri, takvim ve çalışma saatine dayalı bakımı, yedek parçayı, sertifikaları ve klas sörveylerini tek çalışma alanında toplar; önce denizcilik için geliştirildi, Türkçe ve İngilizce kullanılabilir.

What it deliberately does not say: class approved, ISM certified, sensor/IoT, predictive failure detection, ERP/accounting, crewing/payroll, or customer counts.

### 3.4 Messaging hierarchy

1. **Promise (one line):** Know what is due on every vessel, close the job properly, and keep the record in one place.
2. **Three pillars:**
   - *Know what is due:* planned maintenance by calendar and running hours; certificates with expiry and endorsement; class surveys by society and type.
   - *Close the job properly:* jobs with checklists, photos and measurements; spares, requests and purchase orders linked to the work; handover between crews.
   - *Be ready when someone asks:* equipment history, compliance requirement and evidence records, reports.
3. **Proof (only what exists):** the features above; Turkish and English interface; two-factor authentication; 30-day cardless evaluation; published DPA and security contact; named founders.
4. **Risk reducers:** cardless evaluation; plain statement of scope ("not a class-approved PMS today"); no sensors needed.
5. **Single CTA family:** "Start a 30-day evaluation" (self-serve) with "Request a walkthrough" as the secondary.

### 3.5 Rewritten homepage copy (EN and TR)

Every capability below maps to a verified route or model (see section 2.4B). Items marked **[verify]** must be confirmed with the owner before publishing.

**HERO**

| | EN | TR |
|---|---|---|
| Eyebrow | Planned maintenance for ships | Gemiler için planlı bakım |
| H1 | Planned maintenance for every vessel, in one workspace. | Her gemi için planlı bakım, tek çalışma alanında. |
| Subhead | Neryth keeps jobs, calendar and running-hour maintenance, spare parts, certificates and class surveys together for each ship, so the superintendent, the engineers on board and the office work from the same record. | Neryth, her gemide işleri, takvim ve çalışma saatine dayalı bakımı, yedek parçayı, sertifikaları ve klas sörveylerini bir arada tutar; teknik müdür, gemideki mühendisler ve ofis aynı kayıt üzerinden çalışır. |
| Primary CTA | Start a 30-day evaluation | 30 günlük değerlendirmeyi başlatın |
| Secondary CTA | Request a walkthrough | Tanıtım görüşmesi isteyin |
| Micro-line | No card. Turkish and English interface. Evaluation requests are reviewed after email verification. | Kart gerekmez. Türkçe ve İngilizce arayüz. Değerlendirme başvuruları e-posta doğrulamasından sonra incelenir. |

(Primary CTA target: `https://app.neryth.com/register`, already used on the pricing page. Secondary: contact page; see CRO-01 for the form question.)

**CAPABILITY BLOCKS (5)**

1. **Planned maintenance by calendar and running hours** (verified: `pmThresholds`, `RunningHoursLog`, calendar)
   - EN: Set intervals by date or by running hours. Hours are entered by the crew, so no sensors or extra hardware are needed. Neryth builds the maintenance calendar and shows what is coming due and what is late.
   - TR: Aralıkları tarihe veya çalışma saatine göre tanımlayın. Saatleri personel girer; sensör ya da ek donanım gerekmez. Neryth bakım takvimini oluşturur, yaklaşan ve geciken işleri gösterir.
2. **Jobs with checklists and photos** (verified: `workOrders`, `checklists`, `maintenancePhotos`, `measurements`, `workOrderComments`, `shifts`)
   - EN: Assign jobs, work through checklists, attach photos and readings, and keep the history with the equipment, including at crew handover.
   - TR: İşleri atayın, kontrol listelerini tamamlayın, fotoğraf ve ölçüm ekleyin; geçmiş ekipmanla birlikte durur, vardiya ve personel devrinde de kaybolmaz.
3. **Spare parts, suppliers and purchasing** (verified: `inventory`, `bom`, `suppliers`, `materialRequests`, `purchaseOrders`)
   - EN: Track parts and stock levels, link spares to equipment, raise material requests and purchase orders, and book received goods back into stock.
   - TR: Parça ve stok seviyelerini izleyin, yedek parçayı ekipmana bağlayın, malzeme talebi ve satın alma siparişi oluşturun, gelen malzemeyi stoğa işleyin.
4. **Certificates and class surveys** (verified: `Certificate` with statutory/class/flag/P&I categories and endorsement dates; `Survey` with `ClassSociety` including Türk Loydu and survey types such as annual, intermediate, special)
   - EN: Keep statutory, class and flag certificates with expiry and endorsement dates, and schedule class surveys by society and survey type, with findings and documents attached.
   - TR: Yasal, klas ve bayrak sertifikalarını bitiş ve vize tarihleriyle tutun; klas sörveylerini kuruluşa ve sörvey türüne göre planlayın, bulgu ve belgeleri ekleyin.
5. **Compliance records and reports** (verified: `ComplianceFramework`/`ComplianceCheck` with evidence and review dates, `reports` CSV) **[verify that ISM/SOLAS/MARPOL/MLC framework content is pre-seeded and not empty, otherwise say "record requirements you define"]**
   - EN: Record requirements and evidence against the frameworks your company works to, such as ISM, SOLAS, MARPOL and MLC, and export reports for the office.
   - TR: Şirketinizin çalıştığı çerçevelere karşı, örneğin ISM, SOLAS, MARPOL ve MLC, gereklilikleri ve kanıtları kaydedin; ofis için raporları dışa aktarın.

**HOW IT WORKS (3 steps)**

1. EN: Add your vessels and equipment. / TR: Gemilerinizi ve ekipmanlarınızı ekleyin.
2. EN: Set maintenance intervals, certificate dates and surveys. / TR: Bakım aralıklarını, sertifika tarihlerini ve sörveyleri tanımlayın.
3. EN: The crew completes jobs on board; the office sees status, delays and history. / TR: Personel işleri gemide tamamlar; ofis durumu, gecikmeleri ve geçmişi görür.

**WHO IT IS FOR**

- EN: Technical managers and superintendents running planned maintenance across a small or mid-sized fleet. Chief engineers and engineers who close the jobs. Owners and DPAs who need certificates, surveys and requirements in one place. One company can also manage a shore workshop or yard next to its vessels.
- TR: Küçük ve orta ölçekli bir filoda planlı bakımı yürüten teknik müdürler ve süperintendanlar. İşleri kapatan başmühendisler ve mühendisler. Sertifika, sörvey ve gereklilikleri tek yerde görmek isteyen armatörler ve atanmış kişiler (DPA). Aynı şirket, gemilerinin yanında bir atölye veya tersane sahasını da yönetebilir.
- (The "one company, mixed sites" claim is verified: facility-level sector assignment, `V6 model`.)

**TRUST (truthful; there are no customers or logos to show, and none should be implied)**

- EN: Built by a small team in Türkiye; the two founders are named on the About page. You can test with your own vessel in a free 30-day evaluation, with no card. Two-factor authentication is available. Our data processing addendum and security contact are public. Neryth is a record-keeping tool; it is not a class-approved PMS today, and your safety management system and class rules still decide how you maintain.
- TR: Türkiye'de küçük bir ekip tarafından geliştirilir; iki kurucu Hakkımızda sayfasında adıyla yer alır. Kendi geminizle 30 günlük ücretsiz değerlendirmede, kart olmadan deneyebilirsiniz. İki faktörlü doğrulama kullanılabilir. Veri işleme eki ve güvenlik iletişim bilgisi herkese açıktır. Neryth bir kayıt tutma aracıdır; bugün klas onaylı bir PMS değildir, bakımın nasıl yürütüleceğini güvenlik yönetim sisteminiz ve klas kuralları belirler.
- Add logos, quotes or numbers only after a real customer approves in writing. Do not publish placeholders.

**FAQ (7 real buyer questions)**

1. *Is Neryth a class-approved planned maintenance system?* / *Neryth klas onaylı bir planlı bakım sistemi mi?*
   - EN: No. Neryth does not hold class society type approval today. It records your maintenance, surveys and certificates. If your class or flag expects an approved PMS, agree the acceptance route with your society first; we will tell you plainly where we stand.
   - TR: Hayır. Neryth bugün klas kuruluşu tip onayına sahip değildir. Bakımınızı, sörveylerinizi ve sertifikalarınızı kaydeder. Klas veya bayrağınız onaylı PMS bekliyorsa, kabul yolunu önce klas kuruluşunuzla netleştirin; durumumuzu size açıkça söyleriz.
2. *Does it work without a connection on board?* / *Gemide bağlantı olmadan çalışır mı?* **[verify]**
   - EN: Offline support is limited today. Tell us how connected your vessels are and we will say exactly what works without a link before you commit.
   - TR: Çevrimdışı destek bugün sınırlıdır. Gemilerinizin bağlantı durumunu anlatın; taahhüt vermeden önce bağlantısız neyin çalıştığını net söyleriz.
3. *Do we need sensors or extra hardware?* / *Sensör veya ek donanım gerekir mi?*
   - EN: No. Running hours and readings are entered by your crew.
   - TR: Hayır. Çalışma saatlerini ve ölçümleri personeliniz girer.
4. *Can we manage several vessels and a shore site in one account?* / *Birden fazla gemiyi ve bir kara tesisini tek hesapta yönetebilir miyim?*
   - EN: Yes. Each vessel or site is managed on its own, with its own terminology, inside one company.
   - TR: Evet. Her gemi veya tesis kendi terminolojisiyle, tek şirket altında ayrı yönetilir.
5. *How does the evaluation work?* / *Değerlendirme nasıl işliyor?*
   - EN: It runs 30 days with no card and no automatic renewal, for one vessel or site and two users. After you verify your email, our team reviews the request before activation.
   - TR: Kart istenmez, otomatik yenileme yoktur; bir gemi veya tesis ve iki kullanıcıyla 30 gün sürer. E-postanızı doğruladıktan sonra ekibimiz başvuruyu inceler ve etkinleştirir.
6. *What does it cost?* / *Ne kadar?*
   - EN: Paid plans are not open yet and prices are not published. The evaluation is free. Tell us your fleet size and we will share the plan we intend to offer. **[owner decision; see CRO-04 on pricing]**
   - TR: Ücretli paketler henüz açık değil ve fiyat yayımlanmadı. Değerlendirme ücretsizdir. Filo büyüklüğünüzü paylaşın, sunmayı planladığımız paketi iletelim.
7. *Who is behind Neryth and in which languages is support offered?* / *Neryth'in arkasında kim var, destek hangi dillerde?*
   - EN: Two founders in Türkiye, named on the About page. Support is in Turkish and English.
   - TR: Türkiye'deki iki kurucu, Hakkımızda sayfasında adıyla yer alır. Destek Türkçe ve İngilizcedir. **[verify support languages]**

(A "Can we import our Excel or existing PMS data?" question is the first one buyers ask; add it only after the owner confirms what import exists.)

**CLOSING CTA**

- EN: Test it on your own vessel. Start a 30-day evaluation, or ask for a walkthrough and tell us about your fleet.
- TR: Kendi geminizde deneyin. 30 günlük değerlendirmeyi başlatın ya da tanıtım görüşmesi isteyin ve filonuzu anlatın.

### 3.6 Proposed titles and meta descriptions (EN and TR)

Constraints applied: no "demo", no dashes, no provider names, no "11 sectors". Titles at most 60 chars; descriptions 120 to 160 chars. Lengths are character counts I verified.

| Page | Locale | Title | Description |
|---|---|---|---|
| Home | EN | `Neryth \| Planned maintenance software for ships` (47) | `Plan maintenance by calendar and running hours, track class surveys and certificates, and manage spares per vessel. Start a 30-day evaluation.` (142) |
| Home | TR | `Neryth \| Gemiler için planlı bakım yazılımı` (43) | `Bakımı takvime ve çalışma saatine göre planlayın; klas sörveylerini, sertifikaları ve yedek parçayı gemi bazında yönetin. 30 günlük değerlendirme başlatın.` (155) |
| Product | EN | `Ship maintenance software features \| Neryth` (43) | `Jobs, planned maintenance, checklists, spares, certificates and class surveys in one workspace for technical teams on board and ashore.` (135) |
| Product | TR | `Gemi bakım yazılımı özellikleri \| Neryth` (40) | `İş emirleri, planlı bakım, kontrol listeleri, yedek parça, sertifika ve klas sörvey takibi; gemideki ve ofisteki teknik ekip için tek çalışma alanında.` (151) |
| Solutions | EN | `Maritime and other sectors \| Neryth` (35) | `Neryth is built maritime first. See how vessels, yards and other industrial sites run planned maintenance in one workspace.` (123) |
| Solutions | TR | `Denizcilik ve diğer sektörler \| Neryth` (38) | `Neryth önce denizcilik için geliştirildi. Gemilerin, tersanelerin ve diğer endüstriyel tesislerin planlı bakımı tek çalışma alanında.` (133) |
| Pricing | EN | `Pricing and 30-day evaluation \| Neryth` (38) | `Start a cardless 30-day evaluation with one vessel or site. Paid plans are not open yet; compare the limits of each planned tier.` (129) |
| Pricing | TR | `Fiyatlandırma ve 30 günlük değerlendirme \| Neryth` (49) | `Bir gemi veya tesisle kartsız 30 günlük değerlendirme başlatın. Ücretli paketler henüz açık değil; planlanan paketlerin limitlerini karşılaştırın.` (146) |
| Resources | EN | `Guides for ship maintenance teams \| Neryth` (42) | `Practical guides on planned maintenance, ISM Code maintenance records, class surveys and spare parts for ship managers.` (119) |
| Resources | TR | `Gemi bakım ekipleri için rehberler \| Neryth` (43) | `Planlı bakım, ISM Kodu bakım kayıtları, klas sörveyleri ve yedek parça yönetimi üzerine gemi işletmecileri için pratik rehberler.` (129) |
| About | EN | `About Neryth \| Maintenance software team` (40) | `Neryth is built by a small team in Türkiye to give technical teams a clearer record of maintenance work on vessels and ashore.` (126) |
| About | TR | `Hakkımızda \| Neryth bakım yazılımı ekibi` (40) | `Neryth, Türkiye'de küçük bir ekip tarafından, teknik ekiplere gemide ve karada yapılan bakım işlerinin net bir kaydını sunmak için geliştiriliyor.` (146) |
| Contact | EN | `Contact \| Request a walkthrough \| Neryth` (40) | `Tell us about your fleet and current maintenance process. We reply with a walkthrough or a 30-day evaluation, whichever fits.` (125) |
| Contact | TR | `İletişim \| Tanıtım görüşmesi isteyin \| Neryth` (45) | `Filonuzu ve mevcut bakım sürecinizi anlatın. Size uygun olana göre bir tanıtım görüşmesi ya da 30 günlük değerlendirme ile dönelim.` (131) |

H1 proposals for inner pages: Product `Planned maintenance, jobs and spares for every vessel` / `Her gemi için planlı bakım, iş emirleri ve yedek parça`; Solutions `Built maritime first, usable across industrial sites` / `Önce denizcilik için, endüstriyel tesislerde de kullanılabilir`; Pricing keep current (it is clear) but swap "operation site" for "vessel or site"; Contact `Tell us about your fleet` / `Filonuzu anlatın`.

### 3.7 Maritime-first versus diluted: recommendation

- Make maritime the home page's frame and the first (and only expanded) sector on `/solutions/`. Collapse the other ten sectors into one "Also used at industrial sites" section with plain-text links (no ten equal tiles).
- Keep the multi-sector capability as a **second** message ("a yard, workshop or plant can sit in the same company"), because it is a real differentiator against marine-only suites and Turkish factory-only CMMS.
- Do not publish "11 sectors" (gate-blocked and not helpful) and do not promise sector-specific functionality beyond what the presets contain (3.8).

### 3.8 Unsubstantiated or at-risk claims on the current public site

No certification, ISO/SOC, class approval, customer logo, testimonial or usage number appears anywhere on the public site (`PUBLIC_CLAIMS` is empty; grep for DNV/ISO/SOC/Lloyd found none). Risks that remain:

1. **"Built with your sector in mind" / "Sektörünüzü tanır"** (home "01 SECTOR"). `sectorPresets.ts` gives only terminology, default facility and maintenance types for Manufacturing, Facility Management, Telecommunications, Agriculture and Construction. Maritime alone has FLEET, CERTIFICATES, SURVEYS, COMPLIANCE; Aviation has FLEET/CERTIFICATES/COMPLIANCE; Energy and Water have CERTIFICATES/COMPLIANCE; Transportation has FLEET. `V7.5_FEATURE_AUDIT.md` also notes the API does not enforce sector feature gating. Medium risk.
2. **Per-sector bullets on `/solutions/`** such as Aviation "Pre flight checklists gathered into one flow", Manufacturing "Line stoppages and planned maintenance followed side by side", Telecommunications "Visit records kept together with the location", Agriculture "Equipment maintenance that flexes with the season": these read as sector features, but the product has generic checklists, work orders and running hours, not sector-specific flows. Rephrase to what the product actually does (a generic job and checklist module with sector terminology).
3. **Hero and sector imagery.** Photos are AI-atmospheric and "representative" per `landing-brand-spec.md`; the release checklist records media review as `hold`. Images such as "Gemi güvertesinde saha kontrolü" (product page alt) can be read as real customer sites. Confirm approval and keep the "representative" principle visible.
4. **Internal marketing documents contain stale claims that must not migrate into public copy**: `docs/marketing/neryth_vs_maintainx.html` ("PWA + offline sync", "Zapier", "ClassNK, RINA support" as integrations), `NERYTH_COMPETITIVE_ANALYSIS_REPORT.html` ("15 sektör", "25 tam çalışan modül", PO/RAG listed as missing), `neryth_vs_maintainx` "Class society integration". `V7.5_FEATURE_AUDIT.md` itself flags the Zapier mention as unfounded.
5. **Mobile/offline:** `mobile/README.md` describes an Expo development-build with a *scoped* offline queue; I found no evidence of a store release. Do not advertise a mobile app or "works offline at sea" until released and tested; use the limited-offline FAQ wording above.
6. **"Predictive" and "AI":** the pricing table exposes "AI-assisted actions" limits (consistent with `shared/commercial/catalog.mjs`). `V7.5_FEATURE_AUDIT.md` describes predictive AI v1 as heuristic, and the AI manual assistant as retrieval over uploaded manuals. Describe as "assistant that answers from your uploaded manuals" only after confirming the status; do not say "predicts failures".
7. **Pricing drift:** the public catalog (`catalog.mjs`: Starter/Team/Pro/Enterprise, price null, per active facility) and `docs/business/2026-08-24-...` (USD 45/100/180 per facility) conflict with `docs/business/2026-08-23-maritime-pricing-paddle-tax-model.md` (Core/Complete/Fleet, EUR 149/249 per active vessel). Public site follows the first. Not a public over-claim, but a GTM inconsistency (CRO-04).
8. **Evaluation capacity vs reality:** "2 operational users" per evaluation (`catalog.mjs`) cannot represent a vessel crew plus superintendent; promising "evaluate with your vessel" without raising the limit invites a bad trial.

## 4. Part 3: Keyword and search-intent research

### 4.1 What was searched and what it shows

SERP observations (WebSearch, US locale, 14 Nov 2026; vendor pages are self-reported):

- **"vessel maintenance software planned maintenance system PMS ship"**: DNV ShipManager Technical, MariApps smartPAL, Kongsberg K-Fleet Maintenance, NOZZLE PMS, Navatom PMS, PRIME Marine, Fleet Rabbit (a large set of programmatic vessel-type pages: container, bulk, tug, cargo), plus Hull-specific DNV ShipManager Hull.
- **"marine PMS software class approved ..."**: class type approval is the dominant qualifier; trade-news stories on DNV type approval (CrewSmart), Helm CONNECT ClassNK, PRIME Marine Bureau Veritas, Aquator (Lloyd's Register), smartPAL (DNV); Bureau Veritas Machinery Maintenance guidance.
- **"maritime CMMS ship maintenance management system comparison"**: Navatom explainer "Maritime CMMS vs PMS", marineinspection.app, ranked listicles (Gitnux, ZipDo, WifiTalents, Worldmetrics; mostly AI-generated lists), SourceForge comparisons, horizontal CMMS (eMaint, UpKeep, Fiix, Limble, MaintainX, Infor EAM), SpecTec AMOS, Fabrico.
- **"fleet maintenance software"**: entirely road vehicles (UpKeep, Samsara, Geotab, Fleetio, Capterra, Limble, TeletracNavman). No marine results.
- **"ISM Code section 10 ... critical equipment"**: authority content (AMSA, P&I clubs such as Steamship Mutual and Britannia, IIMS, Safety4Sea, ISM Code PDF, IACS Rec 74, training providers); a few PMS vendor blogs.
- **"technical ship management software marine procurement spare parts"**: NOZZLE, MariApps smartPAL, ShipServ (marketplace), PRIME Marine, SpecTec AMOS, CODie ISMAN, LR Cloud Fleet Manager with Procureship, OneOcean.
- **Turkish queries ("gemi bakım yazılımı planlı bakım sistemi gemi", "denizcilik bakım yazılımı gemi bakım yönetimi filo bakım yönetimi")**: thin. Academic theses (YÖK açık bilim, İTÜ), a Turkish page of NOZZLE, Fabrico's Turkish blog, IFS and Siemens Turkish pages, a Uffizio guide, Bureau Veritas machinery maintenance. No Turkish-native PMS vendor appeared in this US-locale proxy, but **Caretta ERP (Istanbul-based, PMS inside a wider ERP, 500+ vessels claimed, exhibiting at Posidonia 2026 and MariMatch Europort)** exists and must be validated in a real google.com.tr SERP.
- **Market evidence on prices (from the repo, retrieved 2026-08-23, not re-verified by me):** SeaVesselManager USD 169/399/599 per vessel/month, Matasys USD 375/450, ShipManager.AI EUR 315/450; AMOS, CFARER, ABS Nautical Systems, SERTICA, TM Master, BASSnet quote-only. Third-party snippets in my searches: Helm CONNECT maintenance from USD 99 per vessel/month (G2), Navatom Starter USD 250 per ship/month (G2); treat as unverified.

### 4.2 Keyword clusters

Demand is qualitative (low/medium/high) and **must be validated in Keyword Planner and Search Console**. "Difficulty" reflects who currently ranks and the content type, not a score.

| # | Cluster (EN / TR) | Representative terms | Intent | Who ranks (observed) | Difficulty (qualitative) | Relevance to verified Neryth capability | Priority |
|---|---|---|---|---|---|---|---|
| C1 | Ship planned maintenance system (core) / gemi planlı bakım sistemi | planned maintenance system for ships, ship PMS software, marine PMS software, vessel maintenance software / gemi planlı bakım sistemi, gemi PMS yazılımı | Commercial investigation | EN: DNV ShipManager, MariApps, Kongsberg, NOZZLE, Navatom, PRIME Marine, Fleet Rabbit, listicles. TR: thin; vendor pages in English or translated (NOZZLE TR), theses | EN head terms very high; long-tail qualified ("small fleet", "tugboat", "Turkey") medium. TR low to medium (validate) | High (running-hour + calendar PM, jobs, checklists verified) | **P1** |
| C2 | Ship maintenance management software / gemi bakım yönetimi | ship maintenance management software/system, maintenance management system for vessels / gemi bakım yönetim yazılımı, gemi bakım programı | Commercial | Same vendors plus DNV/Lloyd's List articles, Arribatec Infoship | High (EN), low to medium (TR) | High | **P1** |
| C3 | Marine / maritime CMMS and CMMS vs PMS | maritime CMMS, marine CMMS, CMMS vs PMS | Informational to commercial | Navatom blog, marineinspection.app, listicles, horizontal CMMS pages | Medium | High (Neryth is CMMS-origin with maritime modules; explainer positions it honestly) | **P1** (content) |
| C4 | Running-hour based maintenance | running hours maintenance software ship, engine running hours tracking, PMS by running hours / çalışma saatine göre bakım, gemi makine çalışma saati takibi | Informational, commercial | Fleet Rabbit programmatic pages, Navatom, YMS360 | Low to medium | High (verified core) | **P1** (long-tail) |
| C5 | Class survey and certificate tracking | ship certificate tracking software, class survey tracking, survey due dates, flag state certificate management / gemi sertifika takip programı, klas sörvey takibi | Commercial, informational | Fleet Rabbit (USCG/certificate vault), Marine inspection apps, OneOcean, DNV | Medium | High (Certificate, Survey models verified; Türk Loydu in enum) | **P2** (strong wedge) |
| C6 | ISM Code maintenance (informational) | ISM Code section 10 maintenance, critical equipment list, ISM planned maintenance requirements, IACS Rec 74 / ISM Kodu bakım, kritik ekipman | Informational | AMSA, IIMS, P&I clubs, Safety4Sea, IMO text, training providers | High authority bar; template/checklist long-tail medium | Medium (supports records; Neryth does not certify compliance) | **P2** |
| C7 | Class-approved PMS | class approved PMS, DNV type approved PMS, BV approved PMS | Commercial | Vendors with approvals; trade news | High and **not winnable honestly today** | Low (no approval) | **Do not target** until approval; use as a "what to ask your class" explainer only |
| C8 | Spare parts and procurement for vessels | ship spare parts inventory software, marine procurement software, vessel purchasing / gemi yedek parça stok takibi, gemi satın alma programı | Commercial | NOZZLE, MariApps, ShipServ, PRIME Marine, CODie | Medium to high | Medium to high (inventory, BOM, suppliers, requests, POs verified) | **P3** |
| C9 | Ship management software / technical ship management | ship management software, technical ship management software | Commercial | DNV ShipManager, OneOcean, Navatom, BSM smartPAL, NOZZLE (listicles by vendors) | Very high | Low to medium (no crewing, payroll, accounting, HSEQ suite) | **P4** (avoid as primary; use in alternative pages) |
| C10 | Fleet maintenance (trucking ambiguity) | fleet maintenance software, fleet maintenance management | Commercial | 100% road vehicle vendors (UpKeep, Samsara, Geotab, Fleetio, Capterra) | Very high and wrong audience | Wrong audience unless qualified | **Avoid**; always qualify with ship/vessel; add negative keywords (truck, vehicle, DOT, trucking, car) in Ads |
| C11 | Turkish market modifiers | gemi bakım yazılımı Türkçe, denizcilik yazılımı Türkiye, armatör bakım programı, tersane bakım yazılımı | Commercial | Thin; Caretta ERP, imported vendors | Low to medium (validate) | High | **P1** (TR) |
| C12 | Horizontal CMMS Turkish | bakım yönetim yazılımı, CMMS nedir, üretim bakım yazılımı | Informational/commercial | Bakım724, Repairist, Servix, VidaMMS, PBT Pro (per internal report) | Medium; wrong buyer for the maritime goal | Medium | **P4** |

### 4.3 Keyword map

| Cluster | Target page (EN / TR) | Status | Primary term | Secondary terms | Content type |
|---|---|---|---|---|---|
| C1, C2, C11 | `/en/maritime/` / `/tr/denizcilik/` | **New** (also the Ads landing page) | planned maintenance software for ships / gemi planlı bakım yazılımı | ship maintenance management software, vessel maintenance software, marine PMS software / gemi bakım yönetimi | Commercial landing page |
| C1 | `/en/planned-maintenance-system/` / `/tr/planli-bakim-sistemi/` | **New pillar** | planned maintenance system for ships / gemi planlı bakım sistemi | PMS vs CMMS, what a PMS must record, critical equipment | Pillar guide (1,500 to 2,200 words) + CTA |
| C3 | `/en/guides/cmms-vs-pms/` / `/tr/rehber/cmms-pms-farki/` | **New** | CMMS vs PMS for ships | maritime CMMS, marine CMMS | Explainer, honest comparison |
| C4 | `/en/guides/running-hours-maintenance/` / `/tr/rehber/calisma-saati-bakim/` | **New** | running hours maintenance schedule | engine running hours tracking, PMS by running hours | Practical guide + checklist |
| C5 | `/en/guides/class-survey-certificate-tracking/` / `/tr/rehber/klas-sorvey-sertifika-takibi/` | **New** | ship certificate and class survey tracking | survey due dates, endorsements, flag state certificates | Guide + feature section |
| C6 | `/en/guides/ism-code-maintenance/` / `/tr/rehber/ism-kodu-bakim/` | **New** | ISM Code maintenance requirements | section 10, critical equipment, IACS Rec 74, records | Authoritative explainer; review by a marine engineer |
| C8 | `/en/guides/ship-spare-parts-inventory/` / `/tr/rehber/gemi-yedek-parca-stok/` | **New** | ship spare parts inventory | ROB, requisitions, purchase orders | Guide |
| C1/C9 | `/en/compare/spreadsheet-vs-pms/` / `/tr/rehber/excel-vs-pms/` | **New** | Excel vs planned maintenance system | when a spreadsheet stops working | Comparison (own-category; no competitor claims) |
| All | `/en/glossary/` / `/tr/sozluk/` | **New** | PMS, CMMS, ISM, DPA, TMSA, class survey, critical equipment, dry dock, endorsement | | Glossary (15 to 25 terms; each links to a guide) |
| Brand/product | `/en/product/` / `/tr/urun/` | Existing | Neryth ship maintenance software | features | Feature page |
| Multi-sector | `/en/solutions/` / `/tr/cozumler/` | Existing | | industrial maintenance software | Hub |
| Pricing | `/en/pricing/` / `/tr/fiyatlandirma/` | Existing | | evaluation | Pricing |
| Alternatives | `/en/alternatives/` (later) | **Defer** | "AMOS alternative", "NOZZLE alternative" | | Only after real customers/proof; publish factual, dated, referenced comparisons only; competitor trademarks in copy must be reviewed |

URL principle: parallel EN and TR trees with localised slugs, same `ROUTES` pairing and hreflang rules; new pages must be added to `config.mjs` `ROUTES`, sitemap and `seo-check`.

### 4.4 90-day content plan (small team, one marine-literate reviewer)

Capacity assumption: two founders, one writer-hat; about one asset per week in EN and TR (TR written natively, not translated). All guide content on ISM and class matters needs review by someone with real marine engineering experience, because wrong regulatory content costs credibility.

| Weeks | Deliverable | Notes |
|---|---|---|
| 1-2 | Foundation: SEO-01/02/06/12/13 fixes, new metadata, JSON-LD, Search Console/Bing, edge analytics (section 5.5) | Nothing to rank without it |
| 3-4 | `/maritime/` landing (EN + TR) with real product screenshots, FAQ and the single CTA | Also the Ads landing page |
| 5-6 | Pillar: planned maintenance system for ships (EN + TR) + "Excel vs PMS" page | Highest-intent informational query set |
| 7 | "ISM Code maintenance requirements explained" (EN + TR) | Link to authoritative sources (IMO ISM Code text, IACS Rec 74); do not claim compliance |
| 8 | "CMMS vs PMS for ships" (EN + TR) | Uses Navatom-style topic with a candid "where Neryth fits and where it does not" |
| 9 | Glossary hub, first 15 terms (EN + TR) | Programmatic but handwritten, each term with a use example |
| 10 | "Class survey and certificate tracking" guide (EN + TR) | Maps to the Survey and Certificate modules |
| 11 | "Running hours based maintenance" guide (EN + TR) | Maps to core feature |
| 12 | Review: Search Console queries, impressions, indexed pages, internal linking pass, refresh weakest page; plan next 90 days | Report non-brand impressions and clicks, not rankings |

Rules for all content: single H1, first 100 words answer the query, include a visible "last reviewed" date, link each guide to the product page and to the CTA, no invented statistics, cite IMO/IACS/P&I sources, one human reviewer for regulatory text. Do not mass-produce programmatic vessel-type pages (Fleet Rabbit's approach) until a pillar and the guides exist.

### 4.5 Competitor landscape

**Maritime PMS and ship-management incumbents (public positioning; class approvals are the vendors' claims):**

- DNV ShipManager (Technical/PMS, procurement, crewing, QHSE, Hull), type-approved by DNV.
- MariApps smartPAL (used in BSM), DNV type-approved maintenance module.
- Kongsberg K-Fleet Maintenance (type-approved, modular).
- SpecTec AMOS (about 3,000 vessels claimed), the historic reference.
- Navatom (40+ modules, cloud, PMS, crew, procurement, ISM).
- NOZZLE (cloud PMS plus procurement; Turkish pages exist).
- PRIME Marine (Bureau Veritas approved PMS claimed), OneOcean Cloud Fleet Manager, Shipnet Technical, Arribatec Infoship, CODie ISMAN, CrewSmart (DNV type approval 2021), Helm CONNECT (ClassNK recognition 2017; strong in US towing), Marine Cloud, SeaVesselManager, Matasys, ShipManager.AI, Fleet Rabbit (SEO-heavy programmatic pages), YMS360 (yacht).
- Turkey: Caretta ERP (Istanbul; PMS, HSEQ, crew, procurement, finance in one platform; claims 500+ vessels).

**Horizontal CMMS/EAM:** MaintainX, UpKeep, Fiix, Limble, eMaint, Infor EAM, IBM Maximo (historically class-approved in maritime), Fabrico, plus Turkish factory CMMS (Bakım724, Repairist, Servix, VidaMMS, PBT Pro). They appear in "maritime CMMS" listicles because the marine suite vendors do not own that query.

**Where Neryth can credibly differentiate (and where it cannot):**

| Position | Credible? | Evidence / condition |
|---|---|---|
| Turkish-first product and support, with English | Yes | Site and app are bilingual (11 UI locales per README); most imported vendors are English-only with a few translated pages |
| Mixed fleet: vessels and shore sites (yard, workshop, plant) in one company | Yes | Facility-level sector model (V6) |
| Modern web UX and fast onboarding for small and mid fleets | Plausible, needs proof | Cardless evaluation exists; no case study yet |
| Certificates, class surveys and compliance records alongside maintenance | Yes | Verified models and routes |
| Price accessibility | Hypothesis only | Internal docs place the hypothesis below public maritime corridors; no public price yet |
| Class-approved / type-approved PMS | **No** | No approval; competitors lead here. Treat as a roadmap and trust gap, ask the owner whether pursuing approval (class societies publish software type-approval schemes) is planned |
| Ship-to-shore data sync, crew management, accounting, TMSA/SIRE suites | **No** | Not in verified scope |

## 5. Part 4: CRO, Ads landing, go-to-market, measurement

### 5.1 CRO review of the live landing (EN/TR home and supporting pages)

| ID | Sev | Observation | Evidence | Recommendation |
|---|---|---|---|---|
| CRO-01 | High | **Contact is `mailto:` only, to a Gmail address.** Home CTA leads to `/en/contact/`, which offers a `mailto` button (subject mixes TR and EN: `Neryth görüşme talebi / Neryth conversation request`). Many desktop visitors have no configured mail client; there is no way to measure completion; an individual Gmail address undermines B2B credibility. Deliberate: V76 audit LS-04 and `release-check.mjs` (forbids `<form>`, CSP `form-action 'none'`). | `landing_page/en/contact/index.html:168`; `scripts/landing/mailto.mjs`; `release-check.mjs:376`; live CSP | Owner decision: add a minimal form (name, work email, company, number of vessels, current system, one free-text field), honeypot, server-side validation and rate limiting, KVKK notice, posting to a first-party endpoint (needs `form-action 'self'` and a relaxed `form` rule), confirmation page with next step. Alternative if no form: keep mailto but move to a domain mailbox and add a WhatsApp/phone link (Turkish B2B expectation) with click events counted. |
| CRO-02 | High | **No product demonstration.** Hero has decorative dashboard shapes (`Plan`, `Checks`, `Load` boxes) and AI atmospheric photos; there is no real screenshot, GIF or video of the app anywhere on the site. The brand spec forbids "fake Neryth UI", which is right, but real screenshots are not used either. | `en/index.html:41-80`; `landing-brand-spec.md` ("prohibited: fake Neryth UI") | Use 3 to 5 real screenshots of the actual app (work order with checklist, maintenance calendar, certificates and surveys list, inventory), with realistic but fictional vessel names, written alt text; later a 60 to 90 second self-hosted screen recording (needs `media-src 'self'`). Note the copy gate bans the words "demo/sample/synthetic", so the images carry the demonstration and captions must not use those words. |
| CRO-03 | High | **Value proposition and hero are generic** (see 3.1/3.2). Time to understand "this is ship maintenance software": not achievable from the hero. | hero copy | Use the section 3.5 hero. |
| CRO-04 | Medium | **Pricing page: clear limits, but no price and four "to be announced" cells.** The metric ("active operational site: vessel, facility, factory or field site") is not maritime-native; the internal maritime model uses "per active vessel". Evaluation allows 2 users, too few for a vessel crew plus superintendent. | `landing_page/en/pricing/index.html`; `shared/commercial/catalog.mjs` (`operationalUsersPerActiveFacility: 2`); `docs/business/2026-08-23-*.md` | Owner decisions: (a) publish an indicative per-vessel range or "pilot price" when paid plans open; (b) raise evaluation users for vessel pilots; (c) reconcile the two internal pricing models before any public number. Keep "no card, no auto-renewal" prominent. |
| CRO-05 | Medium | **CTA placement and wording.** Home: "Request a conversation" (accent) plus "Explore Neryth". The best conversion path (cardless evaluation) appears only on the Pricing page. "Request a conversation" sets no expectation (who calls, how long, what to prepare). Nav shows both "Log in" and the accent CTA. | `en/index.html:61-65,119-123` | One primary CTA per section: "Start a 30-day evaluation"; secondary "Request a walkthrough (20 minutes)"; state the response time only if it is true. Move "Log in" to a smaller text link. |
| CRO-06 | Medium | **Trust signals are absent or weak.** No customers (cannot be invented), no pilots named, founders named without photo or LinkedIn, individual-operator legal identity, Gmail address, no security overview page beyond the disclosure policy. | About page; legal pages | Add founder photos and LinkedIn links (owner supplies), domain mailbox, Turkish company details when a legal entity exists, a plain "what we are and are not" box (includes "not class-approved today"), and one real pilot quote only with written approval. |
| CRO-07 | Medium | **Evaluation friction.** Email verification plus administrator approval, no stated turnaround; "no login session before approval". Good for abuse control, but a buyer who signs up and hears nothing for a day is lost. | `pricing` page FAQ | Promise and meet a response time (for example "within one business day", only if staffed), send an acknowledgement email, offer a calendar link to speed up approval for qualified fleets. |
| CRO-08 | Low-Med | **Mobile experience.** Viewport and 44 px controls are specified in the spec; no horizontal overflow reported in V76 browser audits; the pricing table scrolls horizontally with a hint. Heavy scroll-driven motion and parallax may hurt low-end Android performance; not measured. | `V76_LANDING_BROWSER_UI_UX_AUDIT.md`; code | Test on a mid-range Android on 4G; keep the existing reduced-motion path. |
| CRO-09 | Low | **Language switch.** TR/EN switch is in the nav; good. The gateway chooses language by `navigator.language` only, with no memory (by design, no storage). | `assets/gateway.*.js` | Fine. Mention both languages in the hero micro-line. |
| CRO-10 | Low | **Turkish copy quality** issues listed in 3.2 (mixed English terms, calques). | pages | Native Turkish edit pass using the section 3.5 TR copy. |

### 5.2 Recommended Google Ads landing page structure (recommendations only; nothing is to be bought or published)

Use the new `/en/maritime/` and `/tr/denizcilik/` pages as dedicated landing pages (noindex is not needed; do not link them from the nav until stable). One page per language and per ad-group theme via headline swaps on the same template.

| Section | Content | Message-match rule |
|---|---|---|
| 1. Header | Logo, language switch, single CTA button; no main navigation | Remove escape routes |
| 2. Hero | H1 repeats the ad group keyword in plain words; one sentence outcome; CTA; micro-line "No card. 30 days. Turkish and English." | H1 contains the searched phrase |
| 3. Proof strip | Three verifiable facts: running-hour and calendar maintenance; certificates and class surveys; spares and purchasing | No numbers or logos you cannot support |
| 4. Product visual | Real screenshot matching the ad group (calendar for PMS, surveys list for surveys, inventory for spares) | |
| 5. How it works | 3 steps (3.5) | |
| 6. Capabilities | Only the 2 to 3 blocks relevant to the ad group, others collapsed | |
| 7. Fit and non-fit | "Best for 1 to 25 vessels; not a class-approved PMS today; no crewing or accounting" | Honesty improves lead quality |
| 8. Trust | Founders, DPA, security contact, evaluation terms | |
| 9. FAQ (5 to 7) | Class approval, offline, hardware, price, import, evaluation | Objection handling |
| 10. Final CTA + form | The one conversion: "Request a 30-day evaluation for one vessel" (form: name, work email, company, vessels, current system); response by email within the promised time | Single CTA, same wording as above |
| 11. Footer | Legal links only | |

Ad groups and message match (starter set; validate in Keyword Planner):

| Ad group | Example keywords (phrase/exact) | H1 on landing page | Negative keywords |
|---|---|---|---|
| EN-PMS | planned maintenance system ship, ship PMS software, marine PMS software | Planned maintenance system for ships | free, pdf, template, course, jobs, truck, vehicle, car |
| EN-Vessel | vessel maintenance software, ship maintenance management software | Vessel maintenance software your whole team can use | truck, trucking, DOT, fleet tracking, GPS |
| EN-Certificates | ship certificate tracking software, class survey tracking | Never miss a certificate or class survey on any vessel | course, training |
| EN-Spares | ship spare parts inventory software, marine procurement software | Spare parts and purchasing, linked to the job | marketplace, buy parts online |
| TR-PMS | gemi planlı bakım sistemi, gemi bakım yazılımı, gemi bakım programı | Gemi planlı bakım sistemi: her gemi için tek çalışma alanı | ücretsiz indir, pdf, tez, ödev, araç filo |
| TR-Sertifika | gemi sertifika takip programı, klas sörvey takibi | Gemi sertifikalarını ve klas sörveylerini kaçırmayın | kurs, eğitim |

Do not guess budgets or CPCs. Start with a learning budget the owner chooses, bid on exact/phrase only, geo-target Türkiye first (TR), then Greece, Cyprus and UK (EN) as a test; review search term reports weekly. Competitor-name keywords are allowed in Ads but not trademarks in ad text; review policy before use. Google Ads conversion tracking needs consent handling (5.5).

### 5.3 Initial B2B maritime marketing strategy (sized for a two-founder company)

**ICP (priority order):**

1. Tier 1: Turkish and Eastern Mediterranean ship managers and owners with about 3 to 30 vessels, still on spreadsheets, paper, or an old PMS, no dedicated IT team. (Internal market sizing cites about 2,150 Turkish-owned ships as of June 2025 from sector press; unverified by me.)
2. Tier 2: towage, offshore support, short-sea, ferry and workboat operators; ship repair yards and technical service providers.
3. Tier 3: yacht managers and superyacht technical teams (facility types include Yacht).
4. Tier 4: non-maritime pilots (facility, energy, water), opportunistic only.

**Buyer roles and what each needs:**

| Role | Needs | Message |
|---|---|---|
| Technical superintendent / technical manager (champion, daily user) | Know what is due across vessels, fewer chasing emails, cleaner records | "See what is due on every vessel in one view" |
| Fleet manager / operations manager | Fewer surprises, readiness for port and class events | "Certificates, surveys and maintenance in one calendar" |
| DPA / QHSE manager | Evidence for audits and ISM expectations | "Requirements, evidence and review dates in one place; reports for the office" (no compliance guarantee) |
| Owner / managing director (economic buyer in small companies) | Cost, risk, simple rollout | "Test on one vessel for 30 days, no card" |
| Chief engineer / engineers (influencers, end users) | Simple, fast job completion on board | "Checklists, photos and readings in a few taps" |
| Procurement / purchasing | Order trail, stock visibility | "Requests, purchase orders and stock linked to jobs" |

**Channels that work in shipping, adapted to team size:**

- **Founder-led outbound (highest return):** build a list of 100 named ship managers and owners; sources include Turkish Chamber of Shipping member lists, trade directories, the Equasis registry (free; respect its terms for commercial use), Europort Istanbul 2026 exhibitor/attendee lists, and LinkedIn. Personal messages to the technical superintendent first; offer a 20-minute walkthrough on their own vessel list. Turkish by default, English for Greek/Cypriot contacts.
- **LinkedIn:** both founders' profiles as the main publishing channel (product progress, short ISM/maintenance explainers, screenshots). Organic first; LinkedIn Ads targeting job titles (technical superintendent, technical manager, fleet manager, DPA) in Türkiye, Greece, Cyprus only after the landing page and form exist.
- **Trade media:** pitch useful explainers and a founder story to Turkish maritime outlets (for example denizbulten.com appeared in research) and to Hellenic Shipping News, Cyprus Shipping News, Safety4Sea; avoid paid advertorials until there is a customer story.
- **Events (attend as visitor first; do not exhibit this year):** Europort Istanbul ran 4 to 6 Nov 2026 (just ended; follow up with contacts, review the exhibitor list; next edition date to be confirmed). Next confirmed dates: Nor-Shipping 7 to 11 June 2027 (Lillestrøm/Oslo); SMM Hamburg 5 to 8 Sept 2028 (official); Posidonia Athens early June 2028 (unconfirmed, reported 5 to 9 June 2028). Posidonia and SMM 2026 already took place (Posidonia 1 to 5 June 2026).
- **Partnerships:** class-adjacent consultants and ISM/DPA service providers, ship agencies, marine electronics resellers, shipyards (technical service teams), P&I correspondents. A partner that manages many small vessels for owners is worth more than ten direct leads.
- **Referral loop:** each pilot customer gets an early-adopter price and in return a reference call or quote (only with their written consent).

**Pilot and evaluation offer (owner decision):**

- Offer: a 60 to 90 day design-partner pilot on one to two vessels with hands-on onboarding (equipment list entry, intervals, certificates and surveys set up by Neryth), five or more user seats, weekly check-in, and a fixed early-adopter price afterwards.
- Success criteria agreed up front: share of due jobs completed on time, certificates with correct dates, number of jobs closed with checklist and photos, time to find the history of one piece of equipment.
- Constraint: today's self-serve evaluation limits (1 site, 2 users, 25 AI assists) cannot demonstrate this; the pilot requires a manual override or a new tier.

**Turkish market versus international:**

- Turkish market first: language advantage, relationships, quick response, TRY-aware pricing, WhatsApp/phone preferences. Constraint: payments depend on Paddle as Merchant of Record (internal docs show checkout disabled and tax/finance gates open).
- International (Greece, Cyprus, UK, Northern Europe): English landing, requires proof (references, security, class acceptance answer). Treat as a second-phase test through Google Ads and LinkedIn once a pilot reference exists. Do not target large-fleet buyers where class-approved suites are a procurement requirement.

### 5.4 Pre-launch checklist to make the above executable

1. Owner decides disclosure boundary for public copy (which feature nouns are acceptable) and approves the section 3.5 text.
2. Domain mailbox (`hello@`, `security@`), WhatsApp Business or phone, Calendly-style scheduling (external page, not embedded, because of CSP).
3. Contact form and first-party endpoint decision (CRO-01).
4. Real screenshots and consent from any pilot for quotes.
5. Search Console and Bing verified, edge analytics on (5.5).
6. Evaluation capacity decision (users per vessel) and response-time promise.

### 5.5 Measurement plan

**Principle:** the site stores nothing today (V76: no analytics, no browser storage, no forms), so no consent banner is needed now. Keep it that way for as long as possible; add consent only before any non-essential tracking.

**Events and conversions** (names are a proposed convention; keep them in one tracking plan document):

| Event | Trigger | Type | Notes |
|---|---|---|---|
| `page_view` | each page | Auto | Referrer, UTM, language, path |
| `cta_click` | click on primary or secondary CTA | Micro | Property: `cta_id` (hero, nav, final), `page`, `lang` |
| `pricing_view` | `/pricing/` view | Micro | |
| `evaluation_start` | click to `app.neryth.com/register` | **Macro (lead)** | Cross-domain; also record `utm_*` into the register URL query if the app supports it |
| `evaluation_signup_completed` | server-side event in the app after email verification | **Macro** | Count in the app, not on the landing; deduplicate by user id |
| `contact_submit` | form post success (or `mailto_click` if no form) | **Macro (lead)** | `mailto_click` over-counts intent; label it so |
| `walkthrough_booked` | scheduling confirmation | **Macro** | |
| `evaluation_approved` / `first_job_created` / `week2_active` | in the app | Activation | The metrics that matter after the lead |
| `scroll_75` | 75% scroll on home/maritime/guide pages | Micro | Cookieless tools can count with a tiny first-party script |
| `outbound_login_click` | click to `/login` | Segment | Exclude existing customers from funnel analysis |
| `faq_open`, `guide_read_end` | accordion/section end | Micro | Helps content prioritisation |

**Consent (KVKK and GDPR/ePrivacy):**

- Turkish law (KVKK and the Data Protection Authority's cookie guidance) and ePrivacy/GDPR in the EU require prior consent for non-essential cookies and similar storage (analytics and advertising), with refusing as easy as accepting. Practitioner summaries also describe a narrow route for strictly first-party, anonymous, short-lived analytics; the final status of Turkish guidance is unclear in my sources, so **confirm with counsel before relying on any exemption**. The existing `/cookies` and privacy pages already say optional analytics and advertising rely on separate consent.
- Therefore: (a) while no cookies/localStorage are set and no persistent identifier is created, nothing to consent to; (b) before Google Ads/GA4/LinkedIn tags, add a consent management layer, default denied for EEA/UK/Türkiye visitors, and Consent Mode v2 for Google tags; this means loosening the CSP and updating the cookie page.
- **Cookieless option:** server-log or edge analytics and cookieless first-party tools that use no cookies, no localStorage, no cross-site identifiers and drop IP after use. They avoid the consent trigger in many interpretations but not all (some regulators read audience measurement narrowly); do not ship without counsel's sign-off on the specific tool's data flow.

**Tool choice compatible with the strict CSP** (recommendations; nothing purchased here):

| Option | CSP impact | Gives | Limits |
|---|---|---|---|
| 1. Cloudflare edge analytics (zone analytics / GraphQL), already in front of the site | None (no JS) | Pageviews, uniques (approx.), countries, referrers, status codes, bot share | No events, no conversions, no UTM breakdown beyond referrers |
| 2. Self-hosted privacy analytics (for example Umami or Plausible CE) served from `neryth.com` via a Caddy reverse-proxy path (first-party script `/stats.js`, endpoint `/stats/event`) | None if both are proxied under `'self'`; no third party | Events, UTM, goals, funnels, no cookies | Needs hosting and upkeep on the same single server; backup and security patching |
| 3. Hosted privacy analytics (EU) with proxy | CSP unchanged only if proxied under `'self'`; otherwise add its host to `script-src`/`connect-src` | Same as 2 without ops | Subscription; confirm data location in its DPA |
| 4. GA4 + Google Tag + consent mode | Requires `googletagmanager.com`, `google-analytics.com` etc. in CSP, consent banner | Ads attribution, audiences | Heavier, consent required, loosens the strict CSP; adopt only when Ads spend starts |

Recommended order: 1 now (zero cost, zero risk) plus Search Console; add 2 or 3 when the contact form exists; add 4 only when paid acquisition starts, with a CMP. For Google Ads attribution without cookies, capture `gclid` from the landing URL in the form submission (first-party, no cookie) and upload as an offline conversion; verify the current Google Ads consent and data-use requirements first.

**UTM convention** (lowercase, hyphenated, no spaces, no personal data):

| Parameter | Rule | Example |
|---|---|---|
| `utm_source` | platform | `google`, `linkedin`, `hellenic-shipping-news`, `europort-2026`, `newsletter`, `founder-dm` |
| `utm_medium` | channel type | `cpc`, `paid-social`, `organic-social`, `email`, `referral`, `event`, `outbound` |
| `utm_campaign` | goal + market + quarter | `pms-tr-2027q1`, `certificates-en-2027q1`, `europort-follow-up` |
| `utm_content` | creative or ad group | `ag-tr-pms`, `hero-screenshot`, `post-ism-guide` |
| `utm_term` | paid keyword (auto-tagged for Google Ads; manual elsewhere) | `gemi-planli-bakim-sistemi` |

Do not put UTMs on internal links. Do not pass emails or names in URLs.

**KPI definitions** (set targets only after a 4 to 6 week baseline; no benchmarks are asserted here):

| KPI | Definition | Source |
|---|---|---|
| Qualified visitors | Sessions to maritime/product/pricing/guide pages, excluding bots and `/login` clicks | Analytics |
| Lead | `evaluation_start` completed (verified email) or `contact_submit` | App + form |
| Qualified lead (SQL) | Lead from the ICP: maritime, 3 or more vessels (or intent to grow), role in buyer table, reachable work email | Manual review |
| Visit-to-lead rate | Leads / qualified visitors, by channel | |
| Lead-to-activation rate | Approved evaluations with first job created within 7 days / leads | App |
| Week-2 retention | Evaluations with 3 or more jobs created or closed in days 8 to 14 / activated | App |
| Time to first response | Lead timestamp to first human reply | Inbox/CRM |
| Cost per qualified lead | Paid spend / qualified leads (when paid starts) | Ads + CRM |
| Organic: non-brand impressions, clicks, average position by cluster | Search Console, filtered to non-brand queries | Search Console |
| Pilot conversion | Pilots that sign a paid plan or a letter of intent / pilots started | Sales log |

## 6. Consolidated recommendations in priority order

1. Rewrite metadata, hero and home copy per 3.5 and 3.6 (SEO-01, CRO-03). Maritime first.
2. Add JSON-LD (SEO-02), locale-aware alt/aria (SEO-06), social card and favicon tags (SEO-12, SEO-13).
3. Remove `no-transform` after hardening Cloudflare settings; enable compression and plan HTML edge caching with purge (SEO-03, SEO-04).
4. Verify Search Console/Bing by DNS; turn on edge analytics (SEO-09, 5.5).
5. Decide on a real contact form or at minimum a domain mailbox plus WhatsApp (CRO-01, SEO-19).
6. Fix `x-default` and root gateway semantics (SEO-07) and sitemap alternates/lastmod (SEO-08).
7. Add real screenshots (CRO-02) and a maritime landing page (section 4.3), then the 90-day content plan.
8. Reconcile pricing models and raise the evaluation capacity for vessel pilots (CRO-04, 3.8 point 7 and 8).
9. Single-language HTML per locale (SEO-05) as a planned refactor.
10. Clean up pipeline drift (SEO-22) and fix the performance budget so it measures what ships (SEO-15).

## 7. Out of scope and not verified

- Core Web Vitals and Lighthouse (not run; SEO-17).
- Real Turkish SERPs and search volumes (tooling limit).
- Whether ISM/SOLAS/MARPOL/MLC framework content is pre-seeded in production, whether a PDF report export exists, mobile app release status and the exact offline scope, evaluation approval turnaround, import capability: flagged **[verify]** where used.
- Competitor feature and price claims are vendor-reported; internal competitor docs are stale (April 2026).
- The `www` host, `.well-known` beyond `security.txt`, and Cloudflare dashboard settings were not inspected.
- External links: the public pages link only to `app.neryth.com/login` and `/register` (not fetched, per the request limits).

## 8. Sources

Live (polite GET/HEAD, 14 Nov 2026): https://neryth.com/, /en/, /tr/, /robots.txt, /sitemap.xml, /site.webmanifest, /.well-known/security.txt, /landing.html, /urun.html, /en/product, /en/product.html, /tr/urun, /EN/, /favicon.ico, /en/privacy/, /en/solutions/, /assets/site.bc39301b6c.css, /assets/hero.31c818210f.jpg, /assets/neryth-display-latin-ext.571b840666.woff2, /assets/favicon.4809a4b9c3.ico, http://neryth.com/, https://www.neryth.com/en/product/, https://app.neryth.com/ and /robots.txt, https://admin.neryth.com/ and /robots.txt.

Research (WebSearch, US locale; vendor pages are self-reported):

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
- https://www.amsa.gov.au/about/regulations-and-standards/102022-planned-maintenance-ships and https://www.steamshipmutual.com/sites/default/files/medialibrary/files/Guide%20to%20managing%20maintenance%20in%20accordance%20with%20ISM%20-%20rec74rev2%20%281%29.pdf and https://www.iims.org.uk/aamsa-effective-vessel-maintenance-can-prevent-machine-failures/ (ISM Code section 10, IACS Rec 74)
- https://posidonia-events.com/press-releases/exhibitors-press/article/159/caretta-erp-positions-its-all-in-one-platform-at-the-center-of-modern-fleet-operations-at-posidonia-2026/ (Caretta ERP)
- https://www.hellenicshippingnews.com/kongsberg-digital-to-deliver-vessel-insight-to-gungen-fleet/ (Turkish owner digitalisation)
- https://cyprusshippingnews.com/2024/09/30/columbia-group-eyes-turkish-shipping-for-growth-driving-digitalisation-and-partnerships/
- https://www.g2.com/products/helm-connect-jobs/pricing and https://www.capterra.com/p/118878/Helm-Marine-Operations/ (third-party price snippets)
- https://www.b2match.com/e/marimatch-europort-istanbul-2026 and https://maritime-professionals.com/event/europort-istanbul/ (Europort Istanbul 4 to 6 Nov 2026)
- https://nor-shipping.com/ (7 to 11 June 2027) and https://www.smm-hamburg.com/exhibit-visit/exhibit (SMM 5 to 8 Sept 2028) and https://www.seatrade-maritime.com/events/posidonia (Posidonia 2028, unconfirmed) and https://www.lr.org/en/events/2026/posidonia2/
- https://koksal.av.tr/?p=47358 and https://www.dataguidance.com/opinion/turkey-guidelines-cookies-applications-what-you-need and https://secureprivacy.ai/blog/turk-data-protection-authority-published-draft-cookie-guidelines (KVKK cookie guidance, practitioner summaries; status of the guidance unclear)

Repo evidence (all under the repo root): `landing_page/**`, `scripts/landing/config.mjs`, `scripts/landing/templates/{v61-layout,gateway}.mjs`, `scripts/landing/{release-check,seo-check,performance-budget,build}.mjs`, `scripts/landing/v61-source/pages/*.html`, `scripts/landing/content/{en,tr,claims}.mjs`, `Caddyfile`, `shared/commercial/catalog.mjs`, `backend/prisma/schema.prisma` (Survey, ClassSociety, Certificate, ComplianceFramework), `backend/src/config/sectorPresets.ts`, `backend/src/routes/`, `mobile/README.md`, `V7.5_FEATURE_AUDIT.md`, `docs/marketing/*`, `docs/business/*`, `docs/reports/V76_LANDING_COPY_SECURITY_AUDIT_2026-07-16.md`, `docs/reports/V7_LANDING_RELEASE_CHECKLIST.md`.
