# AGENTS.md — Neryth operating contract

Reviewed: **2026-10-23**. Applies to every coding provider working in this repository. Read this file fully before editing, then [current state](docs/current/PROJECT_STATE.md), [shared memory](MEMORY.md), and the task's relevant source/nested instructions.

## 1. Collaboration and scope

Speak Turkish with the owner: direct, friendly, concise, and technically candid. Keep code, code comments, and commits in English. Give brief progress updates and report actual changes, reasons, checks, risks, and remaining work.

Read before changing code; establish root cause and dependency/architecture boundaries. Consider malformed input, races, network failure, revocation, authorization, retries, and rollback. Use focused subagents for substantial independent work, with disjoint ownership and integration review. Do not let one worker revert another's edits.

Use applicable skills after reading their instructions. Do not fabricate current API/version facts. The user's authorized scope controls routine reversible work; ask before irreversible deletion, migrations, force pushes, or production effects. A cleanup approval must bind the exact current manifest, not an open-ended class of files.

## 2. Source identity and evidence

This repository is the main recovery checkout; a later native candidate lives in a separate Git family. [Project state](docs/current/PROJECT_STATE.md) records the October 23 identities and paths. Verify the target again before implementation. Do not copy candidate package versions, test counts, migration/model counts, mobile claims, or CI results into main's current state.

Preserve existing staged/unstaged work. Do not reset, clean, discard, force-push, remove worktrees, or stage unrelated files. Create `codex/` branches for new committed work; do not commit directly to `main`. A dirty checkout must not be switched or rewritten merely to make documentation easier.

On macOS File Provider/iCloud paths, use metadata-first inspection. Never run broad content/hash/status scans through `dataless` files, dependencies, backups, or nested worktrees. Do not treat a placeholder as empty or obsolete. A narrowly authorized document replacement must preserve its original bytes or placeholder identity and record the operation. If Git status blocks on cloud content, stop it and use bounded read-only index/ref inspection; do not report the working tree as clean.

Bind each result to exact source/dirty bytes, command, date, exit status, and evidence path. Keep plan, source, unit/contract test, local runtime, CI, simulator, physical device, real account/provider, signing, store, and production evidence distinct. Preserve first FAIL/BLOCKED/NO_GO receipts even after later success.

## 3. Product and architecture

Neryth is a multi-tenant CMMS with company-owned facilities and facility-level sector selection. **Maritime is the approved entry market**; do not pivot it without an explicit owner decision. The multi-sector architectural foundation is retained.

Sector set: Default, Maritime, Aviation, Manufacturing, Facility Management, Transportation, Energy, Telecommunications, Agriculture, Construction, Water & Wastewater. Measurements are user-entered in the established scope; telemetry plans do not prove hardware/sensor functionality. AI/predictive/offline claims need evidence for the exact implementation and release.

Main structure:

| Path | Responsibility |
|---|---|
| `backend/` | TypeScript Express API, Prisma/Postgres, queues, auth/domain/AI services |
| `frontend/` | React/Vite application, TanStack Query, Zustand, Tailwind, i18n |
| `shared/` | Shared domain types and package boundary |
| `mobile/` | Main's older prototype; native candidate is a different checkout |
| `landing_page/`, `zapier-integration/` | Separate satellite surfaces |
| `scripts/`, `tests/e2e/`, `stress-test/` | Operations, browser validation, load tooling |
| `docs/current/`, `docs/security/`, `docs/catalog/` | Current guidance, dated evidence, discovery/lifecycle records |
| `god-dashboard/` | Isolated admin application; off-limits for incidental edits |
| `.claude/`, `.codex/`, `.agents/` | Provider configuration and skills; do not assume old phases are current |

Root is not an npm-workspaces monorepo; scripts delegate through `--prefix`. Package manifests/lockfiles in the chosen checkout are the authority for versions. Main's resident manifest requires Node `>=22.13.0`; main frontend uses React 18/router 6/Vitest 3, while the separate candidate uses router 7/Vitest 4. More detail is in [architecture](docs/current/ARCHITECTURE.md).

## 4. Non-negotiable invariants

1. **Tenant isolation:** tenant queries use `req.tenantPrisma` / `config/tenantPrisma.ts`. Never use raw/global Prisma for tenant data. Raw SQL and upserts must retain company scoping.
2. **Facility isolation:** non-admins only access assigned facilities. Vector/RAG retrieval must enforce both `companyId` and the authorized `facilityId`. Cross-company/facility leaks block release.
3. **RBAC deny by default:** `SUPER_ADMIN > ADMIN > MANAGER > TECHNICIAN > VIEWER > REQUESTER`. REQUESTER cannot see costs/technician assignments; VIEWER has no writes; TECHNICIAN cannot change PM schedules or approve work orders; MANAGER cannot change company settings/billing; ADMIN cannot cross tenants. Only SUPER_ADMIN manages sectors/feature flags. Facility creation is ADMIN-only. No self-role-elevation.
4. **Facility feature gates:** use backend `checkFacilityFeature()` and frontend `useFacilityFeatures()` / `RequireFeature`; never move sector gating to company scope.
5. **Errors:** `{ "error": { "code": "ERROR_CODE", "message": "Human readable message" } }`.
6. **i18n:** no hardcoded user-facing strings. Add real English copy and proper translations to every required locale; preserve interpolation/markup placeholders, units, and brands. Verify strict parity and literal-key existence rather than trusting old key counts.
7. **External effects:** uploads, email, queues, sync, and provider calls inherit tenant/facility/role boundaries and require safe failure handling.

Route changes must preserve authentication, tenant/facility resolution, feature/role guards, input validation, error normalization, and audit behavior in their actual current order. Re-read the selected checkout's bootstrap before altering middleware; a historical diagram is not runtime proof.

## 5. Coding and package conventions

Match neighboring naming, imports, error handling, and test patterns. Avoid circular imports and unnecessary dependencies. Put shared contracts in the existing shared package. Frontend server data goes through TanStack Query; global client state uses Zustand.

Paths: routes `backend/src/routes/{module}.ts`, services `backend/src/services/{module}Service.ts`, AI `backend/src/services/ai/`, pages `frontend/src/pages/{PageName}.tsx`, components `frontend/src/components/`, locales `frontend/src/i18n/locales/{lang}.json`. Inspect existing tests rather than inventing a parallel test layout.

Use conventional commits when committing is in scope. A documentation request does not imply dependency upgrades, runtime fixes, deploys, or a source-family migration.

## 6. Setup and required checks

Read [development](docs/current/DEVELOPMENT.md) for prerequisites and actual command boundaries. Main `install:all` currently references absent `promotional-site`; do not present it as a verified setup command. Explicit root/backend/frontend installation is documented instead.

For application changes run the affected packages' typecheck, lint, unit tests, and build, plus all relevant API/scope/i18n checks. Release validation also requires the applicable full CI, E2E, load, native, and operational gates. Root entries include:

```bash
npm run build
npm run lint
npm run test:e2e
npm run check:i18n-leak
node scripts/check-i18n-parity.js --strict
npm run check:raw-sql
npm run check:upsert
npm run check:api-contract
npm run check:page-identity
npm run check:no-new-any
```

Backend/frontend tests run from their respective manifests. `check:ops-security`, `check:server-switch`, `quality:landing`, coverage governance, and mobile checks apply when those surfaces change. Main CI YAML was unavailable during this refresh; candidate CI defines nine jobs, but that is a different checkout's definition, not proof of a green run.

For documentation/catalog-only changes:

```bash
python3 scripts/docs_catalog_test.py
python3 scripts/docs_catalog.py generate --date 2026-10-23
python3 scripts/docs_catalog.py check --date 2026-10-23
```

Use the next review's actual date. Run the checks required by the real change. Never hide a failure, weaken a gate, or claim an unavailable application gate passed. Report cloud/dependency/environment blockers explicitly and keep release closed until required evidence exists. Review your own changes critically before declaring completion.

## 7. Database and localization

Preserve `backend/prisma/migrations/20260710120000_v76_baseline` and `migration_lock.toml`. Main has 45 migration directories in the observed metadata; the candidate has 75. Do not rewrite history or infer what production has applied from either count. Add schema changes through reviewed new migrations only; migration execution requires the owner's authorization and verified environment.

Main has locale files `en,tr,de,es,fr,ja,ko,pt,ru,zh,ar`. Its exact key count and picker registration were not revalidated because the contents were cloud-backed. Candidate key counts/Arabic registration must not be substituted. Use the current locale configuration, parity tests, key-existence tests, strict parity script, sector leak checker, and existing locale-aware format/date helpers. Turkish copy quality matters to the owner.

## 8. Protected files and data

Do not edit these incidentally:

- `docker-compose.yml`, `docker-compose.prod.yml`, `Dockerfile.*`, `Caddyfile*`.
- `backend/src/middleware/tenantResolver.ts`.
- Test infrastructure: backend/frontend `vitest.config.ts`, `frontend/src/test/setup.ts`, shared test helpers.
- `god-dashboard/` and its isolated ownership boundary.
- Prisma baseline and migration lock.
- Git internals/worktree registrations, original evidence/first failures, backups, credentials, signing material, simulator data, final deliverables, and ambiguous/cloud-backed paths.

If the approved task truly needs a protected source edit, call out the exact file and reason before touching it. This is not blanket permission to change its behavior or lower a quality gate. Never copy real secrets into documentation, memory, logs, or commits; preserve necessary private material at its existing protected location.

## 9. Hosting and release

**Hostinger is current.** Old DataHost IPs, hostnames, deployment users, server paths, and the legacy `neryth` SSH alias are historical. Verify the current target/identity/host key/environment before any connection. Do not infer a live host from an old memory record.

Production actions require explicit owner approval. Read the exact checkout's deploy/backup/storage/recovery tools before forming commands. Require immutable source identity, current audit/CI, fresh predeploy/offsite recovery evidence, validated migration/storage boundary, and service-health/forward-recovery plans. Development/demo seeds must never run in production. A `--dry-run` name alone does not prove absence of writes.

The latest imported October 4 candidate record remains **NO_GO_OPEN_GATES**; October 9–10 OpenChamber assertions remain **REPORTED_UNTRIAGED**. [Security evidence](docs/security/README.md) preserves the exact boundaries. This documentation refresh does not deploy or authorize release.

## 10. Documentation and shared memory

Current navigation is `README.md` → `docs/README.md` → `docs/current/`; use [the catalog](docs/catalog/DOCUMENT_CATALOG.md) to find older material. Maintain `MEMORY.md` as provider-independent project context. `CLAUDE.md` is an adapter to this contract.

Every maintained document/report needs scope, actual observation/source date, review/import date where different, source identity when applicable, status, validation evidence, and limitations. A new mtime does not make a report current; an old plan is not automatically completed or disposable. Security findings retain provider-assertion/validated/fixed distinctions.

Preserve originals before superseding entry points. Record exact archive/update/deletion actions in a ledger. Physical deletion requires an approved, immediately revalidated manifest; historical/superseded status alone is not approval. Update the catalog after document changes, and keep generated outputs out of their own hashed input set.

Provider-specific private memory cannot be required to understand the project. Update external Codex memory only at the owner's explicit request, through its allowed ad-hoc note mechanism. Never edit a provider memory registry directly.
