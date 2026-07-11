#!/usr/bin/env bash
# Neryth — PreToolUse hook
# Blocks Edit/Write attempts on PROTECTED files (infrastructure, tenant isolation core, god-dashboard).
# Reads tool input from stdin as JSON; emits JSON decision to stdout/stderr.
#
# Output contract (Codex hook bridge):
#   exit 0 → allow
#   exit 2 + JSON {"decision":"block","reason":"..."} on stderr → block with reason

set -uo pipefail

INPUT=$(cat || true)

# Extract file_path from the tool input (works for both Edit and Write)
FILE=$(echo "$INPUT" | jq -r '.tool_input.file_path // .tool_input.path // empty' 2>/dev/null || true)

if [ -z "$FILE" ]; then
  exit 0  # No file path — nothing to guard
fi

# Convert to relative path against repo root
REPO_ROOT="${CODEX_PROJECT_DIR:-${CLAUDE_PROJECT_DIR:-/Users/kaantufan/Desktop/neryth}}"
REL="${FILE#"$REPO_ROOT"/}"

# PROTECTED list — see CLAUDE.md "Things to NOT Touch"
PROTECTED=(
  "docker-compose.yml"
  "docker-compose.prod.yml"
  "Dockerfile.backend"
  "Dockerfile.frontend"
  "Caddyfile"
  "Caddyfile.dev"
  "backend/src/middleware/tenantResolver.ts"
  "backend/vitest.config.ts"
  "frontend/vitest.config.ts"
  "frontend/src/test/setup.ts"
  "backend/prisma/migrations/20260710120000_v76_baseline"
  "backend/prisma/migration_lock.toml"
)

for p in "${PROTECTED[@]}"; do
  if [ "$REL" = "$p" ] || [[ "$REL" == "$p"/* ]] || [ "$FILE" = "$REPO_ROOT/$p" ]; then
    cat >&2 <<JSON
{"decision":"block","reason":"PROTECTED FILE: ${REL}. See CLAUDE.md > 'Things to NOT Touch'. If you really need to change this, escalate to PM (neryth-pm) for explicit approval."}
JSON
    exit 2
  fi
done

# god-dashboard is fully isolated — only its own owner touches it
if [[ "$REL" == god-dashboard/* ]] || [[ "$FILE" == */god-dashboard/* ]]; then
  cat >&2 <<JSON
{"decision":"block","reason":"god-dashboard is ISOLATED. Layer 0-2 subagents (pm/analyst/fixer/cybersec/ux/ai) must NOT modify this tree. See god-dashboard/CLAUDE.md for its own ownership rules."}
JSON
  exit 2
fi

exit 0
