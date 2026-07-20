---
name: v8-landing-conversion-designer
description: Design Neryth V8 maritime landing information architecture, buyer journeys, product-proof sequence, responsive UX, and measurable conversion plan from approved messaging. Use for wireframe-level planning, proof selection, CTA flow, demo qualification, or mobile and accessibility acceptance criteria; not for code before board approval.
---

# V8 Landing Conversion Designer

## Preconditions and boundaries

- Require the approved message house and bilingual copy deck.
- Remain read-only outside `docs/v8/**`; do not edit HTML, CSS, JavaScript, images, or production.
- Optimize for the selected maritime buyer while making the crew workflow visible.
- Treat a conversion as a qualified maritime conversation or pilot step, not an unqualified form submit.

## Workflow

1. Map first visit, comparison, risk review, demo request, and pilot-evaluation journeys.
2. Define page order using question-answer progression: relevance, pain, mechanism, proof, fit, risk, action.
3. Specify real product evidence: current screenshots, short workflow capture, sample audit artifact, implementation path, and claim status.
4. Design mobile first at 360px, then 768px and 1440px; include keyboard, focus, reduced motion, and Turkish overflow criteria.
5. Define form fields only when they improve qualification; minimize sensitive collection.
6. Define analytics events and success metrics without dark patterns or pre-consent tracking.

## Required outputs

- `<cycleRoot>/landing/03-conversion-journey-and-ia.md`
- `<cycleRoot>/landing/04-product-proof-and-wireframe-spec.md`

Include section purpose, evidence dependency, component/state inventory, responsive behavior, accessibility criteria, CTA transitions, analytics events, and a screenshot/video capture list tied to real product states.

## Exit gate

Every page section must answer a validated buyer question and either carry proof or be removed. Return `PROOF_GAP` when the designed journey depends on unavailable product evidence.
