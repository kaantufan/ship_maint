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

- `main` is promoted with two normal fast-forwards: old main → deployed runtime, then deployed runtime → the validated production-descendant line plus reconciliation documentation.
- The intermediate runtime alignment is the honest one-time baseline for changed-file coverage governance. The four-month-old main would classify mature production code as newly changed and produce a false ratchet failure.
- `codex/program-closure-20260819` becomes a merged historical source branch after main publication.
- Production is not redeployed for documentation-only main descendants.

## Verification evidence before publication

- Pull request: `#4` (`codex/mainline-reconciliation-20260820` → `main`).
- GitHub Actions run `32345180017` at candidate `d3ad76419c31378fd470a8d861076dbfcda335a4` was rejected before a runner started because the account payment/spending gate blocked every job. The four failed jobs have empty step lists; all downstream jobs were skipped. This is `BLOCKED_EXTERNAL_BILLING`, not a product-test failure. No payment is authorized to clear it.
- A local Node 22.13 replica applied all 67 migrations to isolated PostgreSQL 16 + pgvector databases and ran the backend suite with coverage: 317 files passed, 20 environment-gated files skipped, 5,389 tests passed, 124 skipped; line coverage 84.63%, branch coverage 80.98%, function coverage 91.19%.
- Frontend coverage: 145 files and 2,692 tests passed; line coverage 63.07%, branch coverage 79.25%, function coverage 57.88%.
- Backend deterministic full suite: 316 files passed, 21 environment-gated files skipped, 5,386 tests passed, 126 skipped. Frontend deterministic full suite: 145 files and 2,692 tests passed.
- Staging/release contracts: 246/246 passed. Operations/security contracts: 201/201 passed. Server-switch contracts: 61/61 passed.
- Mobile dependency alignment: Expo Doctor 20/20, contract tests 69/69, kernel 249, component 56 and unit 2 passed; npm audit and exception validator reported zero unresolved findings.
- Backend/frontend typecheck, lint and build; Prisma validate/generate; raw-SQL, upsert, API, i18n, secret, supply-chain and malware-authority checks passed.
- Coverage governance passes when changed-file ancestry is evaluated from the already-deployed runtime `f9d9f84…`. The obsolete old-main baseline is retained as historical evidence and is not used to weaken the checker.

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
- Integration branch CI: `BLOCKED_EXTERNAL_BILLING` before runner start; local CI replica passed
- Remote merged refs removed: pending
- Retained divergent refs: `release/server-switch-20260805`, `real-golf`
- Production readback after publication: pending
