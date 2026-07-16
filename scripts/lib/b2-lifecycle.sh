#!/bin/bash

verify_b2_hidden_version_lifecycle() (
    set -euo pipefail

    local remote_name="$1"
    local bucket_name="$2"
    local hidden_version_grace_days="$3"
    local netrc_file authorization_response authorization_header request_body bucket_response
    local remote_config application_key_id application_key api_url account_id authorization_token http_status

    for command_name in rclone curl jq; do
        if ! command -v "$command_name" >/dev/null 2>&1; then
            echo "⚠️  Cannot verify B2 lifecycle: ${command_name} is unavailable."
            return 1
        fi
    done

    netrc_file=$(mktemp)
    authorization_response=$(mktemp)
    authorization_header=$(mktemp)
    request_body=$(mktemp)
    bucket_response=$(mktemp)
    trap 'rm -f -- "$netrc_file" "$authorization_response" "$authorization_header" "$request_body" "$bucket_response"' EXIT
    chmod 600 "$netrc_file" "$authorization_response" "$authorization_header" "$request_body" "$bucket_response"

    # rclone keeps the credential material in its owner-only config. Capture it
    # without logging it and pass it to curl through owner-only files, never argv.
    remote_config=$(rclone config show "$remote_name" 2>/dev/null) || {
        echo "⚠️  Cannot verify B2 lifecycle: rclone remote is unreadable."
        return 1
    }
    application_key_id=$(printf '%s\n' "$remote_config" | awk -F ' = ' '$1 == "access_key_id" || $1 == "account" { print $2; exit }')
    application_key=$(printf '%s\n' "$remote_config" | awk -F ' = ' '$1 == "secret_access_key" || $1 == "key" { print $2; exit }')
    if [ -z "$application_key_id" ] || [ -z "$application_key" ]; then
        echo "⚠️  Cannot verify B2 lifecycle: rclone credentials are incomplete."
        return 1
    fi
    printf 'machine api.backblazeb2.com\nlogin %s\npassword %s\n' \
        "$application_key_id" "$application_key" > "$netrc_file"
    unset remote_config application_key_id application_key

    http_status=$(curl -sS --connect-timeout 10 --max-time 30 --retry 2 \
        -o "$authorization_response" -w '%{http_code}' \
        --netrc-file "$netrc_file" \
        'https://api.backblazeb2.com/b2api/v4/b2_authorize_account')
    if [ "$http_status" != 200 ]; then
        echo "⚠️  Cannot verify B2 lifecycle: account authorization failed."
        return 1
    fi

    api_url=$(jq -er '.apiInfo.storageApi.apiUrl' "$authorization_response") || return 1
    account_id=$(jq -er '.accountId' "$authorization_response") || return 1
    authorization_token=$(jq -er '.authorizationToken' "$authorization_response") || return 1
    case "$api_url" in
        https://api*.backblazeb2.com) ;;
        *) echo "⚠️  Cannot verify B2 lifecycle: provider returned an unexpected API host."; return 1 ;;
    esac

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
        echo "⚠️  Cannot verify B2 lifecycle: bucket policy lookup failed."
        return 1
    fi

    if ! jq -e --arg bucket "$bucket_name" --argjson grace "$hidden_version_grace_days" '
      def overlaps($namespace; $rule_prefix):
        ($namespace | startswith($rule_prefix)) or ($rule_prefix | startswith($namespace));
      (.buckets | length == 1)
      and (.buckets[0].bucketName == $bucket)
      and (.buckets[0].lifecycleRules as $rules
        | ([$rules[]?
            | . as $rule
            | select("db/db_" | startswith($rule.fileNamePrefix))
            | $rule.daysFromHidingToDeleting
            | select(. != null)] | length > 0)
        and ([$rules[]?
            | . as $rule
            | select("uploads/uploads_" | startswith($rule.fileNamePrefix))
            | $rule.daysFromHidingToDeleting
            | select(. != null)] | length > 0)
        and ([$rules[]?
            | . as $rule
            | select(overlaps("db/db_"; $rule.fileNamePrefix))
            | $rule.daysFromHidingToDeleting
            | select(. != null)] | min) == $grace
        and ([$rules[]?
            | . as $rule
            | select(overlaps("uploads/uploads_"; $rule.fileNamePrefix))
            | $rule.daysFromHidingToDeleting
            | select(. != null)] | min) == $grace
        and ([$rules[]?
            | . as $rule
            | select((overlaps("db/db_"; $rule.fileNamePrefix)
                or overlaps("uploads/uploads_"; $rule.fileNamePrefix))
                and $rule.daysFromUploadingToHiding != null)] | length == 0))
    ' "$bucket_response" >/dev/null; then
        echo "⚠️  B2 lifecycle is not approved for db/ and uploads/ hidden versions; remote deletion skipped."
        return 1
    fi

    echo "✅ B2 hidden-version lifecycle verified (${hidden_version_grace_days}-day grace)."
)
