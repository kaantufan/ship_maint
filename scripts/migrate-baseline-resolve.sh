#!/usr/bin/env bash
# migrate-baseline-resolve.sh — one-time baseline marker for db-push-only environments.
#
# Context (V7.6): the migration history was squashed into a single idempotent
# baseline (20260710120000_v76_baseline). Environments fall into 3 cases:
#   1. EMPTY database                → plain `prisma migrate deploy` builds the
#                                      full 60-table schema. Nothing to do here.
#   2. Existing DB WITH a            → `migrate deploy` applies the baseline as
#      _prisma_migrations table        a safe no-op and records it. Nothing to
#      (normal deployed envs)          do here either.
#   3. Existing DB WITHOUT           → Prisma refuses with P3005 ("schema is
#      _prisma_migrations              not empty"). THIS script fixes that by
#      (pure `db push` envs)           marking the baseline as applied, then
#                                      deploy works forever after.
#
# Usage: run from backend/ (or repo root) with DATABASE_URL set/in .env:
#   bash scripts/migrate-baseline-resolve.sh
set -euo pipefail

BASELINE="20260710120000_v76_baseline"
cd "$(dirname "$0")/../backend"

echo "→ prisma migrate resolve --applied ${BASELINE}"
npx prisma migrate resolve --applied "${BASELINE}"
echo "→ verify:"
npx prisma migrate status
echo "✅ Baseline marked as applied. 'prisma migrate deploy' is now safe on this environment."
