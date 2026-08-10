# Mobile Task 8A — Security-remediated disposable backend E2E foundation

Date: 2026-08-10
Branch: `codex/mobile-app-v1`
Reviewed source cut: `4f5758068fd761b9d6fb8a3f6bd46412ee2c0150`
Source tree: `9a49cd1788094e433119a8f91b7d64723d93e9d5`

## Outcome

Task 8A now provides a production-safe, development-only disposable backend lane for the mobile P0 protocol. The initial independent review's four Important and three Minor findings, plus the final re-review's remaining one Important and two Minor findings, were remediated. Production attachment composition remains unavailable unless the exact disposable development conjunction is present.

This is backend integration evidence. It is not native simulator/device, signed IPA/AAB, store submission, production infrastructure, or 25,000-session capacity evidence.

## Security boundaries implemented

- The runner starts only from a clean committed worktree, freezes HEAD/tree and the exact tracked harness source inventory, pins immutable PostgreSQL/Redis image IDs and architecture, and re-verifies source identity and cleanliness at teardown.
- PostgreSQL 16/pgvector and Redis 7 use cryptographic run names/labels and dynamic loopback-only ports. Cleanup targets only exact run-owned resources; no Compose, prune, wildcard, broad process kill, host-service shutdown, or production endpoint is used.
- API/gateway PIDs record PID, PGID, command-bound start token and are TERM/KILL/reap verified. Container removal, Docker queries/inventory, source verification, scope verification, run-root removal, and artifact validation are all status-bearing. A cleanup failure cannot produce a PASS receipt.
- Run roots/storage are 0700 and secrets are 0600. OpenSSL's CA serial is explicitly contained under the run TLS directory; the earlier exact Task8-generated `/private/tmp/neryth-mobile-e2e.srl` residual was moved recoverably to Trash after owner/mode/size/hash provenance verification.
- Evidence uses a bounded Node redactor for known per-run secrets, authorization/Bearer values, JSON/object/query/URL/Prisma forms, private keys, JWT-like values, and high-entropy credentials. Unsafe/oversized evidence is not copied.
- The canonical receipt self-hashes, hashes every distributed artifact, binds the exact commit/tree/source inventory, pinned image IDs, redacted manifest/config, exact PostgreSQL 2/2 result, and equal cross-scope before/after digest. The standalone validator requires exactly all eleven cleanup status keys and rejects missing/extra/non-integer keys, mutation, dirty-source attribution, wrong commit, nonzero cleanup, missing PG proof, or an unfinalized scope proof.

## Fixture and isolation proof

- The fixture requires the exact development/audit/E2E sentinels, loopback database prefix, run nonce, database fingerprint, deterministic IDs, private external manifest/storage and HTTPS `.local` upload origin.
- It creates exactly two marked run-owned companies: a primary MARITIME tenant and a decoy tenant. The primary tenant has one authorized and one unauthorized facility, distinct private work orders/principals, an assigned OPEN work order with exactly three binary checklist items, and a second device session. The decoy has its own facility, principal, work order and device session.
- Cleanup obtains exclusive company/change-feed locks, rechecks the exact database identity and exact two-company ownership set, rejects any third/foreign company before mutation, preserves production triggers, deletes feed-producing rows while parent scope still exists, truncates only the immutable disposable change ledger, then verifies every owned table is zero.
- The verifier asserts exact login device binding, `/me` principal/role/company/facility/capability manifest, bootstrap lease/device/authz binding, and the one exact My Work projection. Cross-tenant, cross-facility, cross-principal and cross-device requests must return canonical 403/404 behavior. A spoofed client company header cannot change scope.
- Scope sentinel rows, both hostile DELETE target devices (`otherDevice` and cross-tenant `decoyDevice`), and their decoy/unauthorized change-feed sequences are captured before the protocol and after shutdown. The runner finalizes `unchangedScopeDigest=PASS` only after byte-identical comparison; the receipt independently binds that digest. Focused hostile tests prove mutation of either device breaks receipt finalization.

## Attachment and gateway proof

- Development-only provider/scanner composition remains fail-closed for production and partial configuration.
- Upload capabilities are expiring HMACs bound to method, run, path, upload ID, part and expiry. The provider/gateway enforce opaque IDs, containment, non-symlink paths, allocation ownership, size, MIME/magic, ETag/SHA, replay behavior, timeout/abort recovery and scanner outcome.
- Hostile coverage includes expiration/tampering, wrong MIME/magic, size mismatch, EICAR, SHA mismatch, root/child symlink, traversal, aborted/late write and production non-activation. Existing service tests cover quota and bounded timeout/late cleanup.
- Gateway forwarding strips untrusted Host/Forwarded headers, limits headers/body/idle time, permits upgrade only at `/ws`, and the actual run proves authenticated mobile WSS connects while an invalid credential receives an explicit Socket.IO rejection.

## Authoritative disposable evidence

- Evidence directory: `/private/tmp/neryth-mobile-e2e-reports/4f5758068fd761b9d6fb8a3f6bd46412ee2c0150/6a47eab6981517918b18ec1356e407f8`
- Receipt: `PASS`, source commit `4f5758068fd761b9d6fb8a3f6bd46412ee2c0150`
- Canonical receipt-body embedded self-hash (`receiptSha256`): `6b56aa0eef29e74f2c37a91845a3e7df296b0ad5e2e29b451a7315ac4ce62186`
- Raw `receipt.json` file SHA-256: `5d59b33b9cc8c72252954daa5fbd20f2f2a66e12c8a2781a88244517c59594bd`
- Source inventory SHA-256: `850dace1e1fa9f696a049a6185581641e43ab18ebbfd20865983005eeb5a56f4`
- Cross-scope digest SHA-256: `7da430df1a214f1516d74a84fd290dbe529c37161bd9d95621c142dd547d5f18`
- Protocol: workspace, Redis challenge, login, `/me`, bootstrap, exact My Work and logout — PASS.
- Isolation: tenant, facility, principal, both protected devices, spoofed company authority and unchanged scope digest — PASS.
- Realtime: authenticated WSS PASS; invalid credential explicitly REJECTED.
- Attachment: init READY, CA-validated HTTPS multipart PUT PASS, completion AVAILABLE/CLEAN.
- Real PostgreSQL push registration/revocation: exactly 2/2 PASS, including revoke-first with zero active-token resurrection.
- Verify-zero: company/user/facility/assignment/system/part/work/checklist/device/push/sync/change/snapshot/attachment/deletion counters all zero.
- Cleanup statuses: process, scope, fixture, verify-zero, Docker logs/removal/inventory, source, redaction, artifact and run root all zero. Exact run root, parent CA serial, containers and PIDs are absent.

Intermediate clean-commit runs failed closed while exposing harness defects (missing client package, semantic cursor comparison, Node DNS lookup shape, CA serial location and redaction/receipt binding). Each failed run returned nonzero, removed DB/container/process/run-root state, and did not emit a valid PASS receipt. The final receipt supersedes those diagnostics.

## Verification

- Node `v22.13.0`: PASS.
- Backend `tsc --noEmit`: PASS.
- Backend lint: PASS.
- Backend build: PASS.
- Focused mobile attachment/auth/fixture/route tests: 68 passed, 2 ordinary environment-gated PostgreSQL skips; the authoritative disposable PG lane separately passed 2/2.
- The predecessor source cut's full backend Vitest, with its required ignored artifact parent prepared, passed 4,292 tests with 100 skips and 0 failures. It was not rerun for the final three-file Task8A security remediation; the required current-cut focused fixture/provider/attachment/route suite passed 68/68.
- Receipt/redactor/gateway Node hostile tests: 15/15 PASS, including every cleanup-key omission/extra and both protected-device mutations.
- Lifecycle hostile test: PASS (live-after-KILL, PID reuse, Docker remove/query failure, run-root removal failure).
- TLS serial containment test: PASS.
- Raw SQL scope: PASS (438 TypeScript files, 68 callsites, 10 exemptions).
- Upsert scope: PASS (438 TypeScript files, 7 callsites).
- `git diff --check`: PASS.

## Boundaries and remaining work

- No protected Docker Compose/Caddy/Dockerfile, tenant resolver, baseline migration, frontend, mobile UI/native, production hostname, external store or deploy state changed.
- The disposable attachment provider/scanner is test infrastructure, not commissioned production object storage/malware scanning.
- Ordinary backend Vitest intentionally skips database-backed tests without their opt-in URL; Task8A's receipt validator makes the real mobile push 2/2 proof mandatory for an authoritative PASS.
- The repository-level `ragEvaluator` ignored-parent setup assumption is outside Task8A ownership and should be corrected in its owning lane; it did not block the bounded rerun.
