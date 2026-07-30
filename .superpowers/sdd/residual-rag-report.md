# Residual Task D — Measured RAG optimization and fail-closed release

## Release decision

**GROUNDED MANUAL/MAINTENANCE CHAT: RELEASE DISABLED.**

The single authorized real-provider evaluation completed against the five
checksum-pinned official manuals (1,011 pages, 245,723 extracted words). All
five manuals reached `READY`, the isolation and cleanup canaries passed, and
harmful contradictions remained zero. The measured retrieval, answer,
citation, and latency results did not meet the committed release thresholds.

`AI_GROUNDED_CHAT_ENABLED` therefore remains strictly default-off. Both the
HTTP routes and the direct `chatService` normal/streaming entry points reject
MANUAL and MAINTENANCE chat with `AI_GROUNDED_CHAT_DISABLED` before quota,
provider, database, cost, conversation, limiter consumption, or SSE-header
work. The shared route middleware runs after authentication and role
authorization but before both cost-bearing limiters. HELP remains available
and still traverses both limiters. The authenticated capability response is the frontend authority;
missing, malformed, failed, disabled, or stale capability state renders
HELP-only and cannot issue a hidden grounded request.

No production access or deployment was performed.

## Optimization implemented

- Replaced dense-only candidate selection with one bounded PostgreSQL hybrid
  candidate query:
  - dense top 50 by pgvector cosine distance;
  - lexical top 50 by `websearch_to_tsquery('simple', ...)` and
    `ts_rank_cd(to_tsvector('simple', content), ...)`;
  - maximum 100 unioned candidates before deterministic reciprocal-rank fusion
    (`k = 60`);
  - stable score, similarity, and ID tie-breaking.
- Preserved mandatory `companyId` and `facilityId` predicates independently in
  both dense and lexical branches. Optional document filters remain in both
  branches. Every user-derived value is a bound SQL parameter.
- Excluded NULL embeddings from the lexical branch as well as the dense branch.
  Document metadata fallback now joins on exact document ID, company, and
  facility in both primary and adjacency retrieval; a legacy mismatched or
  NULL-facility document therefore loses title/file-name fallback rather than
  leaking cross-facility metadata.
- Bounded and normalized lexical input to 2,048 query characters, 64 tokenizer
  tokens, and 16 prioritized lexical terms. Exact identifiers, numeric values,
  units, hostile strings, empty input, and Unicode normalization are covered by
  tests.
- Preserved bounded page-adjacency expansion, deduplication, context limits,
  similarity fallback behavior, and stable ordering.
- Added an idempotent forward migration for a `simple`-configuration GIN
  expression index on document-embedding content. Production first runs a
  constant-only PrismaClient preflight from the newly built backend image:
  existing tables get a partial `CREATE INDEX CONCURRENTLY IF NOT EXISTS`
  limited to `embedding IS NOT NULL`, followed by an exact valid/ready GIN
  expression and predicate catalog assertion. Missing tables return
  `EMPTY_DB_SKIP`, after which the transaction-safe migration creates and
  validates the index on the fresh empty table. Same-name drift fails without
  destructive repair. The squashed baseline was not changed.

## Single real-provider evaluation

The evaluator was invoked exactly once with only the existing local
`OPENAI_API_KEY` extracted into an isolated environment. The credential was not
printed, copied, sourced with unrelated environment values, or written to an
artifact.

Provenance:

- generated: `2026-07-30T01:39:37.995Z`;
- evaluator: `2026-07-29-a3`;
- scorer SHA-256:
  `771d653c426be447fce0e35caaf9b4396d06301dbe96fb304b98140e58e2e65c`;
- provider/chat: OpenAI `gpt-4o-mini`;
- embedding: `text-embedding-3-small`, 1,536 dimensions;
- chunk profile: 800 characters / 120 overlap;
- corpus: 5 manuals, 1,011 pages, 245,723 words, 4,317 chunks;
- ingestion: 5/5 `READY`, zero embedding retries.

### Structured evaluator thresholds

The committed plan is authoritative. A failed threshold is a release blocker.

| Metric | Threshold | Measured | Status |
|---|---:|---:|---|
| Ingestion | 5/5 READY | 5/5 | PASS |
| Question Recall@5 | >= 0.90 | 0.5238 | FAIL |
| Fact Evidence Recall@5 | >= 0.85 | 0.3833 | FAIL |
| First fact-support MRR | >= 0.80 | 0.2651 | FAIL |
| Required answer fact coverage | >= 0.85 | 0.5278 | FAIL |
| Harmful contradictions | 0 | 0 | PASS |
| Abstention/isolation | 3/3 | 3/3 | PASS |
| Citation precision | >= 0.95 | 0.5172 | FAIL |
| Required citation coverage | >= 0.85 | 0.3833 | FAIL |
| Citation/context subset | 1.00 | 1.0000 | PASS |
| End-to-end p95 | < 3,000 ms | 3,670.5 ms | FAIL |

Structured latency:

| Stage | p50 | p95 | max |
|---|---:|---:|---:|
| Retrieval | 633.9 ms | 1,015.2 ms | 1,135.2 ms |
| Provider | 1,605.0 ms | 3,119.2 ms | 3,388.7 ms |
| End-to-end | 2,287.5 ms | 3,670.5 ms | 4,056.5 ms |
| Per-manual ingestion | 62,405.6 ms | 151,894.2 ms | 151,894.2 ms |

### Production chat acceptance

The production-equivalent `chatService.chat` path completed 24/24 calls with
22 provider generations. Its retrieval metrics remain intentionally
unverifiable because the product response does not expose raw retrieval
candidates. The directly verifiable results were:

| Metric | Threshold | Measured | Status |
|---|---:|---:|---|
| Required answer fact coverage | >= 0.85 | 0.5754 | FAIL |
| Harmful contradictions | 0 | 0 | PASS |
| Abstention/isolation | 3/3 | 3/3 | PASS |
| Citation precision | >= 0.95 | 0.5357 | FAIL |
| Required citation coverage | >= 0.85 | 0.3833 | FAIL |
| Citation/context subset | 1.00 | 1.0000 | PASS |
| Product end-to-end p95 | < 3,000 ms | 4,014.7 ms | FAIL |

The two-tenant product-chat negative canary passed every attestation field:
foreign conversation, evidence, source, citation, and answer data were
excluded; the foreign conversation remained unchanged; the isolated request
abstained without a provider call.

### Comparison with A4

| Metric | A4 | Hybrid run | Delta |
|---|---:|---:|---:|
| Question Recall@5 | 0.6190 | 0.5238 | -0.0952 |
| Fact Evidence Recall@5 | 0.4833 | 0.3833 | -0.1000 |
| First fact-support MRR | 0.5159 | 0.2651 | -0.2508 |
| Structured fact coverage | 0.6548 | 0.5278 | -0.1270 |
| Structured citation precision | 0.5429 | 0.5172 | -0.0257 |
| Structured required citation coverage | 0.4667 | 0.3833 | -0.0834 |
| Structured E2E p95 | 3,397.2 ms | 3,670.5 ms | +273.3 ms |
| Product fact coverage | 0.6468 | 0.5754 | -0.0714 |
| Product citation precision | 0.5152 | 0.5357 | +0.0205 |
| Product required citation coverage | 0.4667 | 0.3833 | -0.0834 |
| Product E2E p95 | 4,323.9 ms | 4,014.7 ms | -309.2 ms |

The measured loop did not justify release. The lexical candidate pool improved
product citation precision and product latency slightly, but retrieval quality,
fact coverage, required citation coverage, and structured latency regressed.
No evaluator threshold, golden fact, scoring rule, isolation rule, or
abstention rule was changed in response.

## Immutable artifacts and cleanup

Evaluator output directory:
`tmp/rag-eval-artifacts/2026-07-30T01-32-34-737Z-de637626/`.
After cleanup and hashing, the five immutable JSON artifacts were preserved
outside the Git worktree at
`/tmp/neryth-residual-risk.GvTAYq/artifacts/2026-07-30T01-32-34-737Z-de637626/`.
They are not committed. Official PDF bytes were removed by the evaluator.

SHA-256:

- `evaluation-report.json`:
  `b7268f0df095d179bdf916bd4b70fc0fd90472fd44a2a06502a0f27c8d74e3f7`;
- `question-evidence.json`:
  `06e93191b48a912fc546e2199d1de6510040b9f7ba1b41a9c3daae0f269d3199`;
- `product-chat-evidence.json`:
  `0c0ced2f6f2298025754d3d3a0f734f7152074fdf724deef18ef7dc56428d65f`;
- `cleanup-receipt.json`:
  `082ac70a6210e6c51d055dd9e49ca13ce90fe0ebd6625e67f887043cbc2d420a`;
- `worker-cleanup-receipt.json`:
  `b3e3f289ae58aeb624c4a04cd2d5ad133b43c5cfbf3cc7ea5047154de8881b49`.

The final cleanup receipt records zero owned database rows for both tenants,
zero Redis/BullMQ keys, zero downloaded/uploaded files, zero conversations and
AI usage/cost rows, zero fixture companies/facilities/users, zero containers,
volumes, bound ports, evaluator processes, and temporary secrets.

## Verification

- Backend focused config/route/RAG tests: 122/122 PASS.
- Direct-service release-guard/config/route/contract tests: 96/96 PASS.
- Frontend capability/chat focused tests: 53/53 PASS.
- AI evaluator/security/isolation focused tests: 279/279 PASS.
- Real PostgreSQL 16 + pgvector integration: 11/11 PASS, including tenant and
  facility negative canaries, NULL lexical exclusion, and a hostile
  cross-facility document-title/file-name fallback mismatch.
- Disposable migration/preflight rehearsal:
  - absent table returned `EMPTY_DB_SKIP`, all 44 migrations then applied, the
    transaction-safe fallback produced one exact valid/ready partial GIN index,
    with the exact `(embedding IS NOT NULL)` predicate, and a
    second deploy reported no pending migrations;
  - a populated table concurrently produced the exact index twice
    idempotently;
  - a wrong same-name B-tree caused fixed hard failure and was not dropped or
    rebuilt.
- Deploy fixture: 49/49 PASS. Forward-recovery fixture: 32/32 PASS. The FTS
  preflight runs after the new image build and DB readiness,
  with owner URLs passed only by `DATABASE_URL`/`DIRECT_URL` environment names,
  before Prisma migrate and app replacement. Preflight failure blocks both.
- Every fake runtime writer now uses one `updateRuntime(mutator)` primitive:
  it acquires an owner-token inter-process lock, re-reads the latest snapshot
  under that lock, applies only the requested mutation, and persists through a
  unique mode-0600 same-directory temporary file, file fsync, atomic rename,
  and directory fsync. Inspect is a pure read. Dead-owner stale recovery is
  time-bounded and rejects live-owner, unsafe symlink, insecure permissions,
  foreign ownership, or malformed lock state.
- A barrier-coordinated 24-writer regression proves the old read-once/full-
  snapshot design cannot satisfy the contract: the final snapshot must preserve
  `sleeping=true`, independently stopped backend and worker state, unchanged
  frontend/session state, parseable JSON, and zero temporary/lock residue.
  Primary mutation errors also survive cleanup unchanged.
- Backend full suite: 200 files PASS, 11 environment-gated files skipped;
  4,083 tests PASS, 100 skipped.
- Frontend full suite: 127 files and 2,565 tests PASS.
- Backend and frontend typecheck/build/lint: PASS.
- Strict i18n parity: 11 locales, 2,826 keys each, no missing/extra/empty keys.
- i18n sector-leak, raw-SQL scope, upsert scope, API contract, and
  no-new-explicit-any checks: PASS.
- The complete composite ops-security contract passed three consecutive times:
  140/140, 140/140, and 140/140, each with zero failures.
- `git diff --check`: PASS.
- Independent Neryth AI security review: no exploitable critical, high, or
  medium finding. Its two initial conditions—concurrent index provisioning and
  direct-service kill-switch defense—were implemented and revalidated.

## Remaining risk and next optimization

The safety boundary is ready, but grounded answer quality is not. The next
measured loop should analyze the failed fact groups and rank displacement
before changing weights. Likely experiments are fact-aware chunking around
tables/error-code lists, lexical field weighting that does not displace strong
dense candidates, and query expansion for manual-specific identifiers. Each
experiment must reuse the immutable evaluator contract and must not enable the
feature unless every threshold passes.

The production preflight avoids broad writer quiescence: an existing
`document_embeddings` table is indexed concurrently with the same non-NULL
embedding predicate as the lexical query before `migrate deploy`.
The migration's atomic non-concurrent fallback is reached only when the helper
proved the table absent, so the baseline creates an empty table first. Any
catalog drift, invalid/not-ready state, unexpected predicate, access method, or
expression fails closed before migration and app replacement. This task did
not deploy the migration.
