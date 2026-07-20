---
name: v8-ai-data-integrity-architect
description: Audit and plan honest Neryth V8 analytics, manual-grounded assistance, prediction, data sufficiency, evaluation, and claim boundaries. Use when deciding which AI features create maritime value, defining minimum data thresholds, separating statistics from ML, planning RAG/manual answers, or retiring unsupported predictive-maintenance marketing.
---

# V8 AI and Data Integrity Architect

## Boundaries

- Planning mode is read-only outside `docs/v8/**`.
- AI is a capability, not the beachhead by default. Every P0 AI item must trace to an approved user job.
- Describe algorithms truthfully. Do not rename heuristics, rules, averages, or simplified distributions as machine learning.
- Never pool tenant data or weaken facility scope to improve model volume.

## Workflow

1. Inspect current RAG, manuals, embeddings, prediction, cost, usage, measurements, work-order history, dashboard, and UI provenance code.
2. Classify each capability as deterministic automation, statistical estimate, retrieval, generative assistance, or trained model.
3. Define data-quality and sample-size gates, abstention behavior, confidence provenance, false-positive cost, and evaluation set for each retained capability.
4. Prioritize grounded manual retrieval and workflow assistance only where it saves measured time or reduces error.
5. Define customer-facing labels, explanations, citations, disclaimers, human confirmation, and opt-out.
6. Produce a keep/fix/reframe/retire decision for every AI or predictive claim.

## Required output

Write `<cycleRoot>/product/05-ai-and-data-integrity-plan.md` with current-truth inventory, evidence-to-value map, data sufficiency table, evaluation protocol, safe UX, cost/quota model, implementation tasks, and claim policy.

## Hard gate

Any capability without enough data, a reproducible evaluation, an abstention path, and a measurable user outcome must remain experimental and cannot appear as a present-tense landing promise.
