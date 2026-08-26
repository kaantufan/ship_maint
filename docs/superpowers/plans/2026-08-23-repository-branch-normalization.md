# Repository Branch Normalization Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reduce Neryth's branch registry to three active shared branches, preserve every dirty worktree, and retire historical local branches behind immutable archive tags.

**Architecture:** GitHub keeps `main`, the repository-consolidation PR branch, and the exact live WAL branch. Dirty local work is retained in place but renamed to descriptive, date-stamped WIP branches. Clean historical local branches are tagged at their exact tips, pushed to GitHub, verified by dereferenced SHA, and only then deleted locally.

**Tech Stack:** Git refs, Git worktrees, GitHub CLI, annotated Git tags, Markdown branch registry.

## Global Constraints

- Never reset, clean, checkout over, move, or delete a dirty worktree.
- Do not merge `main`, deploy, mutate DNS, or change the production tag.
- Preserve `production/hostinger/2026-08-23-ddf6b543` at exact commit `ddf6b5435da52c62569d51703dbdbd96aac0a005`.
- Preserve PR #10 head `codex/repo-consolidation-20260823` and keep it draft until canonical GitHub Actions run successfully.
- Use `codex/<topic>-YYYYMMDD` for every retained implementation branch.
- Create and remotely verify an annotated archive tag before deleting any unique historical branch.

---

### Task 1: Reattest the branch and worktree inventory

**Files:**
- Modify: none

**Interfaces:**
- Consumes: the shared Git object database under `/Users/kaantufan/Desktop/neryth/.git`
- Produces: an exact mapping of branch name, tip SHA, worktree path, and dirty state

- [x] **Step 1: Verify the three shared branches**

Run:

```bash
/Users/kaantufan/.cache/codex-runtimes/codex-primary-runtime/dependencies/bin/fallback/git ls-remote --heads origin
```

Expected: exactly `main`, `codex/repo-consolidation-20260823`, and `codex/wal-retention-20260823`.

- [x] **Step 2: Verify all local worktrees**

Run:

```bash
/Users/kaantufan/.cache/codex-runtimes/codex-primary-runtime/dependencies/bin/fallback/git worktree list --porcelain
```

Expected: 17 registered worktrees, of which 14 are dirty and must be retained, two are clean active branches, and one is the detached bootstrap cache.

### Task 2: Archive historical local-only branches

**Files:**
- Modify: none

**Interfaces:**
- Consumes: 13 exact historical branch tips
- Produces: 13 annotated `archive/2026-08-23/local/*` tags on GitHub

- [x] **Step 1: Create annotated tags at exact branch tips**

Create the following mappings:

```text
codex/backup-server-disk-retention-review2-0ed6246 -> archive/2026-08-23/local/server-disk-retention-review2
codex/backup-server-disk-retention-runbook-1273ab2 -> archive/2026-08-23/local/server-disk-retention-runbook
codex/remaining-ai-integration-fixes -> archive/2026-08-23/local/ai-integration-fixes
codex/remaining-ai-limiter -> archive/2026-08-23/local/ai-admission-limiter
codex/remaining-ai-privacy -> archive/2026-08-23/local/ai-provider-privacy
codex/remaining-b2-retention -> archive/2026-08-23/local/b2-retention-cutover
codex/remaining-backup-cutover -> archive/2026-08-23/local/backup-cutover
codex/server-switch-auth-20260805 -> archive/2026-08-23/local/server-switch-auth
codex/server-switch-email-20260805 -> archive/2026-08-23/local/server-switch-email
codex/server-switch-ops-20260805 -> archive/2026-08-23/local/server-switch-ops
codex/server-switch-root-gates -> archive/2026-08-23/local/server-switch-root-gates
codex/server-switch-storage-20260805 -> archive/2026-08-23/local/server-switch-storage
release/server-switch-20260805 -> archive/2026-08-23/local/server-switch-release-local
```

- [x] **Step 2: Push and dereference every tag**

Run `git push origin refs/tags/<exact-tag>` for all 13 tags, then run `git ls-remote origin 'refs/tags/<exact-tag>^{}'` and compare every returned SHA with its former branch tip.

- [x] **Step 3: Delete only the 13 now-archived local branches**

Run `git branch -D <exact-branch>` only after all remote dereferenced tag checks pass.

### Task 3: Rename dirty worktrees without changing their contents

**Files:**
- Modify: none

**Interfaces:**
- Consumes: 13 checked-out dirty branches and one detached dirty worktree
- Produces: 14 descriptive local WIP branches with unchanged HEADs and unchanged status payloads

- [x] **Step 1: Rename the checked-out branches in their own worktrees**

Apply these exact mappings:

```text
server_switch -> codex/wip-workspace-recovery-20260823
codex/customer-pilot-20260816 -> codex/wip-customer-pilot-conflict-recovery-20260823
codex/customer-pilot-release-20260816 -> codex/wip-customer-pilot-runtime-cleanup-20260823
codex/program-closure-20260819 -> codex/wip-landing-duplicate-recovery-20260823
codex/admin-control-plane-v1 -> codex/wip-admin-duplicate-recovery-20260823
codex/maintenance-cp2-cp4 -> codex/wip-maintenance-artifact-recovery-20260823
codex/mobile-app-v1 -> codex/wip-mobile-build-control-recovery-20260823
codex/Neryth_prod_12Aug -> codex/wip-production-rehearsal-artifacts-20260823
codex/Neryth_prod_12Aug-hostile-pg -> codex/wip-postgres-isolation-gate-20260823
codex/Neryth_prod_12Aug-mobile-client -> codex/wip-mobile-security-artifacts-20260823
codex/Neryth_prod_12Aug-mobile-integration -> codex/wip-mobile-contract-artifact-20260823
codex/security-appsec-server -> codex/wip-appsec-test-artifacts-20260823
codex/server-switch-implementation-20260805 -> codex/wip-server-switch-artifact-recovery-20260823
```

Run `git -C <exact-worktree> branch -m <new-name>` for each mapping. Do not change the worktree path.

- [x] **Step 2: Attach the detached BOM worktree**

Run:

```bash
/Users/kaantufan/.cache/codex-runtimes/codex-primary-runtime/dependencies/bin/fallback/git -C /Users/kaantufan/Desktop/neryth/neryth-bom-apply switch -c codex/wip-work-order-materials-20260823
```

Expected: HEAD remains `36d5fff3caebdb4256cb3bafac33adb7819cbe95`; all modified and untracked files remain unchanged.

- [x] **Step 3: Remove stale upstream configuration**

For each renamed WIP branch, unset any upstream whose remote branch is gone. Do not create or push WIP branches.

### Task 4: Refresh the durable branch registry

**Files:**
- Modify: `.github/BRANCHING.md`
- Create: `docs/superpowers/plans/2026-08-23-repository-branch-normalization.md`

**Interfaces:**
- Consumes: the final verified branch/worktree inventory
- Produces: a human-readable active, WIP, archive, and cache registry

- [x] **Step 1: Replace the stale consolidation registry**

Document the three active shared branches, the 14 renamed WIP branches and their exact worktree paths, the detached bootstrap cache, and the archive-tag recovery rule.

- [x] **Step 2: Commit and push the documentation update**

Run:

```bash
git add .github/BRANCHING.md docs/superpowers/plans/2026-08-23-repository-branch-normalization.md
git commit -m "docs(repo): normalize branch registry"
git push origin codex/repo-consolidation-20260823
```

Expected: PR #10 receives the registry update and remains draft.

### Task 5: Verify the final topology

**Files:**
- Modify: none

**Interfaces:**
- Consumes: final local and remote Git refs
- Produces: auditable completion evidence

- [x] **Step 1: Recheck GitHub**

Expected remote heads:

```text
main
codex/repo-consolidation-20260823
codex/wal-retention-20260823
```

- [x] **Step 2: Recheck local branches and worktrees**

Expected: 17 local branches and 17 worktrees. Fourteen worktrees remain dirty under `codex/wip-*`, two active worktrees remain clean, and the bootstrap cache remains clean/detached.

- [x] **Step 3: Verify preservation**

Compare every worktree's pre-rename and post-rename HEAD SHA and porcelain status digest. Expected: exact equality; only symbolic branch names change.

- [x] **Step 4: Verify documentation**

Run `git diff --check`, confirm the consolidation worktree is clean after commit, and confirm PR #10 points to the new documentation commit.
