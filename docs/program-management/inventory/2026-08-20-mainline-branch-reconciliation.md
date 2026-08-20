# Mainline and Branch Reconciliation Receipt

**Inventory time:** 2026-08-20

**Pinned Git:** `/Library/Developer/CommandLineTools/usr/bin/git`

**Old remote main:** `a00cb9e0a2419d5d7e41a4f5fbd1cba4847e1e57`

**Validated closure tip:** `bde8a4f467294ad89d1df07d1d4497e8d41cca01`

**Deployed runtime:** `f9d9f84973f433ae81057b396408dce113006d4b`

## Ancestry result

| Relationship | Left/right count | Result |
|---|---:|---|
| old `main` → validated closure | `0 / 1365` | strict fast-forward |
| deployed runtime → validated closure | `0 / 1` | documentation-only descendant |
| old `main` → deployed runtime | `0 / 1364` | strict fast-forward |

The runtime-to-closure delta changes nine documentation files only. No application, schema, container or infrastructure source changes occur after the deployed runtime SHA.

## Canonical integration decision

- `main` is promoted to the validated production-descendant line plus this reconciliation documentation.
- `codex/program-closure-20260819` becomes a merged historical source branch after main publication.
- Production is not redeployed for documentation-only main descendants.

## Remote branch disposition

### Preserve

| Ref | Reason |
|---|---|
| `main` | Canonical branch. |
| `release/server-switch-20260805` | Diverged at `9a1463f…`; 43 unique old server-switch/recovery patches require a separate current-main review. |
| `real-golf` | Unrelated divergent commit; not part of Neryth mainline reconciliation. |

### Eligible for deletion after main publication

Every other current remote branch tip is an exact ancestor of the validated closure. Deletion is allowed only after the new main readback proves those tips remain reachable. This includes historical `codex/*`, `server_switch`, `landing_page_write_sec`, and `v7*` refs.

## Local branch and worktree disposition

- Registered worktrees are not removed in this task.
- Dirty worktrees are `PRESERVE_DIRTY`, including the primary `server_switch` tree, customer-pilot trees, the program-closure landing duplicates, admin/security evidence, mobile artifacts and production-audit artifacts.
- Clean local branches that are exact ancestors or patch-equivalent may be deleted later only after their worktree association is removed in a separately reviewed storage-cleanup task.
- Local branches with unmatched patches remain preserved. Their existence is not evidence that those patches belong in main.

### Notable preserved unmatched lines

| Local line | Unmatched state | Decision |
|---|---|---|
| `codex/Neryth_prod_12Aug-shifts` | one old base feature patch | Superseded by the larger current shift implementation; do not cherry-pick. |
| `codex/remaining-ai-privacy` | one old privacy patch | Preserve for semantic review; current AI release already has later privacy/usage controls. |
| `codex/security-*` and `security_test_16_tem` | historical security plans/tests | Preserve as evidence; do not merge old-tree fixes wholesale. |
| `codex/server-switch-*` | old cutover fragments | Preserve behind the historical server-switch gate. |
| `codex/task16-17-mobile-protocol-gate` | one mobile-specific patch | Separate mobile program. |

## Dirty-data preservation

The original `/Users/kaantufan/Desktop/neryth` tree and every registered dirty worktree were read only. In particular, the eleven untracked `landing_page/* 2.*` files under `/Users/kaantufan/Desktop/neryth-program-closure-20260819` remain untouched.

## Publication receipt

This section is completed after tests and remote publication:

- Final main SHA: pending
- Final main tree: pending
- Integration branch CI: pending
- Remote merged refs removed: pending
- Retained divergent refs: `release/server-switch-20260805`, `real-golf`
- Production readback after publication: pending
