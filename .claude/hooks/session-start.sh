#!/usr/bin/env bash
# Neryth — SessionStart hook
# Prints a one-screen orientation so Claude (and you) start with a shared view.

set -uo pipefail
REPO_ROOT="${CLAUDE_PROJECT_DIR:-/Users/kaantufan/Desktop/neryth}"
cd "$REPO_ROOT" || exit 0

echo "──────────────────────────────────────────────────────────"
echo "Neryth V7.1 — Claude Code Session"
echo "──────────────────────────────────────────────────────────"

# Git context
echo "📍 Branch : $(git branch --show-current 2>/dev/null || echo '?')"
echo "📍 HEAD   : $(git log -1 --format='%h %s' 2>/dev/null || echo '?')"

# Uncommitted changes
DIRTY=$(git status --short 2>/dev/null | wc -l | tr -d ' ')
if [ "${DIRTY:-0}" -gt 0 ]; then
  echo "⚠️  ${DIRTY} uncommitted changes — see 'git status'"
fi

# Conductor state
if [ -f ".conductor/state.json" ]; then
  LAST_RUN=$(jq -r '.schedule.last_run_at // "never"' .conductor/state.json 2>/dev/null)
  NEXT_RUN=$(jq -r '.schedule.next_run_at // "?"' .conductor/state.json 2>/dev/null)
  PAUSED=$(jq -r '.schedule.paused // false' .conductor/state.json 2>/dev/null)
  PENDING=$(jq -r '.decisions_pending | length' .conductor/state.json 2>/dev/null)
  echo "🎼 Conductor: last=${LAST_RUN}, next=${NEXT_RUN}, paused=${PAUSED}, pending=${PENDING}"
fi

# SSH tunnel status (if applicable)
if lsof -iTCP:5433 -sTCP:LISTEN >/dev/null 2>&1; then
  echo "🔌 DB tunnel: OPEN on localhost:5433"
else
  echo "🔌 DB tunnel: CLOSED — open with: ./scripts/db-tunnel.sh"
fi

echo "──────────────────────────────────────────────────────────"
exit 0
