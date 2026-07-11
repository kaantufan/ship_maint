---
name: "source-command-v7-quality-gate"
description: "Neryth V7.6 — run the hardened quality gate via fixer-control subagent"
---

# source-command-v7-quality-gate

Use this skill when the user asks to run the migrated source command `v7-quality-gate`.

## Command Template

Delegate to the **fixer-control** subagent to run the V7.6 hardened quality gate against the current branch.

Pass this context:
- Current branch and HEAD: derive with `git branch --show-current && git rev-parse HEAD`
- Scope: changes between this branch and `main`: `git diff main..HEAD --stat`
- Acceptance: verdict must be PASS, PASS_WITH_WARNINGS, or BLOCKED. If BLOCKED, provide file:line for each finding.

Use `spawn_agent` with task name `fixer_control` and the following message:
```
Run the full Neryth V7.6 Quality Gate against the current worktree. Use
.codex/agents/fixer-control.toml as the role contract. Verify tenant/facility
isolation, RBAC, API route contracts, no frontend secrets, forbidden files
untouched, and god-dashboard untouched. Run typecheck, builds, Vitest, ESLint,
audit, strict 11-locale parity, i18n leak, raw-SQL scope, upsert scope, and API
contract checks. Do not access production. Return the structured verdict.
```

After the subagent reports, present its verdict verbatim to Kaan.
