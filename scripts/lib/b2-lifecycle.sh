#!/bin/bash

# Verify the complete immutable off-site contract before an upload is allowed.
# These helpers never mutate the provider and never print credential material.
b2_rclone_contract_suffix_is_policy_relevant() {
    case "${1:-}" in
        TYPE|ACCOUNT|KEY|HARD_DELETE|ENDPOINT|DOWNLOAD_URL|TEST_MODE|\
        VERSIONS|VERSION_AT|LIFECYCLE|SSE_CUSTOMER_ALGORITHM|SSE_CUSTOMER_KEY|\
        SSE_CUSTOMER_KEY_BASE64|SSE_CUSTOMER_KEY_MD5|DISABLE_CHECKSUM|ENCODING)
            return 0
            ;;
    esac
    return 1
}

rclone_global_contract_suffix_is_policy_relevant() {
    case "${1:-}" in
        DRY_RUN|NO_CHECK_DEST|NO_CHECK_CERTIFICATE|\
        IGNORE_EXISTING|IGNORE_CHECKSUM|IGNORE_SIZE|SIZE_ONLY|\
        FILTER|FILTER_FROM|INCLUDE|INCLUDE_FROM|EXCLUDE|EXCLUDE_FROM|\
        EXCLUDE_IF_PRESENT|FILES_FROM|FILES_FROM_RAW|DELETE_EXCLUDED|\
        MIN_SIZE|MAX_SIZE|MIN_AGE|MAX_AGE|HASH_FILTER|MAX_DEPTH|\
        METADATA_INCLUDE|METADATA_INCLUDE_FROM|METADATA_EXCLUDE|\
        METADATA_EXCLUDE_FROM|METADATA_FILTER|METADATA_FILTER_FROM|\
        COMPARE_DEST|COPY_DEST|BACKUP_DIR|SUFFIX|SUFFIX_KEEP_EXTENSION|\
        UPDATE|NO_UPDATE_MODTIME|NO_UPDATE_DIR_MODTIME|NO_TRAVERSE|\
        IMMUTABLE|INPLACE|INTERACTIVE|OFFLINE|IGNORE_TIMES|FIX_CASE|NAME_TRANSFORM|\
        NO_UNICODE_NORMALIZATION|REFRESH_TIMES|DISABLE|\
        DUMP|DUMP_AUTH|DUMP_HEADERS|DUMP_BODIES|DUMP_REQUESTS|DUMP_RESPONSES|\
        CA_CERT|CLIENT_CERT|CLIENT_KEY|CLIENT_PASS|\
        HEADER|HEADER_UPLOAD|HEADER_DOWNLOAD)
            return 0
            ;;
    esac
    return 1
}

rclone_environment_override_is_policy_relevant() {
    local variable_name="${1:-}"
    local environment_remote="${2:-}"
    local normalized_environment_remote="${3:-}"
    local suffix nested_suffix

    case "$variable_name" in
        RCLONE_CONFIG)
            return 0
            ;;
        RCLONE_B2_*)
            suffix=${variable_name#RCLONE_B2_}
            b2_rclone_contract_suffix_is_policy_relevant "$suffix"
            return
            ;;
        RCLONE_CONFIG_"${environment_remote}"_*)
            suffix=${variable_name#RCLONE_CONFIG_"${environment_remote}"_}
            ;;
        RCLONE_CONFIG_"${normalized_environment_remote}"_*)
            suffix=${variable_name#RCLONE_CONFIG_"${normalized_environment_remote}"_}
            ;;
        RCLONE_*)
            suffix=${variable_name#RCLONE_}
            if b2_rclone_contract_suffix_is_policy_relevant "$suffix" \
                || rclone_global_contract_suffix_is_policy_relevant "$suffix"; then
                return 0
            fi
            return 1
            ;;
        *)
            return 1
            ;;
    esac

    if b2_rclone_contract_suffix_is_policy_relevant "$suffix"; then
        return 0
    fi
    case "$suffix" in
        GLOBAL_*|OVERRIDE_*) nested_suffix=${suffix#*_} ;;
        GLOBAL.*|OVERRIDE.*) nested_suffix=${suffix#*.} ;;
        *) return 1 ;;
    esac
    if rclone_global_contract_suffix_is_policy_relevant "$nested_suffix" \
        || b2_rclone_contract_suffix_is_policy_relevant "$nested_suffix"; then
        return 0
    fi
    case "$nested_suffix" in
        B2_*) b2_rclone_contract_suffix_is_policy_relevant "${nested_suffix#B2_}" ;;
        *) return 1 ;;
    esac
}

rclone_config_contains_policy_global_override() {
    local config_key suffix normalized_suffix

    while IFS= read -r config_key; do
        case "$config_key" in
            global.*|override.*)
                suffix=${config_key#*.}
                normalized_suffix=$(printf '%s' "$suffix" | tr '[:lower:].-' '[:upper:]__')
                if rclone_global_contract_suffix_is_policy_relevant "$normalized_suffix" \
                    || b2_rclone_contract_suffix_is_policy_relevant "$normalized_suffix"; then
                    return 0
                fi
                case "$normalized_suffix" in
                    B2_*)
                        if b2_rclone_contract_suffix_is_policy_relevant "${normalized_suffix#B2_}"; then
                            return 0
                        fi
                        ;;
                esac
                ;;
        esac
    done
    return 1
}

require_safe_b2_rclone_environment() {
    local remote_name="${1:-}"
    local environment_remote normalized_environment_remote variable_name

    [[ "$remote_name" =~ ^[A-Za-z0-9_-]+$ ]] || {
        echo "⚠️  Immutable B2 policy rejected: unsafe rclone remote name." >&2
        return 1
    }
    # rclone documents remote-specific environment configuration only for names
    # convertible to letters, digits, and underscores. Reject both the literal
    # uppercase spelling and the shell-safe hyphen-to-underscore spelling so a
    # hyphenated remote cannot bypass this guard across rclone versions.
    environment_remote=$(printf '%s' "$remote_name" | tr '[:lower:]' '[:upper:]')
    normalized_environment_remote=$(printf '%s' "$remote_name" | tr '[:lower:]-' '[:upper:]_')

    # Backend and named-remote options override the pinned config at runtime.
    # Reject only suffixes that alter identity, transport, object mapping,
    # retention/version, confidentiality, or transfer-integrity semantics.
    # Unrelated observability and performance tuning remains allowed.
    while IFS='=' read -r variable_name _; do
        if rclone_environment_override_is_policy_relevant \
            "$variable_name" "$environment_remote" "$normalized_environment_remote"; then
            echo "⚠️  Immutable B2 policy rejected: an rclone environment override changes the effective remote contract." >&2
            return 1
        fi
    done < <(env)
}

pin_b2_rclone_contract() (
    set -euo pipefail
    umask 077

    local remote_name="${1:-}"
    local output_path="${2:-}"
    local output_directory temporary_path section_count

    temporary_path=''
    cleanup_rclone_contract_snapshot() {
        if [ -n "$temporary_path" ]; then
            rm -f -- "$temporary_path"
        fi
    }
    trap cleanup_rclone_contract_snapshot EXIT
    trap 'cleanup_rclone_contract_snapshot; exit 129' HUP
    trap 'cleanup_rclone_contract_snapshot; exit 130' INT
    trap 'cleanup_rclone_contract_snapshot; exit 143' TERM

    require_safe_b2_rclone_environment "$remote_name" || return 1
    if [ -z "$output_path" ] || [ -e "$output_path" ] || [ -L "$output_path" ]; then
        echo "⚠️  Immutable B2 policy rejected: unsafe rclone contract snapshot path." >&2
        return 1
    fi
    output_directory=$(dirname -- "$output_path")
    if [ -L "$output_directory" ] || [ ! -d "$output_directory" ]; then
        echo "⚠️  Immutable B2 policy rejected: rclone snapshot directory is unsafe." >&2
        return 1
    fi
    temporary_path=$(mktemp "${output_path}.tmp.XXXXXX")
    chmod 600 "$temporary_path"
    if ! command rclone config show "$remote_name" > "$temporary_path" 2>/dev/null; then
        echo "⚠️  Immutable B2 policy rejected: rclone contract snapshot failed." >&2
        return 1
    fi
    section_count=$(awk '/^\[[^]]+\]$/ { count += 1 } END { print count + 0 }' "$temporary_path")
    if [ "$section_count" -ne 1 ] \
        || ! grep -Fxq "[${remote_name}]" "$temporary_path"; then
        echo "⚠️  Immutable B2 policy rejected: rclone snapshot is not one exact named remote." >&2
        return 1
    fi
    if ! mv -n -- "$temporary_path" "$output_path" || [ -e "$temporary_path" ]; then
        echo "⚠️  Immutable B2 policy rejected: rclone snapshot destination appeared concurrently." >&2
        return 1
    fi
    temporary_path=''
    chmod 600 "$output_path"
    trap - EXIT HUP INT TERM
)

# Refuse a write before Backblaze storage can cross the operator-approved
# zero-cost ceiling. `--b2-versions` is deliberate: hidden and historical
# versions are billable too, so counting only current objects would be a
# false-green budget check.
assert_b2_remote_storage_budget() (
    set -euo pipefail

    local remote_name="${1:-}"
    local bucket_name="${2:-}"
    local contract_config_path="${3:-}"
    local budget_bytes="${4:-}"
    shift 4 || return 2
    local remote_size current_bytes incoming_bytes=0 artifact artifact_bytes

    [[ "$budget_bytes" =~ ^[1-9][0-9]*$ ]] \
        && [ "$budget_bytes" -le 10000000000 ] || {
        echo "⚠️  B2 storage budget must be a positive byte limit no greater than the 10 GB free allowance." >&2
        return 1
    }
    [ "$#" -gt 0 ] || {
        echo "⚠️  B2 storage budget requires at least one prospective artifact." >&2
        return 1
    }
    require_safe_b2_rclone_environment "$remote_name" || return 1
    if [ -L "$contract_config_path" ] || [ ! -f "$contract_config_path" ]; then
        echo "⚠️  B2 storage budget rejected an unsafe pinned rclone contract." >&2
        return 1
    fi
    command -v jq >/dev/null 2>&1 && command -v rclone >/dev/null 2>&1 || {
        echo "⚠️  B2 storage budget requires jq and rclone." >&2
        return 1
    }

    for artifact in "$@"; do
        if [ -L "$artifact" ] || [ ! -f "$artifact" ] || [ ! -s "$artifact" ]; then
            echo "⚠️  B2 storage budget rejected an unsafe prospective artifact." >&2
            return 1
        fi
        artifact_bytes=$(wc -c < "$artifact" | tr -d '[:space:]')
        [[ "$artifact_bytes" =~ ^[1-9][0-9]*$ ]] || return 1
        incoming_bytes=$((incoming_bytes + artifact_bytes))
    done

    remote_size=$(command rclone --config "$contract_config_path" \
        size --b2-versions "${remote_name}:${bucket_name}" --json) || {
        echo "⚠️  Cannot establish version-inclusive B2 storage usage." >&2
        return 1
    }
    current_bytes=$(jq -er '
      .bytes
      | select(type == "number" and . >= 0 and floor == .)
    ' <<< "$remote_size") || {
        echo "⚠️  B2 storage usage response was invalid." >&2
        return 1
    }
    [[ "$current_bytes" =~ ^[0-9]+$ ]] || return 1

    if [ $((current_bytes + incoming_bytes)) -gt "$budget_bytes" ]; then
        echo "⚠️  B2 off-site upload refused: version-inclusive storage plus this set exceeds the zero-cost budget." >&2
        return 1
    fi
    echo "✅ B2 version-inclusive storage remains within the zero-cost budget."
)

verify_b2_immutable_backup_policy() (
    set -euo pipefail

    local remote_name="$1"
    local bucket_name="$2"
    local current_retention_days="$3"
    local hidden_version_grace_days="$4"
    local contract_config_path="${5:-}"
    local application_storage_key_id="${6:-}"
    local netrc_file authorization_response authorization_header request_body bucket_response
    local remote_config application_key_id application_key api_url account_id authorization_token http_status
    local remote_type hard_delete versions endpoint download_url test_mode version_at lifecycle encoding
    local sse_algorithm sse_key sse_key_base64 sse_key_md5 disable_checksum
    local -a rclone_command=(command rclone)

    for command_name in rclone curl jq; do
        if ! command -v "$command_name" >/dev/null 2>&1; then
            echo "⚠️  Cannot verify immutable B2 policy: ${command_name} is unavailable."
            return 1
        fi
    done

    require_safe_b2_rclone_environment "$remote_name" || return 1

    if [ -n "$contract_config_path" ]; then
        if [ -L "$contract_config_path" ] || [ ! -f "$contract_config_path" ]; then
            echo "⚠️  Cannot verify immutable B2 policy: pinned rclone contract is unsafe."
            return 1
        fi
        rclone_command+=(--config "$contract_config_path")
    fi

    remote_config=$("${rclone_command[@]}" config show "$remote_name" 2>/dev/null) || {
        echo "⚠️  Cannot verify immutable B2 policy: rclone remote is unreadable."
        return 1
    }
    remote_type=$(printf '%s\n' "$remote_config" | awk -F ' = ' '$1 == "type" { print $2 }')
    hard_delete=$(printf '%s\n' "$remote_config" | awk -F ' = ' '$1 == "hard_delete" { print $2 }')
    versions=$(printf '%s\n' "$remote_config" | awk -F ' = ' '$1 == "versions" { print $2; exit }')
    endpoint=$(printf '%s\n' "$remote_config" | awk -F ' = ' '$1 == "endpoint" { print $2; exit }')
    download_url=$(printf '%s\n' "$remote_config" | awk -F ' = ' '$1 == "download_url" { print $2; exit }')
    test_mode=$(printf '%s\n' "$remote_config" | awk -F ' = ' '$1 == "test_mode" { print $2; exit }')
    version_at=$(printf '%s\n' "$remote_config" | awk -F ' = ' '$1 == "version_at" { print $2; exit }')
    lifecycle=$(printf '%s\n' "$remote_config" | awk -F ' = ' '$1 == "lifecycle" { print $2 }')
    sse_algorithm=$(printf '%s\n' "$remote_config" | awk -F ' = ' '$1 == "sse_customer_algorithm" { print $2; exit }')
    sse_key=$(printf '%s\n' "$remote_config" | awk -F ' = ' '$1 == "sse_customer_key" { print $2; exit }')
    sse_key_base64=$(printf '%s\n' "$remote_config" | awk -F ' = ' '$1 == "sse_customer_key_base64" { print $2; exit }')
    sse_key_md5=$(printf '%s\n' "$remote_config" | awk -F ' = ' '$1 == "sse_customer_key_md5" { print $2; exit }')
    disable_checksum=$(printf '%s\n' "$remote_config" | awk -F ' = ' '$1 == "disable_checksum" { print $2; exit }')
    encoding=$(printf '%s\n' "$remote_config" | awk -F ' = ' '$1 == "encoding" { print $2 }')
    if [ "$remote_type" != b2 ] || [ "$hard_delete" != false ]; then
        echo "⚠️  Immutable B2 policy rejected: remote must use type=b2 with explicit hard_delete=false."
        return 1
    fi
    if { [ -n "$versions" ] && [ "$versions" != false ]; } \
        || [ -n "$endpoint" ] || [ -n "$download_url" ] || [ -n "$test_mode" ] \
        || [ -n "$version_at" ] || [ -n "$sse_algorithm" ] || [ -n "$sse_key" ] \
        || [ -n "$sse_key_base64" ] || [ -n "$sse_key_md5" ] \
        || { [ -n "$disable_checksum" ] && [ "$disable_checksum" != false ]; } \
        || { [ -n "$lifecycle" ] && [ "$lifecycle" != 0 ]; } \
        || { [ -n "$encoding" ] && [ "$encoding" != 'Slash,BackSlash,Del,Ctl,InvalidUtf8,Dot' ]; } \
        || rclone_config_contains_policy_global_override < <(
            printf '%s\n' "$remote_config" | awk -F ' = ' 'NF >= 2 { print $1 }'
        ); then
        echo "⚠️  Immutable B2 policy rejected: endpoint, version, lifecycle, SSE-C, test, checksum, encoding, or global overrides are forbidden."
        return 1
    fi

    application_key_id=$(printf '%s\n' "$remote_config" | awk -F ' = ' '$1 == "account" { print $2; exit }')
    application_key=$(printf '%s\n' "$remote_config" | awk -F ' = ' '$1 == "key" { print $2; exit }')
    unset remote_config
    if [ -z "$application_key_id" ] || [ -z "$application_key" ]; then
        echo "⚠️  Cannot verify immutable B2 policy: native B2 credentials are incomplete."
        return 1
    fi
    if [ -n "$application_storage_key_id" ]; then
        if [[ "$application_storage_key_id" == *[[:space:]]* ]]; then
            echo "⚠️  Immutable B2 policy rejected: application storage credential identity is invalid." >&2
            return 1
        fi
        if [ "$application_key_id" = "$application_storage_key_id" ]; then
            echo "⚠️  Immutable B2 policy rejected: backup credential must differ from the application storage credential." >&2
            return 1
        fi
    fi
    unset application_storage_key_id

    netrc_file=$(mktemp)
    authorization_response=$(mktemp)
    authorization_header=$(mktemp)
    request_body=$(mktemp)
    bucket_response=$(mktemp)
    trap 'rm -f -- "$netrc_file" "$authorization_response" "$authorization_header" "$request_body" "$bucket_response"' EXIT
    chmod 600 "$netrc_file" "$authorization_response" "$authorization_header" "$request_body" "$bucket_response"

    printf 'machine api.backblazeb2.com\nlogin %s\npassword %s\n' \
        "$application_key_id" "$application_key" > "$netrc_file"
    unset application_key_id application_key

    http_status=$(command curl -q -sS --connect-timeout 10 --max-time 30 --retry 2 \
        -o "$authorization_response" -w '%{http_code}' \
        --netrc-file "$netrc_file" \
        'https://api.backblazeb2.com/b2api/v4/b2_authorize_account')
    if [ "$http_status" != 200 ]; then
        echo "⚠️  Cannot verify immutable B2 policy: account authorization failed."
        return 1
    fi

    api_url=$(jq -er '.apiInfo.storageApi.apiUrl' "$authorization_response") || return 1
    account_id=$(jq -er '.accountId' "$authorization_response") || return 1
    authorization_token=$(jq -er '.authorizationToken' "$authorization_response") || return 1
    case "$api_url" in
        https://api*.backblazeb2.com) ;;
        *) echo "⚠️  Cannot verify immutable B2 policy: provider returned an unexpected API host."; return 1 ;;
    esac

    if ! jq -e --arg bucket "$bucket_name" '
      .apiInfo.storageApi.allowed as $allowed
      | ($allowed.buckets | length) == 1
      and $allowed.buckets[0].name == $bucket
      and (($allowed.namePrefix // "") == "")
      and (($allowed.capabilities | sort)
        == (["listBuckets", "listFiles", "readFiles", "writeFiles", "readBucketRetentions", "readBucketEncryption"] | sort))
      and (($allowed.capabilities | length) == ($allowed.capabilities | unique | length))
    ' "$authorization_response" >/dev/null; then
        echo "⚠️  Immutable B2 policy rejected: key is not bucket-scoped least privilege."
        return 1
    fi

    printf 'Authorization: %s\nContent-Type: application/json\n' "$authorization_token" > "$authorization_header"
    unset authorization_token
    jq -n --arg accountId "$account_id" --arg bucketName "$bucket_name" \
        '{accountId: $accountId, bucketName: $bucketName}' > "$request_body"

    http_status=$(command curl -q -sS --connect-timeout 10 --max-time 30 --retry 2 \
        -o "$bucket_response" -w '%{http_code}' \
        --header "@${authorization_header}" \
        --data-binary "@${request_body}" \
        "${api_url}/b2api/v4/b2_list_buckets")
    if [ "$http_status" != 200 ]; then
        echo "⚠️  Cannot verify immutable B2 policy: bucket policy lookup failed."
        return 1
    fi

    if ! jq -e \
        --arg bucket "$bucket_name" \
        --argjson retain "$current_retention_days" \
        --argjson grace "$hidden_version_grace_days" '
      def overlaps($namespace; $rule_prefix):
        ($namespace | startswith($rule_prefix)) or ($rule_prefix | startswith($namespace));
      def covers($namespace; $rules):
        [$rules[]? | . as $rule | select($namespace | startswith($rule.fileNamePrefix))] | length > 0;
      def effective($namespace; $rules; $field):
        [$rules[]?
          | . as $rule
          | select(overlaps($namespace; $rule.fileNamePrefix))
          | $rule[$field]
          | select(. != null)] | min;
      def retention_days($period):
        if $period.unit == "days" then $period.duration
        elif $period.unit == "years" then ($period.duration * 365)
        else 0 end;
      (.buckets | length == 1)
      and (.buckets[0] as $bucket_data
        | $bucket_data.bucketName == $bucket
        and $bucket_data.bucketType == "allPrivate"
        and $bucket_data.defaultServerSideEncryption.isClientAuthorizedToRead == true
        and $bucket_data.defaultServerSideEncryption.value.mode == "SSE-B2"
        and $bucket_data.defaultServerSideEncryption.value.algorithm == "AES256"
        and $bucket_data.fileLockConfiguration.isClientAuthorizedToRead == true
        and $bucket_data.fileLockConfiguration.value.isFileLockEnabled == true
        and (["governance", "compliance"] | index($bucket_data.fileLockConfiguration.value.defaultRetention.mode) != null)
        and (retention_days($bucket_data.fileLockConfiguration.value.defaultRetention.period) >= $retain)
        and ($bucket_data.lifecycleRules as $rules
          | (["db/", "uploads/", "manifests/"]
              | all(. as $namespace | covers($namespace; $rules)))
          and (["db/", "uploads/", "manifests/"]
              | all(. as $namespace | effective($namespace; $rules; "daysFromUploadingToHiding") == $retain))
          and (["db/", "uploads/", "manifests/"]
              | all(. as $namespace | effective($namespace; $rules; "daysFromHidingToDeleting") == $grace))))
    ' "$bucket_response" >/dev/null; then
        echo "⚠️  Immutable B2 policy rejected: private encryption, Object Lock, or lifecycle contract is incomplete."
        return 1
    fi

    echo "✅ Immutable B2 backup policy verified (${current_retention_days}+${hidden_version_grace_days} days)."
)

# Read-only commissioning/preflight entrypoint. It snapshots one effective
# rclone remote owner-only, verifies the live B2 key/bucket policy, and removes
# the snapshot without uploading, deleting, or changing provider state.
verify_b2_backup_provider_contract() (
    set -euo pipefail
    umask 077

    local remote_name="${1:-}"
    local bucket_name="${2:-}"
    local current_retention_days="${3:-}"
    local hidden_version_grace_days="${4:-}"
    local application_storage_key_id="${5:-}"
    local temporary_directory contract_config command_name

    for command_name in rclone curl jq; do
        if ! command -v "$command_name" >/dev/null 2>&1; then
            echo "⚠️  Cannot verify immutable B2 policy: ${command_name} is unavailable." >&2
            return 1
        fi
    done
    if [ -z "$bucket_name" ] || [ -z "$application_storage_key_id" ]; then
        echo "⚠️  Cannot verify immutable B2 policy: production storage identities are incomplete." >&2
        return 1
    fi

    temporary_directory=$(mktemp -d "${TMPDIR:-/tmp}/neryth-b2-provider-verify.XXXXXX")
    chmod 700 "$temporary_directory"
    contract_config="${temporary_directory}/rclone.conf"
    trap 'rm -rf -- "$temporary_directory"' EXIT
    trap 'exit 129' HUP
    trap 'exit 130' INT
    trap 'exit 143' TERM

    pin_b2_rclone_contract "$remote_name" "$contract_config"
    verify_b2_immutable_backup_policy \
        "$remote_name" "$bucket_name" \
        "$current_retention_days" "$hidden_version_grace_days" \
        "$contract_config" "$application_storage_key_id"
)

# Compatibility wrapper for callers that only need a read-only lifecycle gate.
# It deliberately requires the stricter immutable policy as well.
verify_b2_hidden_version_lifecycle() {
    local remote_name="$1"
    local bucket_name="$2"
    local hidden_version_grace_days="$3"
    local current_retention_days="${4:-${B2_REMOTE_RETAIN_DAYS:-90}}"
    verify_b2_immutable_backup_policy \
        "$remote_name" "$bucket_name" "$current_retention_days" "$hidden_version_grace_days"
}
