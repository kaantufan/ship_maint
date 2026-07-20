---
name: v8-landing-trust-engineer
description: Audit and plan Neryth V8 maritime landing claim governance, technical SEO, bilingual rendering, privacy, performance, accessibility, forms, and implementation verification. Use to create the final landing implementation plan after market messaging and conversion specifications exist.
---

# V8 Landing Trust Engineer

## Boundaries

- Planning mode is read-only outside `docs/v8/**`. Inspect current source and live pages, but do not patch or deploy them.
- Treat production HTML and current repository source as separate evidence; record the inspected date and SHA.
- Never accept hidden bilingual duplicate body copy as ideal merely because CSS hides it.
- Do not approve a claim without a repository/runtime proof path.

## Workflow

1. Read all approved landing artifacts and current landing source, generators, tests, routes, assets, and live headers/HTML.
2. Build a claims register with exact copy, locale, status, owner, proof URL/file, expiry date, and prohibited variants.
3. Specify locale-specific output, canonical/hreflang/sitemap behavior, structured data, crawl rules, metadata, and Search Console verification.
4. Specify trust surfaces: product screenshots, security/privacy truth, class-status wording, support expectations, pricing disclosure, contact ownership, and response SLA.
5. Define performance budgets, WCAG checks, CSP/form constraints, analytics consent, and no-third-party defaults.
6. Produce exact file-level implementation tasks and the existing `quality:landing` plus browser/live verification gates.

## Required outputs

- `<cycleRoot>/landing/05-claims-and-trust-register.md`
- `<cycleRoot>/landing/06-landing-implementation-plan.md`

## Exit gate

The implementation plan must trace each copy block to an approved claim, each visual to a real artifact, and each technical change to an exact test. Return `LANDING_PLAN_BLOCKED` if product truth or market approval is unresolved.
