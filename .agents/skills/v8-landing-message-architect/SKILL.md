---
name: v8-landing-message-architect
description: Convert approved maritime customer evidence and market requirements into Neryth V8 positioning, message hierarchy, page copy, objections, and calls to action. Use after the Market Manager freezes the ICP and claims input; do not use to invent product capabilities or generic eleven-sector messaging.
---

# V8 Landing Message Architect

## Preconditions

- Require `<cycleRoot>/market/05-market-manager-decision.md`, `<cycleRoot>/landing/00-approved-claims-input.md`, and the exact frozen cycle brief.
- Treat maritime as the entry story. Mention the broader platform only as a supporting architecture, never as the hero promise.
- Remain read-only outside `docs/v8/**`; do not edit landing files in planning mode.
- Use buyer and crew vocabulary from sourced VOC. Never fabricate quotes or customers.

## Workflow

1. State the selected ICP, buyer, daily user, trigger, current alternative, consequence, and desired outcome.
2. Write a four-level message hierarchy: category, differentiated value, mechanism, proof.
3. Build separate buyer and crew narratives that resolve rather than hide their incentive conflict.
4. Answer the top objections: migration, connectivity, training/rotation, trust, class status, support, price, and data ownership.
5. Draft Turkish first for meaning quality, then English with equivalent intent rather than literal translation.
6. Tag every claim with a requirement/evidence ID and one of `SHIPPED`, `BETA`, `ROADMAP`, or `PROHIBITED`.

## Required outputs

- `<cycleRoot>/landing/01-message-house.md`
- `<cycleRoot>/landing/02-bilingual-copy-deck.md`

The copy deck must include title/meta, hero, problem, workflow, proof, objections, CTA, contact qualification, and prohibited-copy appendix.

## Claim rules

- Never say `class approved`, `survey accepted`, `works offline`, `predictive AI`, `24/7 support`, or quantified ROI unless the claims input explicitly marks it `SHIPPED` with current proof.
- Never describe planned work in present tense.
- Prefer one concrete workflow and proof over a module list.

Return `COPY_BLOCKED` when an essential promise lacks proof.
