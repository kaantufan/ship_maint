# Faz I — Repository kalite, security ve release evidence checkpoint

- Candidate source SHA: `6c423db7af124986560ed8f62983bde99fb4b2f6`
- Terminal boundary: `READY_FOR_APPROVAL_NOT_DEPLOYED`
- Status: `PARTIAL_WITH_EXTERNAL_BLOCKERS`

## Exact checks

| Gate | Result |
|---|---|
| Backend full Vitest | 225 files, 4,361 passed, 78 opt-in skipped |
| Frontend full Vitest | 134 files, 2,593 passed |
| Backend `tsc --noEmit` / lint | passed |
| Frontend `tsc --noEmit` / build / lint | passed; Vite/PWA build completed |
| Raw SQL scope | passed: 448 files, 68 callsites, all scoped |
| Upsert scope | passed: 448 files, 7 callsites, all scoped |
| i18n strict/leak | passed: 11 locales, 2,849 keys, no leak |
| Neryth scope guard | passed against immutable `a6e9ad24cc10c7eddc79c5607b00a7fc3ddd5054` |
| Root production audit | 0 vulnerabilities |
| Backend audit | blocked: 1 high + 1 moderate dependency advisory |
| Frontend audit | 2 moderate React Router advisories (high threshold command exited 0) |
| Mobile/Zapier audit | blocked: no lockfile in product checkout |
| Prisma validate | blocked: required `DIRECT_URL` absent |

## Ops gate boundary

`npm run check:ops-security` passed shell syntax and several read-only contract
tests, but the combined suite was interrupted after child tests hung in the
host environment. The command is therefore not a green release gate; no deploy
or provider action was attempted.

## Open release blockers

- Disposable PostgreSQL hostile tenant/facility/RBAC readback was not available.
- Live provider, browser acceptance, native device/emulator, signed build/store,
  staging image/rollback and load-soak evidence remain external.
- Dependency advisories require owner-approved remediation/risk decision before
  production approval.
