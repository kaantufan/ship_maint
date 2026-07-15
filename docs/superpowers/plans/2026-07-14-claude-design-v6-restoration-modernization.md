# Neryth V6 Landing — Claude Design Restoration & Modernization Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Restore the visual identity of the supplied Neryth V6 landing page and modernize its interaction, responsive behavior, accessibility, performance, and trust boundaries without replacing its brand with a different landing-page concept.

**Architecture:** Treat the supplied ZIP as the visual source of truth. First reproduce the existing V6 composition and copy faithfully, then make small, reviewable improvements in the same visual system. Keep marketing pages static and progressively enhanced; keep forms, legal claims, product captures, and runtime behavior truthful and independently testable.

**Tech Stack:** Existing static HTML, CSS, and vanilla JavaScript from the V6 ZIP; self-hosted font assets; AVIF/WebP/JPEG responsive media; semantic HTML; native CSS transitions and SVG path morphing where they improve comprehension; Playwright, axe/Lighthouse, and production-CSP smoke tests.

## Global Constraints

- Source of truth: `/Users/kaantufan/Downloads/neryth landing page v6.zip`.
- Verified source SHA-256: `1189a093535853f22464326c7a1450e3ad35583b3c859662f001b3bbb7edbabd`.
- Extracted reference root: `/tmp/neryth-landing-v6/v6`.
- Preserve the V6 visual language: warm paper, amber accent, petrol/ink dark surfaces, editorial grotesk typography, technical mono labels, hairline borders, sharp corners, cinematic industrial imagery.
- This is a V6 restoration and refinement, not a replacement with a new “dashboard SaaS”, “blueprint”, “glassmorphism”, or unrelated art direction.
- Do not remove or silently rename any supplied route. Keep every existing public page reachable while the redesign is in progress.
- Do not invent customer logos, testimonials, metrics, certifications, legal facts, employee portraits, phone numbers, addresses, live product claims, or pricing tiers.
- Never expose source maps, archive files, editor backups, internal TODOs, debug panels, localStorage tweak controls, private URLs, API keys, tokens, customer data, or internal implementation notes in the public tree.
- Do not loosen production CSP to make inline scripts or Google Fonts work. Move behavior/assets to approved external files and self-host fonts.
- No fake form success. A success state is allowed only after a real approved endpoint returns a successful response; otherwise use a truthful mailto or static contact channel.
- All user-facing controls must remain keyboard usable, have an accessible name, preserve a visible focus state, and provide at least 44 × 44 CSS px hit area.
- `prefers-reduced-motion: reduce`, Save-Data, keyboard navigation, no-JavaScript navigation, slow network, image failure, and narrow mobile widths are first-class states.
- Use the exact source assets until a replacement has human approval. AI-generated images may be proposed as mood references, but no generated media becomes final brand proof without provenance and review.
- Every visual change must be checked at 360 × 800, 390 × 844, 768 × 900, 1024 × 900, 1440 × 900, and 1920 × 1080.
- Every task ends with a focused test/review and a conventional commit if this plan is executed in Git.

---

## 1. Source inventory and non-negotiable V6 identity

The ZIP contains 36 files:

- `index.html` — home page and primary brand statement.
- `urun.html` — product/modules/tour/dashboard page.
- `cozumler.html` — 11-sector directory and sector detail sections.
- `fiyatlandirma.html` — beta/pricing roadmap.
- `kaynaklar.html` — resources page.
- `hakkimizda.html` — about/founder page.
- `iletisim.html` — contact/demo page.
- `kvkk.html`, `kullanim-kosullari.html`, `cerez-politikasi.html`, `guvenlik.html`, `dpa.html` — legal/security pages requiring approval before publication.
- `assets/css/v6.css`, `pages.css`, `widgets.css`, `tour.css` — visual and interaction styles.
- `assets/js/chrome.js`, `v6.js`, `widgets.js`, `tour.js` — shared chrome, reveal/parallax, widgets, and product-tour behavior.
- `assets/img/hero.jpg`, `manifesto.jpg`, `end-frame.jpg` — global photographic bands.
- `assets/img/sectors/*.jpg` — sector media.
- `assets/founders/berk-placeholder.svg`, `kaan-placeholder.svg` — placeholders, not production portraits.

### V6 elements to preserve

1. The warm paper background and ink/petrol contrast.
2. Amber as a restrained signal/CTA color, not a neon gradient.
3. The editorial headline rhythm, especially:
   - `Bakımın dili sektörden sektöre değişir. Platform da öyle.`
   - `11 sektör · tek platform`.
4. The numbered section system and mono metadata.
5. The full-width industrial photo bands.
6. The sector index with terse domain vocabulary such as `Klas · Bayrak`, `Part-145`, `OEE`, `HVAC`, `Filo`, `Trafo`, `BTS`, `Sera`, `Vinç`, and `Pompa`.
7. The “Canlı panel” / product proof intent.
8. The dark closing frame and direct demo CTA.

### V6 elements to repair or remove from production

1. Nonce-less inline bootstrap scripts and the inline contact submit handler.
2. External Google Fonts requests; self-host only the approved font weights/subsets.
3. The `#twk` tweak/edit panel and its `postMessage('*')` protocol.
4. Form fields without `name`, `action`, or `method`, `novalidate`, and the no-op “Alındı ✓” response.
5. Placeholder WhatsApp number `905555555555`.
6. “Giriş” links that currently resolve to contact rather than an approved login URL.
7. Product mock URLs using `neryth.app` or `app.neryth.io`; use one verified approved host or label captures as static demo data.
8. Legal/security TODO comments and unverified infrastructure/certification claims.
9. Founder placeholder SVGs unless real, licensed portraits are supplied.
10. The four placeholder sector posters: `genel.jpg`, `lojistik.jpg`, `tarim.jpg`, `tesis.jpg`.
11. Baked-in decorative star/mark artifacts in photographic pixels; brand marks must be HTML/SVG overlays or removed.
12. Autoplay that changes product states before a user can finish reading.

---

## 2. Handoff brief to paste into Claude Design

Use the following text as the first instruction to Claude Design:

> You are redesigning the supplied Neryth V6 landing page, not inventing a new brand. Start from the exact ZIP at `/Users/kaantufan/Downloads/neryth landing page v6.zip` and preserve its warm industrial editorial character: `#FBF8F1` paper, `#1C1914` ink, restrained amber, petrol teal, sharp corners, numbered sections, mono metadata, and cinematic maintenance photography.
>
> First create a pixel-faithful V6 reference render for desktop and mobile. Then propose a refinement pass that removes the broken/no-op behavior and improves hierarchy, motion, accessibility, and performance while keeping the same brand. Do not replace the page with a generic SaaS dashboard, glass cards, purple gradients, oversized “AI” visuals, or an unrelated visual system.
>
> The page must communicate one idea in the first screen: Neryth adapts the language of maintenance to each sector without losing the operating record. Use the existing hero thesis and sector vocabulary. The product proof must feel like a real sanitized maintenance workflow, not a fake live tenant.
>
> Motion must explain continuity: the same signal, sector context, or work-order identity can move between hero, sector index, product proof, and closing CTA. Prefer one controlled scroll/state sequence over many unrelated reveals, parallax layers, autoplay carousels, or infinite blobs. Every motion has a static equivalent, a reduced-motion equivalent, and a keyboard/touch equivalent.
>
> Do not publish legal/security claims, customer evidence, phone numbers, addresses, or pricing facts unless supplied as approved content. If evidence is missing, use a truthful “private beta / discuss scope” message or hold the section out of the final public build.
>
> Deliver: page-by-page design frames, desktop/mobile states, component inventory, motion storyboard, media replacement brief, content map, accessibility notes, performance budget, and a red/amber/green acceptance checklist. Show exactly what stays from V6, what changes, and why.

---

## 3. Target information architecture

### Header and navigation

Desktop primary navigation:

`Ürün` · `Çözümler` · `Fiyatlandırma` · `Kaynaklar` · `Hakkımızda`

Utility actions:

- Language switch: `TR / EN` with real URL or server-rendered locale, not only localStorage.
- Login: only if the verified production login URL is provided; otherwise omit the control instead of routing it to contact.
- Demo: one direct action to the approved contact channel.

Mobile navigation:

- Preserve the V6 compact header and drawer feel.
- Use one menu button with `aria-expanded`, `aria-controls`, and an accessible label.
- Trap focus inside the open drawer, close on `Escape`, return focus to the trigger, and lock body scroll while open.
- Keep the language switch and demo CTA inside the drawer if the header cannot fit them without collision.

### Route map

| Route | Job | Required design state |
|---|---|---|
| `index.html` | Brand thesis and first conversion | Hero, photo band, sector index teaser, why Neryth, product proof teaser, closing CTA |
| `urun.html` | Explain product behavior | Module overview + finite guided tour + sanitized product proof |
| `cozumler.html` | Explain sector adaptation | 11-sector directory, deep-linkable rows, sector detail blocks |
| `fiyatlandirma.html` | Set honest beta expectations | Scope, process, what is included/not included, contact CTA |
| `kaynaklar.html` | Give evaluator next steps | Only real local/approved resources; no fake newsletter success |
| `hakkimizda.html` | Establish human/brand context | Real team facts or typographic story; no placeholder portraits |
| `iletisim.html` | Convert intent into contact | Real endpoint or mailto; no silent form success |
| legal pages | Legal/security information | Counsel-approved content only; correct language and metadata |

### Home page section contract

1. Hero thesis.
2. Photo band / operational atmosphere.
3. Sector index.
4. Three reasons / value proof.
5. Product proof / guided tour.
6. Closing CTA.
7. Footer.

Do not add a new section unless it answers a specific buyer question and can be supported by real evidence.

---

## 4. Visual system

### Color contract

Start from the supplied V6 tokens; do not replace them with a new palette:

```css
:root {
  --bg: #FBF8F1;
  --bg-2: #F4EFE3;
  --bg-3: #EDE6D6;
  --ink: #1C1914;
  --accent: #B26B12;
  --accent-2: #D98A2B;
  --teal: #0E6E89;
  --line: rgba(28, 25, 20, .12);
}
```

Adjust only failing pairs. In particular:

- Never use `--ink-45` for small body text on `--bg` without checking contrast.
- Never use `--accent` as small text unless the contrast is measured.
- Use dark ink text on amber buttons if white does not reach WCAG AA.
- Keep focus rings visible on paper, dark, and image-backed surfaces.

### Typography contract

- Keep the V6 editorial display face, but self-host only the approved family/weights.
- Keep one readable sans body face.
- Keep one mono face or system mono stack for numbers, IDs, sector metadata, and dates.
- Do not load Space Grotesk and Archivo merely for the removed tweak panel.
- Headings should be concise enough to preserve the V6 large-type rhythm in Turkish and English.
- Body copy target: 58–72 characters per line on desktop, 35–48 on mobile.
- Mono metadata may be small, but must remain at least 11px equivalent and pass contrast.

### Geometry and spacing

- Keep mostly square cards and hairline separators; avoid a blanket rounded-card redesign.
- Use `clamp()` for section padding and type.
- Preserve the V6 numbered left rail/section markers where they clarify sequence.
- Use a max content width around 1200–1280px and a readable text column around 680–760px.
- Keep photo bands full-width, but place meaningful content in a bounded caption layer.
- Avoid deep nesting of border boxes; a border should communicate a boundary, state, or evidence.

---

## 5. Page-by-page design instructions

### Home (`index.html`)

#### Hero

- Preserve the existing thesis and the two-line emphasis treatment.
- Keep the hero photo and its strong open negative space; do not move the copy into a generic centered SaaS hero.
- Make the hero CTA pair clear: primary demo/contact, secondary sector/product exploration.
- Add a short truthful meta strip such as `11 sektör ön ayarı` only if the product actually supports it.
- Show no fake logos, metrics, badges, or “trusted by” claims.

#### Photo band

- Keep `hero.jpg` as the visual reference until a higher-resolution/provenance-approved replacement exists.
- Use a controlled scale or mask transition; remove large perpetual parallax drift.
- The image must have intrinsic dimensions, responsive sources, `decoding="async"`, and `fetchpriority="high"` only when it is the actual LCP candidate.

#### Sector index

- Preserve the numbered row system and terse domain metadata.
- Add a stable target ID to every row so direct links work with JavaScript disabled.
- Hover/focus may reveal the amber arrow; keyboard focus must expose the same state.
- On mobile, keep all 11 sectors crawlable but avoid a visually endless wall: use a compact first five plus a clearly labeled “Tüm 11 sektörü gör” expansion only if the full content remains accessible.

#### Why Neryth

- Keep the three-column “why” section but shorten each point to one claim plus one evidence sentence.
- Do not claim “preconfigured” or “real-time” unless the product behavior is documented.

#### Product proof

- Retain the V6 “Canlı panel” intention but replace fake autoplay with a finite user-controlled sequence.
- Label all synthetic captures visibly as `DEMO DATA` / `SENTETİK DEMO VERİSİ`.
- Keep enough copy visible on mobile; never hide the entire explanatory column.
- If no sanitized product capture is available, use an honest labeled schematic rather than implying a live authenticated application.

#### Closing frame/footer

- Preserve the dark outro and the V6 visual punctuation.
- Make the CTA destination truthful and measurable.
- Remove the newsletter form until a real consent-aware endpoint exists; use a resource link or mailto fallback instead.

### Product (`urun.html`)

- Keep the “eight modules, one discipline” framing if the eight modules are still accurate.
- Convert the repeated module grid into three layers:
  1. a compact module map,
  2. one finite technician/manager workflow,
  3. one evidence/citation panel.
- The guided tour must expose explicit previous/next controls, progress, keyboard support, pause, and a static first frame.
- Do not auto-advance every 3–8 seconds.
- Use a single synthetic work-order identity across the sequence, for example `WO-DEMO-2041`; never use a real tenant, email, facility, or token.
- Use real product host text only when approved; otherwise label the frame as a prototype/demo schematic.

### Solutions (`cozumler.html`)

- Preserve all 11 sectors and the visible sector index.
- Keep sector-specific vocabulary from V6, but validate every term with the product/sector owner.
- Each row must have:
  - stable ID,
  - visible sector name,
  - one operational proof line,
  - 2–4 domain terms,
  - approved image or explicit text-first fallback,
  - one truthful next action.
- Do not duplicate the same generic dashboard mock 11 times.
- Use alternating image/text blocks on desktop only where the image contributes sector proof; on mobile stack copy, terms, image, CTA.
- For the four placeholder images, either supply approved real media or render a clearly typographic text-first panel. Never leave a fake “ATMOSPHERIC · FRAME 001” poster.
- Deep-link behavior must activate the selected sector without hiding content from crawlers or no-JS users.

### Pricing (`fiyatlandirma.html`)

- Keep the honest private-beta direction.
- Show what determines scope: facility count, sector context, rollout, integrations, and support boundary.
- Do not add monthly numbers, discounts, automatic renewal, “free trial”, or “coming soon” filler unless approved.
- Provide a clear mailto/contact path and response expectation only if that expectation is operationally true.

### Resources (`kaynaklar.html`)

- Keep only destinations that exist and can be opened locally or in the approved production domain.
- Replace the no-op newsletter with a real resource path or a direct contact link.
- Give each resource a title, one-sentence value, audience, and destination type.
- Avoid “soon” cards that make the site look unfinished.

### About (`hakkimizda.html`)

- Preserve the editorial story and founder intent.
- Use real names, roles, and facts only when supplied by the owner.
- If portraits are unavailable, use typography, sign-off, timeline, or artifact photography. Do not ship placeholder SVG portraits or AI faces.

### Contact (`iletisim.html`)

- Decide before design whether the page is:
  1. a real same-origin form, or
  2. a truthful email channel.
- If form: include `name`, `type`, `autocomplete`, `required`, `maxlength`, server-side validation, error summary, timeout, abort, duplicate-submit lock, privacy notice, and success only after 2xx.
- If email: remove fake fields and show a prominent `sales@neryth.com` mailto with a prefilled subject/body.
- Never show a fake WhatsApp number or “received” state that did not reach a server.

### Legal and security pages

- Keep the page structure if it helps scanning: numbered table of contents, article column, anchor links.
- Do not change legal prose as a design exercise.
- Remove TODO/editorial comments from any public build.
- Correct `lang`, title, description, canonical, and hreflang for each locale.
- Publish only counsel-approved content with a reviewer and approval date recorded outside the public HTML.

---

## 6. Scroll animation and morphing specification

The purpose of motion is to explain the maintenance workflow, not to decorate every section.

### Motion budget

- Maximum one primary scroll-driven story on the home page.
- Maximum one finite click/keyboard-driven tour on the product page.
- No infinite decorative animations outside the hero atmospheric layer.
- No motion required to read copy, navigate, submit, or discover a sector.
- Every scroll scene has a static DOM order that already contains the complete information.

### Signature story: “same record, new state”

Use one clearly synthetic record identity. The recommended state sequence is:

| State | Visual object | Transition | User meaning |
|---|---|---|---|
| Signal | amber marker beside field photo | marker draws once | a field issue is observed |
| Work order | marker becomes status line on card | SVG path morph | the issue becomes accountable work |
| Assignment | technician/role chip attaches to card | FLIP translate, no scale distortion | the right role receives it |
| Evidence | card opens to checklist/photo/meter | shared-element clip | the field record gains proof |
| Closure | status line becomes report sparkline | path morph at final state | management can verify the outcome |

Desktop behavior:

- A sticky stage is allowed only for the 1440px+ layout after profiling.
- The story should occupy roughly 2–3 desktop viewports, not the entire home page.
- Scroll progress controls the state; there is no timer.
- `IntersectionObserver` may activate/deactivate the scene, but a single passive scroll/RAF loop should update it.

Mobile behavior:

- Remove sticky pinning and continuous scrubbing.
- Render five visible stacked state cards with short entrance transitions.
- A tap may expand the current state; no swipe-only interaction.

Reduced motion / Save-Data:

- Show all five states in normal document flow.
- Remove path interpolation, sticky pinning, parallax, blur transitions, and autoplay.
- Preserve the same IDs, text, evidence labels, and ordering.

### Sector transitions

- On hover/focus, use a small arrow/line reveal and a background tint only.
- On selection, crossfade or clip-reveal one approved image and update the copy in place.
- Do not crossfade two unrelated dashboard screenshots and call it morphing.
- Do not auto-cycle through 11 sectors.

### Button morphing

- Keep V6’s amber CTA shape and arrow language.
- A button may animate arrow travel by 4–8px on hover/focus.
- Do not morph the entire CTA into an unrelated card, loader, or success state.

### Error and interrupted states

- If an image fails, show a deliberate color/typographic fallback without a broken-image icon over the copy.
- If JavaScript fails mid-scene, content must remain visible and the page must remain scrollable.
- If the tab becomes hidden, pause the RAF loop and resume without jumping state.

---

## 7. Media and image-generation plan

### Existing asset decisions

| Asset | First pass | Production condition |
|---|---|---|
| `hero.jpg` | Keep as V6 mood reference | Retain only after crop/provenance/metadata review; generate 1920px+ derivative if needed |
| `manifesto.jpg` | Keep or retouch | Confirm no baked mark or unreadable synthetic detail |
| `end-frame.jpg` | Keep as closing mood | Validate text/detail crop at mobile widths |
| `denizcilik.jpg`, `havacilik.jpg`, `uretim.jpg` | Keep as candidates | Technical and provenance review; create responsive variants |
| `enerji.jpg`, `insaat.jpg`, `su-atik.jpg`, `telekom.jpg` | Candidate/mood reference | Rebrief where sector identity is ambiguous |
| `genel.jpg`, `lojistik.jpg`, `tarim.jpg`, `tesis.jpg` | Replace | No placeholder posters in production |
| founder SVG placeholders | Remove | Replace only with supplied/licensed real media or typographic treatment |

### New image brief

If a new image is generated, the prompt must specify:

- real maintenance context and sector-specific object;
- no readable invented labels, logos, serial numbers, UI text, or customer data;
- no baked-in star/brand mark;
- no unsafe PPE or impossible machinery geometry;
- composition with a known text-safe crop for desktop and mobile;
- output master dimensions of at least 1920px wide for full-bleed hero candidates;
- provenance record: source, prompt, date, reviewer, customer-data flag, embedded-text flag, crop variants.

Recommended image mix:

- 35% macro maintenance truth: wear, measurement, calibration, connection, inspection.
- 30% human field evidence: gloved hands, tablet/phone, photo proof, signature; face optional and never synthetic.
- 20% wide sector context: port, hangar, plant, treatment facility, field site.
- 15% sanitized product UI or schematic proof.

### Image optimization

- Use AVIF first, WebP fallback, JPEG only where compatibility requires it.
- Use `srcset`/`sizes`, intrinsic width/height, `object-fit`, and a deliberate `object-position` per breakpoint.
- Only the true hero LCP candidate may be eager/high priority.
- Lazy-load below-fold media; do not load all 11 sector images on first paint.
- Keep the first viewport transfer under 750KB on the 390px path.

---

## 8. Accessibility, semantics, and trust requirements

### Semantic structure

- One `h1` per route.
- Heading levels must not jump.
- Use `nav`, `main`, `section`, `article`, `footer`, `figure`, and `figcaption` according to meaning.
- Every interactive sector row must be a real link or button, not a `div` with a click handler.
- Tabs must implement the APG keyboard contract if used; otherwise use links/native controls.
- Hidden panels must not contain focusable descendants when hidden.

### Language and metadata

- If TR/EN are separate views, use real routes or server-rendered locale pages.
- Set `html[lang]`, title, description, canonical, reciprocal hreflang, Open Graph, and Twitter metadata per locale.
- Do not rely on client-only `localStorage` language switching for SEO-critical copy.

### Forms

- Native constraint validation is acceptable; custom validation must preserve `aria-invalid`, field error association, and live status.
- Use `autocomplete="name"`, `autocomplete="email"`, and correct input types.
- Include privacy/legal notice at collection point.
- Keep success and error copy truthful and localized.

### No-leak gate

Before approval, recursively scan the public tree for:

```text
TODO|FIXME|HACK|placeholder|coming soon|905555555555
neryth.app|app.neryth.io|localhost|127.0.0.1|staging
sourceMappingURL|\.map$|\.zip$|PRIVATE KEY|api[_-]?key|token
postMessage|#twk|neryth6-|customer|tenant|facility ID
```

The scanner must permit only explicitly approved public origins and legal URLs. It must fail the build for internal comments, debug panels, source maps, archives, and secrets.

---

## 9. Performance and release budget

Set these budgets before the final design is approved:

| Metric | Budget |
|---|---:|
| Hero encoded variant | ≤ 120KB |
| Total first viewport at 390px | ≤ 750KB |
| Initial JavaScript compressed | ≤ 50KB |
| Fonts raw | ≤ 120KB |
| CSS compressed | ≤ 35KB |
| HTML compressed max page | ≤ 30KB |
| LCP mobile | ≤ 2.5s on a realistic throttled profile |
| INP | ≤ 200ms |
| CLS | ≤ 0.05 |

Required performance checks:

1. Capture Lighthouse/Chrome trace on 390px and 1440px with slow 4G/CPU throttling.
2. Record LCP element and confirm hero media does not arrive after the headline.
3. Confirm no layout shift from fonts, image dimensions, drawer, or motion scene initialization.
4. Stop offscreen RAF/IntersectionObserver scenes.
5. Verify Save-Data chooses static/low-cost behavior without hiding content.
6. Verify cache headers for hashed assets at the real static server.

---

## 10. Implementation task sequence for Claude Design / engineer

### Task 1: Freeze and render the V6 baseline

**Files:**

- Read: `/Users/kaantufan/Downloads/neryth landing page v6.zip`
- Create: `docs/design/v6-baseline/` screenshots and route inventory
- Test: baseline render at six viewports

- [ ] Extract the ZIP to a temporary working directory and record the SHA-256 in the design handoff.
- [ ] Render all 12 commercial/legal routes with JavaScript enabled and disabled where applicable.
- [ ] Capture `index.html`, `urun.html`, `cozumler.html`, and `iletisim.html` at 390px and 1440px before changing CSS.
- [ ] Record computed colors, font families, section heights, image crop positions, overflow, and visible controls.
- [ ] Create a “preserve / repair / remove” table using the sections above.

Expected output: a visual baseline that makes it impossible to accidentally replace V6 with a different brand.

### Task 2: Establish a safe public build boundary

**Files:**

- Modify: existing HTML asset references and shared CSS/JS entrypoints
- Create: external `bootstrap.js`, `contact-form.js`, `navigation.js`, and an allowlist/release scan
- Remove from production: tweak panel, edit message protocol, inline submit handler, Google Fonts requests
- Test: CSP smoke test, public-tree leak scan

- [ ] Move the head language/theme bootstrap into one external file.
- [ ] Remove all `postMessage` calls from the production build; if preview editing is required, keep it in a separate preview-only entrypoint.
- [ ] Self-host only the chosen font files and delete unused family/weight requests.
- [ ] Run the no-leak patterns in Section 8 against every public HTML, CSS, JS, JSON, image metadata, and filename.
- [ ] Run the site behind the real production CSP and assert zero blocked-script/font errors.

Expected output: the visual baseline still renders with the same copy/layout while the production bundle is CSP-safe and leak-free.

### Task 3: Repair shared chrome without changing brand language

**Files:**

- Modify: `assets/css/v6.css`, `assets/js/chrome.js`, shared header/footer markup
- Test: keyboard drawer, focus return, language route, login/demo link destinations

- [ ] Keep the V6 wordmark, nav density, amber CTA, and paper/ink surfaces.
- [ ] Add proper mobile drawer semantics and keyboard behavior.
- [ ] Replace fake login/contact destination with the approved URL or remove login until one exists.
- [ ] Make `TR/EN` route-aware and update page metadata server-side/static per locale.
- [ ] Remove newsletter form until an approved endpoint exists; otherwise render a direct resource/contact link.
- [ ] Confirm all links resolve from every route and from the no-JS state.

Expected output: shared chrome feels like V6, but no longer lies or fails under keyboard/CSP/no-JS conditions.

### Task 4: Refine home page hierarchy

**Files:**

- Modify: `index.html`, `assets/css/v6.css`, `assets/css/pages.css`, `assets/js/v6.js`
- Test: home screenshots, one-H1/heading order, hero image failure, first-viewport budget

- [ ] Keep the existing hero thesis, photo band, sector index, three-value section, product proof, outro, and footer order.
- [ ] Shorten copy only where it improves scanability; do not replace the brand thesis.
- [ ] Add intrinsic dimensions and responsive sources to hero media.
- [ ] Remove permanent large blur/aurora layers outside the hero.
- [ ] Keep the hero CTA visible without sticky overlap on mobile.
- [ ] Add a deliberate fallback panel for hero image failure.

Expected output: the original V6 story reads faster and looks calmer, without becoming a new visual concept.

### Task 5: Turn product tour into one finite, readable workflow

**Files:**

- Modify: `urun.html`, `assets/js/tour.js`, `assets/js/widgets.js`, `assets/css/tour.css`, `assets/css/widgets.css`
- Test: keyboard/touch tour, reduced motion, no-JS static content, synthetic data markers

- [ ] Keep the module map, but reduce repeated cards into a concise overview.
- [ ] Use one synthetic work-order identity through the technician/manager states.
- [ ] Add explicit previous/next controls, progress, `aria-selected`, and pause behavior.
- [ ] Disable autoplay; if a timed preview is approved, pause on hover, focus, hidden tab, touch, reduced motion, and Save-Data.
- [ ] Preserve explanatory copy on mobile.
- [ ] Label every mock capture `DEMO DATA` and remove false live-domain text.

Expected output: a shorter product story that demonstrates behavior rather than listing eight feature cards.

### Task 6: Make the sector directory useful and honest

**Files:**

- Modify: `cozumler.html`, sector data/markup, `assets/css/pages.css`, sector interaction JS
- Replace or remove: `genel.jpg`, `lojistik.jpg`, `tarim.jpg`, `tesis.jpg` placeholders
- Test: 11 deep links, keyboard selection, mobile select/list, no-JS crawlability

- [ ] Preserve all 11 sector names and validated domain terms.
- [ ] Give each row a stable anchor and accessible name.
- [ ] Keep all content in the DOM; enhancement may select/highlight but must not make the only copy JavaScript-generated.
- [ ] Use approved images or a designed text-first fallback with no fake poster text.
- [ ] Prevent sector image preloading from loading all 11 large files on first paint.

Expected output: the sector page retains V6’s strong index identity while becoming easier to compare, link, and trust.

### Task 7: Repair pricing, resources, about, and contact truthfulness

**Files:**

- Modify: `fiyatlandirma.html`, `kaynaklar.html`, `hakkimizda.html`, `iletisim.html`
- Test: route content, form state machine or mailto path, placeholder scan, mobile screenshots

- [ ] Keep private-beta language and remove invented tiers/discounts/renewal claims.
- [ ] Ensure every resource destination is real and locally testable.
- [ ] Remove founder placeholder portraits unless approved media is supplied.
- [ ] Choose real endpoint or mailto contact before visual polishing; do not ship both a fake form and fake success.
- [ ] Add privacy notice at any real collection point.

Expected output: the lower funnel is less flashy but substantially more credible.

### Task 8: Rework legal/security pages as a content gate, not a styling exercise

**Files:**

- Modify only after approval: `kvkk.html`, `kullanim-kosullari.html`, `cerez-politikasi.html`, `guvenlik.html`, `dpa.html`
- Create: approval metadata outside the public tree
- Test: language/metadata parity, TODO scan, legal route allowlist

- [ ] Freeze legal copy until counsel/owner approves every factual assertion.
- [ ] Remove public TODO comments and internal process notes.
- [ ] Correct language attributes and provide real locale pages or explicit content boundaries.
- [ ] Publish legal pages only when the approved pair/evidence gate is complete.

Expected output: no design pass can accidentally turn an unapproved draft into a public promise.

### Task 9: Implement the signature motion with static equivalence

**Files:**

- Modify: `assets/js/v6.js` or create a focused `assets/js/story.js`
- Modify: `assets/css/v6.css`, `tour.css`, `widgets.css`
- Test: reduced motion, Save-Data, visibility pause/resume, six viewport motion smoke

- [ ] Implement one finite state coordinator and one passive scroll loop.
- [ ] Use FLIP only for shared elements with stable identity; use opacity/clip for unrelated media.
- [ ] Keep all five states in static HTML so JavaScript failure does not erase information.
- [ ] Disable pinning/scrubbing on mobile, reduced motion, Save-Data, and narrow/low-height contexts.
- [ ] Capture before/after screenshots at state boundaries; check for no text overlap or focus loss.

Expected output: motion feels intentional and connected to maintenance operations instead of a collection of effects.

### Task 10: Media replacement and optimization pass

**Files:**

- Modify: `assets/img/` only with approved media
- Create: provenance manifest and responsive derivatives
- Test: dimensions, EXIF/privacy metadata, byte budgets, crop QA

- [ ] Replace the four placeholder posters first.
- [ ] Remove baked marks or document them as approved brand overlays.
- [ ] Generate desktop/tablet/mobile crops with text-safe composition.
- [ ] Verify no readable generated text, private data, or invented logos are present.
- [ ] Record source, prompt/license, date, reviewer, and customer-data status outside the public output.

Expected output: the image system supports the existing V6 mood while looking like a deliberate production set.

### Task 11: Responsive/accessibility/performance gates

**Files:**

- Create: Playwright route/viewport tests, accessibility checks, performance budget script
- Modify: CSS/JS only where a failing gate identifies a defect
- Test: all six required viewport sizes, keyboard, no-JS, CSP, Lighthouse

- [ ] Test all routes at 360, 390, 768, 1024, 1440, and 1920px.
- [ ] Assert no root horizontal overflow and no control crosses the viewport.
- [ ] Assert one H1, valid heading order, accessible names, 44px targets, and focus return.
- [ ] Assert sector anchors and product tour states work with JavaScript disabled.
- [ ] Assert reduced motion produces zero running animations and keeps all information.
- [ ] Record LCP/INP/CLS and transfer budgets on a throttled mobile profile.

Expected output: a measurable V6 refinement, not a subjective “looks good” handoff.

### Task 12: Human visual review and handoff

**Files:**

- Create: `docs/reports/V6_CLAUDE_DESIGN_REVIEW.md`
- Create: desktop/mobile design frames and motion storyboard
- Test: final screenshot/contact/copy/media/legal review

- [ ] Compare every major page against the captured V6 baseline.
- [ ] Mark each change `preserve`, `improve`, or `remove` with a reason.
- [ ] Have a human approve brand media, legal/security copy, product capture truthfulness, and CTA destination.
- [ ] Record known holds; do not call the page production-ready while any hold remains.

Expected output: Claude Design receives a clear, reviewable package rather than an unbounded redesign prompt.

---

## 11. Acceptance checklist

### Brand fidelity

- [ ] At first glance, the page is recognizably the supplied V6: warm paper, amber/petrol, editorial type, industrial photography, numbered sections.
- [ ] No generic SaaS gradient/card system replaced the V6 visual language.
- [ ] Hero thesis and sector vocabulary remain recognizable in Turkish and English.

### Interaction

- [ ] Header/drawer works with keyboard, touch, Escape, focus return, and no-JS.
- [ ] Sector anchors work with and without JavaScript.
- [ ] Product tour has explicit controls and a static fallback.
- [ ] No automatic scene changes interrupt reading.

### Trust and content

- [ ] No placeholder phone, domain, founder portrait, customer logo, metric, or fake success.
- [ ] Synthetic product captures are labeled and contain no real tenant/customer data.
- [ ] Legal/security pages are either approved and published or excluded by a fail-closed gate.

### Accessibility

- [ ] One H1 and valid heading order on every route.
- [ ] All controls have names, focus states, and 44px hit areas.
- [ ] Contrast passes for normal and large text.
- [ ] Reduced-motion and Save-Data preserve equivalent information.

### Performance/security

- [ ] No external font request in production.
- [ ] No inline script requiring CSP relaxation.
- [ ] No source maps, archives, editor backups, TODOs, tweak panels, or postMessage wildcard.
- [ ] LCP/INP/CLS and transfer budgets are measured, not guessed.
- [ ] Hashed static assets receive long-lived cache headers in the real deployment layer.

### Sign-off

- [ ] Owner approves the visual direction against the original V6 reference.
- [ ] Owner approves every final media asset and its provenance.
- [ ] Product owner approves product capture/demo claims.
- [ ] Legal/security owner approves factual legal/security content.
- [ ] Release checklist records any remaining HOLD items and their owner.

## 12. Handoff note

This plan intentionally gives Claude Design a constrained modernization brief. If Claude proposes a completely different visual language, reject that direction and return to the V6 identity section. The success criterion is not “more effects” or “more sections”; it is a more credible, more readable, more controlled version of the landing page the owner originally supplied.
