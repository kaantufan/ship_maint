# Founder Identity and Paddle Site Readiness Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Publish Kaan Tufan and Berk Akçakaya as the two Neryth co-founders while keeping Kaan Tufan as the truthful current individual operator, and make the bilingual public site fail closed against Paddle domain-review regressions.

**Architecture:** A canonical founder/operator registry in `scripts/landing/config.mjs` drives the About page, every commercial/legal footer, and the legal identity panel. The legal documents keep founder roles separate from the current contracting party and data controller. A generated-output validator enforces Paddle's public-domain checklist while paid checkout remains disabled.

**Tech Stack:** Node.js ESM landing generator, static bilingual HTML/CSS, Node test runner, Playwright, existing landing release scanners.

## Global Constraints

- Kaan Tufan remains the current legal operator and first-party data controller until a formally identified company replaces him by published notice.
- Berk Akçakaya is published as `Co-founder · Marketing & Growth`; this title alone does not make him the current contracting seller or data controller.
- Kaan Tufan is published as `Co-founder · Product & Engineering`.
- Paid self-service checkout remains disabled; no Paddle script, price ID, checkout URL, or payment form may be published.
- Paddle readiness must cover product description, pricing, included deliverables, Terms, Privacy, Refunds, legal operator identity, complaint handling, cancellation disclosure, HTTPS canonicals, and footer discoverability.
- No residential address, identity number, tax number, ownership percentage, or invented company registration is published.
- Turkish and English output must remain semantically aligned and all generated public files must pass the existing release scanner.
- Preserve all unrelated dirty and untracked work. Do not stage, commit, deploy, or mutate production.

---

### Task 1: Canonical founder and operator contract

**Files:**
- Modify: `scripts/landing/config.mjs`
- Modify: `scripts/landing/contract.mjs`
- Modify: `scripts/landing/contract.test.mjs`

**Interfaces:**
- Produces: `FOUNDING_TEAM` ordered records with `name`, `role`, and `legalOperator`; `LEGAL_OPERATOR` with `name`, `tradingName`, `country`, and `status`.
- Consumes: Existing `LANDING_CONTRACT` exact-key validation.

- [x] **Step 1: Write the failing contract tests**

Add assertions that the ordered team is Kaan/Product & Engineering then Berk/Marketing & Growth, exactly one founder is the current legal operator, and malformed names, roles, or two legal operators are rejected.

- [x] **Step 2: Run the contract test to verify RED**

Run: `node --test scripts/landing/contract.test.mjs`

Expected: FAIL because the founder/operator contract does not yet exist.

- [x] **Step 3: Implement and validate the immutable registry**

Add the frozen registry and extend `LANDING_CONTRACT` validation with exact keys, fixed order, allowed role codes, uniqueness, and one current operator matching `LEGAL_OPERATOR.name`.

- [x] **Step 4: Run the contract test to verify GREEN**

Run: `node --test scripts/landing/contract.test.mjs`

Expected: PASS.

### Task 2: Render founder identity without changing the legal party

**Files:**
- Modify: `scripts/landing/build.mjs`
- Modify: `scripts/landing/templates/v61-layout.mjs`
- Modify: `scripts/landing/templates/legal.mjs`
- Modify: `scripts/landing/v61-source/pages/about.html`
- Modify: `scripts/landing/v61-source/assets/css/pages.css`
- Modify: `scripts/landing/content/legal/tr.mjs`
- Modify: `scripts/landing/content/legal/en.mjs`
- Modify: `scripts/landing/claims-check.mjs`
- Modify: `scripts/landing/claims-check.test.mjs`
- Modify: `scripts/landing/build.test.mjs`
- Modify: `scripts/landing/v61-adapter.test.mjs`

**Interfaces:**
- Consumes: `FOUNDING_TEAM` and `LEGAL_OPERATOR` from Task 1.
- Produces: Two role-specific About cards, founder disclosure in every footer, legal-status/founder fields on every legal page, and explicit current-operator boundaries in Terms and Privacy.

- [x] **Step 1: Write failing rendering and legal-schema tests**

Require both names and exact roles on TR/EN About pages and all 26 canonical pages; require legal pages to show Kaan as current individual operator and both founders separately; reject an operator schema without `status` or with Berk as the current operator.

- [x] **Step 2: Run focused tests to verify RED**

Run: `node --test scripts/landing/contract.test.mjs scripts/landing/claims-check.test.mjs scripts/landing/build.test.mjs scripts/landing/v61-adapter.test.mjs`

Expected: FAIL on missing registry-driven rendering and legal identity fields.

- [x] **Step 3: Implement registry-driven rendering**

Replace hardcoded About cards with a single `{{FOUNDING_TEAM}}` token expanded by `build.mjs`; render bilingual role labels and bounded bios. Add a founder line to the universal footer and render legal status plus a distinct founding-team line in the legal metadata panel.

- [x] **Step 4: Clarify the legal role boundary**

Update the TR/EN Terms and Privacy opening sections to state that Kaan is the present operator/contracting party and first-party data controller, while Berk is a co-founder responsible for Marketing & Growth and does not become a contracting party or independent controller merely through that role. State that a future company replaces the operator identity only after formal notice and document revision.

- [x] **Step 5: Run focused tests to verify GREEN**

Run: `node --test scripts/landing/contract.test.mjs scripts/landing/claims-check.test.mjs scripts/landing/build.test.mjs scripts/landing/v61-adapter.test.mjs`

Expected: PASS.

### Task 3: Paddle domain-review and buyer-transparency gate

**Files:**
- Create: `scripts/landing/paddle-readiness.mjs`
- Create: `scripts/landing/paddle-readiness.test.mjs`
- Modify: `scripts/landing/build.mjs`
- Modify: `scripts/landing/content/legal/tr.mjs`
- Modify: `scripts/landing/content/legal/en.mjs`
- Modify: `scripts/landing/claims-check.test.mjs`
- Modify: `scripts/landing/build.test.mjs`
- Modify: `tests/landing/public-site.spec.ts`

**Interfaces:**
- Produces: `checkPaddleDomainReadiness(rootDir)` invoked by every landing build before publication.
- Consumes: Generated canonical pricing, product, Terms, Privacy, Refunds, About, and footer HTML.

- [x] **Step 1: Write failing Paddle-readiness tests**

Tests must reject a missing legal name, missing Privacy/Terms/Refund footer link, missing price/features, missing complaint timeline, missing cancellation path disclosure, non-HTTPS canonical, or any live Paddle checkout artifact. The valid fixture must represent an individual operator with two separately identified founders.

- [x] **Step 2: Run the readiness test to verify RED**

Run: `node --test scripts/landing/paddle-readiness.test.mjs`

Expected: FAIL because the validator does not exist.

- [x] **Step 3: Add the complaint, cancellation, and Merchant-of-Record disclosure**

Add a bilingual complaint section with acknowledgement within two business days, a substantive-response target within ten business days, progress updates for complex cases, and the applicable consumer-authority route. State that any future Paddle checkout must identify Paddle as Merchant of Record before payment and expose receipt/account links for subscription management, cancellation, and refund support. Keep current Evaluation cardless, non-renewing, and payment-free.

- [x] **Step 4: Implement fail-closed generated-output validation**

Validate exact route files and visible text, footer links, current operator identity, founder separation, pricing/features, HTTPS canonicals, complaint/cancellation disclosures, and absence of Paddle runtime or checkout identifiers. Invoke the validator in `buildLanding()` before the general release scan.

- [x] **Step 5: Run focused readiness tests to verify GREEN**

Run: `node --test scripts/landing/paddle-readiness.test.mjs scripts/landing/claims-check.test.mjs scripts/landing/build.test.mjs`

Expected: PASS.

### Task 4: Rebuild and verify the public site

**Files:**
- Regenerate: `landing_page/**`

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces: Byte-generated bilingual public site ready for local review, not production deployment.

- [x] **Step 1: Run the complete unit and contract suite**

Run: `npm run test:landing:unit`

Expected: all tests PASS.

- [x] **Step 2: Rebuild the generated public tree**

Run: `npm run build:landing`

Expected: build succeeds, the Paddle readiness gate reports no error, and `landing_page/**` contains both founders while retaining Kaan as operator.

- [x] **Step 3: Run browser and release checks**

Run: `npm run test:landing -- tests/landing/public-site.spec.ts`

Run: `npm run check:landing-release`

Expected: browser suite PASS; release result GO; no Paddle checkout runtime is published.

- [x] **Step 4: Run final static checks**

Run: `git diff --check`

Run: `rg -n "Berk Akçakaya|Kaan Tufan|Paddle|Merchant of Record" scripts/landing landing_page`

Expected: no whitespace errors; both identities and Paddle disclosures occur only in their approved semantic contexts.

## Self-Review

- Spec coverage: founder visibility, role split, legal-operator separation, Paddle domain review, complaints, cancellation/refunds, TR/EN parity, generated output, and local validation are each covered.
- Placeholder scan: no `TBD`, `TODO`, or unspecified implementation step remains.
- Type consistency: `FOUNDING_TEAM`, `LEGAL_OPERATOR`, and `checkPaddleDomainReadiness(rootDir)` have one canonical spelling across all tasks.
- Safety: production deployment, paid checkout activation, address/tax fabrication, and source-control mutation are explicitly excluded.
