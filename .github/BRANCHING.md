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

## Active shared registry (2026-08-23)

GitHub has exactly three active branches:

| Branch | Classification | Disposition |
|---|---|---|
| `main` | Canonical integration baseline and default PR target | Keep. Do not treat it as proof of the live deployment. |
| `codex/repo-consolidation-20260823` | Reliability line plus the bounded-WAL changes | Active draft PR #10; merge only after canonical CI runs successfully. |
| `codex/wal-retention-20260823` | Exact live Hostinger source at `ddf6b5435da52c62569d51703dbdbd96aac0a005` | Keep until a separately approved deployment replaces this exact live SHA. |

Historical shared and local-only branches were retired behind annotated
`archive/2026-08-23/*` tags. The archive tags are recovery pointers, not active
development branches and not deployment authorization.

## Local WIP registry (2026-08-23)

These branches are intentionally local-only. Every worktree is dirty, so its
path and contents must remain untouched until the named recovery task is
completed or explicitly abandoned by the owner.

| Branch | Worktree | Classification |
|---|---|---|
| `codex/wip-workspace-recovery-20260823` | `/Users/kaantufan/Desktop/neryth` | Primary workspace reports, duplicated files, nested worktrees, and temporary artifacts. |
| `codex/wip-customer-pilot-conflict-recovery-20260823` | `/Users/kaantufan/Desktop/neryth-customer-pilot` | Large customer-pilot integration with unresolved merge conflicts; never merge as-is. |
| `codex/wip-customer-pilot-runtime-cleanup-20260823` | `/Users/kaantufan/Desktop/neryth-customer-pilot-release` | Pilot cleanup scripts and OpenAI pilot plan artifacts. |
| `codex/wip-landing-duplicate-recovery-20260823` | `/Users/kaantufan/Desktop/neryth-program-closure-20260819` | Duplicate landing-page files requiring compare-and-retain review. |
| `codex/wip-admin-duplicate-recovery-20260823` | `/Users/kaantufan/Desktop/neryth/neryth-admin-control-plane` | Admin route/login duplicate files and a modified security result. |
| `codex/wip-work-order-materials-20260823` | `/Users/kaantufan/Desktop/neryth/neryth-bom-apply` | Real work-order material/BOM implementation across backend, frontend, tests, API, and i18n. |
| `codex/wip-maintenance-artifact-recovery-20260823` | `/Users/kaantufan/Desktop/neryth/neryth-maintenance-cp2-cp4-continued` | Maintenance duplicate artifacts plus ignored dependency directories. |
| `codex/wip-mobile-build-control-recovery-20260823` | `/Users/kaantufan/Desktop/neryth/neryth-mobile-v1` | Duplicate Android build-control script. |
| `codex/wip-production-rehearsal-artifacts-20260823` | `/Users/kaantufan/Desktop/neryth/neryth-prod-12aug` | Duplicate production-rehearsal reports and gate scripts. |
| `codex/wip-postgres-isolation-gate-20260823` | `/Users/kaantufan/Desktop/neryth/neryth-prod-12aug-hostile-pg` | New hostile tenant/facility/RBAC PostgreSQL integration test. |
| `codex/wip-mobile-security-artifacts-20260823` | `/Users/kaantufan/Desktop/neryth/neryth-prod-12aug-mobile-client` | Duplicate mobile dependency-exception evidence and validators. |
| `codex/wip-mobile-contract-artifact-20260823` | `/Users/kaantufan/Desktop/neryth/neryth-prod-12aug-mobile-integration` | Duplicate shared mobile type contract. |
| `codex/wip-appsec-test-artifacts-20260823` | `/Users/kaantufan/Desktop/neryth/neryth-security-appsec` | Untracked application-security test artifact directory. |
| `codex/wip-server-switch-artifact-recovery-20260823` | `/Users/kaantufan/Desktop/neryth/neryth-server-switch-implementation` | Duplicate server-switch security result artifact. |

The clean detached bootstrap cache at
`/Users/kaantufan/.cache/neryth-staging-bootstrap/source-7665214b` is not a
development branch. It remains detached at
`7665214b17bcf83a75a4a9fc335356cfa7f76b24` and may only be removed through a
separate cache-cleanup decision.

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
