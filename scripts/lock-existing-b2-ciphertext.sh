#!/bin/bash
# Apply governance retention to the existing, current encrypted B2 backup pairs.
#
# The default mode is inventory-only. Provider mutation requires both --apply
# and B2_RETENTION_CUTOVER_APPROVED=true. Credentials must be supplied through
# the environment or an owner-only JSON credential file; they are never accepted
# on the command line or written to output.

set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
RETENTION_DAYS=90
REQUIRED_CAPABILITIES_JSON='["listBuckets","listFiles","readBucketRetentions","readFileRetentions","writeFileRetentions"]'

APPLY=false
BUCKET_NAME="${B2_BUCKET:-}"
EXPECTED_COUNT="${B2_RETENTION_EXPECTED_COUNT:-}"
LEGACY_ROOT_SET_IDS_DELIMITED=""
EVIDENCE_PATH=""
EVIDENCE_PARENT=""
EVIDENCE_STAGING_PATH=""
TEMP_DIR=""
MUTATION_PHASE_STARTED=false
MUTATION_ATTEMPTED_COUNT=0
MUTATION_SUCCEEDED_COUNT=0
SKIPPED_COUNT=0
VERIFIED_COUNT=0
CURRENT_FAILURE_PATH=""
FAILURE_EVIDENCE_EMITTED=false

usage() {
    cat <<'USAGE'
Usage: lock-existing-b2-ciphertext.sh [--apply] --expected-count COUNT [--legacy-root-set SET_ID] [--bucket NAME] [--evidence PATH]

Default behavior is a read-only inventory. Applying governance retention also
requires B2_RETENTION_CUTOVER_APPROVED=true.

--legacy-root-set may be repeated to include one exact historical DB/uploads
pair that was uploaded at the bucket root. Every other root ciphertext path is
still rejected.

Credentials (choose exactly one source):
  B2_RETENTION_APPLICATION_KEY_ID + B2_RETENTION_APPLICATION_KEY
  B2_RETENTION_CREDENTIAL_FILE (owner-only JSON with those two fields)
USAGE
}

fail() {
    if [ "$MUTATION_PHASE_STARTED" = true ] &&
       [ "$FAILURE_EVIDENCE_EMITTED" = false ] &&
       declare -F emit_failure_evidence >/dev/null 2>&1; then
        emit_failure_evidence "$1" "$CURRENT_FAILURE_PATH" || true
    fi
    printf 'ERROR: %s\n' "$1" >&2
    exit 1
}

cleanup() {
    local status=$?
    trap - EXIT HUP INT TERM
    if [ -n "$TEMP_DIR" ] && [ -d "$TEMP_DIR" ]; then
        rm -rf -- "$TEMP_DIR"
    fi
    if [ -n "$EVIDENCE_STAGING_PATH" ]; then
        rm -f -- "$EVIDENCE_STAGING_PATH"
    fi
    exit "$status"
}

handle_signal() {
    local signal_name="$1"
    local exit_code="$2"

    if [ "$MUTATION_PHASE_STARTED" = true ] &&
       [ "$FAILURE_EVIDENCE_EMITTED" = false ] &&
       declare -F emit_failure_evidence >/dev/null 2>&1; then
        emit_failure_evidence \
            "Interrupted by ${signal_name}; provider state may be partially mutated or unverified." \
            "$CURRENT_FAILURE_PATH" || true
    fi
    exit "$exit_code"
}

trap cleanup EXIT
trap 'handle_signal SIGHUP 129' HUP
trap 'handle_signal SIGINT 130' INT
trap 'handle_signal SIGTERM 143' TERM

trim_spaces() {
    local value="$1"
    value="${value#"${value%%[![:space:]]*}"}"
    value="${value%"${value##*[![:space:]]}"}"
    printf '%s' "$value"
}

# Parse only B2_BUCKET from .env. This intentionally does not source or eval the
# file, so shell syntax embedded in a dotenv value cannot execute.
load_bucket_from_dotenv() {
    local env_file="${PROJECT_DIR}/.env"
    local line raw found=false

    if [ -n "$BUCKET_NAME" ] || [ ! -e "$env_file" ]; then
        return
    fi
    [ ! -L "$env_file" ] && [ -f "$env_file" ] || fail '.env must be a regular, non-symlink file.'

    while IFS= read -r line || [ -n "$line" ]; do
        if [[ "$line" =~ ^[[:space:]]*B2_BUCKET[[:space:]]*=(.*)$ ]]; then
            [ "$found" = false ] || fail '.env contains duplicate B2_BUCKET assignments.'
            found=true
            raw="$(trim_spaces "${BASH_REMATCH[1]}")"
            if { [[ "$raw" == \"*\" ]] && [ "${#raw}" -ge 2 ]; } ||
               { [[ "$raw" == \'*\' ]] && [ "${#raw}" -ge 2 ]; }; then
                raw="${raw:1:${#raw}-2}"
            fi
            BUCKET_NAME="$raw"
        fi
    done < "$env_file"
}

file_mode_and_owner() {
    local path="$1"
    if stat -f '%Lp %u' "$path" >/dev/null 2>&1; then
        stat -f '%Lp %u' "$path"
    else
        stat -c '%a %u' "$path"
    fi
}

load_credentials() {
    local credential_file="${B2_RETENTION_CREDENTIAL_FILE:-}"
    local direct_id="${B2_RETENTION_APPLICATION_KEY_ID:-}"
    local direct_key="${B2_RETENTION_APPLICATION_KEY:-}"
    local mode owner current_uid

    if [ -n "$credential_file" ] && { [ -n "$direct_id" ] || [ -n "$direct_key" ]; }; then
        fail 'Choose either direct environment credentials or a credential file, not both.'
    fi

    if [ -n "$credential_file" ]; then
        [ ! -L "$credential_file" ] && [ -f "$credential_file" ] ||
            fail 'Credential file must be a regular, non-symlink file.'
        read -r mode owner < <(file_mode_and_owner "$credential_file")
        current_uid="$(id -u)"
        [ "$owner" = "$current_uid" ] || fail 'Credential file must be owned by the current user.'
        (( (8#$mode & 8#077) == 0 )) || fail 'Credential file must not grant group or other permissions.'
        jq -e '
          type == "object"
          and (keys | sort) == (["applicationKey", "applicationKeyId"] | sort)
          and (.applicationKeyId | type == "string" and length > 0)
          and (.applicationKey | type == "string" and length > 0)
        ' "$credential_file" >/dev/null || fail 'Credential file must contain exactly applicationKeyId and applicationKey.'
        B2_RETENTION_APPLICATION_KEY_ID="$(jq -er '.applicationKeyId' "$credential_file")"
        B2_RETENTION_APPLICATION_KEY="$(jq -er '.applicationKey' "$credential_file")"
    else
        [ -n "$direct_id" ] && [ -n "$direct_key" ] ||
            fail 'Complete B2 retention credentials are required.'
        B2_RETENTION_APPLICATION_KEY_ID="$direct_id"
        B2_RETENTION_APPLICATION_KEY="$direct_key"
    fi
}

for command_name in curl jq; do
    command -v "$command_name" >/dev/null 2>&1 || fail "Required command is unavailable: ${command_name}."
done

while [ "$#" -gt 0 ]; do
    case "$1" in
        --apply)
            [ "$APPLY" = false ] || fail '--apply may only be specified once.'
            APPLY=true
            shift
            ;;
        --expected-count)
            [ "$#" -ge 2 ] || fail '--expected-count requires a value.'
            EXPECTED_COUNT="$2"
            shift 2
            ;;
        --bucket)
            [ "$#" -ge 2 ] || fail '--bucket requires a value.'
            BUCKET_NAME="$2"
            shift 2
            ;;
        --legacy-root-set)
            [ "$#" -ge 2 ] || fail '--legacy-root-set requires a value.'
            [[ "$2" =~ ^(scheduled_|predeploy_)?[0-9]{8}_[0-9]{6}$ ]] ||
                fail '--legacy-root-set requires one exact backup set ID.'
            [[ "$LEGACY_ROOT_SET_IDS_DELIMITED" != *"|${2}|"* ]] ||
                fail '--legacy-root-set may not repeat the same set ID.'
            LEGACY_ROOT_SET_IDS_DELIMITED="${LEGACY_ROOT_SET_IDS_DELIMITED}|${2}|"
            shift 2
            ;;
        --evidence)
            [ "$#" -ge 2 ] || fail '--evidence requires a value.'
            EVIDENCE_PATH="$2"
            shift 2
            ;;
        --help|-h)
            usage
            exit 0
            ;;
        *)
            fail "Unknown argument: $1"
            ;;
    esac
done

load_bucket_from_dotenv

[[ "$BUCKET_NAME" =~ ^[A-Za-z0-9-]{6,63}$ ]] || fail 'A valid exact B2 bucket name is required.'
[[ "$EXPECTED_COUNT" =~ ^[1-9][0-9]*$ ]] || fail 'An explicit positive expected ciphertext count is required.'
(( EXPECTED_COUNT % 2 == 0 )) || fail 'Expected ciphertext count must contain complete DB/uploads pairs.'

if [ "$APPLY" = true ] && [ "${B2_RETENTION_CUTOVER_APPROVED:-false}" != true ]; then
    fail 'Mutation approval is missing; set B2_RETENTION_CUTOVER_APPROVED=true with --apply.'
fi
if [ "$APPLY" = true ] && [ -z "$EVIDENCE_PATH" ]; then
    fail 'Apply mode requires a durable owner-only --evidence destination.'
fi

if [ -n "$EVIDENCE_PATH" ]; then
    local_mode=""
    local_owner=""
    current_uid="$(id -u)"
    [ ! -e "$EVIDENCE_PATH" ] && [ ! -L "$EVIDENCE_PATH" ] || fail 'Evidence path already exists or is a symlink.'
    EVIDENCE_PARENT="$(dirname "$EVIDENCE_PATH")"
    [ -d "$EVIDENCE_PARENT" ] && [ ! -L "$EVIDENCE_PARENT" ] || fail 'Evidence parent must be a real directory.'
    read -r local_mode local_owner < <(file_mode_and_owner "$EVIDENCE_PARENT")
    [ "$local_owner" = "$current_uid" ] || fail 'Evidence parent must be owned by the current user.'
    (( (8#$local_mode & 8#200) != 0 )) || fail 'Evidence parent must be writable by its owner.'
    (( (8#$local_mode & 8#022) == 0 )) || fail 'Evidence parent must not be writable by group or others.'
    EVIDENCE_STAGING_PATH="$(mktemp "${EVIDENCE_PARENT}/.neryth-b2-retention-evidence.XXXXXX")" ||
        fail 'Evidence publication could not be reserved before provider access.'
    chmod 600 "$EVIDENCE_STAGING_PATH" || fail 'Evidence publication reservation could not be secured.'
fi

load_credentials

TEMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/neryth-b2-retention.XXXXXX")"
chmod 700 "$TEMP_DIR"
for temp_file in \
    netrc auth.json authorization.headers request.json response.json \
    bucket.json inventory-before.jsonl inventory-after.jsonl targets.json evidence.json legacy-root-sets.json; do
    : > "${TEMP_DIR}/${temp_file}"
    chmod 600 "${TEMP_DIR}/${temp_file}"
done

if [ -n "$LEGACY_ROOT_SET_IDS_DELIMITED" ]; then
    printf '%s' "$LEGACY_ROOT_SET_IDS_DELIMITED" |
        jq -Rsc 'split("|") | map(select(length > 0))' > "${TEMP_DIR}/legacy-root-sets.json"
else
    printf '[]\n' > "${TEMP_DIR}/legacy-root-sets.json"
fi

printf 'machine api.backblazeb2.com\nlogin %s\npassword %s\n' \
    "$B2_RETENTION_APPLICATION_KEY_ID" "$B2_RETENTION_APPLICATION_KEY" > "${TEMP_DIR}/netrc"
unset B2_RETENTION_APPLICATION_KEY_ID B2_RETENTION_APPLICATION_KEY

if [ "$APPLY" = true ]; then
    command -v flock >/dev/null 2>&1 || fail 'Required command is unavailable: flock.'
    BACKUP_DIR="${B2_RETENTION_BACKUP_DIR:-${PROJECT_DIR}/backups}"
    if [ -L "$BACKUP_DIR" ] || { [ -e "$BACKUP_DIR" ] && [ ! -d "$BACKUP_DIR" ]; }; then
        fail 'Backup lock path must be a real directory, not a symlink or non-directory.'
    fi
    mkdir -p -- "$BACKUP_DIR"
    chmod 700 "$BACKUP_DIR"
    exec 8>"${BACKUP_DIR}/.backup.lock"
    flock -n 8 || fail 'Another backup or retention cutover holds .backup.lock.'
fi

curl_status="$(curl -q -sS --connect-timeout 10 --max-time 30 --retry 2 \
    -o "${TEMP_DIR}/auth.json" -w '%{http_code}' \
    --netrc-file "${TEMP_DIR}/netrc" \
    'https://api.backblazeb2.com/b2api/v4/b2_authorize_account')" ||
    fail 'B2 account authorization request failed.'
[ "$curl_status" = 200 ] || fail 'B2 account authorization was rejected.'

API_URL="$(jq -er '.apiInfo.storageApi.apiUrl' "${TEMP_DIR}/auth.json")" || fail 'Authorization response has no API URL.'
ACCOUNT_ID="$(jq -er '.accountId' "${TEMP_DIR}/auth.json")" || fail 'Authorization response has no account ID.'
AUTHORIZATION_TOKEN="$(jq -er '.authorizationToken' "${TEMP_DIR}/auth.json")" || fail 'Authorization response has no token.'
case "$API_URL" in
    https://api*.backblazeb2.com) ;;
    *) fail 'Authorization response returned an unexpected API host.' ;;
esac

if ! jq -e --arg bucket "$BUCKET_NAME" --argjson required "$REQUIRED_CAPABILITIES_JSON" '
    .apiInfo.storageApi.allowed as $allowed
    | ($allowed.buckets | type == "array" and length == 1)
      and ($allowed.buckets[0].id | type == "string" and length > 0)
      and $allowed.buckets[0].name == $bucket
      and ($allowed | has("namePrefix"))
      and (($allowed.namePrefix == null) or ($allowed.namePrefix == ""))
      and ($allowed.capabilities | type == "array")
      and (($allowed.capabilities | sort) == ($required | sort))
      and (($allowed.capabilities | length) == ($allowed.capabilities | unique | length))
' "${TEMP_DIR}/auth.json" >/dev/null; then
    fail 'Application key is not exact bucket-scoped retention-only least privilege.'
fi
BUCKET_ID="$(jq -er '.apiInfo.storageApi.allowed.buckets[0].id' "${TEMP_DIR}/auth.json")"

printf 'Authorization: %s\nContent-Type: application/json\n' "$AUTHORIZATION_TOKEN" > "${TEMP_DIR}/authorization.headers"
unset AUTHORIZATION_TOKEN
rm -f -- "${TEMP_DIR}/netrc"

api_post() {
    local endpoint="$1"
    local request_file="$2"
    local response_file="$3"
    local retry_count="$4"
    local status

    status="$(curl -q -sS --connect-timeout 10 --max-time 45 --retry "$retry_count" \
        -o "$response_file" -w '%{http_code}' \
        --header "@${TEMP_DIR}/authorization.headers" \
        --data-binary "@${request_file}" \
        "${API_URL}/b2api/v4/${endpoint}")" || return 1
    [ "$status" = 200 ]
}

jq -n --arg accountId "$ACCOUNT_ID" --arg bucketName "$BUCKET_NAME" \
    '{accountId: $accountId, bucketName: $bucketName}' > "${TEMP_DIR}/request.json"
api_post b2_list_buckets "${TEMP_DIR}/request.json" "${TEMP_DIR}/bucket.json" 2 ||
    fail 'Exact bucket policy lookup failed.'

if ! jq -e --arg bucketName "$BUCKET_NAME" --arg bucketId "$BUCKET_ID" '
    (.buckets | type == "array" and length == 1)
    and (.buckets[0] as $bucket
      | $bucket.bucketId == $bucketId
      and $bucket.bucketName == $bucketName
      and $bucket.bucketType == "allPrivate"
      and $bucket.fileLockConfiguration.isClientAuthorizedToRead == true
      and $bucket.fileLockConfiguration.value.isFileLockEnabled == true
      and $bucket.fileLockConfiguration.value.defaultRetention.mode == "governance"
      and $bucket.fileLockConfiguration.value.defaultRetention.period.unit == "days"
      and $bucket.fileLockConfiguration.value.defaultRetention.period.duration == 90)
' "${TEMP_DIR}/bucket.json" >/dev/null; then
    fail 'Bucket must be the exact private bucket with Object Lock and Governance 90-day default retention.'
fi

enumerate_all_versions() {
    local destination="$1"
    local start_name=""
    local start_id=""
    local next_name next_id cursor
    local seen_cursors="|"
    local page=0

    : > "$destination"
    while :; do
        page=$((page + 1))
        [ "$page" -le 100000 ] || fail 'File version pagination exceeded the safety limit.'
        if [ -n "$start_name" ]; then
            jq -n --arg bucketId "$BUCKET_ID" --arg startFileName "$start_name" --arg startFileId "$start_id" \
                '{bucketId: $bucketId, maxFileCount: 1000, startFileName: $startFileName, startFileId: $startFileId}' \
                > "${TEMP_DIR}/request.json"
        else
            jq -n --arg bucketId "$BUCKET_ID" \
                '{bucketId: $bucketId, maxFileCount: 1000}' > "${TEMP_DIR}/request.json"
        fi
        api_post b2_list_file_versions "${TEMP_DIR}/request.json" "${TEMP_DIR}/response.json" 2 ||
            fail 'File version inventory request failed.'
        jq -e '
          type == "object"
          and (.files | type == "array" and length <= 1000)
          and (((.nextFileName == null) and (.nextFileId == null))
            or ((.nextFileName | type == "string" and length > 0)
              and (.nextFileId | type == "string" and length > 0)))
        ' "${TEMP_DIR}/response.json" >/dev/null || fail 'File version pagination response is malformed.'
        jq -c '.files[]' "${TEMP_DIR}/response.json" >> "$destination"
        next_name="$(jq -r '.nextFileName // empty' "${TEMP_DIR}/response.json")"
        next_id="$(jq -r '.nextFileId // empty' "${TEMP_DIR}/response.json")"
        if [ -z "$next_name" ]; then
            break
        fi
        cursor="${next_name}"$'\t'"${next_id}"
        [[ "$seen_cursors" != *"|${cursor}|"* ]] || fail 'File version pagination repeated a cursor.'
        seen_cursors="${seen_cursors}${cursor}|"
        start_name="$next_name"
        start_id="$next_id"
    done
}

validate_and_select_targets() {
    local inventory="$1"
    local targets_output="$2"
    local target_count

    jq -s -e 'any(.[]; .action == "hide") | not' "$inventory" >/dev/null ||
        fail 'Inventory contains a hide marker; current-version selection is ambiguous.'
    jq -s -e --arg bucketId "$BUCKET_ID" '
      all(.[];
        type == "object"
        and .bucketId == $bucketId
        and .action == "upload"
        and (.fileId | type == "string" and test("^[A-Za-z0-9_-]{10,200}$"))
        and (.fileName | type == "string" and length >= 1 and length <= 1024)
        and (.fileName | test("^[A-Za-z0-9][A-Za-z0-9._/-]*$"))
        and (.fileName | split("/") | all(. != "" and . != "." and . != ".."))
        and (.fileRetention.isClientAuthorizedToRead == true)
        and (.fileRetention.value | type == "object")
        and (((.fileRetention.value.mode == null)
              and (.fileRetention.value.retainUntilTimestamp == null))
          or ((.fileRetention.value.mode == "governance")
              and (.fileRetention.value.retainUntilTimestamp
                | type == "number" and floor == . and . >= 0)))
      )
    ' "$inventory" >/dev/null || fail 'Inventory contains a malformed, unauthorized, or unsupported file version.'

    jq -s -e --slurpfile legacyRootSets "${TEMP_DIR}/legacy-root-sets.json" '
      def is_legacy_root_target($name; $sets):
        any($sets[]; . as $set
          | $name == ("db_" + $set + ".dump.gpg")
            or $name == ("uploads_" + $set + ".tar.gz.gpg"));
      all(.[];
        (.fileName | endswith(".gpg") | not)
        or (.fileName | test("^(db/db_(scheduled_|predeploy_)?[0-9]{8}_[0-9]{6}\\.dump\\.gpg|uploads/uploads_(scheduled_|predeploy_)?[0-9]{8}_[0-9]{6}\\.tar\\.gz\\.gpg)$"))
        or is_legacy_root_target(.fileName; $legacyRootSets[0]))
    ' "$inventory" >/dev/null || fail 'Inventory contains an unexpected ciphertext target path.'

    jq -s --argjson requested "$RETAIN_UNTIL_MS" '
      [ .[]
        | select(.fileName | endswith(".gpg"))
        | . as $file
        | if (.fileName | startswith("db/")) then
            (.fileName | capture("^db/db_(?<setId>(scheduled_|predeploy_)?[0-9]{8}_[0-9]{6})\\.dump\\.gpg$")
              | {setId, kind: "db", legacyRoot: false})
          elif (.fileName | startswith("uploads/")) then
            (.fileName | capture("^uploads/uploads_(?<setId>(scheduled_|predeploy_)?[0-9]{8}_[0-9]{6})\\.tar\\.gz\\.gpg$")
              | {setId, kind: "uploads", legacyRoot: false})
          elif (.fileName | startswith("db_")) then
            (.fileName | capture("^db_(?<setId>(scheduled_|predeploy_)?[0-9]{8}_[0-9]{6})\\.dump\\.gpg$")
              | {setId, kind: "db", legacyRoot: true})
          else
            (.fileName | capture("^uploads_(?<setId>(scheduled_|predeploy_)?[0-9]{8}_[0-9]{6})\\.tar\\.gz\\.gpg$")
              | {setId, kind: "uploads", legacyRoot: true})
          end
        | . + {
            fileName: $file.fileName,
            fileId: $file.fileId,
            currentMode: $file.fileRetention.value.mode,
            currentRetainUntilTimestamp: $file.fileRetention.value.retainUntilTimestamp,
            desiredRetainUntilTimestamp:
              (if (($file.fileRetention.value.retainUntilTimestamp // 0) > $requested)
               then $file.fileRetention.value.retainUntilTimestamp else $requested end)
          }
      ] | sort_by(.setId, .kind)
    ' "$inventory" > "$targets_output"

    target_count="$(jq 'length' "$targets_output")"
    [ "$target_count" -eq "$EXPECTED_COUNT" ] || fail 'Ciphertext target count does not match the explicit expected count.'
    jq -e '
      (map(.fileName) | length == (unique | length))
      and (map(.fileId) | length == (unique | length))
      and (group_by(.setId)
        | all(.[];
            length == 2
            and (map(.kind) | sort) == ["db", "uploads"]
            and (map(.fileName) | length == (unique | length))))
    ' "$targets_output" >/dev/null || fail 'Ciphertext inventory has duplicate versions or incomplete DB/uploads pairs.'
}

publish_evidence() {
    local source_path="$1"
    if [ -n "$EVIDENCE_PATH" ]; then
        [ -n "$EVIDENCE_STAGING_PATH" ] && [ -f "$EVIDENCE_STAGING_PATH" ] && [ ! -L "$EVIDENCE_STAGING_PATH" ] || return 1
        cp "$source_path" "$EVIDENCE_STAGING_PATH" || return 1
        chmod 600 "$EVIDENCE_STAGING_PATH" || return 1
        # A hard link is an atomic, no-clobber publication on the same filesystem.
        # If another path (including a symlink) appears after validation, ln fails.
        ln -- "$EVIDENCE_STAGING_PATH" "$EVIDENCE_PATH" || return 1
        rm -f -- "$EVIDENCE_STAGING_PATH" || return 1
        EVIDENCE_STAGING_PATH=""
    fi
    cat "$source_path"
}

emit_failure_evidence() {
    local reason="$1"
    local failed_path="$2"
    local mutation_applied=false
    local mutation_may_have_occurred=false

    FAILURE_EVIDENCE_EMITTED=true
    [ "$MUTATION_SUCCEEDED_COUNT" -gt 0 ] && mutation_applied=true
    [ "$MUTATION_ATTEMPTED_COUNT" -gt 0 ] && mutation_may_have_occurred=true
    jq -n \
        --arg bucketName "${BUCKET_NAME:-}" \
        --arg bucketId "${BUCKET_ID:-}" \
        --arg failureReason "$reason" \
        --arg failedPath "$failed_path" \
        --argjson invocationTimestamp "${INVOCATION_MS:-0}" \
        --argjson requestedRetainUntilTimestamp "${RETAIN_UNTIL_MS:-0}" \
        --argjson expectedCount "$EXPECTED_COUNT" \
        --argjson verifiedCount "$VERIFIED_COUNT" \
        --argjson mutationAttemptedCount "$MUTATION_ATTEMPTED_COUNT" \
        --argjson mutationSucceededCount "$MUTATION_SUCCEEDED_COUNT" \
        --argjson skippedCount "$SKIPPED_COUNT" \
        --argjson mutationApplied "$mutation_applied" \
        --argjson mutationMayHaveOccurred "$mutation_may_have_occurred" \
        --slurpfile targets "${TEMP_DIR}/targets.json" \
        --slurpfile legacyRootSetIds "${TEMP_DIR}/legacy-root-sets.json" '
      {
        version: 1,
        operation: "existing_b2_ciphertext_retention_cutover",
        status: "failed",
        failureReason: $failureReason,
        failedPath: (if $failedPath == "" then null else $failedPath end),
        bucketName: $bucketName,
        bucketId: $bucketId,
        requestedAtTimestamp: $invocationTimestamp,
        requestedRetainUntilTimestamp: $requestedRetainUntilTimestamp,
        retention: {mode: "governance", days: 90},
        expectedCount: $expectedCount,
        targetCount: ($targets[0] | length),
        verifiedCount: $verifiedCount,
        mutationAttemptedCount: $mutationAttemptedCount,
        mutationSucceededCount: $mutationSucceededCount,
        skippedCount: $skippedCount,
        applyRequested: true,
        legacyRootSetIds: $legacyRootSetIds[0],
        mutationApplied: $mutationApplied,
        mutationMayHaveOccurred: $mutationMayHaveOccurred,
        targetPaths: ($targets[0] | map(.fileName))
      }
    ' > "${TEMP_DIR}/evidence.json" || return 1
    publish_evidence "${TEMP_DIR}/evidence.json"
}

INVOCATION_MS=$(( $(date +%s) * 1000 ))
RETAIN_UNTIL_MS=$(( INVOCATION_MS + RETENTION_DAYS * 86400000 ))

enumerate_all_versions "${TEMP_DIR}/inventory-before.jsonl"
validate_and_select_targets "${TEMP_DIR}/inventory-before.jsonl" "${TEMP_DIR}/targets.json"

if [ "$APPLY" = true ]; then
    MUTATION_PHASE_STARTED=true
    while IFS=$'\t' read -r file_name file_id retain_until current_mode current_retain_until; do
        CURRENT_FAILURE_PATH="$file_name"
        if [ "$current_mode" = governance ] &&
           [[ "$current_retain_until" =~ ^[0-9]+$ ]] &&
           [ "$current_retain_until" -ge "$RETAIN_UNTIL_MS" ]; then
            SKIPPED_COUNT=$((SKIPPED_COUNT + 1))
            continue
        fi
        MUTATION_ATTEMPTED_COUNT=$((MUTATION_ATTEMPTED_COUNT + 1))
        jq -n --arg fileName "$file_name" --arg fileId "$file_id" --argjson retainUntilTimestamp "$retain_until" '
          {fileName: $fileName, fileId: $fileId,
           fileRetention: {mode: "governance", retainUntilTimestamp: $retainUntilTimestamp}}
        ' > "${TEMP_DIR}/request.json"
        api_post b2_update_file_retention "${TEMP_DIR}/request.json" "${TEMP_DIR}/response.json" 0 ||
            fail "Retention update failed after ${MUTATION_ATTEMPTED_COUNT} attempt(s); some earlier files may already be retained."
        jq -e --arg fileName "$file_name" --arg fileId "$file_id" --argjson retainUntilTimestamp "$retain_until" '
          .fileName == $fileName
          and .fileId == $fileId
          and ((.fileRetention.value // .fileRetention).mode == "governance")
          and ((.fileRetention.value // .fileRetention).retainUntilTimestamp == $retainUntilTimestamp)
        ' "${TEMP_DIR}/response.json" >/dev/null ||
            fail "Retention update response failed exact verification after ${MUTATION_ATTEMPTED_COUNT} attempt(s)."
        MUTATION_SUCCEEDED_COUNT=$((MUTATION_SUCCEEDED_COUNT + 1))
    done < <(jq -r '.[] | [.fileName, .fileId, .desiredRetainUntilTimestamp, (.currentMode // ""), (.currentRetainUntilTimestamp // "")] | @tsv' "${TEMP_DIR}/targets.json")

    CURRENT_FAILURE_PATH=""

    enumerate_all_versions "${TEMP_DIR}/inventory-after.jsonl"
    validate_and_select_targets "${TEMP_DIR}/inventory-after.jsonl" "${TEMP_DIR}/response.json"
else
    cp "${TEMP_DIR}/inventory-before.jsonl" "${TEMP_DIR}/inventory-after.jsonl"
fi

if [ "$APPLY" = true ]; then
    VERIFIED_COUNT="$(jq -n \
      --slurpfile before "${TEMP_DIR}/targets.json" \
      --slurpfile after "${TEMP_DIR}/response.json" '
        ($before[0]) as $expected | ($after[0]) as $actual
        | [ $expected[] as $wanted
            | $actual[]
            | select(.fileName == $wanted.fileName
              and .fileId == $wanted.fileId
              and .currentMode == "governance"
              and .currentRetainUntilTimestamp == $wanted.desiredRetainUntilTimestamp)
          ] | length
      ')"
else
    VERIFIED_COUNT="$(jq --argjson requested "$RETAIN_UNTIL_MS" '
      [ .[] | select(.currentMode == "governance"
        and (.currentRetainUntilTimestamp // 0) >= $requested) ] | length
    ' "${TEMP_DIR}/targets.json")"
fi

if [ "$APPLY" = true ] && [ "$VERIFIED_COUNT" -ne "$EXPECTED_COUNT" ]; then
    fail 'Retention readback did not verify every exact current file ID and timestamp.'
fi

INVENTORY_VERSION_COUNT="$(wc -l < "${TEMP_DIR}/inventory-before.jsonl" | tr -d ' ')"
APPLY_REQUESTED_JSON=false
[ "$APPLY" = true ] && APPLY_REQUESTED_JSON=true
MUTATION_JSON=false
[ "$MUTATION_SUCCEEDED_COUNT" -gt 0 ] && MUTATION_JSON=true
jq -n \
    --arg bucketName "$BUCKET_NAME" \
    --arg bucketId "$BUCKET_ID" \
    --argjson invocationTimestamp "$INVOCATION_MS" \
    --argjson requestedRetainUntilTimestamp "$RETAIN_UNTIL_MS" \
    --argjson expectedCount "$EXPECTED_COUNT" \
    --argjson inventoryVersionCount "$INVENTORY_VERSION_COUNT" \
    --argjson verifiedCount "$VERIFIED_COUNT" \
    --argjson mutationAttemptedCount "$MUTATION_ATTEMPTED_COUNT" \
    --argjson mutationSucceededCount "$MUTATION_SUCCEEDED_COUNT" \
    --argjson skippedCount "$SKIPPED_COUNT" \
    --argjson applyRequested "$APPLY_REQUESTED_JSON" \
    --argjson mutationApplied "$MUTATION_JSON" \
    --slurpfile targets "${TEMP_DIR}/targets.json" \
    --slurpfile legacyRootSetIds "${TEMP_DIR}/legacy-root-sets.json" '
  {
    version: 1,
    operation: "existing_b2_ciphertext_retention_cutover",
    status: "verified",
    bucketName: $bucketName,
    bucketId: $bucketId,
    requestedAtTimestamp: $invocationTimestamp,
    requestedRetainUntilTimestamp: $requestedRetainUntilTimestamp,
    retention: {mode: "governance", days: 90},
    expectedCount: $expectedCount,
    inventoryVersionCount: $inventoryVersionCount,
    targetCount: ($targets[0] | length),
    verifiedCount: $verifiedCount,
    mutationAttemptedCount: $mutationAttemptedCount,
    mutationSucceededCount: $mutationSucceededCount,
    skippedCount: $skippedCount,
    applyRequested: $applyRequested,
    legacyRootSetIds: $legacyRootSetIds[0],
    mutationApplied: $mutationApplied,
    targetPaths: ($targets[0] | map(.fileName))
  }
' > "${TEMP_DIR}/evidence.json"

publish_evidence "${TEMP_DIR}/evidence.json" || fail 'Machine-readable evidence could not be published.'
MUTATION_PHASE_STARTED=false
