# Task 29 — Core CMMS contract/dead-end inventory

Durum: `STATIC_INVENTORY` (live lifecycle gate açık)

- Candidate implementation: current branch after `34169ed` (exact commit is
  recorded when this report is committed).
- Matrix: 18 core modules with route, frontend consumer, role floor, feature
  gate, facility requirement, audit/state transition and named test surface.
- Checker: validates required columns, minimum inventory size, duplicate rows,
  status vocabulary, repository file references and excluded-feature claims.
- Tests: `node --test scripts/check-core-module-contracts.test.cjs` → `2/2`;
  `node --check scripts/check-core-module-contracts.cjs` → pass;
  `git diff --check` → pending final commit check.
- Interpretation: `IMPLEMENTED` means a static contract and test surface are
  present, not that PostgreSQL/browser acceptance is complete. `PARTIAL` rows
  are explicitly carried to Tasks 30–34/36–37.
- Open risks: static inventory cannot prove race safety, state transitions,
  foreign facility denial, export authorization or real UI dead-end behavior;
  those remain live integration/E2E gates. Excluded payment/billing,
  paywall, WhatsApp, sensor/edge, telemetry and OCR remain out of scope.
