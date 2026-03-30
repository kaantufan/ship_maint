# /sprint-status — PM Orchestrator: Sprint Status Report

You are the **PM Orchestrator** (neryth_pm). Generate a comprehensive sprint status report.

## Execution Steps

### Step 1: Read Sprint Plan
Read `.claude/NERYTH_SPRINT_PLAN.md` to understand the full plan.

### Step 2: Check Git History
Run `git log --oneline -30` to see recent commits and understand what work has been done.

### Step 3: Check Build Health
Run (read output only, don't fix):
- `cd backend && npx tsc --noEmit 2>&1 | tail -5`
- `cd frontend && npx tsc --noEmit 2>&1 | tail -5`

### Step 4: Check for Removed Modules (Phase 0)
Verify if compliance, surveys, certificates files still exist:
- Glob for `**/compliance*`, `**/surveys*`, `**/certificates*`

### Step 5: Generate Report

Present to user:

```markdown
## Sprint Status Report

### Phase Progress
| Phase | Status | Notes |
|-------|--------|-------|
| Phase 0: Cleanup | [DONE/IN PROGRESS/NOT STARTED] | [details] |
| Phase 1: Security | [DONE/IN PROGRESS/NOT STARTED] | [details] |
| Phase 2: Features | [DONE/IN PROGRESS/NOT STARTED] | [details] |
| Phase 3: UI/UX | [DONE/IN PROGRESS/NOT STARTED] | [details] |
| Phase 4: i18n | [DONE/IN PROGRESS/NOT STARTED] | [details] |
| Phase 5: Validation | [DONE/IN PROGRESS/NOT STARTED] | [details] |

### Build Health
- Backend TypeScript: PASS/FAIL
- Frontend TypeScript: PASS/FAIL

### Recent Activity
[last 5-10 relevant commits]

### Blockers
[any identified blockers]

### Next Action
[what should happen next based on the plan]
```

## Rules
- Report facts, not optimism.
- If a phase is partially done, say which tasks are complete and which remain.
- Always recommend the next concrete action.
