# Phase E — Mobile server protocol boundary re-gate

**Status:** `BLOCKED_EVIDENCE_UNAVAILABLE`

**Reviewed implementation source:** `017c5cab88fe43e9338c72baceb30d7d68dcbc32`

**Scope:** Tasks 16–17 server/shared protocol only

The earlier absence report is stale: the product now contains all 13 reviewed
server/shared protocol paths and all 11 mobile migrations. File presence is not
treated as acceptance. The boundary remains blocked because this repository has
no tracked, hash-bound receipt for the focused tests and disposable PostgreSQL
migration/race run.

No database, Docker, browser, device, provider, remote, or production mutation
was performed while producing this re-gate. No PASS claim is made here.

## Reviewed integration lineage

The checker requires every commit below to exist and remain reachable from the
candidate HEAD. The reviewed implementation source must also remain an ancestor
of both the tested product revision in the future receipt and the checked HEAD.

| Commit | Purpose |
| --- | --- |
| `bb20f73e130ae597d5ae788f97d626ce2df8440d` | Shared mobile runtime contracts |
| `46832e8888e95b587b1cf7d828ab94b0f93a9b08` | Tenant-safe auth/device contract and first mobile migration |
| `4391e1efedc441e944d61ea698120d156bfed4f5` | Durable tenant sync server and sync migrations |
| `d3d49d82719d61493f894478a169d1ba470e68d4` | Fenced attachment workflow and attachment migrations |
| `7d3a449aa678986623545b56b2542d943a55dea0` | Disposable PostgreSQL attachment fencing harness |
| `00563b0ded6e60601e78e2e091ba1971f09e2267` | Authorized field-operation boundary |
| `26c71c3dd3ad54960e1c066f5d0ec6f573da572f` | Tenant-safe product integration merge |

The source/mobile reference remains read-only at
`d77d1a242014c0ab76dcab5fffce242cfd13a26a`. Its pre-existing untracked
`scripts/mobile-e2e/android-build-control 2.mjs` duplicate was not read as
evidence, modified, moved, deleted, staged, or committed.

## Product tree integrity

At the reviewed implementation source the checker independently verifies:

| Boundary | Result | Aggregate SHA-256 |
| --- | --- | --- |
| 13 protocol source files | 13/13 regular, non-symlink, tracked, clean, exact digest | `b0a69ab59fb6fc24f69518109a21ee49431237497ec0941866dc3e97dc20f8fc` |
| 11 mobile migration SQL files | 11/11 regular, non-symlink, tracked, clean, exact digest | `728a116036eb9ebd8bef3040a4e09bc480810e76c9143df3d769729ef91d5d85` |
| Product migration directory | 63 total; the exact 11-entry mobile set is ordered from `20260804231000` through `20260805120000` | exact set/order required |

Each individual path and digest is embedded in
`scripts/check-mobile-protocol-boundary.cjs`. The gate recomputes the aggregate
from the ordered `sha256 + two spaces + path + newline` manifest. It also reads
the same blobs from the future receipt's `testedProductSha`; a receipt cannot
bless a different historical tree and then pass on a later checkout.

## Durable receipt required for closure

The checker accepts only these tracked files:

- `docs/reports/neryth-prod-12aug/phase-e-mobile-protocol-boundary.receipt.json`
- `docs/reports/neryth-prod-12aug/phase-e-mobile-protocol-boundary.receipt.json.sha256`

They are intentionally absent now because no durable Task 16–17 PostgreSQL
receipt exists. Both files must be regular non-symlink Git files, clean at HEAD.
The sidecar must contain exactly the SHA-256 of the JSON bytes, two spaces, the
full repository-relative receipt path, and one trailing newline.

The JSON contract is schema version 2 and fails closed unless it contains all of
the following:

1. `status: "PASS"`, a whole-second UTC `recordedAt`, the exact
   `implementationSourceSha`, and a full `testedProductSha`. The tested SHA must
   be a descendant of the reviewed implementation source and an ancestor of the
   checked HEAD.
2. The exact seven-commit lineage above, the ordered 13-path source manifest,
   the ordered 11-path migration manifest, and both aggregate SHA-256 values.
3. Exact-command receipts for `npm test --prefix shared` and the focused backend
   mobile protocol suite. Each must be bound to `testedProductSha`, report PASS,
   have a positive pass count, and have zero failures and zero skips.
4. PASS receipts for `npm run check:raw-sql` and `npm run check:upsert`.
5. Disposable `pgvector/pgvector:0.8.2-pg16-bookworm` / PostgreSQL 16 evidence
   bound to `testedProductSha`; production database use must be false.
6. Role readback with `rolsuper=false`, `rolbypassrls=false`,
   `rolcreatedb=false`, and `rolcreaterole=false`.
7. All 63 migrations applied with zero pending, the exact ordered 11 mobile
   migrations and migration aggregate checksum, two successful migration
   replays, a positive attachment-race pass count, and a positive tenant/facility
   hostile pass count. Every evidence count must have zero failures and skips.
8. Owner readback with zero foreign-row changes and zero remaining fixture rows;
   database/container cleanup must both be true with zero owned resources left.

The exact focused and PostgreSQL commands are exported by the checker so the
receipt producer and validator cannot silently diverge. The PostgreSQL command
for the existing real-race harness is:

```bash
cd backend && \
  RUN_POSTGRES_INTEGRATION=1 \
  NERYTH_MOBILE_ATTACHMENT_TRIGGER_TEST_DATABASE_URL="$DISPOSABLE_URL" \
  npx vitest run \
    src/__tests__/integration/mobile-attachment-trigger.postgres.test.ts \
    --no-file-parallelism --maxWorkers=1
```

The future disposable runner must additionally record the role, migration,
tenant/facility hostile, owner-readback, and cleanup values listed above. A
console log, exit code, existing files, privileged PostgreSQL role, skipped test,
or untracked JSON is insufficient.

After the real run, set `testedProductSha` to the exact clean revision that was
tested, write the secret-free receipt, create the exact sidecar, commit both, and
then run:

```bash
node --test scripts/check-mobile-protocol-boundary.test.cjs
node scripts/check-mobile-protocol-boundary.cjs
```

Until then the second command exits 1 with
`status: "BLOCKED_EVIDENCE_UNAVAILABLE"`, `promotion_allowed: false`, and
`release_allowed: false`.

## Current verification

| Gate | Current result |
| --- | --- |
| TDD RED checkpoint | EXPECTED FAIL — 4/7 before the evidence contract implementation |
| Checker TDD suite | PASS — 9/9 |
| JavaScript syntax | PASS — checker and test |
| Product source integrity | VERIFIED — 13/13 |
| Product mobile migration integrity | VERIFIED — 11/11, exact set/order/checksum |
| Required lineage | VERIFIED — 7/7 reachable |
| Durable focused-test/PostgreSQL receipt | **MISSING / BLOCKED** |
| Database/device/provider mutation in this re-gate | NONE |

## Residual native and release gates

Even a future `PASS_SERVER_PROTOCOL_BOUNDARY` result permits only promotion of
the scoped server protocol. It never sets `release_allowed: true`. The following
remain external:

- Native offline convergence and reconnect/replay behavior on real iOS and
  Android devices.
- Evidence upload/cancel/logout/facility-revoke/provider-late-completion behavior
  through a real native client and approved disposable storage provider.
- Clean Node 22.13 mobile/shared install and hooked build; the current mobile
  runtime report records stale duplicate `@types` directories in the existing
  checkout.
- Supported JDK/Android SDK/ADB and clean Gradle/Xcode native builds.
- Signed AAB/IPA, artifact attestation, physical-device acceptance, capacity,
  and App Store/Play Store submission/review.
