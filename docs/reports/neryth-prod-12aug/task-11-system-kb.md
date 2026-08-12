# Task 11 — Versioned System KB

Durum: `STATIC_ONLY` (database/provider ingestion gate açık)

- Implementation SHA: `8cc9a69` (`feat(ai): add versioned system knowledge base`)
- Contract: platform-owned `SystemKbDocument`/`SystemKbChunk` tables are
  separate from tenant `DocumentEmbedding`; language, source hash, version,
  heading, chunk ordinal and 1536-dimension embedding metadata are persisted.
- Ingestion: local Markdown only, deterministic H2 anchoring, source/version
  binding, idempotent same-hash replay, old ACTIVE version retirement only in
  the same transaction, and remote include/active HTML rejection.
- Retrieval: active language-matched system sources carry explicit
  `sourceType=SYSTEM_KB`, title, version and heading; no company/facility field
  can be projected as a system source.
- Tests: focused ingestion/retrieval `6/6` passed; backend `tsc --noEmit` and
  eslint passed; `git diff --check` passed.
- Skip/block: `npx prisma validate` is blocked by missing `DIRECT_URL` in this
  environment. No disposable PostgreSQL migration/readback or embedding
  provider run was available; the CLI is intentionally local-file-only.
- Open risks: vector HNSW creation and transaction behavior need real pgvector
  readback; retrieval currently provides deterministic lexical fallback until
  the approved embedding pipeline is wired; localized source review remains
  external. No production feature flag was enabled.
