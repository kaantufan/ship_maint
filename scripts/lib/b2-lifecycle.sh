#!/bin/bash

# Verify the complete immutable off-site contract before an upload is allowed.
# This helper never mutates the provider and never prints credential material.
verify_b2_immutable_backup_policy() (
    set -euo pipefail

    local remote_name="$1"
    local bucket_name="$2"
    local current_retention_days="$3"
    local hidden_version_grace_days="$4"
    local netrc_file authorization_response authorization_header request_body bucket_response
    local remote_config application_key_id application_key api_url account_id authorization_token http_status
    local remote_type hard_delete

    for command_name in rclone curl jq; do
        if ! command -v "$command_name" >/dev/null 2>&1; then
            echo "⚠️  Cannot verify immutable B2 policy: ${command_name} is unavailable."
            return 1
        fi
    done

    remote_config=$(rclone config show "$remote_name" 2>/dev/null) || {
        echo "⚠️  Cannot verify immutable B2 policy: rclone remote is unreadable."
        return 1
    }
    remote_type=$(printf '%s\n' "$remote_config" | awk -F ' = ' '$1 == "type" { print $2 }')
    hard_delete=$(printf '%s\n' "$remote_config" | awk -F ' = ' '$1 == "hard_delete" { print $2 }')
    if [ "$remote_type" != b2 ] || [ "$hard_delete" != false ]; then
        echo "⚠️  Immutable B2 policy rejected: remote must use type=b2 with explicit hard_delete=false."
        return 1
    fi
    if env | grep -E '^RCLONE_.*HARD_DELETE=' | grep -Evi '=(false|0)$' >/dev/null; then
        echo "⚠️  Immutable B2 policy rejected: an environment override enables hard delete."
        return 1
    fi

    application_key_id=$(printf '%s\n' "$remote_config" | awk -F ' = ' '$1 == "account" { print $2; exit }')
    application_key=$(printf '%s\n' "$remote_config" | awk -F ' = ' '$1 == "key" { print $2; exit }')
    unset remote_config
    if [ -z "$application_key_id" ] || [ -z "$application_key" ]; then
        echo "⚠️  Cannot verify immutable B2 policy: native B2 credentials are incomplete."
        return 1
    fi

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

    http_status=$(curl -sS --connect-timeout 10 --max-time 30 --retry 2 \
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

    http_status=$(curl -sS --connect-timeout 10 --max-time 30 --retry 2 \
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
