# Neryth

Maritime-first maintenance management with company and facility isolation. The codebase retains a multi-sector CMMS foundation; maritime is the approved entry market. Product claims require evidence for the exact checkout and release.

Documentation reviewed: **2026-10-23**. This refresh updates documentation and its discovery tools. It does not constitute a new application build, security audit, or production release.

## Start here

1. [Agent operating contract](AGENTS.md) — rules for every coding provider.
2. [Current project state](docs/current/PROJECT_STATE.md) — source identities, known blockers, and evidence limits.
3. [Architecture](docs/current/ARCHITECTURE.md) and [development](docs/current/DEVELOPMENT.md) — boundaries and commands.
4. [Security evidence](docs/security/README.md) — October OpenChamber report and release blockers.
5. [Document catalog](docs/catalog/DOCUMENT_CATALOG.md) — all indexed records, dates, availability, and applicability.
6. [Provider handoff](docs/current/HANDOFF.md) and [repository memory](MEMORY.md) — continuation without access to a previous provider's conversations.

## Which source is this?

| Checkout | Observed source | Scope |
|---|---|---|
| This repository | `codex/wip-workspace-recovery-20260823` / `a6e9ad24cc10c7eddc79c5607b00a7fc3ddd5054` | Main recovery checkout, with pre-existing staged work and many iCloud placeholders |
| Separate native candidate | `codex/native-signature-remediation-20261003` / `2018e58c93a7919e5147c40bc1abaa1bc5643ca4` | Separate Git family; later mobile and release work |

These are the locally observed identities on October 23, not promises about future branch heads. The [source map](docs/current/PROJECT_STATE.md) records exact locations. Never copy a passing result from one checkout to the other.

## Repository map

| Directory | Responsibility |
|---|---|
| `backend/` | Express API, tenant-scoped Prisma access, authentication, domain services, queues, AI/RAG |
| `frontend/` | React application, TanStack Query, Zustand, facility feature gates, i18n |
| `mobile/` | This checkout's older mobile prototype; the later native candidate is separate |
| `shared/` | Shared types and package boundary |
| `landing_page/`, `zapier-integration/` | Separate satellite surfaces |
| `scripts/`, `tests/`, `stress-test/` | Operations, quality checks, browser tests, load tooling |
| `docs/current/` | Maintained project, architecture, development, and handoff guidance |
| `docs/security/` | Imported security reports, provenance, and dated release evidence |
| `docs/catalog/` | Machine-readable document index and cleanup/change records |
| `docs/archive/` | Historical documents and preserved superseded entry points |
| `workspace/`, `backups/`, `output/` | Protected worktrees, backups, and generated artifacts; not disposal candidates |
| `god-dashboard/` | Isolated admin application with its own rules; do not edit incidentally |

See [layout and lifecycle rules](docs/current/REPOSITORY_LAYOUT.md). Existing plans and reports remain at their established paths for compatibility.

## Local development

The root package delegates to separate packages through `--prefix`; it is not an npm-workspaces monorepo. The manifest requires Node `>=22.13.0`.

After obtaining resident source files and checking the relevant manifests, install the main web/API dependencies explicitly:

```bash
npm install
npm install --prefix backend
npm install --prefix frontend
npm run dev
```

The current root `install:all` script also references a missing `promotional-site` directory. That existing defect is documented in the [development guide](docs/current/DEVELOPMENT.md); this documentation task does not change package manifests.

`npm run build`, `npm run lint`, and `npm run test:e2e` are root entry points. Full checks and service requirements are listed in the development guide. These commands were not reported as passing for the cloud-backed main checkout during this refresh.

## Safety and release state

- Every tenant-data operation must preserve company and assigned-facility boundaries and deny-by-default RBAC.
- Hosting is **Hostinger**. Older DataHost IPs, aliases, and server instructions are obsolete; verify the current Hostinger target before any remote operation.
- The last imported October 4 release snapshot is **NO_GO_OPEN_GATES**: mobile audit failed, and CI Build/Docker jobs were skipped. This is historical evidence, not a live October 23 production check.
- The October 9–10 OpenChamber report contains **19 reported, untriaged assertions**. Its authenticated authorization checks remain planned. See the [security index](docs/security/README.md).
- Native device, real provider/account, signing, store, backup/recovery, migration, and production proof remain separate gates.

## Maintain the documentation

```bash
python3 scripts/docs_catalog_test.py
python3 scripts/docs_catalog.py generate --date 2026-10-23
python3 scripts/docs_catalog.py check --date 2026-10-23
```

Use the review date appropriate to the next update. [Catalog policy](docs/catalog/README.md) explains why a recent modification time does not make a document current. [The refresh report](docs/reports/2026-10-23-repository-refresh.md) records changes, preserved originals, validation, and the completed approved cleanup. The [execution receipt](docs/catalog/cleanup-execution.json) records seven deleted objects and forbids replay of the manifest.
