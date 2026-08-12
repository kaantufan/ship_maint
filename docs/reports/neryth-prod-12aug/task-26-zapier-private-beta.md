# Task 26 — Zapier private beta connector

Durum: `PARTIAL_REVIEW_REQUIRED`

- Connector actions now require a caller-supplied stable `Idempotency-Key` and
  webhook trigger payloads project a stable `id` for Zapier deduplication.
- README/runbook explicitly keep the connector private-beta only; no
  marketplace/provider publish or `zapier push` ran.
- Tests: `node --test zapier-integration/contract.test.cjs` → `2/2`; diff check
  passed. Full Zapier CLI test/audit remains an external dependency gate.
- Open gaps: backend durable idempotency replay and cursor/pagination contract
  need a sandboxed API test; bounded 429/5xx retry and validation 4xx behavior
  need real Zapier CLI execution; auth test tenant/scope readback is absent.
- Safety: connector stays on existing API-key/webhook paths; no WhatsApp,
  payment, telemetry, sensor or OCR capability was introduced. Provider
  publish remains separately approved.
