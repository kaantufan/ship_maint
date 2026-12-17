#!/usr/bin/env bash
# Runs INSIDE the gates container started by linuxgates.sh (user node, no network). Never run it on a host.
set -u
[ -d /repo/.git ] && [ -d /app/backend/node_modules ] && [ -w /work ] || { echo "not inside the gates container"; exit 2; }
export CI=1
mkdir -p /work/out
git config --global --add safe.directory '*'
git clone -q --no-hardlinks /repo /work/repo && cd /work/repo && git -c advice.detachedHead=false checkout -q "$CANDIDATE_SHA" || { echo "clone/checkout failed"; exit 2; }
echo "tree: $(git rev-parse HEAD)  node $(node -v)  $(bash --version | head -n1 | cut -c1-40)  $(jq --version)"
# Dependencies and build output come from the image (built from the same candidate tree); nothing is installed here.
echo node_modules >>.git/info/exclude # the .gitignore pattern "node_modules/" does not match a symlink
ln -s /app/backend/node_modules backend/node_modules
ln -s /app/shared/node_modules shared/node_modules
cp -a /app/shared/dist shared/dist
cp -a /app/backend/dist backend/dist

FAILED=0
plain() { sed 's/\x1b\[[0-9;]*m//g' "/work/out/$1.log"; }
gate() { # name, timeout in seconds, command...
    local name="$1" limit="$2" t0=$SECONDS rc counts; shift 2
    [ -z "${ONLY:-}" ] || [ "$ONLY" = "$name" ] || return 0 # ONLY=<gate> reruns one gate
    timeout -k 15 "$limit" "$@" >"/work/out/${name}.log" 2>&1; rc=$?
    counts="$(plain "$name" | grep -E '^(#|ℹ) (tests|pass|fail|skipped) [0-9]|^ *(Test Files|Tests) ' | tr -s ' ' | tr '\n' ';' | cut -c1-400)"
    if [ "$rc" = 0 ]; then echo "PASS ${name} ($((SECONDS - t0)) s) ${counts}"; return 0; fi
    FAILED=$((FAILED + 1))
    echo "FAIL ${name} exit=${rc} ($((SECONDS - t0)) s) ${counts}"
    plain "$name" | grep -E '^ *(not ok|✖|×|FAIL) ' | sort -u | head -n 30 | cut -c1-200 | sed 's/^/    /'
    echo "    last lines:"; plain "$name" | grep -v '^ *$' | tail -n 6 | cut -c1-200 | sed 's/^/      /'
}

gate ops-security 2400 npm run -s check:ops-security
gate server-switch 2400 npm run -s check:server-switch
gate ci-supply-chain 600 npm run -s check:ci-supply-chain
gate i18n-leak 600 npm run -s check:i18n-leak
gate ops-script-tests 1200 node --test --test-concurrency=1 scripts/wal-archive.test.cjs scripts/monitor-extended.test.cjs \
    scripts/monitor-status.test.cjs scripts/monitor-report.test.cjs scripts/pitr-drill.test.cjs
cd backend || exit 2
gate build-boundary 600 node --test scripts/production-build-boundary.test.cjs
gate ai-contract 2400 npm run -s quality:ai:contract
# The 17 files that are red on the Windows workstation (kanit/2026-12-17/kapilar-son/RAPOR.md).
gate vitest-windows-red 3000 node node_modules/vitest/vitest.mjs run --no-file-parallelism --maxWorkers=1 \
    src/config/pitrDrillStartupConfig.test.ts src/config/releaseLoadProfile.test.ts src/queues/retiredEmailQueue.test.ts \
    src/scripts/migrateProtectedMedia.test.ts src/scripts/migrateS3StorageToLocal.test.ts \
    src/services/mobileAttachmentNormalRuntime.test.ts src/services/mobileAttachmentRuntime.test.ts \
    src/services/mobileE2eAttachmentProvider.test.ts src/services/mobileLocalAttachmentProvider.test.ts \
    src/services/remainingServices.test.ts src/services/storageService.localProduction.test.ts \
    src/services/storageService.privateBudget.test.ts src/routes/mobilePrivateUploads.test.ts \
    src/__tests__/mobileE2eSyncState.test.ts src/__tests__/integration/mobileSyncHostileTestSupport.test.ts \
    src/services/ai/evaluation/ragEvaluator.test.ts src/services/ai/evaluation/releaseTrust.coverage.test.ts
echo "failed gates: ${FAILED}"
[ "$FAILED" = 0 ]
