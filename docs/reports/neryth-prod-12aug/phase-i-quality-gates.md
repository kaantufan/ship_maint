# Faz I — repository quality and release-evidence checkpoint

- Tested code SHA: `6ac0d5566cf5876a9d8a26a18e304433da90b927`
- Guarded runtime SHA: `533d42cb00ee8fb4e568a82366a7f769af8e1dec`
- Terminal boundary: `NOT_PROD_READY / APPROVAL_FORBIDDEN`

| Gate | Exact result |
|---|---|
| Node/build | Node 22.13.0; shared/backend TypeScript and frontend Vite/PWA PASS, 6,626 modules |
| Backend full coverage run | `533d42c`: 5,138 passed; 129 opt-in skipped |
| Frontend full coverage run | `533d42c`: 2,683/2,683 passed |
| Backend governance | lines 83.87%, functions 90.49%, branches 80.65%, changed lines 91.34%; all file/anti-gaming gates PASS |
| Frontend governance | lines 63.03%, functions 57.79%, branches 79.24%, changed lines 94.59%; all file/anti-gaming gates PASS |
| Type/lint/no-any | backend/frontend typecheck PASS; root lint PASS; plan-base explicit-any delta 0 |
| Tenant-scope contracts | raw SQL 71 calls/10 exemptions PASS; upsert 8/0 PASS; API 332 clients/441 routes PASS |
| i18n | leak PASS; 11 locales × 2,875 keys, missing/extra/empty 0 |
| Dependencies | root/backend/frontend/mobile/Zapier full audits: 0 vulnerabilities |
| Zapier | 7/7 contracts; `ZAPIER_SCHEMA_VALID errors=0` |
| Guarded all-suite | focused 5/5, browser 48/48, isolation 120/120, AI/RAG 38/38; zero skips |
| DB/runtime identity | 63 migrations, pending-zero; app role non-owner/non-super/non-BYPASSRLS |
| Cleanup | global fixture and owned containers/volumes/ports/PIDs/temp resources all zero |
| Mobile receipt | type/lint 1/1; unit 2/2; kernel 231/231; component 55/55; contract 69/69; status `BLOCKED_DEVICE` |
| Security | historical sealed scan findings closed; independent current review PASS; no current-head sealed scan claimed |

LCOV SHA-256:

- backend: `35ee511485cea9346c4d485aa74b0d9f39aef0cc35d64e5f732079d32c613473`
- frontend: `b90159391b55ee9cd55792107284b950f7f659e7f8ded17e0a584f05a5415fcb`

The LCOV files were generated at `533d42c`. The only later code-checkpoint
delta is the tested mobile boundary identity rebind; immutable governance was
rerun successfully with head `6ac0d55`.

Warnings and hard boundaries:

- Frontend global line/function/branch coverage remains below the long-term 80%
  target even though its ratchet, changed-line and per-file policies pass.
- PostgreSQL opt-in tests skipped outside the guarded DB run are not counted as
  live external evidence.
- Staging execution adapters, physical mobile/signing/store, live providers
  and production-like recovery/capacity remain blocking.

No production, staging, provider, DNS, store or real-user mutation occurred.
