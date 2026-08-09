#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

echo "Auditing root dependency graph at high/critical threshold"
npm --prefix "$REPO_ROOT" audit --audit-level=high
echo "Auditing backend dependency graph at high/critical threshold"
npm --prefix "$REPO_ROOT/backend" audit --audit-level=high
echo "Auditing frontend dependency graph at high/critical threshold"
npm --prefix "$REPO_ROOT/frontend" audit --audit-level=high
echo "Auditing shared dependency graph at high/critical threshold"
npm --prefix "$REPO_ROOT/shared" audit --audit-level=high
echo "Auditing mobile dependency graph at high/critical threshold"
npm --prefix "$REPO_ROOT/mobile" audit --audit-level=high
