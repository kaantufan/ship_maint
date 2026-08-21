#!/usr/bin/env bash
# Revalidate the signed external candidate gate immediately before DNS mutation.

set -euo pipefail
umask 077

EXPECTED_SHA=""
TARGET_IP=""
RECEIPT=""
SIGNATURE=""

fail() {
    printf 'ERROR: %s\n' "$1" >&2
    exit 1
}

while [ "$#" -gt 0 ]; do
    case "$1" in
        --expected-sha|--target-ip|--receipt|--signature)
            [ "$#" -ge 2 ] || fail "$1 requires a value."
            case "$1" in
                --expected-sha) EXPECTED_SHA="$2" ;;
                --target-ip) TARGET_IP="$2" ;;
                --receipt) RECEIPT="$2" ;;
                --signature) SIGNATURE="$2" ;;
            esac
            shift 2
            ;;
        *) fail "Unknown argument: $1" ;;
    esac
done

[[ "$EXPECTED_SHA" =~ ^[0-9a-f]{40}$ ]] || fail 'Expected SHA must be lowercase 40-hex.'
node -e 'process.exit(require("node:net").isIP(process.argv[1]) ? 0 : 1)' "$TARGET_IP" || fail 'Target IP is invalid.'
for input in "$RECEIPT" "$SIGNATURE"; do
    [[ "$input" == /* ]] && [ -f "$input" ] && [ ! -L "$input" ] || fail 'Receipt and signature must be absolute regular files.'
    read -r mode owner < <(stat -f '%Lp %u' "$input" 2>/dev/null || stat -c '%a %u' "$input")
    [ "$owner" = "$(id -u)" ] || fail 'Receipt and signature must be owned by the current user.'
    (( (8#$mode & 8#077) == 0 )) || fail 'Receipt and signature must not grant group or other permissions.'
done

fingerprint="$(printf '%s' "${RELEASE_EVIDENCE_SIGNING_FINGERPRINT:-}" | tr '[:lower:]' '[:upper:]')"
[[ "$fingerprint" =~ ^[0-9A-F]{40}$ ]] || fail 'Pinned evidence signing fingerprint is required.'
valid_fingerprint="$(gpg --batch --status-fd 1 --verify "$SIGNATURE" "$RECEIPT" 2>/dev/null \
    | awk '$1 == "[GNUPG:]" && $2 == "VALIDSIG" { print toupper($3); exit }')" ||
    fail 'Candidate receipt signature verification failed.'
[ "$valid_fingerprint" = "$fingerprint" ] || fail 'Candidate receipt signature fingerprint mismatch.'

now_epoch="$(date -u '+%s')"
created_epoch="$(jq -er '.createdAt | fromdateiso8601' "$RECEIPT")" || fail 'Candidate receipt timestamp is invalid.'
age=$((now_epoch - created_epoch))
[ "$age" -ge 0 ] && [ "$age" -le 86400 ] || fail 'Candidate receipt is stale or future-dated.'

jq -e --arg sha "$EXPECTED_SHA" --arg ip "$TARGET_IP" '
  .schemaVersion == 1
  and .kind == "server-switch-candidate-gate"
  and .profile == "server-switch-candidate-100vu"
  and .result == "PASS"
  and .expectedSha == $sha
  and .target.ip == $ip
  and (.target.sshAlias | type == "string" and test("^[A-Za-z0-9._-]+$"))
  and .target.deployUser == "nerythdeploy"
  and .target.repoPath == "/home/nerythdeploy/neryth"
  and .target.stateDir == "/home/nerythdeploy/.local/state/neryth"
  and .schedule.vus == 100
  and .schedule.soakDurationSeconds == 1800
  and .schedule.observedRunDurationMs >= 1800000
  and .schedule.hostOverride == true
  and .metrics.p95Ms < 400
  and .metrics.iterations >= 100
  and .metrics.failureRate < 0.005
  and .metrics.httpFailureRate < 0.005
  and .metrics.responses429 == 0
  and .metrics.droppedIterations == 0
  and .hostile.tenantAttempts == 1 and .hostile.tenantFailures == 0
  and .hostile.facilityAttempts == 1 and .hostile.facilityFailures == 0
  and .hostile.rbacAttempts == 1 and .hostile.rbacFailures == 0
  and .resources.samples >= 118
  and .resources.observedSpanSeconds >= 1780
  and .resources.maxLoad1PerCore < 0.85
  and .resources.maxMemoryUsedPercent < 85
  and .resources.maxDiskUsedPercent < 80
  and .resources.maxContainerMemoryUsedPercent < 80
  and (.evidence.fixtureAttestationSha256 | type == "string" and test("^[a-f0-9]{64}$"))
  and (.evidence.fixtureStateDigest | type == "string" and test("^[a-f0-9]{64}$"))
  and (.evidence.fixtureRunNonce | type == "string" and test("^[a-f0-9]{32}$"))
  and (.evidence.fixtureCleanupReceiptSha256 | type == "string" and test("^[a-f0-9]{64}$"))
  and (.evidence.originApplyReceiptSha256 | type == "string" and test("^[a-f0-9]{64}$"))
  and (.evidence.originOriginalConfigSha256 | type == "string" and test("^[a-f0-9]{64}$"))
  and (.evidence.originOverrideConfigSha256 | type == "string" and test("^[a-f0-9]{64}$"))
  and (.evidence.originRestoreReceiptSha256 | type == "string" and test("^[a-f0-9]{64}$"))
  and (.evidence.ownerIpv4 | type == "string" and test("^[0-9]{1,3}(\\.[0-9]{1,3}){3}$"))
  and (.images | keys | sort) == (["backend", "frontend", "worker"] | sort)
  and (.images | all(.[]; type == "string" and test("^sha256:[a-f0-9]{64}$")))
' "$RECEIPT" >/dev/null || fail 'Candidate receipt does not satisfy the DNS gate.'

ssh_alias="$(jq -er '.target.sshAlias' "$RECEIPT")"
repo_path="$(jq -er '.target.repoPath' "$RECEIPT")"
ssh_host="$(ssh -G "$ssh_alias" 2>/dev/null | awk '$1 == "hostname" { print $2; exit }')"
[ "$ssh_host" = "$TARGET_IP" ] || fail 'Pinned SSH alias no longer resolves to the signed target IP.'
live_sample="$(ssh -o BatchMode=yes -o StrictHostKeyChecking=yes "$ssh_alias" \
    "cd ${repo_path} && ./scripts/sample-server-switch-candidate-resources.sh --expected-sha ${EXPECTED_SHA}")" ||
    fail 'Live candidate release/image read-back failed.'
receipt_images="$(jq -c '.images' "$RECEIPT")"
jq -e --arg sha "$EXPECTED_SHA" --argjson images "$receipt_images" '
  .schemaVersion == 1
  and .kind == "server-switch-candidate-resource-sample"
  and .releaseSha == $sha
  and .images == $images
' <<<"$live_sample" >/dev/null || fail 'Live candidate SHA/image IDs differ from the signed receipt.'

printf 'SERVER_SWITCH_CANDIDATE_RECEIPT release=%s target=%s age_seconds=%s result=PASS\n' \
    "$EXPECTED_SHA" "$TARGET_IP" "$age"
