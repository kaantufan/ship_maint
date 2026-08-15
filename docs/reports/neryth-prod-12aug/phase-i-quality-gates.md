# Faz I — repository quality and release-evidence checkpoint

- Tested non-mobile code SHA: `926fff0b46e306a6ffb474c4de908d664b663669`
- Coverage/security comparison base: `4a6509ecf4f9e8e519ffb929e9249e97917f9979`
- Terminal boundary: `NOT_PROD_READY / APPROVAL_FORBIDDEN`

| Gate | Exact result |
|---|---|
| Node/build | Node 22.13.0; backend TypeScript and frontend Vite/PWA PASS, 6,626 modules |
| Backend full run | 1,133/1,133 suites; 5,332 passed, 0 failed, 126 environment-guarded/opt-in pending |
| Frontend full run | 389/389 suites; 2,685/2,685 passed, 0 failed/pending |
| Backend coverage | lines 84.66%, functions 91.04%, branches 81.08%, changed lines 605/614 (98.53%); per-file and anti-gaming PASS |
| Frontend coverage | lines 63.05%, functions 57.84%, branches 79.24%; ratchet and anti-gaming PASS, long-term global debt remains |
| Type/lint/no-any | backend/frontend typecheck, root lint and exact-base explicit-any delta PASS |
| Tenant-scope contracts | raw SQL 73 calls/12 exemptions; upsert 8/0; API 332 clients/443 routes; all PASS |
| i18n | leak PASS; 11 locales × 2,875 keys, missing/extra/empty 0 |
| Dependencies | root/backend/frontend production audits: 0 vulnerabilities |
| Disposable PostgreSQL | exact pgvector image; 67 migrations; scanner/compliance lifecycle 7/7; generation negative count 0; cleanup complete |
| Staging control plane | deterministic Node 22 suite 150/150; ops security 176/176; server-switch contracts 57/57 |
| Security | sealed 64-file diff scan, complete coverage, 0 findings; mobile explicitly excluded |
| Mobile | `FROZEN_EXTERNAL`; no code, build, device, signing or store claim in this checkpoint |

Fresh LCOV SHA-256:

- backend: `c10e817ea0cdd8203e6d050f42baae2f7b9c597bda51ba648d8462aa9e5ce420`
- frontend: `f9c74fc12f3563910c0bf883dd0acc4c11523efefdd5a346a86e24b79fccc585`

Warnings and hard boundaries:

- Frontend global coverage is below the long-term 80% target. The enforced
  ratchet and patch policies pass, so this is controlled debt, not a hidden
  release claim.
- The 126 backend pending tests are environment-guarded/opt-in. The changed
  scanner/compliance PostgreSQL slice was run separately against a disposable
  exact-digest database and passed 7/7.
- Deterministic staging execution is locally implemented and tested. Real
  staging credentials, host trust, provider identities and signed cleanup-zero
  receipt are absent, so `releaseAllowed` remains false.
- No production, provider, DNS, external-staging or real-user mutation occurred.
