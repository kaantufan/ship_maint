# RAG Page Citation and Provider-Boundary Audit

Date: 2026-07-29
Scope: PDF extraction, chunk/page provenance, vector replacement, retrieval,
chat/SSE citations, and external-provider data preparation.

## Verdict

APPROVED for the reviewed Task 4 slice. No open P0, P1, or P2 source finding
remains in the active upload -> worker -> pgvector -> chat path.

## Closed findings

- PDF extraction now fails closed on parser/page-render failure and preserves
  physical PDF page numbers, including blank pages and cross-page chunks.
- Embeddings are generated before the replacement transaction; the transaction
  atomically replaces old chunks and records canonical document, facility,
  source, chunk-index, and page-range metadata.
- Retrieval scopes both vector rows and document-title fallback by company and
  facility. Citations include only evidence actually placed in provider
  context, with bounded source names and truthful physical page/range markers.
- Unicode compatibility forms and zero-width formatting characters are
  normalized before prompt-injection sanitization.
- External-provider PII/credential masking occurs before context truncation and
  citation construction. Normal and SSE citations remain byte-identical to the
  evidence sent to the provider.
- Prepared-context provenance is held in a module-owned `WeakSet`; a plain or
  serialized object cannot forge the marker. Unmarked retriever output is
  rebuilt only from its cited chunks, dropping uncited raw wrapper text.
- Local loopback Ollama retains the configured local-data policy while remote
  providers continue to use the external transmission boundary.

## Verification evidence

- Backend focused Task 4 suite: 5 files, 114/114 tests passed.
- Frontend citation parsing/rendering suite: 2 files, 28/28 tests passed.
- Task 3 regression suites: backend 16/16 and frontend 16/16 passed during
  independent review.
- Backend and frontend TypeScript checks passed.
- Focused source ESLint passed with zero warnings.
- Strict i18n parity passed for 2,774 keys across all 11 locale files; i18n leak
  check passed.
- Raw-SQL and upsert tenant-scope checks passed.
- Root and backend production dependency audits reported zero vulnerabilities;
  frontend reported zero high/critical and two retained moderate React Router
  advisories.
- Protected-file scan, no-new-`any`, and `git diff --check` passed.

## Retained boundaries

- The legacy exported direct-ingestion helpers are not called by the production
  upload/worker route. Their separate modernization is not evidence for or
  against this active-path verdict and must not be represented as live corpus
  readiness.
- This source audit does not claim answer quality or latency. Those require the
  isolated five-manual real-provider evaluation and the later production live
  acceptance.
- Existing development/toolchain audit findings and the two React Router
  moderate advisories are tracked separately from the production dependency
  gate.
