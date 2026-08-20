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

- `main` was promoted with two normal fast-forwards: old main → deployed runtime, then deployed runtime → the validated production-descendant line plus reconciliation documentation.
- The intermediate runtime alignment is the honest one-time baseline for changed-file coverage governance. The four-month-old main would classify mature production code as newly changed and produce a false ratchet failure.
- `codex/program-closure-20260819` becomes a merged historical source branch after main publication.
- Production is not redeployed for documentation-only main descendants.

## Verification evidence before publication

- Pull request: `#4` (`codex/mainline-reconciliation-20260820` → `main`).
- GitHub Actions run `32345805681` at the terminal source-bearing publication SHA `a84b526579fdcecca472ca01fd58b34d76494145` was rejected before a runner started because the account payment/spending gate blocked every job. The failed jobs have empty step lists; downstream jobs were skipped. This is `BLOCKED_EXTERNAL_BILLING`, not a product-test failure. No payment is authorized to clear it.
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

### Removed after main publication

After `origin/main` read back at `821ead029a0612d3740877c9c30af2b33f91fcbf`, 27 exact-ancestor remote branches were deleted. Every removed tip remains reachable from main:

- `codex/admin-control-plane-v1`, `codex/admin-panel-rebuild-redesign`, `codex/close-known-residual-risks-final-2026-07-30`
- `codex/customer-pilot-release-20260816`, `codex/deploy-all-with-animated-landing-2026-07-30`, `codex/landing-hero-blobs-fix-21-07`
- `codex/landing-page`, `codex/landing-page-upgrade-15-07`, `codex/live-critical-fixes-2026-07-28`
- `codex/live-critical-ui-release-2026-07-29`, `codex/live-landing-overlay-2026-07-31`, `codex/normal-login-turnstile-fix`
- `codex/program-closure-20260819`, `codex/release-cp2-cp4-landing-15-07`, `codex/server-disk-retention-hardening`
- `codex/user-testing-ux-audit`, `codex/v8-known-gaps-implementation`, `codex/v8-known-gaps-release-integration`
- `landing_page_write_sec`, `server_switch`, `v7`, `v7.1`, `v7.2`, `v7.3`, `v7.4`, `v7.5-design`, `v7.6-cleanup`

The temporary remote integration branch was removed after its content reached main. Four Dependabot GitHub Actions branches created by the new main were then reviewed against official tag SHAs. Their exact pins were consolidated in `a84b526579fdcecca472ca01fd58b34d76494145`, immutable-action and coverage-governance tests passed, PRs `#5`–`#8` were closed as superseded, and their automation branches were removed. Local branches and worktrees were not removed.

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

The original `/Users/kaantufan/Desktop/neryth` tree and every registered dirty worktree were read only. Final readback found 38 registered worktrees: 14 dirty and 24 clean. All 38 remain registered. In particular, the eleven untracked `landing_page/* 2.*` files under `/Users/kaantufan/Desktop/neryth-program-closure-20260819` remain untouched.

## Publication receipt

Git commits cannot contain their own final SHA. The immutable source-bearing publication point is recorded below; this terminal receipt is its documentation-only descendant. The final remote SHA is read back after the receipt push and reported alongside this file.

- Source-bearing main SHA: `a84b526579fdcecca472ca01fd58b34d76494145`
- Source-bearing main tree: `4bd55fb3f1d0849c9f339eee58129710d526e6e3`
- Main publication: normal fast-forwards `a00cb9e…` → `f9d9f84…` → `821ead0…` → docs receipt `f4f1e55…` → CI pin refresh `a84b526…`; no force update
- Integration/main CI: run `32345805681`, `BLOCKED_EXTERNAL_BILLING` before runner start; local CI replica passed
- Remote merged refs removed: 27 exact ancestors, listed above
- Final remote heads: `main`; retained divergent `release/server-switch-20260805` at `5872e3126ad11ac993ed2b06b170a774cf98fd37`; retained divergent `real-golf` at `88abb75bfe8012701bbcc73768a750939cdc1057`
- GitHub Actions maintenance: official immutable pins consolidated for `actions/checkout@v7.0.1`, `actions/setup-node@v7.0.0`, `actions/upload-artifact@v7.0.1` and `grafana/setup-k6-action@v1.2.1`; supply-chain 3/3, coverage-governance 10/10 and 9-job YAML parse passed
- Production readback: server HEAD and deployed marker `f9d9f84973f433ae81057b396408dce113006d4b`; backend, worker, PostgreSQL, Redis and ClamAV healthy; frontend running; internal and public health HTTP 200
- Production deployment decision: no deploy. The main-only descendants contain documentation, mobile-package alignment and test-fixture changes, not a new supported web runtime.
- Worktree preservation: 38 registered, 14 dirty, 24 clean; none removed or rewritten
