# Neryth_prod_12Aug Worktree Disposition

**Evidence base:** live SHA `1a0ff96574da53c4a78f268377e821fc3bcb2fdc`
**Method:** branch ancestry, `git cherry -v`, clean/dirty status and targeted shift-tree comparison.

## Disposition table

| Worktree / branch | HEAD | Dirty | Live relation | Disposition |
|---|---:|---:|---|---|
| `neryth-prod-12aug` / `codex/Neryth_prod_12Aug` | `7665214b17bc` | 13 | Ancestor; 151 commits behind | `PRESERVE_DIRTY`; committed work integrated |
| `neryth-prod-12aug-backend-suite` | `d0a3c25022b3` | 0 | 2 commits not ancestors; both patch-equivalent (`git cherry -`) | `SUPERSEDED_PATCH_EQUIVALENT` |
| `neryth-prod-12aug-compliance` | `ab453958d812` | 0 | Ancestor | `INTEGRATED` |
| `neryth-prod-12aug-core-lifecycle` | `9c2afecc424c` | 0 | 5 commits not ancestors; all patch-equivalent | `SUPERSEDED_PATCH_EQUIVALENT` |
| `neryth-prod-12aug-deps` | `9478e4bb1b27` | 0 | 3 commits not ancestors; all patch-equivalent | `SUPERSEDED_PATCH_EQUIVALENT` |
| `neryth-prod-12aug-deps-v2` | `8f12e2af68f1` | 0 | 1 commit not ancestor; patch-equivalent | `SUPERSEDED_PATCH_EQUIVALENT` |
| `neryth-prod-12aug-hostile-pg` | `017c5cab88fe` | 1 | Ancestor | `PRESERVE_DIRTY`; committed work integrated |
| `neryth-prod-12aug-integrations` | `b27b52ea63c8` | 0 | Ancestor | `INTEGRATED` |
| `neryth-prod-12aug-mobile-client` | `ce88cc2fe01b` | 3 | Ancestor | `PRESERVE_DIRTY`; mobile evidence remains separate |
| `neryth-prod-12aug-mobile-integration` | `00563b0ded6e` | 1 | Ancestor | `PRESERVE_DIRTY`; mobile evidence remains separate |
| `neryth-prod-12aug-operations` | `607a0e90652a` | 0 | 2 commits not ancestors; both patch-equivalent | `SUPERSEDED_PATCH_EQUIVALENT` |
| `neryth-prod-12aug-ops-remediation` | `92e9ebef56f8` | 0 | 6 commits not ancestors; all patch-equivalent | `SUPERSEDED_PATCH_EQUIVALENT` |
| `neryth-prod-12aug-passkey-e2e` | `7dcafbfb1e86` | 0 | Ancestor | `INTEGRATED_DETACHED` |
| `neryth-prod-12aug-rtl-a11y` | `b0ea3efea310` | 0 | Ancestor | `INTEGRATED` |
| `neryth-prod-12aug-shifts` | `5fc095085c3e` | 0 | 6/7 commits patch-equivalent; initial feature commit differs | `SUPERSEDED_BY_LIVE_TREE` |

## Shift calibration

The unmatched shift feature commit is not treated as missing. The live tree already contains both shift migrations, route/service/UI/API implementations and newer tests. Targeted comparison shows the live implementation is larger/newer than the old branch in service and test coverage. Cherry-picking the unmatched base commit would regress the live tree and is forbidden.

## Safety decision

- No worktree is deleted by this disposition.
- Dirty worktrees remain `PRESERVE_DIRTY` until their exact untracked/modified files are separately owned and archived.
- Clean patch-equivalent branches may be pruned only after this document and their branch tips are reachable from a retained bundle/tag.
- Mobile worktrees remain outside the web-production readiness claim.
