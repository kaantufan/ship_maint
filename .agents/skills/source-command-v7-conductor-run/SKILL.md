---
name: "source-command-v7-conductor-run"
description: "Neryth V7.6 — wake the Conductor manually (normally runs every 2h via scheduled task)"
---

# source-command-v7-conductor-run

Use this skill when the user asks to run the migrated source command `v7-conductor-run`.

## Command Template

Invoke the **conductor** subagent to perform one Conductor cycle.

Conductor will:
1. Read `.conductor/state.json`
2. Check pause flags, decisions_pending count, time since last run
3. Identify eligible tracks
4. Run each eligible track via its dedicated subagent (`conductor-test-optimizer`, etc.)
5. Update state atomically (tmp + rename)
6. Refresh dashboard artifact
7. Append run summary to memory

Use `spawn_agent` with task name `conductor_cycle` and this message:
```
Perform one Conductor cycle now using `.codex/agents/conductor.toml` as the role
contract. Honor pause flags. Run eligible tracks sequentially. Update
.conductor/state.json atomically. Report which tracks ran, which were skipped
(with reason), and any new decisions pending.
```

After completion, also run `/v7-status` to confirm state changes.
