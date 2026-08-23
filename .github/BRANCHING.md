# Neryth repository branches

This document is the source of truth for the repository's branch lifecycle.

## Durable refs

| Ref | Purpose |
|---|---|
| `main` | The only long-lived integration branch and the default PR target. |
| `v*` tags | Immutable released versions. |
| `production/hostinger/<date>-<sha>` tags | Immutable record of an exact Hostinger deployment. These tags do not authorize a deployment. |
| `archive/<date>/<name>` tags | Recovery pointer for retired historical branches. |

`main` is not assumed to be live. Production identity is always proved from the
deployed full 40-character SHA and a matching immutable production tag.

## Short-lived branches

All implementation branches must use one of these forms:

- `codex/<topic>-YYYYMMDD`
- `fix/<topic>`
- `feat/<topic>`
- `release/<purpose>-YYYYMMDD`

Every implementation branch must have one owner, one PR, and one explicit base.
Delete the branch after the PR is merged or closed. Preserve an unmerged branch
with an `archive/` tag before deletion when it contains unique commits.

Do not reuse old release branches for new work, merge a historical release line
back into `main`, or force-push a shared branch. Transplant reviewed commits onto
the current integration line in a clean worktree instead.

## Current consolidation registry (2026-08-23)

| Branch | Classification | Disposition |
|---|---|---|
| `main` | Canonical integration baseline | Keep. |
| `codex/repo-consolidation-20260823` | Reliability line plus the live bounded-WAL changes | Active; merge through its PR after gates pass. |
| `codex/reliability-hardening-20260820` | Superseded input to the consolidation branch | Close its draft PR after the consolidation PR exists; archive after merge. |
| `codex/wal-retention-20260823` | Exact live Hostinger source at `ddf6b5435da52c62569d51703dbdbd96aac0a005` | Keep until the consolidation SHA is merged and separately deployed. |
| `release/server-switch-20260805` | Historical ancestor of the live WAL branch | Archive, then delete. |
| `codex/mobile-mainline-integration-20260820` | Patch-equivalent mobile commit already present in the reliability line | Archive, then delete. |
| `codex/mobile-pilot-hardening-20260820` | Historical mobile source branch superseded by later integration work | Archive, then delete. |
| `real-golf` | Stale unmerged historical feature branch | Archive, then delete; do not silently merge it. |

## Worktree rules

- Keep worktrees outside the primary checkout, under a dedicated sibling root.
- Never delete, reset, clean, or relocate a dirty worktree without an exact
  inventory and explicit owner approval.
- Remove clean merged worktrees after their branch is archived or merged.
- A local worktree is not a GitHub branch registry and must not be used as
  production authority.

## Merge policy

1. Fetch and revalidate the PR base.
2. Require a clean worktree and an exact source SHA.
3. Run the repository gates appropriate to the changed scope.
4. Prefer a squash merge for a noisy implementation series; preserve meaningful
   release commits when their individual identity is operationally required.
5. Let GitHub delete the merged head branch automatically.
6. Record production separately from merge completion; a merged PR is not deploy
   authorization.
