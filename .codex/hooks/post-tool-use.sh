#!/usr/bin/env bash
# Neryth — PostToolUse hook
# Runs after Edit/Write on TypeScript files:
#   - tsc --noEmit on the relevant package (backend/frontend)
#   - quick tenant-isolation grep
# Output is informational; failures don't block the tool call but warn loudly.

set -uo pipefail

INPUT=$(cat || true)
FILE=$(echo "$INPUT" | jq -r '.tool_input.file_path // .tool_input.path // empty' 2>/dev/null || true)
REPO_ROOT="${CLAUDE_PROJECT_DIR:-/Users/kaantufan/Desktop/neryth}"

if [ -z "$FILE" ]; then
  exit 0
fi

REL="${FILE#"$REPO_ROOT"/}"

# Only run for source files
case "$REL" in
  backend/src/*.ts|backend/src/**/*.ts)
    echo "🔎 Running backend tsc on edit of: $REL"
    (cd "$REPO_ROOT/backend" && npx tsc --noEmit 2>&1 | head -25) || \
      echo "⚠️  Backend tsc has errors — review above before continuing."
    ;;
  frontend/src/*.ts|frontend/src/*.tsx|frontend/src/**/*.ts|frontend/src/**/*.tsx)
    echo "🔎 Running frontend tsc on edit of: $REL"
    (cd "$REPO_ROOT/frontend" && npx tsc --noEmit 2>&1 | head -25) || \
      echo "⚠️  Frontend tsc has errors — review above before continuing."
    ;;
esac

# Quick tenant-isolation guard for backend edits
if [[ "$REL" == backend/src/* ]]; then
  VIOLATIONS=$(grep -n 'prisma\.\$queryRaw\|prisma\.\$executeRaw' "$FILE" 2>/dev/null | grep -v 'tenantPrisma' || true)
  if [ -n "$VIOLATIONS" ]; then
    echo "⚠️  TENANT ISOLATION WARNING — raw Prisma query without tenantPrisma in $REL:"
    echo "$VIOLATIONS"
    echo "    → Use req.tenantPrisma (see CLAUDE.md Architecture Rules)."
  fi
fi

exit 0
