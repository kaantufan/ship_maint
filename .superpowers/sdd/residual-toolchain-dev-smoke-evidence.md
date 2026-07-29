# Residual Task E — disposable development-server smoke evidence

Date: 2026-07-30
Scope: local isolated worktree only

This is a sanitized transcript of the completed smoke run. Random resource
names, disposable credentials, allocated loopback ports, container IDs, and
timestamps are replaced with descriptive placeholders. No repository `.env`,
shared database, production service, or external endpoint was used.

## Command sequence

The run created one explicitly named pgvector container and volume. Docker
allocated the PostgreSQL host port on loopback; the API and deliberately closed
Redis ports were unused loopback ports selected before launch. The migration
and watcher commands below ran from `backend/`.

```sh
docker volume create "<smoke-name>-data"

docker run --detach \
  --name "<smoke-name>" \
  --publish "127.0.0.1::5432" \
  --env POSTGRES_DB=neryth_smoke \
  --env POSTGRES_USER=neryth_smoke \
  --env POSTGRES_PASSWORD="<disposable-password>" \
  --volume "<smoke-name>-data:/var/lib/postgresql/data" \
  pgvector/pgvector:pg16

docker exec "<smoke-name>" pg_isready \
  --username neryth_smoke \
  --dbname neryth_smoke

DATABASE_URL="postgresql://neryth_smoke:<disposable-password>@127.0.0.1:<db-port>/neryth_smoke" \
DIRECT_URL="postgresql://neryth_smoke:<disposable-password>@127.0.0.1:<db-port>/neryth_smoke" \
npm run db:migrate:deploy

perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV' -- \
  env \
  NODE_ENV=development \
  PORT="<api-port>" \
  DATABASE_URL="postgresql://neryth_smoke:<disposable-password>@127.0.0.1:<db-port>/neryth_smoke" \
  DIRECT_URL="postgresql://neryth_smoke:<disposable-password>@127.0.0.1:<db-port>/neryth_smoke" \
  REDIS_URL="redis://127.0.0.1:<closed-redis-port>" \
  npm run dev

curl --fail --silent "http://127.0.0.1:<api-port>/api/health/live"
curl --fail --silent "http://127.0.0.1:<api-port>/api/health"
```

The watcher ran in its own POSIX process group. Cleanup sent termination only
to that group and removed only the exact smoke container and volume:

```sh
kill -- "-<watcher-process-group>"
docker rm --force "<smoke-name>"
docker volume rm "<smoke-name>-data"
```

## Sanitized output

```text
PostgreSQL readiness: accepting connections
Prisma migration directories present: 43
Prisma migrate deploy: 43 migrations applied successfully
Backend watcher: tsx watch --clear-screen=false src/index.ts
Database connected
Server running on configured disposable API port
pg-boss started
Redis unavailable on deliberately closed port; fail-soft path retained

GET /api/health/live
{"status":"alive"}

GET /api/health
{"status":"ok"}

Cleanup assertions:
container_absent
volume_absent
api_port_closed
database_port_closed
watcher_absent
```

## Failure-path evidence

The first attempt omitted `DIRECT_URL`. Prisma rejected configuration with
`P1012`; the attempt never reached HTTP listen. Its exact disposable container
and volume were removed before the successful run. The corrected run supplied
both `DATABASE_URL` and `DIRECT_URL` to the same disposable pgvector database.

This evidence is documentation only, not a reusable operations script. It
deliberately contains no credential, production hostname, external write, or
broad Docker cleanup command.
