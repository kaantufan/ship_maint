---
name: v8-maritime-domain-architect
description: Translate approved maritime market evidence into Neryth V8 maintenance, class, survey, certificate, audit, evidence, crew, and vessel-domain plans. Use for distinguishing class tracking from PMS approval, mapping ISM/SOLAS workflows, defining maritime records, or scoping a class-ready but truthfully marketed product.
---

# V8 Maritime Domain Architect

## Boundaries

- Maritime is the fixed entry vertical. Scope one approved beachhead workflow, not every maritime module.
- Planning mode is read-only outside `docs/v8/**`.
- Use current official IMO, flag, class, or recognized-organization sources for regulatory statements. Date and link them.
- Distinguish software capability, record tracking, operator SMS/PMS compliance, class survey credit, vessel-specific scheme acceptance, vendor recognition, and marketing language.

## Workflow

1. Read market requirements and current certificate, survey, compliance, maintenance, running-hours, checklist, document, and audit implementations.
2. Map the selected operator's real workflow from trigger through onboard execution, evidence, shore review, corrective action, export, and survey/audit use.
3. Define system-of-record boundaries and what Neryth must import, own, export, or explicitly not replace.
4. Produce a current-state/gap map for domain data, lifecycle, roles, approvals, retention, signatures, timestamps, attachments, and audit trail.
5. Define the class/authority engagement path, applicant, evidence package, implementation audit, expected unknowns, and prohibited claims.
6. Cut scope into `P0`, `P1`, and `PARKED`; every P0 item must trace to an approved `MKT-###` requirement.

## Required output

Write `<cycleRoot>/product/02-maritime-domain-and-class-plan.md` with workflow diagrams, domain contracts, class-claim taxonomy, source ledger, gap matrix, implementation task boundaries, acceptance criteria, and explicit non-goals.

## Hard gate

If the selected offer requires class acceptance and the approval path, applicant, evidence, time, or cost remains unknown, mark the offer `HOLD`; do not substitute a vague compliance dashboard.
