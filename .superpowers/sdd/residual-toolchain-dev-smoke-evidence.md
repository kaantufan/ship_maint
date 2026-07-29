# Residual Task E — reproducible development-server smoke evidence

Date: 2026-07-30
Scope: local isolated worktree only

The evidence is produced by the self-contained helper
`run-residual-toolchain-dev-smoke.sh` in this directory. The helper is evidence
tooling, not a production operations script.

Run it from any directory:

```sh
/absolute/path/to/.superpowers/sdd/run-residual-toolchain-dev-smoke.sh
```

The helper accepts no arguments and refuses to start if `backend/.env` exists.
Every migration and server process receives a clean `env -i` environment. It
never sources an environment file.

## Safety contract

- Installs `EXIT`, `INT`, `TERM`, and `ERR` handling before the first
  filesystem or Docker mutation.
- Generates unique, regex-guarded container, volume, PostgreSQL database, and
  user names under the `neryth-toolchain-smoke` namespace.
- Labels the container with its evidence purpose and unique instance name.
- Uses the production-representative `public` schema only inside that unique
  database and a newly created empty volume.
- Publishes PostgreSQL only through Docker's literal `127.0.0.1` binding.
- Validates the Prisma URL and both health targets as literal loopback before
  migrations or application startup.
- Uses one exact named container and volume. It contains no Docker prune,
  wildcard cleanup, shared compose command, or external endpoint.
- Runs `npm run dev` in a dedicated POSIX process group, terminates the whole
  group, and verifies that the group is absent.
- Waits with finite bounds for PostgreSQL and HTTP readiness.
- Verifies 43 successful `_prisma_migrations` rows in the disposable
  database's `public` schema.
- Verifies the container, volume, API port, database port, and watcher process
  group are absent before it can report PASS.

There is no migration bridge, `migrate resolve`, schema rewriting, or
production workaround. All 43 migrations follow the repository's natural
`prisma migrate deploy` path against a fresh database.

## Static verification

The helper's non-mutating `--self-test` mode runs `bash -n` and verifies trap
ordering, loopback-only bindings, clean environments, disposable identity
guards, exact process-group cleanup, migration-count attestation, and the
absence of broad Docker cleanup or migration resolution.

```sh
.superpowers/sdd/run-residual-toolchain-dev-smoke.sh --self-test
```

## Preserved sanitized result

The successful run writes only fixed, non-secret assertions to
`residual-toolchain-dev-smoke-output.txt`. Raw migration and backend logs live
in a uniquely named temporary directory and are deleted by the cleanup trap.
On failure, at most a redacted tail is emitted for diagnosis.

The final helper source was executed successfully twice in succession. Each
run started from a new empty volume and independently reached full cleanup.
The preserved transcript is the second run; the static self-test passes all
five checks.

The preserved PASS transcript confirms:

- unique loopback-only targets and refusal to load `.env`;
- a fresh volume and isolated standard `public` schema;
- 43 applied migrations;
- `/api/health/live` returned `{"status":"alive"}`;
- database-backed `/api/health` returned `{"status":"ok"}`;
- the real `npm run dev` watcher ran in its own process group;
- container, volume, ports, and process group were absent after cleanup.

No credential, allocated port, generated resource name, production hostname,
shared database identifier, external write, or reusable production mutation
command is present in the transcript.
