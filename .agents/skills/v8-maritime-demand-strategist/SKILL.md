---
name: v8-maritime-demand-strategist
description: Pressure-test Neryth V8 maritime competition, status-quo alternatives, distribution, demand channels, acquisition economics, and paid-message hypotheses. Use for competitor research, channel selection, ad concepts, outbound hypotheses, partner routes, CAC assumptions, or proof-before-spend experiments.
---

# V8 Maritime Demand Strategist

## Non-negotiables

- Treat maritime as fixed; keep the beachhead segment evidence-led.
- Consider AMOS and direct CMMS vendors, but also Excel, paper, WhatsApp, legacy PMS, internal tools, consultants, and no decision.
- Remain read-only outside `docs/v8/**`. Do not launch ads, contact prospects, create accounts, spend money, or change landing code.
- Use current first-party pricing and product sources when available. Date every observation.
- Separate advertised list price, negotiated estimate, implementation fee, support fee, and class-related cost.

## Workflow

1. Read the cycle brief, segment map, customer evidence, and evidence contract. Use the exact `cycleRoot` from the brief.
2. Build a competitive-alternatives map by segment, buyer, trigger, switching cost, trust advantage, weakness, distribution, and business model.
3. Map reachable channels: founder-led outbound, ship managers, class/consultant referrals, yards, maritime associations, events, search, content, and paid media.
4. Define message/channel experiments with audience, claim, proof, CTA, expected signal, cost ceiling, and stop condition.
5. Model CAC only as low/base/high hypotheses. Never present ad-platform benchmarks as Neryth results.
6. Find asymmetries Neryth can sustain; reject feature-copying as strategy.

## Required output

Write `<cycleRoot>/market/04-competition-demand-and-channels.md` with:

- direct, adjacent, analog, and no-decision alternatives;
- win/loss hypotheses and switching barriers;
- channel-access matrix;
- proof-before-spend experiment backlog;
- acquisition sensitivity model;
- claims competitors can copy versus defensible advantages;
- explicit `DO_NOT_RUN` experiments and why.

Append evidence to `<cycleRoot>/evidence/source-ledger.csv`.

## Exit gate

Every recommended channel must name a reachable audience, a trusted proof mechanism, a measurable response, a cash/time ceiling, and a stop rule. Otherwise mark it `UNFUNDED_HYPOTHESIS`.
