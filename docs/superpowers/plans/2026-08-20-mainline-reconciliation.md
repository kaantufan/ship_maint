# Neryth Mainline Reconciliation Implementation Plan

> **Execution owner:** Codex mainline integration task. Execute only in the isolated `codex/mainline-reconciliation-20260820` worktree.

**Goal:** Fast-forward the four-month-stale `main` branch to the latest validated production-descendant line, publish an exact branch disposition record, preserve all dirty or divergent owner work, and leave explicit release gates instead of ambiguous readiness claims.

**Architecture:** The validated line is linear: `origin/main` (`a00cb9e…`) is an ancestor of the documentation closure (`bde8a4f…`), and the deployed runtime (`f9d9f84…`) is the direct parent of that documentation commit. Mainline integration therefore uses a fast-forward plus documentation-only reconciliation commits. The divergent server-switch and experimental branches are not merged; they remain preserved until a separate patch-level review proves they are still applicable.

**Tooling:** Pinned Command Line Tools Git, Node 22.13, repository test/build scripts, GitHub Actions, exact-SHA production readback.

---

## Hard safety boundaries

- Never reset, clean, stash, stage, delete, or rewrite `/Users/kaantufan/Desktop/neryth` or any dirty registered worktree.
- Preserve the eleven untracked `landing_page/* 2.*` files in the program-closure worktree.
- Do not merge `release/server-switch-20260805`, `real-golf`, native-mobile, V8, or security-test branches into main without a separate review.
- Do not force-push `main`. Publish with two compare-and-fast-forward updates only: frozen old main `a00cb9e…` → already-deployed runtime `f9d9f84…`, then exact runtime → verified reconciliation candidate. Re-fetch and compare the expected remote value before each update.
- Do not deploy a documentation-only mainline commit. Production runtime remains `f9d9f84973f433ae81057b396408dce113006d4b` until a later executable release passes its own deploy gate.
- Do not activate paid SendGrid or another paid provider. OpenAI remains enabled under the already-funded account and existing usage limits.

## Task 1: Freeze the source graph

**Inputs:**

- `origin/main` = `a00cb9e0a2419d5d7e41a4f5fbd1cba4847e1e57`
- `origin/codex/program-closure-20260819` = `bde8a4f467294ad89d1df07d1d4497e8d41cca01`
- production runtime = `f9d9f84973f433ae81057b396408dce113006d4b`

**Procedure:**

1. Fetch and prune remote-tracking metadata with the pinned Git binary.
2. Record every local branch, remote branch and registered worktree.
3. Calculate ancestry, left/right commit counts and `git cherry` patch equivalence against `bde8a4f…`.
4. Read production branch, HEAD, runtime labels and container health without mutation.

**Acceptance:**

- `main -> bde8a4f…` is `0 / 1365` and ancestor-only.
- `f9d9f84… -> bde8a4f…` is `0 / 1` and the only delta is nine documentation files.
- Dirty worktrees and divergent branch tips are enumerated before any branch deletion.

## Task 2: Build the isolated main candidate

**Files:**

- Create this plan.
- Create `docs/program-management/inventory/2026-08-20-mainline-branch-reconciliation.md`.
- Create `docs/program-management/release/2026-08-20-open-gate-register.md`.
- Update `README.md` and the program-management entry documents to make `main` the canonical line.

**Procedure:**

```bash
/Library/Developer/CommandLineTools/usr/bin/git worktree add \
  -b codex/mainline-reconciliation-20260820 \
  /Users/kaantufan/Desktop/neryth-mainline-integration-20260820 \
  origin/main

/Library/Developer/CommandLineTools/usr/bin/git merge --ff-only \
  origin/codex/program-closure-20260819
```

**Acceptance:**

- No merge commit and no conflict.
- The integration worktree is the only edited tree.
- The source content baseline remains the deployed runtime plus documentation-only closure.

## Task 3: Verify the exact candidate

**Required gates:**

1. Node 22.13 syntax and repository static checks.
2. Backend typecheck, lint, build and full Vitest.
3. Frontend typecheck/build, lint and full Vitest.
4. Prisma validate/generate plus raw-SQL and upsert isolation checks.
5. API contract, i18n parity/leak and documentation link/diagram checks.
6. Operations/release contract suite, including monitor, backup, deploy and staging contract tests.
7. Production read-only health and SHA reconciliation.
8. GitHub Actions on the pushed integration branch.

**Failure rule:** Any unexplained failure, skip in a required guarded suite, dirty source mutation, or remote-main movement blocks main publication.

## Task 4: Publish main without rewriting history

**Procedure:**

1. Commit documentation reconciliation on the integration branch.
2. Push `codex/mainline-reconciliation-20260820` and wait for current CI evidence.
3. Re-fetch `origin/main`; require it still equals the frozen old SHA.
4. Push the already-deployed runtime SHA to `main` as the one-time coverage-governance baseline alignment.
5. Re-fetch again; require `origin/main` equals the exact runtime SHA.
6. Push the verified candidate to `main` as a second normal fast-forward.
7. Read back `origin/main`, GitHub default HEAD and production runtime separately.

**Acceptance:**

- `origin/main` equals the verified candidate.
- The old main is an ancestor; no force update occurred.
- Production remains healthy at `f9d9f84…`; documentation-only descendants are not mislabeled as deployed code.

## Task 5: Reduce branch ambiguity safely

**Delete only:** remote branches whose tips are exact ancestors of the new main, excluding protected/historical branches deliberately retained by the gate register.

**Preserve:**

- `origin/release/server-switch-20260805`: 43 unique old server-switch patches after common base `9a1463f…`; separate historical recovery line.
- `origin/real-golf`: unrelated divergent commit.
- Every dirty worktree and every local branch with a non-equivalent unique patch.
- Native-mobile and V8 state until their independent release/program gates run.

**Acceptance:**

- No deleted remote tip becomes unreachable.
- Local worktree directories are not removed in this task.
- The branch reconciliation receipt lists retained and removed refs with exact SHAs.

## Task 6: Publish the terminal receipt

Update the reconciliation receipt with:

- final main SHA and tree SHA;
- exact test/build/lint/CI results;
- production SHA and health readback;
- removed remote refs and retained divergent refs;
- dirty-worktree preservation count;
- open release gates and owner decisions.

**Terminal note:** A tracked receipt cannot include the SHA of the commit that contains itself. Record the immutable source-bearing main SHA and tree in the receipt, then publish the receipt as a documentation-only fast-forward descendant and report its final remote SHA in the operator handoff.

## Rollback

- Before main publication: delete only the isolated integration worktree/branch if abandoned; no existing tree changes.
- After fast-forward publication: the old main SHA remains known as `a00cb9e…`; rollback requires a new revert/recovery decision, never a blind force-push.
- Remote branch cleanup is limited to tips reachable from main, so commit recovery remains possible from main history.
