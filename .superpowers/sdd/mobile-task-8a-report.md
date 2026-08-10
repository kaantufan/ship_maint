# Mobile Task 8A — Security-remediated disposable backend E2E foundation

Date: 2026-08-10
Branch: `codex/mobile-app-v1`
Reviewed source cut: `3ce9603e362139b59d975d041de44b4cf2c5a016`
Source tree: `c6acf8270aaee4a32cef181057a63645ec5643d5`

## Outcome

Task 8A now provides a production-safe, development-only disposable backend lane for the mobile P0 protocol. The independent review's four Important and three Minor findings were remediated. Production attachment composition remains unavailable unless the exact disposable development conjunction is present.

This is backend integration evidence. It is not native simulator/device, signed IPA/AAB, store submission, production infrastructure, or 25,000-session capacity evidence.

## Security boundaries implemented

- The runner starts only from a clean committed worktree, freezes HEAD/tree and the exact tracked harness source inventory, pins immutable PostgreSQL/Redis image IDs and architecture, and re-verifies source identity and cleanliness at teardown.
- PostgreSQL 16/pgvector and Redis 7 use cryptographic run names/labels and dynamic loopback-only ports. Cleanup targets only exact run-owned resources; no Compose, prune, wildcard, broad process kill, host-service shutdown, or production endpoint is used.
- API/gateway PIDs record PID, PGID, command-bound start token and are TERM/KILL/reap verified. Container removal, Docker queries/inventory, source verification, scope verification, run-root removal, and artifact validation are all status-bearing. A cleanup failure cannot produce a PASS receipt.
- Run roots/storage are 0700 and secrets are 0600. OpenSSL's CA serial is explicitly contained under the run TLS directory; the earlier exact Task8-generated `/private/tmp/neryth-mobile-e2e.srl` residual was moved recoverably to Trash after owner/mode/size/hash provenance verification.
- Evidence uses a bounded Node redactor for known per-run secrets, authorization/Bearer values, JSON/object/query/URL/Prisma forms, private keys, JWT-like values, and high-entropy credentials. Unsafe/oversized evidence is not copied.
- The canonical receipt self-hashes, hashes every distributed artifact, binds the exact commit/tree/source inventory, pinned image IDs, redacted manifest/config, exact PostgreSQL 2/2 result, and equal cross-scope before/after digest. The standalone validator rejects mutation, dirty-source attribution, wrong commit, nonzero cleanup, missing PG proof, or an unfinalized scope proof.

## Fixture and isolation proof

- The fixture requires the exact development/audit/E2E sentinels, loopback database prefix, run nonce, database fingerprint, deterministic IDs, private external manifest/storage and HTTPS `.local` upload origin.
- It creates exactly two marked run-owned companies: a primary MARITIME tenant and a decoy tenant. The primary tenant has one authorized and one unauthorized facility, distinct private work orders/principals, an assigned OPEN work order with exactly three binary checklist items, and a second device session. The decoy has its own facility, principal, work order and device session.
- Cleanup obtains exclusive company/change-feed locks, rechecks the exact database identity and exact two-company ownership set, rejects any third/foreign company before mutation, preserves production triggers, deletes feed-producing rows while parent scope still exists, truncates only the immutable disposable change ledger, then verifies every owned table is zero.
- The verifier asserts exact login device binding, `/me` principal/role/company/facility/capability manifest, bootstrap lease/device/authz binding, and the one exact My Work projection. Cross-tenant, cross-facility, cross-principal and cross-device requests must return canonical 403/404 behavior. A spoofed client company header cannot change scope.
- Scope sentinel rows and their decoy/unauthorized change-feed sequences are captured before the protocol and after shutdown. The runner finalizes `unchangedScopeDigest=PASS` only after byte-identical comparison; the receipt independently binds that digest.

## Attachment and gateway proof

- Development-only provider/scanner composition remains fail-closed for production and partial configuration.
- Upload capabilities are expiring HMACs bound to method, run, path, upload ID, part and expiry. The provider/gateway enforce opaque IDs, containment, non-symlink paths, allocation ownership, size, MIME/magic, ETag/SHA, replay behavior, timeout/abort recovery and scanner outcome.
- Hostile coverage includes expiration/tampering, wrong MIME/magic, size mismatch, EICAR, SHA mismatch, root/child symlink, traversal, aborted/late write and production non-activation. Existing service tests cover quota and bounded timeout/late cleanup.
- Gateway forwarding strips untrusted Host/Forwarded headers, limits headers/body/idle time, permits upgrade only at `/ws`, and the actual run proves authenticated mobile WSS connects while an invalid credential receives an explicit Socket.IO rejection.

## Authoritative disposable evidence

- Evidence directory: `/private/tmp/neryth-mobile-e2e-reports/3ce9603e362139b59d975d041de44b4cf2c5a016/8e312f95d556a9e5c31c739b2db0da68`
- Receipt: `PASS`, source commit `3ce9603e362139b59d975d041de44b4cf2c5a016`
- Receipt SHA-256: `cf28ff87b6663dadfd772e956a28cb4778bba2d4260770cee7adbecee210731f`
- Source inventory SHA-256: `783df309c10d6942be250e7c4a1c0e756352ac761540bd65171ed45c04f3c277`
- Cross-scope digest SHA-256: `1f27f04e904ef47598ed689a144b8de843d5e3fa561621ca847876eea250e6af`
- Protocol: workspace, Redis challenge, login, `/me`, bootstrap, exact My Work and logout — PASS.
- Isolation: tenant, facility, principal, device, spoofed company authority and unchanged scope digest — PASS.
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
- Full backend Vitest with its required ignored artifact parent prepared: 219 files passed, 13 skipped; 4,292 tests passed, 100 skipped, 0 failed.
- The first canonical full-suite attempt exposed an unrelated test-environment assumption: `ragEvaluator.test.ts` calls `mkdtemp(tmp/rag-eval-artifacts/...)` without creating its ignored parent. After preparing only that bounded parent, the full suite passed; the empty Task8-created `tmp/` tree was removed afterward.
- Receipt/redactor/gateway Node hostile tests: 12/12 PASS.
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
