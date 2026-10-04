# Database Authority and Hostinger Cutover Plan — 2026-08-20

## Decision

DataHost PostgreSQL is the only authoritative customer-write database.
Hostinger is a stale candidate and must not be merged incrementally with it.
The supported transition is a write freeze followed by a complete signed
backup/restore into a clean Hostinger target.

## Read-only inventory

| Property | DataHost | Hostinger candidate |
|---|---:|---:|
| PostgreSQL | 16.12 | 16.12 |
| pgvector | 0.8.1 | 0.8.1 |
| Source migration directories | 67 | 46 |
| Applied migration rows | 93 | 71 |
| Failed migration rows | 0 | 0 |
| Companies | 5 | 5 |
| Facilities | 19 | 19 |
| Users | 23 | 25 |
| Work orders | 26 | 26 |
| Documents | 6 | 6 |
| Latest observed work-order activity | 2026-08-20 | 2026-08-11 |

`prisma migrate status` is green on each host only relative to that host's own
source checkout. It is not cross-host parity evidence. A schema diff from the
current Prisma model to each database contains hundreds of lines because the
live databases include deliberate custom indexes, constraints, enum handling
and foreign keys. Applying this raw diff would be unsafe and is forbidden.

The hardened candidate now uses `server-switch-source-checkpoint` schema v3.
It derives a canonical, read-only PostgreSQL catalog fingerprint from the exact
server version plus ordered extension, enum-label, table, column, sequence,
index and constraint definitions. The source fingerprint is rechecked after
the approved preflight and again after the final backup; the restored target
must reproduce the signed value after exact-release migrations. A live
read-only DataHost syntax check on 2026-08-20 produced a fingerprint across 4
extensions, 325 enum labels, 103 tables, 1,415 columns, 1 sequence, 455 indexes
and 440 constraints. This is implementation evidence, not restore evidence;
the Hostinger comparison remains blocked until the controlled restore phase.

## Cutover transaction

```mermaid
flowchart LR
    A[DataHost accepts writes] --> B[Block writes]
    B --> C[Create encrypted signed backup]
    C --> D[Verify owner-Mac copy]
    D --> E[Restore to fresh Hostinger PG16]
    E --> F[Apply exact-release migrations]
    F --> G[Compare table, sequence, extension and object fingerprints]
    G --> H[Run tenant/facility hostile tests]
    H --> I[Start exact-SHA candidate]
    I --> J[Move Cloudflare origin]
    J --> K[Observe and retain DataHost rollback]
```

At any failure before the Cloudflare change, unblock the unchanged DataHost
origin and discard only the explicitly owned disposable Hostinger restore
target. At any failure after the DNS change, restore the previous Cloudflare
origin and keep the DataHost database untouched. DataHost cancellation is not
part of the cutover transaction.

## Required fingerprint receipt

The restore receipt must bind all of the following to the same release SHA and
backup manifest hash:

- PostgreSQL server version and pgvector version;
- migration directory digest and applied migration rows;
- exact PostgreSQL engine plus canonical extension, enum, table, column,
  sequence, index and constraint fingerprint;
- per-tenant table counts for customer-bearing tables;
- sequence last values;
- document metadata and storage-key/content hashes without document bytes;
- RAG embedding counts by tenant and facility;
- malware scan status counts and zero illegal CLEAN provenance;
- BullMQ/pg-boss durable queue counts;
- source and target timestamps plus the enforced write-freeze interval.

The receipt must not contain credentials, token values, customer text, document
content or raw email addresses.

## Acceptance gates

1. A fresh backup and off-site acknowledgement are younger than the configured
   seven-hour limit.
2. A disposable restore succeeds before the candidate-host restore.
3. Hostinger starts from a new empty database/volume; no existing candidate row
   is retained or merged.
4. Exact release migrations apply with no failed or unresolved row.
5. Every authoritative fingerprint matches, except explicitly reviewed
   release-created rows.
6. Application-role grants remain least-privilege.
7. Tenant and facility negative tests prove no cross-scope access.
8. Document malware reconciliation and RAG reconciliation reach zero remaining
   eligible backlog.
9. Rollback to the intact DataHost origin is rehearsed.

## Explicitly forbidden shortcuts

- No `prisma db push` against production.
- No automatic application of raw `prisma migrate diff` output.
- No row-by-row merge from the Hostinger candidate into DataHost.
- No “newest timestamp wins” reconciliation.
- No reuse of the stale Hostinger database volume as the restore target.
- No DataHost database deletion, shutdown or contract cancellation during the
  observation window.
