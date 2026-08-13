# Task 38 — Corrected exact-diff security scan closure

- Base: `a6e9ad24cc10c7eddc79c5607b00a7fc3ddd5054`
- Target: `53aa1b31b0894869d32f7d2f15c1db37b66a7dd8`
- Final remediation implementation: `14efdd674b57d282a1585b3059f91cc2099481d2`
- Status: `SCAN_COMPLETE / FINDINGS_CODE_CLOSED / LOCAL_RUNTIME_PASS / EXTERNAL_RELEASE_BLOCKED`

## Coverage and artifact integrity

The corrected immutable scan reconciled the Git diff to 160 unique changed
paths (93 added, 67 modified). Rank, full-diff inventory, deep-review worklist
and completion ledger have exact set equality: 160/160, zero missing and zero
extra. All six candidates have discovery, validation and attack-path receipts;
coverage is `complete` with no deferred candidate.

The sealed local artifact directory is:

`/private/tmp/codex-security-scans/neryth-prod-12aug/53aa1b31b0894869d32f7d2f15c1db37b66a7dd8_20260813T014900Z`

Canonical artifact SHA-256 values:

- `report.md`: `f83bc5e60ce16c27055dcd77bc5b855c8b35e6043376df9d10d2d9cde70d6800`
- `scan-manifest.json`: `0d9c0bafd3d78d5354fac7f91f54c978c209db9617dd7c3ad0fb0aac01e18dcd`
- `coverage.json`: `26dd9e982b34f48f0e9c059a897045029fd07f3c9638160f48538b252666021c`
- `findings.json`: `570e51746d1d4abba60e0fdacdaaed5d7c5ded9839d5a4ed228d3aa9a809a7c9`
- `exports/results.sarif`: `93e2676b03d4e64146c29e3b3abf5f5ed49a10cdc38b70fe4fd20b7d98cc1e70`

## Findings and closure

1. `csf_fd0a6c6f8041330cc2346709` — Medium/P2, high confidence: shared-host
   invalid logins fanned account-lock writes across every discovered tenant.
   `12ff91b` removed tenant IDs from the invalid pre-tenant result and eliminated
   the fan-out. Focused tests and an independent security re-gate passed.
2. `csf_7bef060ddf94eb3954cbafed` — Low/P3, high confidence: the initial approval
   verifier accepted a self-asserted approver and unbound image evidence. The
   candidate now requires a detached SSH signature against a trusted signer
   identity, deploy-user-owned 0600 approval/signature/manifest files, actual
   image-manifest byte binding and pre-mutation deploy enforcement. `1356eb9`
   additionally rejects issuance more than five minutes in the future and a
   lifetime over one hour. The exact regression matrix passed 14/14 and the
   independent SPEC/SECURITY/QUALITY re-gate passed.

These findings are code-closed. Exact `14efdd6` subsequently passed the complete
local guarded PostgreSQL/browser/AI envelope (211/211, zero skips, app-role and
cleanup-zero) and a non-root, network-disabled, read-only production-image PDF
smoke. This report still does not claim a production approval, live external
provider, physical device/store, production-like backup/restore/rollback or
release readiness.
