# Task 34 — Notification, realtime, report and export lifecycle

- Date: 2026-08-12 (Europe/Istanbul)
- Approved base: `e40f13737af22380571b7d88a69431b8f5d156b9`
- Implementation commit: `870feed8025b786ab0c20386e4ae7ca7239d0559`
- Implementation tree: `f374273423ffbd06274e8e7ae6e9d861aadcd037`
- Branch: `codex/Neryth_prod_12Aug-operations`
- Worktree: `/Users/kaantufan/Desktop/neryth-prod-12aug-operations`

## Checkpoint decision

`TASK_34_IMPLEMENTATION_COMPLETE_RELEASE_CHECKPOINT_NOT_CLEARED`

The Task 34 implementation and disposable PostgreSQL proof are complete. The release
checkpoint is deliberately not cleared because the guarded real-browser journey was
not enabled, the native app still has unrelated baseline typecheck failures, and no
provider delivery, physical-device, signed-build, or live signed-object-store proof
was performed. No production, provider, DNS, store, or user-data mutation occurred.

## Implemented boundaries

- Notification preferences expose mandatory security event types and reject attempts
  to configure those events as optional.
- Notification navigation is re-authorized at action time against the current tenant,
  recipient, role, target row, and facility membership. The web and native consumers
  treat payload URLs as untrusted hints.
- Native push navigation accepts only a UUID notification identity and a bounded,
  server-returned work-order route. Revoked/offline/invalid responses fail closed.
- Socket rooms use tenant + facility + work-order scope; a tenant + user room is joined
  on connection. Join, typing, and comment mutations reload current membership and
  revoke stale room membership. REST comment broadcasts use the same scoped room key.
- The native socket consumer now uses the server's `join:workorder`,
  `leave:workorder`, `comment:typing`, and `user:typing` contract.
- Durable outbox processing is idempotently deduplicated. The code and tests make no
  exactly-once delivery claim.
- Queued PDF jobs reload the active approved actor, current role, and current facility
  access before reading report rows. Tenant-controlled report cells are HTML-escaped.
- CSV formulas beginning with `=`, `+`, `-`, `@`, tab, or carriage return are
  neutralized. CSV/JSON/PDF source and output sizes are bounded; deep/cyclic report
  objects are rejected. Signed report downloads use a 15-minute TTL and return an
  explicit expiry timestamp.
- Oversize failures return the canonical `REPORT_EXPORT_TOO_LARGE` API error.

No schema or migration change was necessary: existing notification/outbox uniqueness
and tenant/facility columns were sufficient for the lifecycle contract.

## TDD evidence

Observed red tests before implementation included:

- mandatory security preference mutation was accepted;
- stale notification deep links trusted snapshot paths;
- work-order socket rooms used the global `wo:<id>` name;
- CSV formula cells and oversized exports were returned unsafely;
- queued PDF membership revocation, size, expiry, and hostile HTML cases were absent;
- native push actions trusted no server authorization contract;
- native socket joins emitted the obsolete `comment:join` / `comment:leave` events;
- work-order PDF numbers were emitted as raw HTML.

Each failure was followed by the minimum implementation and focused rerun. The final
focused results are recorded below.

## Verification receipt

| Gate | Result | Tests / skips | Notes |
|---|---|---:|---|
| Backend Task 34 focused Vitest | PASS | 125 passed, 0 skipped | 8 files |
| Backend full Vitest | PASS | 4,419 passed, 82 skipped | 228 files passed, 13 opt-in files skipped |
| Disposable PostgreSQL lifecycle | PASS | 4 passed, 0 skipped | `neryth_task34_app`, `rolsuper=false`, `rolbypassrls=false`; pgvector PostgreSQL 16 container removed |
| Frontend focused Vitest | PASS | 20 passed, 0 skipped | notification bell + reports |
| Frontend full Vitest | PASS | 2,604 passed, 0 skipped | 134 files |
| Native focused Jest | PASS | 11 passed, 0 skipped | push action + socket contract |
| Playwright Task 34 spec | PARTIAL | 1 passed, 1 skipped | source contract passed; guarded loopback journey not enabled |
| Backend typecheck | PASS | — | `npx tsc --noEmit` |
| Frontend typecheck/build | PASS | — | Vite built 6,615 modules; PWA generated 176 entries |
| Backend build | PASS | — | TypeScript build |
| Backend scoped source lint | PASS | 0 errors | Task 34 sources |
| Frontend scoped source lint | PASS | 0 errors | Task 34 sources |
| Native scoped syntax/hooks lint | PASS | 0 errors, 3 pre-existing warnings | Canonical project lint stalled in existing type-aware analysis |
| Native full typecheck | FAIL (baseline) | — | Existing WatermelonDB, Expo Camera, alias, Axios and observable errors; no Task 34 path remained in filtered output |
| Raw SQL scope gate | PASS | 455 TS files, 68 calls, 10 exemptions | No new unscoped raw SQL |
| Upsert scope gate | PASS | 455 TS files, 7 calls, 0 exemptions | Tenant-safe upserts |
| Strict i18n parity | PASS | 11 locales × 2,851 keys | zero missing/extra/empty |
| i18n sector leak | PASS | — | no leaks |
| Task scope gate | PASS | — | exact base `e40f13737af22380571b7d88a69431b8f5d156b9` |
| `git diff --check` | PASS | — | no whitespace errors |

The PostgreSQL test was opt-in only through
`NERYTH_NOTIFICATION_REPORT_TEST_DATABASE_URL`; it never fell back to a developer or
production `DATABASE_URL`. The disposable application role was explicitly asserted
to be neither superuser nor `BYPASSRLS`. The database/container lifecycle was removed
after the proof.

The duplicate-domain-event test proves one durable row under a unique-key race and
the in-app consumer test proves one materialized notification for a replayed claimed
row. These are idempotency observations, not exactly-once delivery guarantees.

## Open risks and required human-owned evidence

1. Run the guarded Playwright journey only against an attested disposable loopback
   fixture with `E2E_ENABLE_NOTIFICATION_REPORT=1` and
   `E2E_DISPOSABLE_FIXTURE=NERYTH_DISPOSABLE_NOTIFICATION_REPORT`.
2. Resolve or integrate the separate native baseline fixes, install the exact locked
   mobile dependency graph, then pass canonical mobile typecheck, lint, and full Jest.
3. Validate push-open behavior on a physical device with a short-lived test token,
   then revoke role/facility membership and prove the same notification no longer
   opens. This is required before any mobile release-readiness statement.
4. Validate signed URL expiry against the configured staging object store. The
   15-minute TTL and expiry timestamp are unit-tested, but no live provider was called.
5. Run provider delivery/replay/failure tests in approved staging. No SendGrid, push
   provider, Sentry, production socket, or real-user mutation was authorized here.
6. Re-run the complete Phase I gate on the final integrated exact SHA. This branch is
   a Task 34 integration candidate, not a release or deployment candidate.

## Explicitly excluded

No automatic billing/payment, paywall, WhatsApp Business, sensor/edge, external
telemetry, telemetry processing, OCR, web sensitive offline mutation, deploy script,
DNS mutation, provider publish, store submit, or production write was introduced or
executed.
