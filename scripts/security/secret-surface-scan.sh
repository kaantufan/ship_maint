#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR=$(cd "$(dirname "$0")/../.." && pwd)
cd "$ROOT_DIR"

MODE=${1:-working-tree}

if ! command -v gitleaks >/dev/null 2>&1; then
  echo "ERROR: gitleaks is required; no secret gate was executed." >&2
  exit 127
fi

COMMON=(--config .gitleaks.toml --redact --no-banner --no-color)

scan_working_tree() {
  gitleaks git "${COMMON[@]}" --pre-commit .

  while IFS= read -r -d '' file; do
    gitleaks dir "${COMMON[@]}" "$file"
  done < <(git ls-files --others --exclude-standard -z)
}

case "$MODE" in
  working-tree)
    scan_working_tree
    ;;
  history)
    exec gitleaks git "${COMMON[@]}" --log-opts=--all .
    ;;
  all)
    scan_working_tree
    exec gitleaks git "${COMMON[@]}" --log-opts=--all .
    ;;
  *)
    echo "ERROR: mode must be working-tree, history, or all." >&2
    exit 2
    ;;
esac
