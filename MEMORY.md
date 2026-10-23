# Neryth — repository memory

Last reviewed: 2026-10-23. This is shared project context for any provider; [AGENTS.md](AGENTS.md) remains the operating contract.

## Decisions to preserve

- Maritime is the entry market. Retain the facility-based multi-sector architecture without reopening the market decision.
- Hosting is Hostinger. Do not use historical DataHost targets or the old unverified SSH alias.
- Preserve company and assigned-facility isolation, deny-by-default roles, API error envelopes, and locale parity.
- Preserve dirty/staged work, backups, evidence, Git worktrees, credentials, and iCloud placeholders.
- Separate plan, source, local tests, CI, simulator, physical device, real account/provider, signing, store, and production evidence.
- Never relabel the first FAIL/BLOCKED/NO_GO receipt after a later run succeeds.

## Source identity

This main checkout was observed on branch `codex/wip-workspace-recovery-20260823`, HEAD `a6e9ad24cc10c7eddc79c5607b00a7fc3ddd5054`. At documentation capture it contained pre-existing staged changes and largely cloud-backed source. The owner subsequently authorized committing all pending versionable changes and pushing this branch; resolve current Git/remote refs before treating the recorded baseline as the latest head.

A separate local native candidate was observed at `2018e58c93a7919e5147c40bc1abaa1bc5643ca4`, branch `codex/native-signature-remediation-20261003`. Candidate versions, schema counts, tests, and security results do not describe main. Exact locations and other checkouts are in [current state](docs/current/PROJECT_STATE.md).

## Latest available security records

- October 4 candidate: imported **NO_GO_OPEN_GATES**, 53 aggregate HIGH / 47 production HIGH, CI failure with Build and Docker skipped. These counts are a dated dependency-graph snapshot, not 53 distinct validated vulnerabilities.
- October 9–10 OpenChamber: 19 **REPORTED_UNTRIAGED** assertions. The missing temporary report was recovered from its exact OpenCode write artifact; credential/PII lines were redacted. Full tested SHA and authenticated authorization results are absent.
- No new scan, exploit, production connection, deployment, migration, or security fix was performed during this documentation refresh.

See [security evidence](docs/security/README.md) for provenance and boundaries.

## Documentation state

[Current guidance](docs/README.md) supersedes the old entry-point narratives. The [catalog](docs/catalog/DOCUMENT_CATALOG.md) records historical and cloud-unverified documents without treating their modification time as validation. Four original entry points are preserved in a [dated archive](docs/archive/2026-10-23-entrypoints/README.md).

The owner approved the exact seven-object manifest on October 23. Two Finder metadata files and five verified empty duplicate landing directories were deleted; the [execution receipt](docs/catalog/cleanup-execution.json) records 7 deleted / 0 skipped / 0 errors. The approved proposal is preserved byte-for-byte as historical evidence; its original pending field is not the current execution state. The receipt is single-use and must never be replayed.

The [refresh report](docs/reports/2026-10-23-repository-refresh.md) and [change ledger](docs/catalog/change-ledger.json) record actual changes. Further deletion requires a new bounded manifest and approval; no deletion is implied by an archive or an obsolete classification.

## Continuation

Read [HANDOFF](docs/current/HANDOFF.md). Refresh checkout identity and the relevant evidence before implementation; do not reuse the dates, counts, or release conclusions above as current proof.
