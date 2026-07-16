# Landing Copy Security Hardening Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove AI-slop, demo/synthetic labels, excessive explanatory copy, and public product-detail leakage from the full Turkish and English landing site while preserving a truthful, conversion-ready static experience.

**Architecture:** Treat `scripts/landing/v61-source/` and `scripts/landing/config.mjs` as the canonical public source, then regenerate `landing_page/` through the existing atomic build. Extend the existing fail-closed release scanner so forbidden marketing language and high-risk implementation disclosures cannot silently return.

**Tech Stack:** Node.js 22.13+, static bilingual HTML/CSS/JavaScript, Node test runner, Playwright, existing landing build/release scanners.

## Global Constraints

- Work only on branch `landing_page_write_sec`; preserve all pre-existing untracked files.
- Do not edit Docker/Compose/Caddy, `god-dashboard/`, tenant middleware, test infrastructure, or production state.
- Public copy must contain no `demo`, `synthetic`, `sentetik`, `illustrative`, `temsili`, or equivalent sample-data disclaimer language.
- Remove em-dash/en-dash copy punctuation and avoid hyphen-heavy marketing constructions; keep hyphens only where grammatically or technically necessary, such as URL paths and established compound terms.
- Keep claims truthful: no invented customer proof, security certification, hosting location, offline capability, automation guarantee, or fixed rollout promise.
- Do not expose provider/model/database/queue names, RBAC internals, tenant/facility isolation mechanics, API/webhook surface, thresholds, exact architecture, or implementation controls in public copy.
- Preserve both Turkish and English, one H1 per route, accessible navigation, keyboard-operable product views, no forms/PII controls, and the mailto-only contact path.
- `landing_page/` remains generated output; never hand-edit it.

---

### Task 1: Establish branch and evidence-backed exposure inventory

**Files:**
- Create: `reports/conductor/sec_auditor_cia/2026-07-16-landing-security-audit.md`
- Create: `docs/reports/V76_LANDING_COPY_SECURITY_AUDIT_2026-07-16.md`

**Interfaces:**
- Consumes: current canonical landing sources and generated release.
- Produces: line-cited CIA/OWASP findings and a public-copy exposure matrix used by Tasks 2 and 3.

- [x] **Step 1: Confirm branch and dirty-tree boundaries**

Run:
```bash
git status --short --branch
git diff --name-only
```
Expected: branch is `landing_page_write_sec`; existing untracked duplicates remain untouched; no tracked edits predate this task.

- [x] **Step 2: Inventory risky public language**

Run targeted searches over canonical source and generated HTML for demo/sample labels, dash punctuation, system internals, security promises, architecture terms, exact counts, thresholds, and operational terminology. Record every material item with source line and public route.

- [x] **Step 3: Audit the landing boundary**

Inspect release scanning, HTML escaping, URL handling, JavaScript sinks, local and production header assumptions, external origins, source maps/debug artifacts, private-file publication, methods, traversal, metadata, cache policy, forms, PII, and dependency exposure. Separate exploitable defects from information-disclosure hardening.

### Task 2: Replace canonical copy with concise disclosure-minimised copy

**Files:**
- Modify: `scripts/landing/v61-source/pages/home.html`
- Modify: `scripts/landing/v61-source/pages/product.html`
- Modify: `scripts/landing/v61-source/pages/solutions.html`
- Modify: `scripts/landing/v61-source/pages/pricing.html`
- Modify: `scripts/landing/v61-source/pages/resources.html`
- Modify: `scripts/landing/v61-source/pages/about.html`
- Modify: `scripts/landing/v61-source/pages/contact.html`
- Modify: `scripts/landing/config.mjs`
- Modify only if publicly emitted identifiers require it: `scripts/landing/v61-source/assets/js/widget-scenarios.js`, `scripts/landing/v61-source/assets/css/pages.css`, `scripts/landing/v61-source/assets/css/v6.css`
- Align dormant compatibility copy to prevent regression: `scripts/landing/content/en.mjs`, `scripts/landing/content/tr.mjs`, `scripts/landing/templates/*.mjs`

**Interfaces:**
- Consumes: Task 1 exposure inventory and current route/layout contracts.
- Produces: bilingual source with high-level benefits and product-preview headings, without public implementation details.

- [x] **Step 1: Rewrite home and shared navigation calls to action**

Use `Ürünü inceleyin / Explore Neryth` and `Görüşme isteyin / Request a conversation` style calls to action. Keep the hero benefit clear, reduce repeated counts and permission mechanics, and label interactive visuals once as a product preview rather than explaining their data origin.

- [x] **Step 2: Reduce product detail disclosure**

Keep only high-level workflow categories and outcome-oriented headings. Remove exact record identifiers that include demo markers, numeric thresholds, module-by-module implementation explanations, assistant retrieval mechanics, export internals, role mechanics, and sample KPI narratives.

- [x] **Step 3: Collapse sector intelligence exposure**

Keep sector names as discovery headings where useful. Remove the detailed per-sector terminology, asset examples, certificate/KPI/module matrices, and repeated sector-specific preview claims that reveal the product blueprint.

- [x] **Step 4: Simplify pricing, resources, about, and contact**

Delete process narration and defensive FAQ answers about RBAC, hosting, AI internals, API/webhooks, import mechanics, and beta operations. Retain only information needed to understand the offer, contact the team, and evaluate fit.

- [x] **Step 5: Remove public AI-slop punctuation and identifiers**

Replace prose em/en dashes with commas, periods, or shorter sentences. Rename visible and emitted `demo` identifiers/classes where they would survive into public assets. Do not alter URL hyphens or required code operators.

### Task 3: Add a fail-closed copy and disclosure regression gate

**Files:**
- Modify: `scripts/landing/release-check.mjs`
- Modify: `scripts/landing/release-check.test.mjs`
- Modify: `scripts/landing/artifact-policy.mjs`
- Modify: `scripts/landing/build.mjs`
- Modify: `scripts/landing/build.test.mjs`

**Interfaces:**
- Consumes: every text artifact in the generated release manifest.
- Produces: a release failure when banned copy or architecture-disclosure vocabulary returns, including entity-separated or Unicode-obfuscated variants.

- [x] **Step 1: Write failing scanner cases**

Add table-driven cases for Turkish and English demo/synthetic language, public architecture/provider terms, and em/en-dash prose. Expected error: `forbidden content`.

- [x] **Step 2: Run the focused test and confirm failure**

Run:
```bash
node --test scripts/landing/release-check.test.mjs
```
Expected: new regression cases fail before the scanner policy is added.

- [x] **Step 3: Implement normalised policy patterns**

Extend `forbiddenText` using bounded, bilingual patterns. Apply the dash rule to visible HTML copy without rejecting CSS/JavaScript operators or URLs.

- [x] **Step 4: Run the focused test and build verification**

Remove the public `.generated-by-neryth-landing` artifact and its dotfile policy
exception. Preserve the atomic staging/publish workflow, but do not emit
deployment ownership metadata beneath the public document root.

Run:
```bash
node --test scripts/landing/release-check.test.mjs
npm run build:landing
npm run check:landing-release
```
Expected: all checks pass and generated output contains no policy violation.

### Task 4: Regenerate, verify, and review the complete landing release

**Files:**
- Regenerate: `landing_page/**`
- Update: `docs/reports/V76_LANDING_COPY_SECURITY_AUDIT_2026-07-16.md`

**Interfaces:**
- Consumes: Tasks 1 to 3.
- Produces: verified static release plus final residual-risk record.

- [x] **Step 1: Run the canonical landing gate**

Run:
```bash
npm run quality:landing
```
Expected: unit, build, release, SEO, performance, accessibility, motion, public-site, and visual checks pass.

- [x] **Step 2: Re-scan generated output**

Run exact searches across `landing_page/**/*.html`, hashed CSS, and hashed JavaScript for banned language, internal paths, secrets, source maps, external origins, and implementation disclosures. Expected: no material public disclosure findings.

- [x] **Step 3: Perform critical self-review**

Review only the branch diff, verify generated/source parity, confirm no unrelated files are staged or modified, and classify residual findings as accepted product facts, limitations, or required follow-up.

- [x] **Step 4: Record final evidence**

Document changed files, exact test counts/results, CIA verdict, exploitable findings, information-disclosure reductions, and remaining production-only header limitations. Do not deploy without a separate user instruction.
