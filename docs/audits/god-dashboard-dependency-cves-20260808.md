# God Dashboard dependency CVEs — 2026-08-08

## Status

`DECISION_PENDING` / `P1`. No file under `god-dashboard/` was modified.

## Evidence

- Root Trivy filesystem scan reports 11 HIGH findings in
  `god-dashboard/package-lock.json` (Axios 1.14.0 and form-data 4.0.5).
- `cd god-dashboard && npm audit --audit-level=high --omit=dev` reports two
  HIGH vulnerable packages and four additional MODERATE dependency findings.
- Root, backend, and tenant frontend npm audits report zero vulnerabilities.
- `docker-compose.prod.yml` does not build or start `god-dashboard`; the
  Hostinger server-switch runtime is backend, worker, tenant frontend/Caddy,
  PostgreSQL, and Redis.

The isolated module contract in `god-dashboard/CLAUDE.md` permits only Kaan or
a future dedicated `god-admin-fixer` to edit this tree. Standard Neryth agents
must report and escalate instead of patching it.

## Security impact

The current server-switch production image set does not contain this package,
so these findings are not reachable through the target Compose runtime. They
still fail the repository-wide Trivy release gate and are especially sensitive
because the isolated dashboard is intended to operate above tenant boundaries.

## Required decision

1. **Recommended — owner remediation now.** Kaan (or a newly authorized
   dedicated god-admin owner) updates the isolated dependencies and lockfile,
   then runs its lint, typecheck, tests, build, npm audit, Trivy, and
   PLATFORM_ADMIN route-boundary tests.
2. **Quarantine, not waiver.** Keep the god-dashboard undeployed and split the
   release scanner into a production-runtime gate plus a separately failing
   isolated-dashboard quarantine gate. Do not suppress the CVEs.

## Deadline and release boundary

Resolve before merging a release that claims the repository-wide Trivy gate is
green, and always before deploying `god-dashboard`. Until then the Hostinger
candidate can be validated only as a scoped production-runtime candidate, not
as a fully green repository release.
