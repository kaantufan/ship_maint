---
name: source-command-v8-maritime-plan-run
description: Continue the gated Neryth V8 maritime planning workflow from `.v8/state.json`. Use when the user asks to start, resume, run, or continue V8 planning after current V7.6 work finishes. Orchestrates market, landing, software, finance, and board agents without implementing product code until explicit implementation authorization.
---

# Run V8 Maritime Planning

## Start gate

1. Read `AGENTS.md`, `docs/v8/V8_MARITIME_CHARTER.md`, `docs/v8/V8_AGENT_ROSTER.md`, `docs/v8/V8_EVIDENCE_AND_HANDOFF_CONTRACTS.md`, `docs/v8/V8_BOARD_AND_FINANCE_GOVERNANCE.md`, `docs/superpowers/plans/2026-07-17-neryth-v8-maritime-program-master-plan.md`, and `.v8/state.json` completely.
2. Verify the current branch is `v8.0`.
3. Verify `.v8/preexisting-worktree-status.txt` has 55 LF-terminated lines and hashes to the recorded SHA-256. Compare exact path/status deltas; count+hash alone is not ownership evidence.
4. Inspect worktree and candidate test/build processes. For each candidate, correlate PID, PPID, command, cwd (`lsof -a -p <pid> -d cwd -Fn`), elapsed time, and known owner; generic Node/Chrome presence is not proof. Never discard, stage, commit, rename, or overwrite unrelated work.
5. Treat every `currentGate` value beginning with `G0_` as G0. If prior V7.6 work is unconfirmed, a relevant process/file owner is unresolved, the state changes during the audit, or `intendedV8BaselineSha` is null, report exact evidence and stop. Do not create a cycle or mark the goal blocked on the first occurrence.
6. On an authorized real run, persist `g0Audit.attemptCount`, blocker fingerprint, result, and consecutive-same-blocker count only if `.v8/state.json` remained unchanged during the read and the update can be applied safely. In a read-only test or when another writer is detected, report the unrecorded attempt and do not write.
7. Once G0 passes, create an immutable `cycleId` (`CYCLE-YYYYMMDD-NN`), set `cycleRoot=docs/v8/cycles/<cycleId>`, and freeze the exact input/output path manifest before spawning agents.
8. Enforce `planningOnly=true` and `implementationAuthorized=false`; no product, landing, migration, deploy, paid ad, outreach, or external write is allowed.

## Concurrency

The root consumes one of four slots, so run at most three subagents concurrently:

- Wave M1: Market Scout, Customer Researcher, Demand Strategist.
- Wave M2: Market Manager synthesis and gate.
- Wave L1-L3: Message Architect, then Conversion Designer, then Trust Engineer. Trust may preflight current sources earlier, but its final output must consume the frozen message and conversion artifacts and still wait for the G6 technical-truth gate.
- Wave S1: Offline, Maritime Domain, Adoption agents.
- Wave S2a: Backend Integration and AI/Data Integrity in parallel.
- Wave S2b: Security/Delivery alone after all five specialist plans and review dispositions exist.
- Wave B: Product Owner and Commercial Owner receive only the frozen board packet. Spawn Finance with `fork_turns="none"` and only the exact finance input allowlist from governance; it must not read owner reviews, recommended final price, landing copy, or non-allowlisted board files.
- Wave F: orchestrator reconciles conditions and records the final human decision.

## Gate discipline

- Never start a downstream wave from partial or unapproved inputs.
- Pass each agent its exact skill path, `cycleId`, immutable input hashes, output path, acceptance criteria, and prohibited actions.
- Preserve raw findings, dissent, and `UNKNOWN` states.
- Other than the safe G0 audit metadata defined above, update `.v8/state.json` only after verifying required artifacts exist and their gate checks pass.
- The Market Manager may veto evidence gaps; either Owner may veto product/commercial risk; Finance may block on survival economics. Only the human owners can accept a recorded override.
- Before OWNER_PREVOTE, write `cycleRoot/board/packet-manifest.json`. If any packet hash changes, cancel the review and open a new revision.
- Record Finance prompt/allowlist hash, `sealedAt`, memo hash, `revealedAt`, and every PREVOTE-to-POSTVOTE delta.

## Stop condition

Finish planning at `G7_PLAN_APPROVED` with implementation still disabled. Implementation begins only after a new explicit user instruction flips authorization and selects the approved execution plan.
