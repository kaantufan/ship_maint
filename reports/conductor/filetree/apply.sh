#!/usr/bin/env bash
# File Tree Reorganization Apply Script
# Generated: 2026-05-12 Conductor Bootstrap Run #1
# Track: T4 file_tree_curator
#
# USAGE:
#   bash reports/conductor/filetree/apply.sh --dry-run   # önce dry-run zorunlu
#   bash reports/conductor/filetree/apply.sh             # gerçek run
#
# Apply sonrası:
#   git add -A
#   git commit -m "chore: archive v71-v72 sprint docs to docs/"

set -euo pipefail

DRY_RUN="${1:-}"

run() {
  if [[ "$DRY_RUN" == "--dry-run" ]]; then
    echo "[DRY] $*"
  else
    echo "[RUN] $*"
    eval "$*"
  fi
}

# Klasörleri oluştur (idempotent)
run "mkdir -p docs/archive/v71"
run "mkdir -p docs/archive/v72"
run "mkdir -p docs/archive/prompts"

# V71 paketi (6 dosya)
run "git mv NERYTH_V71_AUDIT_REPORT.md docs/archive/v71/"
run "git mv NERYTH_V71_IMPLEMENTATION_PLAN.md docs/archive/v71/"
run "git mv NERYTH_V71_README.md docs/archive/v71/"
run "git mv NERYTH_V71_SECTOR_TERMINOLOGY_MATRIX.md docs/archive/v71/"
run "git mv NERYTH_V71_SMOKE_REPORT.md docs/archive/v71/"
run "git mv NERYTH_V71_TEST_PLAN.md docs/archive/v71/"

# V72 paketi (1 dosya, V72 sprint hâlâ aktif olabilir — yine de archive)
run "git mv NERYTH_V72_SPRINT_SUMMARY.md docs/archive/v72/"

# Audit raporları
run "git mv NERYTH_STRESS_TEST_PLAN.md docs/audits/"
run "git mv NERYTH_STRESS_TEST_RESULTS.md docs/audits/"
run "git mv NERYTH_HEALTH_CHECK_7MAY.md docs/audits/"

# Fix plan
run "git mv NERYTH_SENTRY_FIX_PLAN_7MAY.md docs/plans/"

# Kişisel prompt
run "git mv NERYTH_CONTINUE_PROMPT.md docs/archive/prompts/"

echo ""
echo "----------------------------------------"
echo "Apply tamamlandı."
echo "Sıradaki:"
echo "  git add -A"
echo "  git commit -m 'chore: archive v71-v72 sprint docs to docs/'"
echo "----------------------------------------"
