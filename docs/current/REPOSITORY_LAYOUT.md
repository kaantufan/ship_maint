# Repository layout and document lifecycle

Reviewed: 2026-10-23.

## Maintained documentation structure

```text
README.md                         Product and navigation entry point
START_HERE.md                     Short onboarding pointer
AGENTS.md                         Provider-independent operating contract
CLAUDE.md                         Provider adapter to AGENTS
MEMORY.md                         Shared decisions and continuation context
docs/
  README.md                       Documentation hub
  current/                        Maintained architecture/state/development/handoff
  security/                       Dated imported security reports and provenance
    snapshots/2026-10-04/           Original shareable audit/CI/first-failure summaries
  catalog/                        Index, classification policy, action/deletion records
  reports/                        Dated reports, including this refresh
  archive/2026-10-23-entrypoints/  Preserved superseded entry-point originals
  plans/, superpowers/, v8/, ...   Earlier established plan/spec paths
scripts/
  docs_catalog.py                 Metadata-first catalog generator/checker
  docs_catalog_test.py            Isolated catalog regression tests
```

Application, infrastructure, test, source, and existing worktree directories retain their paths. Plans/reports already referenced by scripts or another checkout retain their established paths. A provider should use the current hub and catalog before following an older index.

## Project hub outside this Git checkout

The existing project hub is `/Users/kaantufan/Desktop/Projects/Neryth`, containing `00-source`, `10-docs`, `20-evidence`, `30-deliverables`, `90-archive`, and `99-inbox`. The main checkout is under `00-source`. Those hub folders are not a single Git repository. The October 23 refresh does not move sources, evidence, backups, or credentials between them.

The Desktop compatibility symlink and existing internal worktree pointers must remain intact. Separate resident native workspaces under `~/.codex/workspaces/` are additional Git-family locations, not disposable duplicate folders.

## Placement rules

- Maintain one current contract and link to it from provider adapters.
- Date reports by their actual source observation/test date. Add an import/review date separately.
- Put a security report next to provenance and its explicit validation state. Do not place credentials or raw browser/account evidence in tracked documentation.
- Preserve original FAIL/BLOCKED/NO_GO evidence. Correct a conclusion with a later record rather than editing history into a pass.
- Archive superseded guidance with a ledger linking original and archive paths. Keep live references working or provide a redirect.
- Catalog unavailable content as unavailable. Do not invent a content summary, completion state, or hash from a filename.
- Empty directories, generated files, duplicate names, and age alone are not evidence that a source/worktree/evidence path can be deleted.

## October 23 archive operation

Original README and START_HERE were `dataless`. They were moved into the dated archive without opening their content, retaining device/inode/size/flags/mtime. New resident files now serve as their entry points. Original AGENTS and CLAUDE were resident and copied byte-for-byte into the same archive before replacement.

The archive is retained as evidence. Its original README text is stored as `README.original.md`; its new [archive index](../archive/2026-10-23-entrypoints/README.md) explains availability and supersession. See [the change ledger](../catalog/change-ledger.json).

## Deletion boundary

The owner explicitly approved [the seven-object proposal](../catalog/cleanup-proposal.json), bound to SHA-256 `d5608f328f81aadde32defa4a9e13c07d1d32cdb6f714c50200c1609d06962ba`. After immediate identity/content/empty-directory/tracked/protected-overlap/activity checks, all seven objects were deleted with zero skips or errors. The [execution receipt](../catalog/cleanup-execution.json) is the current terminal state. The proposal remains immutable historical evidence, including its original pending field.

Further destructive cleanup requires a new exact manifest and explicit approval. Modified, non-empty, symlinked, tracked, active, ambiguous, or cloud-backed candidates must be skipped. Never replay this completed manifest or delete a newly regenerated file under an old path approval.
