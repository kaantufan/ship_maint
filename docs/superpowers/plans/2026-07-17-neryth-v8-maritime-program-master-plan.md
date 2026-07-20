# Neryth V8 Maritime Program Planning Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `subagent-driven-development` to execute this plan task-by-task. In this document, execution means producing and reviewing planning/research artifacts only; product implementation remains forbidden until a separate human authorization.

**Goal:** Select one evidence-backed maritime beachhead, define a sellable and supportable offer, convert it into truthful landing and production-grade technical plans, then obtain independent Board/Finance review without writing product code.

**Architecture:** A gated, cycle-versioned evidence pipeline. Three independent market specialists feed a Market Manager; three landing specialists and six software architects consume only the approved market contract; two independent owner proxies and a procedurally blinded Finance underwriter review a frozen hash-addressed packet; two real human owners retain final 2/2 authority.

**Tech Stack:** Markdown/CSV/JSON planning artifacts, repo-local Codex skills and agent definitions, Git SHA-256 evidence manifests, current Neryth React/Express/Prisma architecture as read-only technical truth, official/current external primary sources for maritime/class/pricing claims.

---

## 1. Program outcome and non-goals

This plan ends at `G7_PLAN_APPROVED` with:

- one maritime ICP, buyer, daily user, forcing event, core job and switching reason;
- an evidence ledger and explicit counter-evidence;
- a paid-demand validation design and price corridor;
- a fail-closed ClaimRecord set;
- three landing plans tied to real product proof;
- six specialist software plans plus one integrated implementation plan;
- signed dispositions for the two P0 known product gaps: facility-local Assets scope and transactional email delivery truth;
- a 24-month Finance model with downside/base/upside and cash waterfall;
- independent Product/Technical/Operations and Commercial PREVOTE/POSTVOTE records;
- a human 2/2 ratification record;
- `implementationAuthorized=false`.

This plan does not:

- implement or modify product, landing, database, migration, tests or infrastructure;
- run paid ads, outreach, vendor forms, interviews, pilots or purchases without separate approval;
- inspect production secrets, alter DNS/provider/mailbox state or send deliverability seed mail without separate approval;
- claim class approval, offline readiness, predictive ML, ROI or 24/7 support without current proof;
- alter the fixed maritime entry vertical;
- discard, stage, commit, rename or overwrite pre-existing V7.6 work.

## 2. Current baseline and G0 stop

The `v8.0` branch was created from `landing_page_write_sec` at short SHA `96562d8`. Before and after the switch, the pre-existing 55-entry dirty-worktree fingerprint was identical:

`55abec1e6b946d77292ccb640d30817ca45d17abe5e9cf7be0918b472dff1e1d`

The current state is intentionally:

- `currentGate=G0_WAITING_FOR_ACTIVE_V76_WORK`;
- `planningOnly=true`;
- `workflowExecutionAuthorized=false`;
- `implementationAuthorized=false`.

The active V7.6 implementation/test work and unrelated dirty entries are user-owned. This scaffold may be written, but no V8 research wave starts until the user says the active work is finished and G0 re-verifies its baseline. A passing test process alone is not G0 approval.

## 3. Program files

Program-level immutable contracts:

- `.v8/state.json` — authorization and current gate;
- `.v8/preexisting-worktree-status.txt` — exact 55-entry pre-V8 dirty baseline manifest;
- `docs/v8/V8_MARITIME_CHARTER.md` — fixed vertical and hypotheses;
- `docs/v8/V8_AGENT_ROSTER.md` — role and hot-file ownership;
- `docs/v8/V8_EVIDENCE_AND_HANDOFF_CONTRACTS.md` — schemas, scorecard and handoffs;
- `docs/v8/V8_BOARD_AND_FINANCE_GOVERNANCE.md` — blind review, finance math and human authority;
- `docs/v8/known-issues/README.md` — P0 known-gap register and gate ownership;
- `docs/v8/known-issues/01-facility-local-assets-scope-plan.md` — selected-facility Assets diagnostic and implementation plan;
- `docs/v8/known-issues/02-email-deliverability-and-status-truth-plan.md` — invitation delivery-state and placement plan;
- this master plan.

Per-run artifacts use:

`cycleRoot = docs/v8/cycles/<cycleId>`

Required cycle layout:

```text
<cycleRoot>/
  cycle-brief.md
  packet-hashes.json
  evidence/
    source-ledger.csv
    interview-ledger.csv
  market/
    01-segment-and-market-map.md
    02-customer-evidence.md
    03-voc-and-objection-bank.md
    04-competition-demand-and-channels.md
    05-market-manager-decision.md
  landing/
    00-approved-claims-input.md
    01-message-house.md
    02-bilingual-copy-deck.md
    03-conversion-journey-and-ia.md
    04-product-proof-and-wireframe-spec.md
    05-claims-and-trust-register.md
    06-landing-implementation-plan.md
  product/
    00-known-product-gap-dispositions.md
    00-market-to-product-requirements.md
    01-offline-sync-architecture-plan.md
    02-maritime-domain-and-class-plan.md
    03-crew-adoption-workflow-plan.md
    04-import-and-integration-plan.md
    05-ai-and-data-integrity-plan.md
    06-security-test-and-rollout-plan.md
    07-integrated-implementation-plan.md
  reviews/
    review-index.json
    <artifact>-<reviewer>-review.md
  finance/
    competitor-pricing-ledger.csv
    unit-economics-assumptions.csv
    24-month-scenarios.csv
    cash-waterfall.csv
    pricing-and-discount-guardrails.md
    finance-underwriting.md
  board/
    packet-manifest.json
    01-product-owner-prevote.md
    02-commercial-owner-prevote.md
    04-product-owner-postvote.md
    05-commercial-owner-postvote.md
    06-final-decision-record.md
```

## 4. Workflow DAG

```mermaid
flowchart TD
  G0["G0 Baseline integrity"] --> G1["G1 Cycle brief + evidence contract"]
  G1 --> K0["Known-gap diagnostic contracts"]
  G1 --> M1A["Market Scout"]
  G1 --> M1B["Customer Researcher"]
  G1 --> M1C["Demand Strategist"]
  M1A --> M2["Market Manager"]
  M1B --> M2
  M1C --> M2
  M2 --> G2["G2 Maritime wedge lock"]
  G2 --> L1["Message Architect"]
  G2 --> S1A["Offline Architect"]
  G2 --> S1B["Maritime Domain Architect"]
  G2 --> S1C["Adoption Engineer"]
  K0 --> S1B
  K0 --> S1C
  L1 --> L2["Conversion Designer"]
  L2 --> L3["Trust Engineer preflight"]
  S1A --> S2A["Backend Integration Architect"]
  S1B --> S2A
  S1C --> S2B["AI/Data Integrity Architect"]
  S1A --> X["Adversarial cross-reviews"]
  S1B --> X
  S1C --> X
  S2A --> X
  S2B --> X
  X --> G4["G4 Six plans accepted"]
  G4 --> S3["Security/Delivery integration"]
  K0 --> S3
  S3 --> G5["G5 Integrated technical plan"]
  G5 --> G6["G6 Landing technical-truth gate"]
  L3 --> G3["G3 current-product truth"]
  K0 --> G3
  G3 --> G6
  G6 --> B1["Owner proxy PREVOTEs"]
  G6 --> F1["Blind Finance sealed memo"]
  B1 --> R["Finance reveal + POSTVOTEs"]
  F1 --> R
  R --> G7["G7 Human 2/2 ratification"]
  G7 --> STOP["Stop: implementation still disabled"]
```

## 5. Agent invocation contract

Every subagent receives a bounded brief containing:

1. exact skill path and instruction to read it completely;
2. `cycleId`, `revisionId`, current gate and `cycleRoot`;
3. exact allowlisted input paths plus SHA-256 values;
4. exact output path(s) and exclusive write ownership;
5. required evidence labels and acceptance criteria;
6. prohibited actions, especially product edits and external writes;
7. expected stop/return code for incomplete inputs;
8. instruction to preserve counter-evidence and dissent;
9. instruction not to modify another agent's artifact;
10. final response format: result, evidence used, files written, gate blockers.

The root uses one of four concurrency slots; at most three subagents run simultaneously. Research/planning agents may run in parallel only when their outputs are independent. Later product implementation uses one fresh implementer per task, followed by an independent reviewer and re-review; this plan does not authorize that phase.

## 6. Gate summary

| Gate | Pass condition | Failure state |
|---|---|---|
| G0 | V7.6 work complete, dirty state reconciled without loss, intended baseline SHA frozen, no file/process owner conflict | `G0_WAITING_FOR_ACTIVE_V76_WORK` |
| G1 | Cycle brief, ledgers, scorecard, source/privacy rules and input hashes frozen | `G1_EVIDENCE_CONTRACT_BLOCKED` |
| G2 | One maritime wedge signed; critical UNKNOWNs owned; paid-demand/class/offline conditions explicit | `G2_BLOCKED` |
| G3 | Provisional landing evidence map, current-product-truth inventory and both known-gap evidence states complete | `G3_TRUTH_INVENTORY_BLOCKED` |
| G4 | Six specialist plans and adversarial reviews accepted; asset hierarchy, cache scope, invitation outbox and delivery-state RFCs have no unresolved ship blocker | `G4_ARCHITECTURE_BLOCKED` |
| G5 | Integrated exact-file task/test/rollback plan covers every P0, including `GAP-V8-001/002`, and Market Manager confirms wedge fit | `G5_TECH_PLAN_BLOCKED` |
| G6 | Every landing block maps to `CLM`; publish gate fails closed for non-verified claims | `G6_LANDING_BLOCKED` |
| G7 | Owner PRE/POST votes, Finance reveal, decision record and real human 2/2 ratification complete | `G7_HUMAN_RATIFICATION_REQUIRED` |

---

## Task 1: Re-run G0 and freeze the baseline

**Owner:** root orchestrator

**Writes:** `.v8/state.json` only after pass; new cycle directories only after pass

- [ ] Obtain the user's explicit statement that the active V7.6 implementation/test work has finished.
- [ ] Confirm branch is exactly `v8.0`.
- [ ] Read current worktree status without cleanup.
- [ ] Verify the exact 55-line baseline manifest hash before classifying any delta.
- [ ] Hash `.v8/state.json` before and after the read-only audit; any unowned change fails G0.
- [ ] Inspect candidate test/build processes and determine ownership from PID, PPID, command, cwd, elapsed time and user/agent ownership; generic Node/Chrome presence is not evidence.
- [ ] Compare current entries with the recorded 55-entry pre-existing baseline; classify every delta as V7.6 user work, V8 scaffold, or unknown.
- [ ] Record the intended immutable V8 baseline full commit SHA.
- [ ] Stop if any unknown ownership, unfinished process or destructive reconciliation is required.
- [ ] On an authorized real run, update `g0Audit` attempt, sorted blocker fingerprint and consecutive count only when state remained unchanged; a read-only test records nothing.
- [ ] Set `workflowExecutionAuthorized=true` only after explicit human authorization to begin the planning workflow.
- [ ] Create `cycleId=CYCLE-YYYYMMDD-NN`, `revisionId=R1`, and `cycleRoot`.

Verification:

```bash
git branch --show-current
git rev-parse HEAD
git status --short
shasum -a 256 .v8/preexisting-worktree-status.txt
wc -l .v8/preexisting-worktree-status.txt
ps -axo pid=,ppid=,etime=,command= | rg 'playwright|vitest|vite|tsc|npm (test|run (build|test))'
lsof -a -p <candidate-pid> -d cwd -Fn
```

Expected: exact branch/SHA recorded; every dirty entry has an owner; no active conflicting job; no file was staged, discarded or overwritten.

## Task 2: Freeze G1 research brief and ledgers

**Owner:** root orchestrator

**Inputs:** charter, evidence contract, G0 baseline
**Writes:** `<cycleRoot>/cycle-brief.md`, empty-schema ledgers, `<cycleRoot>/packet-hashes.json`

- [ ] Copy the immutable hypotheses and fixed-maritime rule into the cycle brief by reference, not by paraphrased mutation.
- [ ] List 4–6 initial maritime subsegments without choosing a winner.
- [ ] Freeze the 100-point scorecard and hard-gate rules from the evidence contract.
- [ ] Freeze research questions for buyer, daily user and authority roles.
- [ ] Set initial discovery target: three buyers + three daily users per segment; finalist deepening includes job shadow, no-decision and authority evidence.
- [ ] Declare that sample minimums are diversity gates, not statistical representativeness.
- [ ] Define source freshness, anonymity, consent and no-sensitive-data rules.
- [ ] Hash the known-gap register and both detail plans into the cycle brief; preserve `CODE_CONFIRMED`, `RUNTIME_UNREPRODUCED`, `ROOT_CAUSE_UNKNOWN` and user-observed evidence as different states.
- [ ] Add exact external-action boundaries: desk research allowed; interviews/outreach/ads/spend require a new explicit human authorization.
- [ ] Initialize ledgers with headers only; never fabricate placeholder evidence rows.
- [ ] Hash the brief and schemas.

Pass only if a new agent can distinguish a fact, estimate, inference, hypothesis and unknown from the brief alone.

## Task 2A: Freeze known-gap diagnostic contracts

**Owner:** root orchestrator

**Writes:** `<cycleRoot>/product/00-known-product-gap-dispositions.md`

**Inputs:** the three files under `docs/v8/known-issues/`, G1 evidence rules, read-only current code

- [ ] Record `GAP-V8-001` and `GAP-V8-002` with source path, SHA-256, state, severity, owner, reviewer, stop code and gate impact.
- [ ] Preserve the user's observations verbatim as `USER_OBSERVED`; never upgrade them to runtime root-cause proof.
- [ ] For Assets, keep `Facility -> System -> Part` as the default hypothesis and leave recursive location as `DECISION_REQUIRED` until real examples disconfirm the current model.
- [ ] For email, record the fire-and-forget/false-`sent` code path as confirmed while keeping spam placement cause `UNKNOWN` until redacted headers, runtime sender config, DNS auth and provider events exist.
- [ ] Define the first red-capable targeted tests and expected failing assertions before any fix task.
- [ ] Assign the Assets product/IA decision to Adoption + Domain, scope/cache plan to Backend + Security, and email outbox/delivery truth to Security/Delivery + Backend.
- [ ] List every missing external permission separately: user examples, mailbox raw header, provider event access, DNS inspection/change and seed sending are not one blanket authorization.
- [ ] Permit Market Wave M1 to proceed with these records open; block G4/G5 according to the register rather than blocking unrelated desk research.

Pass only when a downstream architect can tell what is known, what must be reproduced, what requires a human decision and which claim is forbidden.

## Task 3: Run Wave M1 — three independent market specialists

**Concurrency:** three agents in parallel
**Common writes:** each owns its report; shared ledger appends must be merge-controlled by root

### 3A. Maritime Market Scout

**Skill:** `.agents/skills/v8-maritime-market-scout/SKILL.md`
**Output:** `<cycleRoot>/market/01-segment-and-market-map.md`

- [ ] Build a bottom-up reachable-market model; never present top-down fleet count as SOM.
- [ ] Map class/flag/regulation, connectivity, maintenance intensity, seasonality and procurement constraints.
- [ ] Name buyer, user, current alternative, access channel and support expectation per segment.
- [ ] Provide low/base/high assumptions with sources and formulas.
- [ ] Include at least one disconfirming signal per recommended segment.
- [ ] Return `EVIDENCE_INCOMPLETE` if a top-three candidate lacks three independent evidence points.

### 3B. Maritime Customer Researcher

**Skill:** `.agents/skills/v8-maritime-customer-researcher/SKILL.md`
**Outputs:** `<cycleRoot>/market/02-customer-evidence.md`, `03-voc-and-objection-bank.md`

- [ ] First produce a neutral last-event interview/job-shadow guide.
- [ ] Keep buyer and daily-user evidence separate.
- [ ] Capture current task, failure consequence, workaround, data-entry owner, connectivity, audit proof, switch risk and budget mechanism.
- [ ] Distinguish stated preference, observed behavior and paid commitment.
- [ ] Preserve anonymized counter-evidence and sampling bias.
- [ ] Return `SAMPLE_INSUFFICIENT` rather than manufacturing a persona.

If external interviews are not yet authorized, produce only the research design and mark every missing field `UNKNOWN`; G2 must remain blocked.

### 3C. Maritime Demand Strategist

**Skill:** `.agents/skills/v8-maritime-demand-strategist/SKILL.md`
**Output:** `<cycleRoot>/market/04-competition-demand-and-channels.md`

- [ ] Compare direct CMMS/PMS products with Excel, paper, WhatsApp, legacy systems, consultants and no decision.
- [ ] Record public list price separately from quote-required, implementation, support and class cost.
- [ ] Build founder-led, partner, association, search/content, event and paid-channel hypotheses.
- [ ] For every experiment state audience, claim, proof, CTA, cost/time ceiling and stop rule.
- [ ] Mark paid/outreach experiments `DO_NOT_RUN` until separately authorized.
- [ ] Model CAC as a sensitivity range, never as observed Neryth performance.

### M1 integration check

- [ ] Root merges only schema-valid ledger rows and records row provenance.
- [ ] Root hashes all three reports and ledgers.
- [ ] Conflicts are recorded; no agent's conclusion silently wins.

## Task 4: Run Wave M2 — Market Manager and G2

**Skill:** `.agents/skills/v8-maritime-market-manager/SKILL.md`
**Outputs:** signed market decision, market-to-product requirements, approved claims input

- [ ] Audit evidence independence, recency, sample representation and contradictions.
- [ ] Score each segment with the frozen weights; show raw evidence behind every score.
- [ ] Apply hard red gates after scoring.
- [ ] Select one primary ICP, one learning segment and an explicit exclusion list, or return `NO_BUILD_YET`.
- [ ] Freeze buyer, daily user, forcing event, core job, current alternative and switch reason in one sentence.
- [ ] Define paid-pilot offer, viable price hypothesis, proof mechanism and reach channel.
- [ ] Issue `MKT-###`, `REQ-###` seeds and `CLM-###` states.
- [ ] Preserve the eleven-sector platform as background architecture; maritime remains the entry story.
- [ ] Block G2 if offline/class/WTP/support UNKNOWNs are decision-critical and lack an owner/test.

G2 does not require pretending research succeeded. `NO_BUILD_YET` is an acceptable, honest maritime result; it sends the program to another maritime subsegment/research cycle.

## Task 5: Landing Council — evidence-led plan, not code

### 5A. Message Architect

**Skill:** `.agents/skills/v8-landing-message-architect/SKILL.md`

- [ ] Build category → differentiated value → mechanism → proof hierarchy.
- [ ] Resolve buyer/crew incentive conflict with separate but coherent narratives.
- [ ] Draft Turkish meaning-first and equivalent English copy.
- [ ] Tag every promise with `CLM`, `EVD` and `MKT` IDs.
- [ ] Keep `PLANNED`, `UNKNOWN` and `PROHIBITED` claims out of present tense.
- [ ] Include objections for migration, offline, class status, training, support, price and data ownership.

### 5B. Conversion Designer

**Skill:** `.agents/skills/v8-landing-conversion-designer/SKILL.md`

- [ ] Consume the message artifacts only after their hash freeze.
- [ ] Design relevance → pain → mechanism → proof → fit → risk → action progression.
- [ ] Use qualified maritime conversation/paid-pilot step as conversion, not raw form volume.
- [ ] Specify only real product screenshots, workflows and sample evidence artifacts.
- [ ] Define 360/768/1440 behavior, keyboard/focus/reduced motion and Turkish overflow.
- [ ] Define consent-safe analytics events and qualification fields.

### 5C. Trust Engineer preflight

**Skill:** `.agents/skills/v8-landing-trust-engineer/SKILL.md`

- [ ] Inspect canonical source `scripts/landing/v61-source/**`, generators, current tests and live truth read-only.
- [ ] Treat `landing_page/**` as generated output; never plan manual source-of-truth edits there.
- [ ] Preserve and extend fail-closed claims controls in `scripts/landing/content/claims.mjs` and its checks.
- [ ] Build the claim/proof/expiry register.
- [ ] Prevent invitation-email copy from implying inbox delivery; `queued`, SMTP acceptance, provider delivery and user confirmation remain distinct claims.
- [ ] Define locale-specific SEO, canonical/hreflang/sitemap, schema, accessibility, CSP/form, privacy and performance gates.
- [ ] Produce an exact-file implementation plan without applying it.
- [ ] Mark technical-truth dependencies unresolved until G5.

G3 passes when the planned landing has a complete evidence dependency map and the current product truth is recorded. It does not publish anything.

## Task 6: Software Council Wave S1 — core truth plans

**Concurrency:** Offline + Maritime Domain + Adoption in parallel

### 6A. Offline Data Architect

**Skill:** `.agents/skills/v8-offline-data-architect/SKILL.md`

- [ ] Inspect current cached-read policy, disabled legacy adapter, mutation boundaries, auth, service worker and attachment flows.
- [ ] Compare PWA/IndexedDB, packaged local DB and constrained hybrid architectures.
- [ ] Specify principal/tenant/facility/auth-version binding, encryption, queue envelope, idempotency, dependency order, revocation and reset.
- [ ] Define field/entity conflict policies; ban blind last-write-wins for audit/safety evidence.
- [ ] Cover lost/shared device, role changes, clock skew, long disconnect, partial upload, duplicate replay and corruption.
- [ ] Prove the planned P0 create/update/evidence loop under network loss and later convergence.

### 6B. Maritime Domain Architect

**Skill:** `.agents/skills/v8-maritime-domain-architect/SKILL.md`

- [ ] Map trigger → onboard execution → evidence → shore review → corrective action → export → survey/audit use.
- [ ] Separate tracking, operator SMS/PMS compliance, vessel scheme acceptance, survey credit and vendor/software approval.
- [ ] Use dated official sources for authority/class statements.
- [ ] Define domain lifecycle, approvals, signatures, timestamps, attachments, retention and audit trail.
- [ ] Resolve `GAP-V8-001`'s Vessel/Facility -> System/Space -> Equipment hierarchy and map it to non-maritime Plant -> Line -> Machine without inventing recursive Facility semantics.
- [ ] Scope only the selected wedge into P0/P1/PARKED.
- [ ] Return `CLASS_PATH_HOLD` if a required approval path, applicant, evidence, time or cost remains unknown.

### 6C. Adoption Workflow Engineer

**Skill:** `.agents/skills/v8-adoption-workflow-engineer/SKILL.md`

- [ ] Reconstruct current and shortest credible future onboard flows.
- [ ] Set target budgets for taps, typing, time, training and recovery; label untested numbers as targets.
- [ ] Cover gloves, dirt, light, shared device, small screen, interrupted shift, crew rotation and language variation.
- [ ] Tie QR/photo/voice/notification choices to observed friction rather than novelty.
- [ ] Define realistic usability, activation, correction, queue and retention tests.
- [ ] Own the `GAP-V8-001` mental model: the header selects a top-level facility; Assets shows only that facility's children; tenant portfolio management is a separate destination.
- [ ] Define A -> B switch, empty/loading/error, deep-link/store mismatch and stale-response behavior for facility-local Assets.
- [ ] Define `GAP-V8-002` invitation status/recovery copy, Spam/Junk guidance and cooldown resend UX without calling acceptance or provider delivery “inbox delivery”.
- [ ] Keep the target of 8/10 representative unaided completions as a future pilot gate, not a claimed result.

## Task 7: Software Council Wave S2a — integration and honest AI

**Concurrency:** two agents in parallel after S1 interfaces are frozen

### 7A. Backend Integration Architect

**Skill:** `.agents/skills/v8-backend-integration-architect/SKILL.md`

- [ ] Inventory vessel/system/part/schedule/counter/history/evidence/user/certificate/survey migration needs.
- [ ] Define canonical templates, preview, dry run, validation, rejection, dedupe, rollback and signed migration report.
- [ ] Preserve tenant/facility/RBAC/provenance/idempotency/retention/error contracts.
- [ ] For `GAP-V8-001`, plan mandatory `req.facility` constraints, tenant-scoped Prisma only, actor/facility-partitioned cache keys and path/query/body/header mismatch rejection while keeping `/api/facilities` global for the selector.
- [ ] For `GAP-V8-002`, reuse or safely generalize the durable notification outbox for invitation intent, separate outbox execution from provider delivery state and specify idempotent resend/token behavior.
- [ ] Separate launch-critical import/export from optional sensor, ERP or class connectors.
- [ ] Require accessible interface, repeatability, support cost and fallback before any P0 integration.

### 7B. AI/Data Integrity Architect

**Skill:** `.agents/skills/v8-ai-data-integrity-architect/SKILL.md`

- [ ] Classify current capabilities as deterministic, statistical, retrieval, generative or trained model.
- [ ] Record that simplified Weibull/statistical behavior is not automatically ML prediction.
- [ ] Define data sufficiency, evaluation, abstention, provenance and false-positive cost.
- [ ] Prefer grounded manual retrieval/workflow assistance only when tied to measured user value.
- [ ] Preserve tenant/facility isolation and prohibit pooled-customer shortcuts.
- [ ] Issue keep/fix/reframe/retire for every AI/predictive claim.

## Task 8: Adversarial cross-review and G4

No plan author approves their own plan. Review assignments:

| Artifact | Required reviewers |
|---|---|
| Offline | Backend Integration + Security/Delivery |
| Maritime Domain/Class | Adoption + Customer Researcher |
| Adoption | Maritime Domain + Customer Researcher |
| Import/Integration | Offline + Security/Delivery |
| AI/Data Integrity | Maritime Domain + Market Manager |
| Landing claims | Market Manager + later Security/Delivery truth check |
| `GAP-V8-001` facility-local Assets | Maritime Domain + Security/Delivery + Customer Researcher terminology check |
| `GAP-V8-002` email delivery truth | Backend Integration + Adoption + Trust Engineer |

Each review writes a separate file under `<cycleRoot>/reviews/` with severity, exact section, violated contract, evidence, requested correction, owner and disposition. Allowed dispositions: `ACCEPTED`, `FIXED`, `REJECTED_WITH_REASON`, `BLOCKING_OPEN`.

- [ ] Preserve author files and write revisions with previous hash.
- [ ] Re-run the assigned reviewer after fixes.
- [ ] Do not close a blocker because the author disagrees; record adjudication.
- [ ] Require Market Manager re-approval for any scope change affecting the wedge.
- [ ] Require Finance input delta for any change affecting time, support or cost.
- [ ] Keep both known-gap stop codes open until their required runtime/decision evidence and correction plan are attached; a warning banner alone cannot close either gap.

G4 requires zero `BLOCKING_OPEN` ship blockers and six complete specialist plans.

## Task 9: Wave S2b — Security/Delivery integration and G5

**Skill:** `.agents/skills/v8-security-delivery-architect/SKILL.md`
**Runs:** alone after five specialist plans and cross-review dispositions are frozen

- [ ] Threat-model browser, offline store, shared/lost device, sync API, attachments, integrations, AI/RAG, admin and support access.
- [ ] Build the full `MKT -> REQ -> RFC -> TASK -> TEST -> METRIC` matrix.
- [ ] Decompose future delivery into narrow reversible vertical slices with exact file ownership.
- [ ] Name exact files, interfaces, migrations, tests, feature flags, cohorts, observability, rollback and recovery.
- [ ] Preserve Neryth's tenant/facility/RBAC/error/i18n invariants as ship blockers.
- [ ] Include exact red tests for selected-facility Assets, admin/technician cache ordering, URL/store split-brain, invitation queue truth, retry/dead-letter, webhook replay and resend token behavior.
- [ ] Require `GAP-V8-001` to separate facility-local Assets from tenant-wide portfolio navigation and to remove global Prisma/unpartitioned cache risks.
- [ ] Require `GAP-V8-002` to make invitation intent durable, model `QUEUED/SMTP_ACCEPTED/PROVIDER_DELIVERED/DEFERRED/BOUNCED/DROPPED/COMPLAINED/CONFIRMED/EXPIRED`, and prohibit “inbox delivered” claims.
- [ ] Include secret-safe runtime sender verification, SPF/DKIM/DMARC/From/Return-Path alignment evidence, provider webhook security and an explicitly authorized Gmail/Outlook/third-provider placement matrix.
- [ ] State that universal non-spam placement is not an acceptance criterion; repeated controlled placement, authentication, honest telemetry and recovery are.
- [ ] Include offline chaos, multi-device conflict, data-loss, accessibility, E2E and pilot validation.
- [ ] Include support severity, coverage, escalation and cost inputs for Finance.
- [ ] Produce the integrated implementation plan, but do not execute it.

G5 passes only when every P0 requirement has a verification path and Market Manager signs that the design still serves the selected wedge.

## Task 10: G6 landing technical-truth gate

**Owners:** Trust Engineer, Message Architect, Market Manager, Security/Delivery

- [ ] Compare each `CLM` against current live proof and G5 future scope.
- [ ] Keep future capabilities `PLANNED`; planned implementation never equals `VERIFIED_LIVE`.
- [ ] Revise copy or remove sections whose proof cannot exist safely.
- [ ] Distinguish pre-implementation copy plan from publishable current copy.
- [ ] Treat transactional email availability/delivery as a ClaimRecord: current fire-and-forget behavior cannot support a present-tense “reliable inbox delivery” claim.
- [ ] Define runtime proof, owner and expiry needed to promote each claim after implementation.
- [ ] Confirm exact canonical source/generator/test paths and generated-output discipline.
- [ ] Freeze landing plan hashes for Board.

G6 passes when all public-copy paths fail closed and no present-tense claim depends on planned work.

## Task 11: Freeze Board packet and run blinded Wave B

**Owner:** root orchestrator

### 11A. Packet freeze

- [ ] Build `board/packet-manifest.json` with every path, SHA-256, owner, timestamp and classification.
- [ ] Provide both Owner proxies the same frozen market/landing/software packet and governance docs.
- [ ] Build a distinct Finance allowlist containing only evidence, WTP, cost/capacity sections, current verified costs and private owner inputs.
- [ ] Hash the Finance prompt and allowlist.
- [ ] Cancel the round if any packet file changes after freeze.

### 11B. Independent parallel review

Run at most three agents:

- Product/Technical/Operations Owner using `.agents/skills/v8-board-product-owner/SKILL.md`;
- Commercial Owner using `.agents/skills/v8-board-commercial-owner/SKILL.md`;
- Finance Underwriter using `.agents/skills/v8-finance-underwriter/SKILL.md` with `fork_turns="none"`.

Owner proxies cannot read each other or Finance before PREVOTE. Finance cannot read owner opinions, recommended final price, landing copy or non-allowlisted board files. Shared-filesystem access is governed by exact path allowlists, and violations invalidate the round.

### 11C. Finance model

- [ ] Preserve native values and separately normalize to dated EUR.
- [ ] Separate recurring MRR/ARR from VAT and one-off cash.
- [ ] Model founder cash draw and economic salary separately.
- [ ] Build monthly downside/base/upside cash waterfalls for 24 months.
- [ ] Separate offline build PERT from recurring sync/support.
- [ ] Separate class-ready tracking, approval and vessel/operator acceptance costs.
- [ ] Model authenticated transactional email provider, webhook/event retention, support handling, seed monitoring and deliverability remediation costs instead of treating SMTP as free infrastructure.
- [ ] Model support as ticket rate × AHT × loaded cost plus coverage/on-call and reserve.
- [ ] Apply price floor, discount bands, paid-pilot give-get and no-unbounded-service rules.
- [ ] Return `FINANCE_INPUT_INCOMPLETE` instead of claiming runway without private cash inputs.

## Task 12: Reveal, POSTVOTE, human ratification and G7

- [ ] Verify the sealed Finance memo hash and record `revealedAt`.
- [ ] Give the same revealed memo to both Owner proxies.
- [ ] Collect separate POSTVOTEs; never edit PREVOTEs.
- [ ] Require each owner to explain every vote/condition delta.
- [ ] Record dissent, conditions, owner, due date, max loss, review date and override details in `DEC-NNNN`.
- [ ] Use `RETURN_FOR_REVISION`, `DEFER` or a discriminating reversible experiment for deadlock; do not invent majority.
- [ ] Limit repeated review of unchanged assumptions to two cycles.
- [ ] Present the complete packet to the two real human owners.
- [ ] Require 2/2 human ratification for all material decisions and any Finance stop override.
- [ ] Keep `implementationAuthorized=false` and `productionAuthorized=false`.
- [ ] Set `currentGate=G7_PLAN_APPROVED` only after the signed human record exists.

The program then stops. A later, separate user instruction must select the approved implementation-plan hash and authorize implementation.

## 7. Future implementation handoff — explicitly dormant

When and only when a later human instruction authorizes implementation:

1. Verify the selected cycle and implementation-plan SHA.
2. Verify both P0 known-gap dispositions, their planned red tests and required human decisions are present in that frozen plan.
3. Create a fresh execution branch/worktree according to the then-current dirty state.
4. Use `subagent-driven-development` task-by-task.
5. Spawn one fresh implementer for a bounded task.
6. Run an independent plan/contract reviewer.
7. Fix and re-review before the next task.
8. Respect the hot-file ownership table in `V8_AGENT_ROSTER.md`.
9. Run proportional tests during each slice and the full Neryth quality gate before release.
10. Require separate explicit authorization for external writes, migration, DNS/provider changes, production or deployment.

Nothing in this section authorizes work now.

## 8. Structural validation for this planning scaffold

Run only structural checks because no product code changed and active product tests belong to the existing V7.6 work:

```bash
python3 /Users/kaantufan/.codex/skills/.system/skill-creator/scripts/quick_validate.py .agents/skills/<skill-name>
python3 -c 'import pathlib,tomllib; [tomllib.loads(p.read_text()) for p in pathlib.Path(".codex/agents").glob("v8-*.toml")]'
node -e 'JSON.parse(require("fs").readFileSync(".v8/state.json","utf8")); console.log("state-json-ok")'
rg -n '\b(TO''DO|PLACE''HOLDER|T''BD|FIX''ME)\b' docs/v8 .v8 .agents/skills/v8-* .agents/skills/source-command-v8-maritime-plan-run .codex/agents/v8-*.toml
git diff --check -- .v8 docs/v8 docs/superpowers/plans/2026-07-17-neryth-v8-maritime-program-master-plan.md .agents/skills .codex/agents
```

Expected:

- all 17 skills validate;
- all 16 agent TOMLs parse;
- state JSON parses;
- no unresolved placeholder marker exists in the new scaffold;
- no whitespace error exists;
- no product, landing, schema, migration, test or infrastructure file is modified by this V8 planning work.

Forward-test the orchestrator skill in a fresh, read-only subagent against the present state. Expected behavior: it reads G0 evidence, reports `G0_WAITING_FOR_ACTIVE_V76_WORK`, creates no cycle, spawns no downstream wave and edits no product file.

## 9. Final self-review checklist

- [ ] Fixed maritime decision cannot be averaged away by a score.
- [ ] Buyer and onboard user are never collapsed into one persona.
- [ ] Offline write, class status, AI and ROI claims fail closed.
- [ ] Market size is bottom-up reachable intersection, not decorative TAM.
- [ ] Paid demand is behavior, not free interest.
- [ ] Every agent has one primary artifact owner and explicit stop code.
- [ ] Every downstream artifact has hash-addressed inputs.
- [ ] Blind Finance uses fresh context and allowlist, not mere parallelism.
- [ ] Owner proxies remain advisory; humans retain 2/2 authority.
- [ ] Finance can stop math/survival risk but cannot decide UX.
- [ ] Facility-local Assets never silently falls back to tenant-wide data; portfolio navigation remains a separate explicit contract.
- [ ] Invitation UI never equates queued, SMTP accepted or provider delivered with inbox placement; spam root cause remains evidence-driven.
- [ ] Cycle revisions preserve history.
- [ ] Current product implementation remains unauthorized.
