# Repository Documentation Refresh Implementation Plan

> **For agentic workers:** Execute the tasks in this session. Architecture/security discovery and the catalog utility are delegated with disjoint ownership; the parent owns documentation integration and final review.

**Goal:** Provide a current, provider-independent documentation entry point, dated report catalog, and auditable repository cleanup.

**Architecture:** Keep application paths, Git worktrees, infrastructure, and original evidence intact. Maintain guidance in `docs/current/`, security records in `docs/security/`, discovery records in `docs/catalog/`, and superseded entry-point originals in a dated archive.

**Tech Stack:** Markdown, Python standard library, read-only Git metadata and OpenCode SQLite artifact extraction.

## Global constraints

- Preserve dirty/staged work, company/facility/RBAC contracts, backups, evidence, cloud placeholders, and first FAIL/NO_GO records.
- Hostinger is current hosting; old DataHost instructions must not drive a connection.
- No product code, dependency, infrastructure, migration, deployment, source/worktree relocation, commit, or push is included.
- Destructive cleanup requires explicit approval of the exact final manifest under the supplied AGENTS instructions.
- File age, import date, content review, source validation, CI, simulator, physical device, provider, store, and production are separate evidence dimensions.

## Tasks and verification interfaces

1. **Initial state:** resolve source; save metadata and Git index/staged snapshots without broad hydration. Verify `git ls-files --stage -z` and `git diff --cached --raw -z` snapshots exist outside the repo.
2. **Security import:** extract only the exact report write artifact; assert original SHA-256, redact original lines 64/66, record provenance, and import shareable dated audit/CI/first-failure summaries. Verify hashes and redactions.
3. **Current guidance:** preserve the four original entry points, replace README/START_HERE/AGENTS/CLAUDE, add shared MEMORY and `docs/current` guidance. Verify archive identity, local links, source separation, and absence of current release-ready claims.
4. **Catalog tool:** implement `scripts/docs_catalog.py` and isolated `scripts/docs_catalog_test.py`. Verify cloud/symlink exclusion, date/status separation, deterministic generation, drift detection, and current-link validation.
5. **Catalog/cleanup records:** create `docs/catalog/overrides.json`, `change-ledger.json`, `cleanup-proposal.json`; generate all indexed records. Exact cleanup remains unexecuted until approval.
6. **Final review:** run `python3 scripts/docs_catalog_test.py`, `python3 scripts/docs_catalog.py generate --date 2026-10-23`, and `python3 scripts/docs_catalog.py check --date 2026-10-23`; compare the initial/final Git index and staged snapshots, archive identities, and protected metadata. Record blocked application gates honestly in the refresh report.
7. **Memory update:** add the explicitly requested small note to Codex memory's ad-hoc extension folder; never edit its registry directly.

The final report records actual results and remaining approval rather than treating unchecked application gates as PASS. Detailed file responsibilities are defined by [the layout](../../current/REPOSITORY_LAYOUT.md) and [change ledger](../../catalog/change-ledger.json).
