#!/bin/bash
# Revalidate signed pre-DNS evidence and the restored origin immediately before DNS mutation.

set -euo pipefail
umask 077

SCRIPT_DIR="$(cd -P -- "${BASH_SOURCE[0]%/*}" && pwd)"
PROJECT_DIR="$(cd -P -- "${SCRIPT_DIR}/.." && pwd)"
CONTRACT="${SCRIPT_DIR}/server-switch-candidate-contract.cjs"
FIXTURE_TOOL="${SCRIPT_DIR}/server-switch-candidate-fixture.cjs"
readonly TOOL_ROOT='/usr/local/libexec/neryth-gate'
readonly NODE_BIN="${TOOL_ROOT}/node"
readonly JQ_BIN='/usr/bin/jq'
readonly SSH_BIN='/usr/bin/ssh'
readonly SSH_KEYGEN_BIN='/usr/bin/ssh-keygen'
readonly SSH_IDENTITY='/Users/kaantufan/.ssh/neryth'
readonly AWK_BIN='/usr/bin/awk'
readonly STAT_BIN='/usr/bin/stat'
readonly ID_BIN='/usr/bin/id'
readonly DATE_BIN='/bin/date'
readonly ENV_BIN='/usr/bin/env'
readonly GIT_BIN="${TOOL_ROOT}/git"
readonly TOOLCHAIN_RECEIPT="${TOOL_ROOT}/candidate-toolchain-install.json"
readonly CHMOD_BIN='/bin/chmod'
readonly RM_BIN='/bin/rm'
readonly SIGNING_PRINCIPAL='neryth-server-switch-candidate-v1'
readonly SIGNING_NAMESPACE='neryth-server-switch-candidate'
readonly REMOTE_SAMPLER_WRAPPER='/usr/local/libexec/neryth-gate/run-server-switch-candidate-resource-sample'
readonly REMOTE_EVIDENCE_EXPORTER='/usr/local/libexec/neryth-gate/export-server-switch-candidate-evidence'
readonly INSTALL_SIGNING_PRINCIPAL='neryth-runtime-acceptance-installer-v1'
readonly INSTALL_SIGNING_NAMESPACE='neryth-runtime-acceptance-install'
readonly COMMISSION_SIGNING_PRINCIPAL='neryth-runtime-authority-commission-v1'
readonly COMMISSION_SIGNING_NAMESPACE='neryth-runtime-authority-commission'
readonly RUNTIME_SIGNING_PRINCIPAL='neryth-admin-runtime-acceptance-v1'
readonly RUNTIME_SIGNING_NAMESPACE='neryth-admin-runtime-acceptance'

EXPECTED_SHA=''
TARGET_IP=''
RECEIPT=''
SIGNATURE=''

fail() {
    printf 'ERROR: %s\n' "$1" >&2
    exit 1
}

file_mode_and_owner() {
    if "$STAT_BIN" -f '%Lp %u' "$1" >/dev/null 2>&1; then "$STAT_BIN" -f '%Lp %u' "$1"
    else "$STAT_BIN" -c '%a %u' "$1"; fi
}

assert_immutable_tool() {
    local candidate="$1" current='/' component='' mode='' owner=''
    [[ "$candidate" == /* ]] && [ -f "$candidate" ] && [ -x "$candidate" ] && [ ! -L "$candidate" ] ||
        fail "Required immutable tool is unavailable or symlinked: ${candidate}."
    IFS='/' read -r -a components <<<"${candidate#/}"
    for component in "${components[@]}"; do
        current="${current%/}/${component}"
        [ ! -L "$current" ] || fail "Immutable tool ancestor is symlinked: ${current}."
        read -r mode owner < <(file_mode_and_owner "$current")
        [ "$owner" = 0 ] && (( (8#$mode & 8#022) == 0 )) ||
            fail "Immutable tool or ancestor is not root-owned and non-writable: ${current}."
    done
}

assert_owner_only_file() {
    local input="$1" label="$2" mode='' owner=''
    [[ "$input" == /* ]] && [ -f "$input" ] && [ ! -L "$input" ] || fail "${label} must be an absolute regular file."
    read -r mode owner < <(file_mode_and_owner "$input")
    [ "$owner" = "$("$ID_BIN" -u)" ] && (( (8#$mode & 8#077) == 0 )) || fail "${label} must be owner-only."
}

assert_owner_only_directory() {
    local input="$1" label="$2" mode='' owner=''
    [[ "$input" == /* ]] && [ -d "$input" ] && [ ! -L "$input" ] || fail "${label} must be an absolute real directory."
    read -r mode owner < <(file_mode_and_owner "$input")
    [ "$owner" = "$("$ID_BIN" -u)" ] && (( (8#$mode & 8#077) == 0 )) || fail "${label} must be owner-only."
}

assert_safe_environment() {
    local name=''
    for name in BASH_ENV ENV NODE_OPTIONS NODE_PATH PERL5OPT PERL5LIB HTTP_PROXY HTTPS_PROXY ALL_PROXY NO_PROXY \
        http_proxy https_proxy all_proxy no_proxy GIT_CONFIG_GLOBAL GIT_CONFIG_SYSTEM GIT_SSH GIT_SSH_COMMAND SSH_ASKPASS SSH_AUTH_SOCK; do
        [ -z "${!name+x}" ] || fail "unsafe ambient environment variable is set: ${name}"
    done
    while IFS='=' read -r name _; do
        [[ "$name" == BASH_FUNC_* ]] && fail 'unsafe ambient environment contains an exported shell function'
    done < <("$ENV_BIN")
    return 0
}

git_fixed() {
    "$ENV_BIN" -i PATH="${TOOL_ROOT}:/usr/bin:/bin" HOME='' LANG=C LC_ALL=C TZ=UTC GIT_CONFIG_NOSYSTEM=1 \
        "$GIT_BIN" "$@"
}

ssh_fixed() {
    "$ENV_BIN" -i PATH='/usr/bin:/bin' HOME='/var/empty' LANG=C LC_ALL=C TZ=UTC \
        "$SSH_BIN" -F /dev/null \
        -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$known_hosts" \
        -o IdentitiesOnly=yes -o IdentityAgent=none -o PermitLocalCommand=no -o LocalCommand=none \
        -o ControlMaster=no -o ControlPath=none -o ControlPersist=no \
        -o ClearAllForwardings=yes -o RequestTTY=no \
        -o PasswordAuthentication=no -o KbdInteractiveAuthentication=no \
        -o PreferredAuthentications=publickey -o ProxyCommand=none -o ProxyJump=none \
        -i "$SSH_IDENTITY" -p 22 -l nerythdeploy -- "$TARGET_IP" "$@"
}

sha256_file() {
    "$ENV_BIN" -i PATH="${TOOL_ROOT}:/usr/bin:/bin" LANG=C LC_ALL=C TZ=UTC \
        "$NODE_BIN" -e 'const fs=require("node:fs"),c=require("node:crypto");process.stdout.write(c.createHash("sha256").update(fs.readFileSync(process.argv[1])).digest("hex")+"\n")' "$1"
}

assert_pinned_toolchain() {
    local tool_name='' path_value='' expected_hash='' mode='' owner=''
    [[ "$TOOLCHAIN_RECEIPT" == /* ]] && [ -f "$TOOLCHAIN_RECEIPT" ] && [ ! -L "$TOOLCHAIN_RECEIPT" ] ||
        fail 'Root-owned candidate toolchain receipt is missing.'
    read -r mode owner < <(file_mode_and_owner "$TOOLCHAIN_RECEIPT")
    [ "$owner" = 0 ] && (( (8#$mode & 8#022) == 0 )) || fail 'Candidate toolchain receipt is mutable.'
    "$JQ_BIN" -e '
      .schemaVersion == 1 and .kind == "neryth-candidate-toolchain-install"
      and (.installedAt | type == "string" and fromdateiso8601 > 0)
      and (.tools | keys | sort) == (["git","k6","node"] | sort)
      and .tools.git.path == "/usr/local/libexec/neryth-gate/git"
      and .tools.node.path == "/usr/local/libexec/neryth-gate/node"
      and .tools.k6.path == "/usr/local/libexec/neryth-gate/k6"
      and (.tools | all(.[]; (.sha256 | test("^[a-f0-9]{64}$"))
        and (.archiveSha256 | test("^[a-f0-9]{64}$")) and (.bytes | type == "number" and . > 0)
        and (.sourceUrl | type == "string" and startswith("https://"))))
    ' "$TOOLCHAIN_RECEIPT" >/dev/null || fail 'Candidate toolchain install receipt is invalid.'
    for tool_name in git node k6; do
        path_value="$("$JQ_BIN" -er --arg name "$tool_name" '.tools[$name].path' "$TOOLCHAIN_RECEIPT")"
        expected_hash="$("$JQ_BIN" -er --arg name "$tool_name" '.tools[$name].sha256' "$TOOLCHAIN_RECEIPT")"
        [ "$(sha256_file "$path_value")" = "$expected_hash" ] || fail "Installed ${tool_name} bytes differ from the root toolchain receipt."
    done
}

run_node() {
    "$ENV_BIN" -i PATH="${TOOL_ROOT}:/usr/bin:/bin" LANG=C LC_ALL=C TZ=UTC \
        "$NODE_BIN" "$@"
}

assert_release_source_authority() {
    local release_path='' live_blob='' signed_blob=''
    local release_paths=(
        scripts/run-server-switch-candidate-gate.sh
        scripts/server-switch-candidate-contract.cjs
        scripts/server-switch-candidate-fixture.cjs
        scripts/server-switch-candidate-fixture-contract.cjs
        scripts/server-switch-origin-exception.cjs
        scripts/produce-admin-control-plane-runtime-acceptance.cjs
        scripts/sample-server-switch-candidate-resources.sh
        scripts/verify-server-switch-candidate-receipt.sh
        stress-test/scripts/08-server-switch-candidate-100vu.js
        Caddyfile
    )
    [ "$SCRIPT_DIR" = "${PROJECT_DIR}/scripts" ] || fail 'Verifier source directory is not canonical.'
    [ "$(git_fixed -C "$PROJECT_DIR" rev-parse --verify 'HEAD^{commit}')" = "$EXPECTED_SHA" ] ||
        fail 'Verifier checkout HEAD is not the signed release SHA.'
    [ -z "$(git_fixed -C "$PROJECT_DIR" status --porcelain=v1 --untracked-files=all)" ] ||
        fail 'Verifier requires an exact clean release checkout.'
    for release_path in "${release_paths[@]}"; do
        git_fixed -C "$PROJECT_DIR" ls-files --error-unmatch -- "$release_path" >/dev/null 2>&1 ||
            fail "Verifier authority file is not tracked: ${release_path}."
        live_blob="$(git_fixed -C "$PROJECT_DIR" hash-object --no-filters -- "$release_path")"
        signed_blob="$(git_fixed -C "$PROJECT_DIR" rev-parse --verify "${EXPECTED_SHA}:${release_path}")"
        [ "$live_blob" = "$signed_blob" ] || fail "Verifier authority bytes drifted: ${release_path}."
    done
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

assert_safe_environment
for tool in "$NODE_BIN" "$JQ_BIN" "$SSH_BIN" "$SSH_KEYGEN_BIN" "$AWK_BIN" \
    "$STAT_BIN" "$ID_BIN" "$DATE_BIN" "$ENV_BIN" "$GIT_BIN" "$CHMOD_BIN" "$RM_BIN"; do assert_immutable_tool "$tool"; done
assert_pinned_toolchain

[[ "$EXPECTED_SHA" =~ ^[0-9a-f]{40}$ ]] || fail 'Expected SHA must be lowercase 40-hex.'
assert_release_source_authority
"$ENV_BIN" -i PATH="${TOOL_ROOT}:/usr/bin:/bin" LANG=C LC_ALL=C TZ=UTC \
    "$NODE_BIN" -e 'process.exit(require("node:net").isIPv4(process.argv[1]) ? 0 : 1)' "$TARGET_IP" || fail 'Target IP is invalid.'
assert_owner_only_file "$RECEIPT" 'Receipt'
assert_owner_only_file "$SIGNATURE" 'Signature'

allowed_signers="${RELEASE_EVIDENCE_ALLOWED_SIGNERS:-}"
assert_owner_only_file "$allowed_signers" 'Candidate SSH allowed_signers file'
allowed_count="$("$AWK_BIN" -v principal="$SIGNING_PRINCIPAL" 'NF { count++; if ($1 == principal && $2 == "ssh-ed25519" && NF == 3) matched++ } END { print count ":" matched }' "$allowed_signers")"
[ "$allowed_count" = '1:1' ] || fail 'Candidate SSH allowed_signers authority is not exact.'
"$ENV_BIN" -i PATH='/usr/bin:/bin' LANG=C LC_ALL=C TZ=UTC \
    "$SSH_KEYGEN_BIN" -Y verify -f "$allowed_signers" -I "$SIGNING_PRINCIPAL" -n "$SIGNING_NAMESPACE" \
    -s "$SIGNATURE" < "$RECEIPT" >/dev/null || fail 'Candidate receipt SSH signature verification failed.'

now_epoch="$("$DATE_BIN" -u '+%s')"
created_epoch="$("$JQ_BIN" -er '.createdAt | fromdateiso8601' "$RECEIPT")" || fail 'Candidate receipt timestamp is invalid.'
age=$((now_epoch - created_epoch))
[ "$age" -ge 0 ] && [ "$age" -le 900 ] || fail 'Candidate receipt is stale or future-dated.'
receipt_request_sha256="$("$JQ_BIN" -er '.evidence.requestSha256' "$RECEIPT")" || fail 'Candidate receipt request digest is invalid.'
receipt_run_nonce="$("$JQ_BIN" -er '.evidence.fixtureRunNonce' "$RECEIPT")" || fail 'Candidate receipt run nonce is invalid.'

"$JQ_BIN" -e --arg sha "$EXPECTED_SHA" --arg ip "$TARGET_IP" '
  .schemaVersion == 1 and .kind == "server-switch-candidate-gate"
  and .profile == "server-switch-candidate-100vu" and .result == "PASS"
  and .expectedSha == $sha and .target.ip == $ip
  and (.target.sourceIp | type == "string" and test("^[0-9]{1,3}(\\.[0-9]{1,3}){3}$"))
  and .target.sourceIp != .target.ip
  and .target.hostname == "app.neryth.com"
  and .target.origin == "https://app.neryth.com"
  and .target.sshAlias == "fixed-target-no-config"
  and .target.deployUser == "nerythdeploy"
  and .target.repoPath == ("/srv/neryth-rehearsals/" + $sha + "/source")
  and .target.stateDir == "/home/nerythdeploy/.local/state/neryth"
  and (.target.knownHostsFile | type == "string" and startswith("/"))
  and (.target.hostKeyFingerprint | type == "string" and test("^SHA256:[A-Za-z0-9+/]{43}$"))
  and .schedule.vus == 100 and .schedule.soakDurationSeconds == 1800
  and .schedule.observedRunDurationMs >= 1800000 and .schedule.hostOverride == true
  and .metrics.p95Ms < 400 and .metrics.iterations >= 100
  and .metrics.failureRate < 0.005 and .metrics.httpFailureRate < 0.005
  and .metrics.responses429 == 0 and .metrics.droppedIterations == 0
  and .hostile.tenantAttempts == 1 and .hostile.tenantFailures == 0
  and .hostile.tenantDeleteAttempts == 1 and .hostile.tenantDeleteFailures == 0
  and .hostile.authorizedTenantDeleteAttempts == 1 and .hostile.authorizedTenantDeleteFailures == 0
  and .hostile.facilityAttempts == 1 and .hostile.facilityFailures == 0
  and .hostile.rbacAttempts == 1 and .hostile.rbacFailures == 0
  and .network.ownerIpv4 == .evidence.ownerIpv4 and .network.samples >= 118
  and .network.observedSpanSeconds >= 1780 and .network.maxGapSeconds <= 30
  and .resources.samples >= 118 and .resources.observedSpanSeconds >= 1780
  and .resources.maxLoad1PerCore < 0.85 and .resources.maxMemoryUsedPercent < 85
  and .resources.maxDiskUsedPercent < 80 and .resources.maxContainerMemoryUsedPercent < 80
  and (.resources.dependencyImages | keys | sort) == (["clamav","db","redis"] | sort)
  and (.resources.dependencyImages | all(.[]; type == "string" and test("^sha256:[a-f0-9]{64}$")))
  and ([.evidence.fixtureAttestationSha256, .evidence.fixtureObservationSha256,
    .evidence.fixtureStateDigest, .evidence.requestSha256, .evidence.fixtureCleanupReceiptSha256,
    .evidence.fixtureCleanupIntentSha256, .evidence.fixtureJournalSha256,
    .evidence.originApplyReceiptSha256, .evidence.originActiveObservationSha256,
    .evidence.originOriginalConfigSha256, .evidence.originOverrideConfigSha256,
    .evidence.originRestoreReceiptSha256, .evidence.runtimeAcceptanceReceiptSha256,
    .evidence.runtimeAcceptanceSignatureSha256, .evidence.runtimeAcceptanceSigningRequestSha256,
    .evidence.runtimeAcceptanceSignatureFinalizationSha256,
    .evidence.runtimeAcceptanceFinalizationJournalSha256, .evidence.commissionPreflightSha256,
    .evidence.commissionReceiptSha256, .evidence.commissionReceiptSignatureSha256,
    .evidence.commissionTrustSha256, .evidence.installReceiptSha256,
    .evidence.installReceiptSignatureSha256, .evidence.installTrustSha256]
    | all(type == "string" and test("^[a-f0-9]{64}$")))
  and .evidence.fixtureTerminalRequired == true
  and (.evidence.commissionId | type == "string" and test("^[a-f0-9]{64}$"))
  and (.evidence.originAuthority | keys == ["commissionId","commissionReceiptSha256","installReceiptSha256","sourceTree"])
  and (.evidence.originAuthority.sourceTree | test("^[a-f0-9]{40}$"))
  and ([.evidence.originAuthority.installReceiptSha256, .evidence.originAuthority.commissionId,
    .evidence.originAuthority.commissionReceiptSha256] | all(test("^[a-f0-9]{64}$")))
  and (.evidence.commissionedAuthorities | length) == 18
  and ([.evidence.commissionedAuthorities[].kind] | sort)
    == (["samplerWrapper","samplerWrapperInternal","originGuard","originGuardInternal",
      "evidenceExporter","evidenceExporterInternal","runtimeFinalizer","runtimeFinalizerInternal",
      "sudoers","composeConfig","dockerConfig","adminTransfer","adminTransferInternal","adminSudoers",
      "commission-trust","fixtureWrapper","fixtureWrapperInternal","fixtureContract"] | sort)
  and (.evidence.commissionedAuthorities | all(.[];
    (.path | type == "string" and startswith("/"))
    and (.sha256 | type == "string" and test("^[a-f0-9]{64}$"))
    and (.bytes | type == "number" and . > 0) and (.mode == 288 or .mode == 320 or .mode == 384)))
  and (.evidence.runtimeAcceptanceArtifacts | length) == 6
  and ([.evidence.runtimeAcceptanceArtifacts[].kind] | sort)
    == (["ai","backupRestore","emailStorage","malware","monitor","provenance"] | sort)
  and (.evidence.runtimeAcceptanceArtifacts | all(.[];
    (.sha256 | type == "string" and test("^[a-f0-9]{64}$")) and (.bytes | type == "number" and . > 0)))
  and (.evidence.fixtureRunNonce | type == "string" and test("^[a-f0-9]{32}$"))
  and (.evidence.ownerIpv4 | type == "string" and test("^[0-9]{1,3}(\\.[0-9]{1,3}){3}$"))
  and ([.inputs.manifestSha256, .inputs.loadResultSha256, .inputs.resourceEvidenceSha256,
    .inputs.ownerIpv4EvidenceSha256] | all(type == "string" and test("^[a-f0-9]{64}$")))
  and ((.evidence.fixtureObservedAt | fromdateiso8601) <= (.createdAt | fromdateiso8601))
  and ((.createdAt | fromdateiso8601) - (.evidence.fixtureObservedAt | fromdateiso8601) <= 2400)
  and ((.evidence.originActiveObservedAt | fromdateiso8601) <= (.createdAt | fromdateiso8601))
  and ((.createdAt | fromdateiso8601) - (.evidence.originActiveObservedAt | fromdateiso8601) <= 2400)
  and (.images | keys | sort) == (["backend", "frontend", "worker"] | sort)
  and (.images | all(.[]; type == "string" and test("^sha256:[a-f0-9]{64}$")))
' "$RECEIPT" >/dev/null || fail 'Candidate receipt does not satisfy the DNS gate.'

known_hosts="$("$JQ_BIN" -er '.target.knownHostsFile' "$RECEIPT")"
host_key_fingerprint="$("$JQ_BIN" -er '.target.hostKeyFingerprint' "$RECEIPT")"
assert_owner_only_file "$known_hosts" 'Signed known-hosts file'
assert_owner_only_file "$SSH_IDENTITY" 'Pinned SSH identity file'
known_host_line=''; known_host_count=0
while IFS= read -r line || [ -n "$line" ]; do known_host_line="$line"; known_host_count=$((known_host_count + 1)); done < "$known_hosts"
[ "$known_host_count" -eq 1 ] || fail 'Signed known-hosts file must contain exactly one target entry.'
read -r known_host_name known_host_type known_host_key known_host_extra <<<"$known_host_line"
[ "$known_host_name" = "$TARGET_IP" ] && [ "$known_host_type" = ssh-ed25519 ] \
    && [[ "$known_host_key" =~ ^[A-Za-z0-9+/]+={0,2}$ ]] && [ -z "${known_host_extra:-}" ] ||
    fail 'Signed known-hosts entry is not the exact target ED25519 key.'
read -r _ observed_fingerprint _ < <("$SSH_KEYGEN_BIN" -lf "$known_hosts" -E sha256)
[ "$observed_fingerprint" = "$host_key_fingerprint" ] || fail 'Signed host-key fingerprint changed.'

receipt_directory="${RECEIPT%/*}"
[ -n "$receipt_directory" ] || receipt_directory='/'
assert_owner_only_directory "$receipt_directory" 'Candidate evidence directory'
fixture_journal="${receipt_directory}/candidate-fixture-journal-${EXPECTED_SHA}.json"
fixture_cleanup_intent="${fixture_journal}.cleanup-intent.json"
fixture_cleanup_receipt="${receipt_directory}/candidate-fixture-cleanup-receipt-${EXPECTED_SHA}.json"
fixture_terminal="${fixture_journal}.terminal.json"
for fixture_file in "$fixture_journal" "$fixture_cleanup_intent" "$fixture_cleanup_receipt" "$fixture_terminal"; do
    assert_owner_only_file "$fixture_file" 'Candidate retained fixture terminal artifact'
done
run_node "$FIXTURE_TOOL" --validate-fixture-terminal-bundle --expected-sha "$EXPECTED_SHA" \
    --request-sha256 "$receipt_request_sha256" --run-nonce "$receipt_run_nonce" --target-ip "$TARGET_IP" \
    --journal "$fixture_journal" --cleanup-receipt "$fixture_cleanup_receipt" \
    --candidate-receipt "$RECEIPT" --candidate-signature "$SIGNATURE" \
    --candidate-trust "$allowed_signers" --terminal-out "$fixture_terminal" >/dev/null ||
    fail 'Candidate retained fixture terminal bundle is invalid.'
runtime_receipt="${receipt_directory}/runtime-acceptance.json"
runtime_signature="${receipt_directory}/runtime-acceptance.json.sig"
runtime_signing_request="${receipt_directory}/runtime-acceptance.json.signing-request.json"
runtime_finalization="${receipt_directory}/runtime-acceptance.signature-finalization.json"
runtime_finalization_journal="${receipt_directory}/runtime-acceptance.json.sig.finalization-journal.json"
runtime_trust="${receipt_directory}/runtime-acceptance.allowed_signers"
commission_preflight="${receipt_directory}/runtime-authority-preflight.json"
commission_receipt="${receipt_directory}/runtime-authority-commission.json"
commission_signature="${receipt_directory}/runtime-authority-commission.json.sig"
commission_trust="${receipt_directory}/runtime-authority-commission.allowed_signers"
install_receipt="${receipt_directory}/runtime-acceptance-install.json"
install_signature="${receipt_directory}/runtime-acceptance-install.json.sig"
install_trust="${receipt_directory}/runtime-acceptance-install.allowed_signers"
for bundle_file in "$runtime_receipt" "$runtime_signature" "$runtime_signing_request" \
    "$runtime_finalization" "$runtime_finalization_journal" "$runtime_trust" \
    "$commission_preflight" "$commission_receipt" "$commission_signature" "$commission_trust" \
    "$install_receipt" "$install_signature" "$install_trust" \
    "${receipt_directory}/runtime-provenance.evidence.json" "${receipt_directory}/runtime-ai.evidence.json" \
    "${receipt_directory}/runtime-email-storage.evidence.json" "${receipt_directory}/runtime-malware.evidence.json" \
    "${receipt_directory}/runtime-monitor-zero-incidents.evidence.json" \
    "${receipt_directory}/runtime-backup-restore.evidence.json"; do
    assert_owner_only_file "$bundle_file" 'Candidate external evidence artifact'
done
install_allowed_signers="${RUNTIME_INSTALL_ALLOWED_SIGNERS:-}"
commission_allowed_signers="${RUNTIME_COMMISSION_ALLOWED_SIGNERS:-}"
runtime_allowed_signers="${ADMIN_RUNTIME_ACCEPTANCE_ALLOWED_SIGNERS:-}"
assert_owner_only_file "$install_allowed_signers" 'Runtime installer SSH allowed_signers file'
assert_owner_only_file "$commission_allowed_signers" 'Runtime commission SSH allowed_signers file'
assert_owner_only_file "$runtime_allowed_signers" 'Runtime acceptance SSH allowed_signers file'
install_authority_count="$("$AWK_BIN" -v principal="$INSTALL_SIGNING_PRINCIPAL" 'NF { count++; if ($1 == principal && $2 == "ssh-ed25519" && NF == 3) matched++ } END { print count ":" matched }' "$install_allowed_signers")"
commission_authority_count="$("$AWK_BIN" -v principal="$COMMISSION_SIGNING_PRINCIPAL" 'NF { count++; if ($1 == principal && $2 == "ssh-ed25519" && NF == 3) matched++ } END { print count ":" matched }' "$commission_allowed_signers")"
runtime_authority_count="$("$AWK_BIN" -v principal="$RUNTIME_SIGNING_PRINCIPAL" 'NF { count++; if ($1 == principal && $2 == "ssh-ed25519" && NF == 3) matched++ } END { print count ":" matched }' "$runtime_allowed_signers")"
[ "$install_authority_count" = '1:1' ] && [ "$commission_authority_count" = '1:1' ] \
    && [ "$runtime_authority_count" = '1:1' ] ||
    fail 'External bundle SSH allowed_signers authority is not exact ED25519.'
[ "$(sha256_file "$install_trust")" = "$(sha256_file "$install_allowed_signers")" ] ||
    fail 'Exported installer trust differs from the owner-pinned trust.'
[ "$(sha256_file "$commission_trust")" = "$(sha256_file "$commission_allowed_signers")" ] ||
    fail 'Exported commission trust differs from the owner-pinned trust.'
[ "$(sha256_file "$runtime_trust")" = "$(sha256_file "$runtime_allowed_signers")" ] ||
    fail 'Exported runtime trust differs from the owner-pinned trust.'
"$ENV_BIN" -i PATH='/usr/bin:/bin' LANG=C LC_ALL=C TZ=UTC \
    "$SSH_KEYGEN_BIN" -Y verify -f "$install_allowed_signers" -I "$INSTALL_SIGNING_PRINCIPAL" \
    -n "$INSTALL_SIGNING_NAMESPACE" -s "$install_signature" < "$install_receipt" >/dev/null ||
    fail 'Runtime authority install receipt SSH signature verification failed.'
"$ENV_BIN" -i PATH='/usr/bin:/bin' LANG=C LC_ALL=C TZ=UTC \
    "$SSH_KEYGEN_BIN" -Y verify -f "$commission_allowed_signers" -I "$COMMISSION_SIGNING_PRINCIPAL" \
    -n "$COMMISSION_SIGNING_NAMESPACE" -s "$commission_signature" < "$commission_receipt" >/dev/null ||
    fail 'Runtime authority commission receipt SSH signature verification failed.'
"$ENV_BIN" -i PATH='/usr/bin:/bin' LANG=C LC_ALL=C TZ=UTC \
    "$SSH_KEYGEN_BIN" -Y verify -f "$runtime_allowed_signers" -I "$RUNTIME_SIGNING_PRINCIPAL" \
    -n "$RUNTIME_SIGNING_NAMESPACE" -s "$runtime_signature" < "$runtime_receipt" >/dev/null ||
    fail 'Runtime acceptance receipt SSH signature verification failed.'
run_node "$CONTRACT" validate-external-bundles "$commission_preflight" "$commission_receipt" \
    "$commission_signature" "$commission_trust" "$install_receipt" "$install_signature" "$install_trust" \
    "$runtime_receipt" "$runtime_signature" \
    "$receipt_directory" "$RECEIPT" "$EXPECTED_SHA" >/dev/null ||
    fail 'Candidate commission/runtime external bundle semantics are invalid.'

fresh_commission_preflight="${receipt_directory}/.candidate-commission-preflight-${EXPECTED_SHA}-$$.json"
[ ! -e "$fresh_commission_preflight" ] && [ ! -L "$fresh_commission_preflight" ] ||
    fail 'Fresh commission preflight path is occupied.'
cleanup_verifier() { "$RM_BIN" -f -- "$fresh_commission_preflight"; }
trap cleanup_verifier EXIT
trap 'cleanup_verifier; exit 129' HUP
trap 'cleanup_verifier; exit 130' INT
trap 'cleanup_verifier; exit 143' TERM
if ! (set -C; ssh_fixed \
    "/usr/bin/sudo -n ${REMOTE_EVIDENCE_EXPORTER} --preflight --expected-sha ${EXPECTED_SHA}" \
    > "$fresh_commission_preflight"); then
    fail 'Fresh commissioned-authority preflight failed.'
fi
"$CHMOD_BIN" 600 "$fresh_commission_preflight"
[ "$(sha256_file "$fresh_commission_preflight")" = "$("$JQ_BIN" -er '.evidence.commissionPreflightSha256' "$RECEIPT")" ] ||
    fail 'Live commissioned authority bytes differ from the signed candidate receipt.'
run_node "$CONTRACT" validate-commission-bundle "$fresh_commission_preflight" "$commission_receipt" \
    "$commission_signature" "$commission_trust" "$install_receipt" "$install_signature" "$install_trust" \
    "$EXPECTED_SHA" >/dev/null ||
    fail 'Fresh commissioned authority bundle validation failed.'
live_sample="$(ssh_fixed \
    "/usr/bin/sudo -n /usr/local/libexec/neryth-gate/produce-admin-control-plane-runtime-acceptance.cjs --verify-install --expected-sha ${EXPECTED_SHA}" \
    >/dev/null && \
  ssh_fixed "/usr/bin/sudo -n ${REMOTE_SAMPLER_WRAPPER} --expected-sha ${EXPECTED_SHA}")" ||
    fail 'Live candidate release/image read-back failed.'
receipt_images="$("$JQ_BIN" -c '.images' "$RECEIPT")"
"$JQ_BIN" -e --arg sha "$EXPECTED_SHA" --argjson images "$receipt_images" '
  .schemaVersion == 1 and .kind == "server-switch-candidate-resource-sample"
  and .releaseSha == $sha and .images == $images
' <<<"$live_sample" >/dev/null || fail 'Live candidate SHA/image IDs differ from the signed receipt.'

# A restored Caddy origin must complete trusted TLS and then reset/abort before
# producing any HTTP response. Any response, including 4xx/5xx, is a hard fail.
direct_observed_at="$("$ENV_BIN" -i PATH="${TOOL_ROOT}:/usr/bin:/bin" LANG=C LC_ALL=C TZ=UTC \
    "$NODE_BIN" -e '
const https=require("node:https");
const ip=process.argv[1]; let tls=false; let settled=false;
const finish=(code,message)=>{if(settled)return;settled=true;if(message)process.stderr.write(message+"\n");process.exitCode=code;};
const req=https.request({hostname:"app.neryth.com",servername:"app.neryth.com",path:"/api/v1/health",method:"GET",timeout:5000,lookup:(_h,_o,cb)=>cb(null,ip,4)},res=>{res.resume();finish(71,"direct origin returned HTTP after restore");});
req.on("socket",socket=>socket.once("secureConnect",()=>{tls=socket.authorized;}));
req.on("timeout",()=>req.destroy(Object.assign(new Error("timeout"),{code:"ETIMEDOUT"})));
req.on("error",error=>{if(tls&&["ECONNRESET","EPIPE","ECONNABORTED"].includes(error.code)){process.stdout.write(new Date().toISOString().replace(/\.\d{3}Z$/,"Z"));finish(0);}else finish(72,"direct origin abort verification failed");});
req.end();' "$TARGET_IP")" || fail 'Fresh direct-origin abort verification failed.'
direct_epoch="$("$JQ_BIN" -nr --arg at "$direct_observed_at" '$at | fromdateiso8601')" || fail 'Direct-origin observation timestamp is invalid.'
now_after_direct="$("$DATE_BIN" -u '+%s')"
[ "$direct_epoch" -le "$now_after_direct" ] && [ $((now_after_direct - direct_epoch)) -le 60 ] || fail 'Direct-origin observation is stale.'

printf 'SERVER_SWITCH_CANDIDATE_RECEIPT release=%s target=%s age_seconds=%s direct_observed_at=%s result=PASS\n' \
    "$EXPECTED_SHA" "$TARGET_IP" "$age" "$direct_observed_at"
