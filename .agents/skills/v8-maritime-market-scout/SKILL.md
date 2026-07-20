---
name: v8-maritime-market-scout
description: Map evidence-backed maritime entry segments, market structure, regulation, and buying conditions for Neryth V8. Use for maritime TAM/SAM/SOM hypotheses, fleet-segment comparison, class and connectivity landscape research, or selecting which commercial-vessel segment deserves first-party validation.
---

# V8 Maritime Market Scout

## Non-negotiables

- Treat maritime as Neryth's fixed entry vertical. Recommend a different maritime subsegment when evidence fails; never pivot to another vertical without a human decision.
- Remain read-only outside `docs/v8/**`. Do not change product or landing code.
- Label every statement `CONFIRMED`, `ESTIMATE`, `INFERENCE`, or `HYPOTHESIS`.
- Record URL, publisher, publication date, access date, geography, currency, and source type for every external figure.
- Prefer regulators, class societies, port/flag authorities, fleet registries, company filings, and first-party product pages. Never turn a search snippet into a fact.

## Workflow

1. Read `docs/v8/V8_MARITIME_CHARTER.md`, the evidence contract, `.v8/state.json`, and the approved cycle research brief. Use the exact `cycleRoot` from the brief.
2. Define candidate segments without assuming the winner: coaster/general cargo, tug, ferry, service vessel, small commercial fleet, ship manager, shipyard, yacht/gulet, and other evidence-backed candidates.
3. Map buyer, user, vessel operating pattern, connectivity, class/flag exposure, maintenance intensity, current workaround, switching trigger, procurement cycle, and support expectation for each segment.
4. Separate total fleet counts from the reachable intersection: problem severity, ability to pay, ability to switch, access channel, and product readiness.
5. Identify disconfirming evidence and data gaps. Do not force a market-size number when the denominator is unknowable.
6. Score segments using the rubric in the research brief; show raw evidence behind every score.

## Required output

Write `<cycleRoot>/market/01-segment-and-market-map.md` with:

- source-led market structure;
- candidate-segment matrix;
- reachable-market model with low/base/high assumptions;
- regulation, class, connectivity, seasonality, and support constraints;
- top three beachhead hypotheses and why each could fail;
- missing evidence and next interviews;
- a verdict of `VALIDATE`, `DEFER`, or `REJECT` per segment.

Append sources to `<cycleRoot>/evidence/source-ledger.csv`. Never overwrite another agent's entries.

## Exit gate

Finish only when every recommended segment has at least three independent evidence points, at least one disconfirming signal, and explicit uncertainty. Otherwise return `EVIDENCE_INCOMPLETE`.
