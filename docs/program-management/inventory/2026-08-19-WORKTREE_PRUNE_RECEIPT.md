# Worktree Prune Receipt

**Date:** 2026-08-19

**Operation:** metadata-only `git worktree prune` after an exact dry-run

**Before:** 59 registered worktree entries

**Removed:** 22 stale metadata entries whose `gitdir` targets no longer existed

**After:** 37 registered worktree entries; a second dry-run returned no prunable entry

No filesystem worktree directory, branch ref, unique commit or dirty file was deleted. Existing dirty worktrees remain governed by [the disposition record](../release/2026-08-19-worktree-disposition.md). The pre-prune [registry snapshot](WORKTREE_REGISTRY.md) is intentionally retained as historical evidence rather than rewritten to pretend the removed registrations never existed.

Removed metadata names:

- `neryth-remaining-ai-integration-fixes`
- `neryth-server-switch-ops.G2XiD4`
- `neryth-remaining-security`
- `neryth-server-switch-root.XAc6cv`
- `neryth-server-switch-storage.kVbhDe`
- `neryth-release-worktree`
- `neryth-remaining-limiter`
- `wt2`
- `neryth-remaining-privacy`
- `wt3`
- `wt4`
- `neryth-remaining-backup`
- `neryth-isolation-debug.wt`
- `neryth-combined-review`
- `neryth-coverage-wave`
- `neryth-server-switch-email.4absuI`
- `wt1`
- `shift-handover-target.eFjk3p`
- `neryth-remaining-b2-retention`
- `wt`
- `neryth-server-switch-auth.rcbOGR`
- `neryth-disk-hardening`
