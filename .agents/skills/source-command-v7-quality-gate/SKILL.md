---
name: "source-command-v7-quality-gate"
description: "Neryth V7.1 — run the 14-step quality gate via fixer-control subagent"
---

# source-command-v7-quality-gate

Use this skill when the user asks to run the migrated source command `v7-quality-gate`.

## Command Template

Delegate to the **fixer-control** subagent to run the V7.1 14-step quality gate against the current branch.

Pass this context:
- Current branch and HEAD: derive with `git branch --show-current && git rev-parse HEAD`
- Scope: changes between this branch and `main`: `git diff main..HEAD --stat`
- Acceptance: verdict must be PASS, PASS_WITH_WARNINGS, or BLOCKED. If BLOCKED, provide file:line for each finding.

Use the Task tool with:
```
{
  "subagent_type": "fixer-control",
  "description": "V7.1 quality gate review",
  "prompt": "Run the full 14-step Neryth V7.1 Quality Gate against the current branch (vs main). Use grep to verify no raw Prisma without tenantPrisma, no OpenAI secrets in frontend, no edits to forbidden files, god-dashboard untouched. Run tsc/vitest/eslint/audit. Return the structured verdict from your spec."
}
```

After the subagent reports, present its verdict verbatim to Kaan.
