---
name: "source-command-v7-status"
description: "Neryth V7.1 — print branch, last commit, Conductor state, DB tunnel status, pending decisions"
---

# source-command-v7-status

Use this skill when the user asks to run the migrated source command `v7-status`.

## Command Template

Print a one-screen V7.1 status overview. Run these in sequence and present a tight summary (no fluff):

1. **Git context**: `git branch --show-current && git log -1 --format='%h %ad %s' --date=short`
2. **Uncommitted**: `git status --short | wc -l` (one number)
3. **Conductor state**: read `.conductor/state.json` and report:
   - schedule.last_run_at, schedule.next_run_at, schedule.paused
   - decisions_pending.length
   - per-track status + next_eligible_at
4. **DB tunnel**: `lsof -iTCP:5433 -sTCP:LISTEN | head -1` — OPEN/CLOSED
5. **Pending decisions**: list `memory/decision_pending_*.md` files (just filenames)

Output format:
```
📍 Branch: v7.1 @ <sha> (<date>) — <subject>
📝 Uncommitted: <n> files
🎼 Conductor: paused=<bool>, next_run=<iso>, pending=<n>
   - test_optimizer: idle, eligible at <iso>
   - sec_auditor: idle, eligible at <iso>
   - ...
🔌 DB tunnel: OPEN | CLOSED
🗳️  Pending decisions: <list>
```

Keep it under 15 lines. No suggestions, no next steps — just the snapshot.
