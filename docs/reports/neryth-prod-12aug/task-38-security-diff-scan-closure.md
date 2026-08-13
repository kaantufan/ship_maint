# Task 38 — security diff closure and evidence boundary

- Immutable base: `a6e9ad24cc10c7eddc79c5607b00a7fc3ddd5054`
- Historical sealed target: `53aa1b31b0894869d32f7d2f15c1db37b66a7dd8`
- Tested code checkpoint: `6ac0d5566cf5876a9d8a26a18e304433da90b927`
- Tested-code diff inventory: 929 paths (616 added, 281 modified, 32 deleted)
- Status: `HISTORICAL_SCAN_COMPLETE / FINDINGS_CODE_CLOSED / CURRENT_INDEPENDENT_REVIEW_PASS / CURRENT_WORKBENCH_UNSEALED`

## Sealed historical artifact

The corrected sealed scan covers exactly `a6e9ad24..53aa1b31`: 160/160
changed paths, six complete discovery/validation/attack-path ledgers and two
reportable findings. Its artifact directory and hashes remain historical
evidence; they are not relabeled as a scan of the 929-path current diff.

Both findings are code-closed:

1. Medium/P2 shared-host lockout fan-out — tenant IDs no longer escape the
   invalid pre-tenant result, so invalid workspace login cannot fan lock writes
   across candidate companies.
2. Low/P3 self-asserted release approval — trusted detached signer, owner-only
   receipt/signature/manifest, evidence-byte binding, pre-mutation gate and
   issuance/lifetime limits are enforced.

## Current branch review

An independent read-only whole-branch review through `533d42c` examined
tenant/facility/RBAC, mobile deletion/sync/attachment/realtime, AI/System KB,
webhook SSRF, E2E seams and dependency changes. The Zapier dev-CLI supply-chain
finding discovered during that review was fixed by removing the CLI graph,
using the runtime core validator and adding a full Zapier CI audit. Five current
audits are zero. The only `533d42c..6ac0d55` delta is a tested mobile backend
tree-identity rebind.

The Codex Security workbench scan opened for an earlier checkpoint remains
running/unsealed and lacks a canonical 929/929 receipt. This packet therefore
claims an independent current review, not a sealed current-head workbench scan.
No reportable current product vulnerability remains known, but external
staging/device/recovery gates still block release.
