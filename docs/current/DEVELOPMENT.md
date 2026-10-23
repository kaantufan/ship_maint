# Development and verification

Reviewed: 2026-10-23. Commands below are entry points and requirements, not results from this documentation refresh.

## Prepare the exact checkout

1. Read [project state](PROJECT_STATE.md), resolve its Git identity, and preserve existing staged/unstaged work.
2. On iCloud-backed source, inspect availability first. Do not run a broad content scan or status check through placeholders. Materialize only the explicitly needed files through the owner's normal File Provider workflow.
3. Check the relevant root/subpackage manifests. Root is not an npm-workspaces monorepo.
4. Use Node compatible with the root `>=22.13.0` requirement. The inspected native candidate pins CI Node 22.13.0; that does not establish main's unavailable CI definition.
5. Configure local database, Redis, and safe environment files. Read example files; never paste real secrets into reports, memory, or tracked documentation.

## Install and run main web/API

After source preparation:

```bash
npm install
npm install --prefix backend
npm install --prefix frontend
npm run dev
```

Do not use main's `install:all` as a verified setup path: its current definition includes missing `promotional-site`. The later candidate defines a different multi-package install. This existing source issue is recorded, not fixed, by this documentation task.

Available root development scripts are `dev`, `dev:backend`, `dev:frontend`, `build`, `build:backend`, and `build:frontend`. Backend/mobile manifest details must be rechecked when their files are resident.

Local Postgres and Redis must be reachable using the selected development configuration. Hosting is Hostinger; the legacy DataHost alias is unsafe as a default. Obtain/verify the current Hostinger target, identity, host key, and environment before establishing any tunnel. Do not use a destructive process-wide tunnel shutdown command.

## Check main application changes

Run the affected package's lint/typecheck/tests/build, then all required release checks when preparing a release. Root command definitions currently include:

| Purpose | Entry point |
|---|---|
| API + web build | `npm run build` |
| API + web + root lint | `npm run lint` |
| Browser E2E | `npm run test:e2e` |
| Sector string leaks | `npm run check:i18n-leak` |
| Locale strict parity | `node scripts/check-i18n-parity.js --strict` |
| Raw SQL scope | `npm run check:raw-sql` |
| Upsert scope | `npm run check:upsert` |
| API errors/contracts | `npm run check:api-contract` |
| Authenticated page identity | `npm run check:page-identity` |
| New explicit any | `npm run check:no-new-any` |
| Operations security | `npm run check:ops-security` |
| Server switch/recovery contracts | `npm run check:server-switch` |
| Landing checks | `npm run quality:landing` |

Backend and frontend use their own package scripts. The preserved operating contract expects package typechecks, lint, unit tests, builds, relevant scope checks, and i18n gates. E2E is scoped through the root configuration to `tests/e2e/`; landing has a separate browser config. Do not infer a successful run from a command definition.

Do not run development/demo seeds, migrations, deploy, cutover, recovery scripts, or real provider mutations against production as part of routine verification. A script's `--dry-run` flag is not proof of read-only behavior; the later cutover tool creates an approval token in its dry run.

## Documentation-only verification

```bash
python3 scripts/docs_catalog_test.py
python3 scripts/docs_catalog.py generate --date 2026-10-23
python3 scripts/docs_catalog.py check --date 2026-10-23
```

The catalog checker validates current-document links and indexed file metadata/hashes without reading placeholders. Source gates unavailable because of cloud files/dependencies must be recorded as BLOCKED or NOT_RUN with their actual scope. Passing documentation checks does not turn those into application PASS results.

## Release evidence

For each run record the command, date, exact source/dirty-byte identity, exit code, prerequisites, and evidence path. Preserve first failures. CI job definitions, completed CI results, local rehearsal, native binary, simulator, physical device, real account/provider, signing/store, backup/recovery, and production are separate gates.

The imported candidate CI includes nine job definitions, but the October 4 execution failed its mobile audit and skipped Build/Docker. See [the security index](../security/README.md). No production-readiness claim follows from this guide.
