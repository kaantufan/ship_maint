# God Dashboard dependency CVEs — 2026-08-08

## Status

`RESOLVED` / `P1`. Kaan explicitly authorized the isolated dependency
remediation on 2026-08-08; no God Dashboard application or RBAC code changed.

## Evidence

- The vulnerable Axios 1.14.0, form-data 4.0.5, React Router 6, Vite 6,
  PostCSS, and nanoid lock graph was replaced with exact reviewed pins:
  Axios 1.19.0, React Router DOM 7.18.2, Vite 7.3.6,
  `@vitejs/plugin-react` 5.1.1, and PostCSS 8.5.26.
- `npm ci --ignore-scripts` reproduces the lockfile.
- `npm audit --audit-level=high` passes with no HIGH or CRITICAL findings.
- `npm audit --omit=dev --audit-level=high` reports zero vulnerabilities.
- The only full-graph residual is one LOW, build-time `@babel/core` advisory;
  it is not present in the production dependency audit and does not cross the
  repository's HIGH release threshold.
- `npm run build` passes with TypeScript and Vite 7.
- The mounted God Dashboard authorization and route behavior tests pass 31/31;
  non-`PLATFORM_ADMIN` principals remain denied.
- Root, backend, and tenant frontend npm audits report zero vulnerabilities.
- `docker-compose.prod.yml` does not build or start `god-dashboard`; the
  Hostinger server-switch runtime is backend, worker, tenant frontend/Caddy,
  PostgreSQL, and Redis.

The isolated module contract in `god-dashboard/CLAUDE.md` permits only Kaan or
a future dedicated `god-admin-fixer` to authorize this tree. The owner granted
that authorization explicitly before the dependency-only change.

## Security impact

The current server-switch production image set does not contain this package.
The former findings were therefore not reachable through the target Compose
runtime, but still blocked the repository-wide Trivy claim until remediated.
The isolated dashboard remains sensitive because it operates above tenant
boundaries; dependency updates did not alter that trust model.

## Resolution

The owner selected remediation rather than quarantine or waiver. Exact package
pins and the lockfile were updated; clean install, audit, build, and
PLATFORM_ADMIN boundary gates passed. Root Trivy remains a final release gate
on the committed exact SHA.

## Deadline and release boundary

The P1 dependency blocker is closed. God Dashboard is still absent from the
Hostinger Compose runtime and must not be deployed without its ordinary
isolated-owner release process. Any future repository-wide green claim remains
conditional on the committed exact-SHA Trivy and CI results.
