# Repository Hygiene Receipt — 2026-08-20

## Scope

This receipt records the non-destructive Git hygiene pass performed before the
Neryth reliability release. It covers local branch references, remote branch
references, and registered worktrees. It does not delete a worktree, modify a
working tree, rewrite history, prune unreachable objects, or remove an unmerged
commit.

## Starting inventory

- Canonical base: `main` and `origin/main` at
  `3226ebc707b6d3e43894d72ea76e49a4b55ae126`.
- Local branches: 70.
- Remote-tracking entries: `origin/HEAD`, `origin/main`,
  `origin/real-golf`, and `origin/release/server-switch-20260805`.
- Registered worktrees: 38.
- Local branches fully merged into `main`: 43.
- Local branches with commits not reachable from `main`: 27.

The original `/Users/kaantufan/Desktop/neryth` checkout remains a dirty,
historical `server_switch` workspace. It was not reset, cleaned, staged, or used
as a release source. Reliability implementation is isolated on
`codex/reliability-hardening-20260820` in the clean integration worktree.

## Removed local references

The following 22 branches were deleted with safe `git branch -d` only after all
four conditions were true: fully merged into `main`, not checked out in any
registered worktree, no matching `origin/<branch>` reference, and not the
active reliability branch.

1. `codex/admin-panel-rebuild-redesign`
2. `codex/ci-action-refresh-20260820`
3. `codex/close-known-residual-risks-2026-07-29`
4. `codex/close-known-residual-risks-final-2026-07-30`
5. `codex/deploy-all-with-animated-landing-2026-07-30`
6. `codex/landing-hero-blobs-fix-21-07`
7. `codex/landing-page`
8. `codex/landing-page-upgrade-15-07`
9. `codex/live-critical-fixes-2026-07-28`
10. `codex/live-critical-ui-release-2026-07-29`
11. `codex/mainline-reconciliation-20260820`
12. `codex/maintenance-inventory-procurement-audit-plan`
13. `codex/release-cp2-cp4-landing-15-07`
14. `codex/remaining-security-blockers`
15. `codex/server-disk-retention-hardening`
16. `codex/user-testing-ux-audit`
17. `landing_page_write_sec`
18. `v7.1`
19. `v7.2`
20. `v7.5-design`
21. `v7.6-cleanup`
22. `v8.0`

Result: 48 local branches remain. No registered worktree metadata was stale;
`git worktree prune --dry-run --verbose` produced no candidate.

## Deliberately preserved

- All 27 local branches with commits not reachable from `main`.
- Every branch attached to a registered worktree, whether clean or dirty.
- `origin/real-golf`, which is one commit ahead of its merge-base with `main`.
- `origin/release/server-switch-20260805`, which retains 43 commits not
  reachable from `main`.
- Untracked duplicate-looking files and the large archive/nested repository.
  Filename similarity is not provenance; these require an explicit content and
  ownership manifest before any deletion.
- Unreachable Git objects and reflogs. No `gc`, `prune`, force-delete, reset,
  rebase, or force-push was used.

## Remaining governance gates

1. Merge the reliability release through a reviewed, immutable commit rather
   than moving `main` while tests are still running.
2. Keep the 27 unique branches until each has an owner, purpose, exact tip SHA,
   worktree status, and merge/archive decision.
3. Do not delete either remaining remote branch until its unique commits are
   mapped to an accepted release or an explicit archive tag.
4. Do not enable branch protection that requires the currently blocked GitHub
   Actions jobs. The repository has no open pull request and the hosted jobs are
   failing before project steps because GitHub reports failed account payments
   or an insufficient spending limit. The owner has not authorized a new
   payment, and the repository currently has zero registered self-hosted
   runners, so the release needs an exact-SHA local gate receipt first.
5. Do not install a self-hosted runner on DataHost, Hostinger, or another host
   containing production credentials. If hosted Actions remains unavailable,
   use an ephemeral, repository-scoped runner in a dedicated empty Colima
   profile, accept only the reviewed workflow from an immutable owner branch,
   publish no deployment secret to that runner, and destroy the runner VM after
   the exact-SHA gate receipt is exported.
6. After the release is integrated and a trusted CI authority is healthy, enable
   required review, signed status checks, no force-push, and no branch deletion
   on `main`.

## Mechanical cleanup receipt

- Removed the unused `frontend/public/background.mp4` asset: 16,795,727 bytes.
- Removed tracked TypeScript build metadata: 408,598 backend bytes and 186,697
  frontend bytes (595,295 bytes total), and added `*.tsbuildinfo` to `.gitignore`.
- Total tracked working-tree bytes removed: 17,391,022.
- Removed only the nonexistent `promotional-site` leg from `install:all` and
  repaired eleven local evidence links.
- Non-goals: dependency changes, runtime/infra/mobile/AI/auth changes, archive or
  worktree deletion, history rewriting, and Git object cleanup. No `gc` or
  `prune` ran, so this receipt makes no Git object-size reduction claim.
