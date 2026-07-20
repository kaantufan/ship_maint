#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
EXPECTED_SHA=""
SUITE=""
LOAD_PROFILE="none"

usage() {
  echo "Usage: $0 --expected-sha <40-hex-sha> --suite <focused|full|isolation|ai-rag|all> [--load-profile <none|release-100vu>]" >&2
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --expected-sha)
      [[ $# -ge 2 ]] || { usage; exit 2; }
      EXPECTED_SHA="$2"
      shift 2
      ;;
    --suite)
      [[ $# -ge 2 ]] || { usage; exit 2; }
      SUITE="$2"
      shift 2
      ;;
    --load-profile)
      [[ $# -ge 2 ]] || { usage; exit 2; }
      LOAD_PROFILE="$2"
      shift 2
      ;;
    *)
      echo "Unsupported release-rehearsal argument: $1" >&2
      usage
      exit 2
      ;;
  esac
done

[[ "$EXPECTED_SHA" =~ ^[0-9a-f]{40}$ ]] || { echo "--expected-sha must be a lowercase full 40-hex commit SHA." >&2; exit 2; }
case "$SUITE" in
  focused|full|isolation|ai-rag|all) ;;
  *) echo "--suite must be focused, full, isolation, ai-rag, or all." >&2; exit 2 ;;
esac
case "$LOAD_PROFILE" in
  none) ;;
  release-100vu)
    echo "The release-100vu load profile is reserved for Task 2C and is not implemented yet." >&2
    exit 2
    ;;
  *) echo "--load-profile must be none or release-100vu." >&2; exit 2 ;;
esac

# The launcher generates every target, credential, identity and skip policy.
# Rejecting these names here ensures failure occurs before a build or runtime.
while IFS='=' read -r name _; do
  case "$name" in
    DATABASE_URL|DIRECT_URL|REDIS_URL|DOCKER_HOST|DOCKER_CONTEXT|JWT_SECRET|ADMIN_JWT_SECRET|ADMIN_SESSION_HMAC_SECRET|AI_PROVIDER|\
    AUDIT_*|E2E_*|GUARDED_*|TURNSTILE_*|SMTP_*|SENDGRID_*|EMAIL_DELIVERY_*|OPENAI_*|ANTHROPIC_*|OLLAMA_*|AWS_*|S3_*|\
    PLAYWRIGHT_*|PW_TEST_*|VITEST_*|TEST_FILTER|GREP|NERYTH_RELEASE_*|NERYTH_*DATABASE_URL)
      echo "Caller-supplied release runtime/test configuration is forbidden: $name" >&2
      exit 2
      ;;
  esac
done < <(env)

cd "$ROOT_DIR"
HEAD_SHA="$(git rev-parse HEAD)"
[[ "$HEAD_SHA" == "$EXPECTED_SHA" ]] || { echo "Expected SHA does not equal current HEAD." >&2; exit 2; }

MERGE_HEAD_PATH="$(git rev-parse --git-path MERGE_HEAD)"
[[ ! -e "$MERGE_HEAD_PATH" ]] || { echo "Release rehearsal refuses an in-progress merge." >&2; exit 2; }

WORKTREE_STATUS="$(git status --porcelain --untracked-files=all)"
[[ -z "$WORKTREE_STATUS" ]] || { echo "Release rehearsal requires a clean tracked and untracked worktree." >&2; exit 2; }

exec env -i \
  PATH="$PATH" \
  HOME="${HOME:-}" \
  TMPDIR="${TMPDIR:-/tmp}" \
  NERYTH_RELEASE_EXPECTED_SHA="$EXPECTED_SHA" \
  NERYTH_RELEASE_SUITE="$SUITE" \
  NERYTH_RELEASE_LOAD_PROFILE="$LOAD_PROFILE" \
  bash "$ROOT_DIR/scripts/run-guarded-predeploy-acceptance.sh"
