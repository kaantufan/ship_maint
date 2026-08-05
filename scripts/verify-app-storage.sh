#!/usr/bin/env bash
# Read-only production application-storage commissioning gate.
#
# This script never creates, uploads, downloads, or deletes an object. It proves
# that the configured Backblaze application key is restricted to the exact
# private application bucket, has only the object operations Neryth needs, and
# that the configured S3 endpoint is the endpoint returned by Backblaze.

set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
MODE=""
ENV_FILE="${PROJECT_DIR}/.env"
EXPECTED_SHA=""
EVIDENCE_PATH=""
TEMP_DIR=""

readonly REQUIRED_CAPABILITIES_JSON='["deleteFiles","listBuckets","listFiles","readBucketEncryption","readFiles","writeFiles"]'

usage() {
    cat <<'USAGE'
Usage: verify-app-storage.sh (--dry-run | --verify) --expected-sha <40hex> [--env-file <absolute-path>] [--evidence <absolute-path>]

--dry-run validates the owner-only production dotenv contract without making a
network request. --verify performs only read-only Backblaze authorization,
bucket-policy, and endpoint reachability calls and writes a sanitized,
release-SHA-bound evidence file.
USAGE
}

fail() {
    printf 'ERROR: %s\n' "$1" >&2
    exit 1
}

cleanup() {
    local status=$?
    trap - EXIT HUP INT TERM
    if [ -n "$TEMP_DIR" ] && [ -d "$TEMP_DIR" ]; then
        rm -rf -- "$TEMP_DIR"
    fi
    exit "$status"
}

trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

file_mode_and_owner() {
    local path="$1"
    if stat -f '%Lp %u' "$path" >/dev/null 2>&1; then
        stat -f '%Lp %u' "$path"
    else
        stat -c '%a %u' "$path"
    fi
}

trim_spaces() {
    local value="$1"
    value="${value#"${value%%[![:space:]]*}"}"
    value="${value%"${value##*[![:space:]]}"}"
    printf '%s' "$value"
}

dotenv_value() {
    local wanted="$1" line raw found=false value=""
    while IFS= read -r line || [ -n "$line" ]; do
        if [[ "$line" =~ ^[[:space:]]*${wanted}[[:space:]]*=(.*)$ ]]; then
            [ "$found" = false ] || fail "${wanted} is assigned more than once in the env file."
            found=true
            raw="$(trim_spaces "${BASH_REMATCH[1]}")"
            if [[ "$raw" == \"*\" ]]; then
                [[ "$raw" =~ ^\"[^\"]*\"[[:space:]]*$ ]] || fail "${wanted} has an invalid quoted value."
                value="${raw:1:${#raw}-2}"
            elif [[ "$raw" == \'*\' ]]; then
                [[ "$raw" =~ ^\'[^\']*\'[[:space:]]*$ ]] || fail "${wanted} has an invalid quoted value."
                value="${raw:1:${#raw}-2}"
            else
                [[ "$raw" != *'$('* && "$raw" != *'`'* && "$raw" != *'${'* ]] ||
                    fail "${wanted} contains forbidden shell expansion syntax."
                value="$raw"
            fi
        fi
    done < "$ENV_FILE"
    [ "$found" = true ] || fail "${wanted} is missing from the env file."
    [ -n "$value" ] || fail "${wanted} must not be empty."
    printf '%s' "$value"
}

sha256_text() {
    if command -v sha256sum >/dev/null 2>&1; then
        printf '%s' "$1" | sha256sum | awk '{print $1}'
    else
        printf '%s' "$1" | shasum -a 256 | awk '{print $1}'
    fi
}

while [ "$#" -gt 0 ]; do
    case "$1" in
        --dry-run|--verify)
            [ -z "$MODE" ] || fail 'Choose exactly one of --dry-run or --verify.'
            MODE="${1#--}"
            shift
            ;;
        --expected-sha)
            [ "$#" -ge 2 ] || fail '--expected-sha requires a value.'
            EXPECTED_SHA="$2"
            shift 2
            ;;
        --env-file)
            [ "$#" -ge 2 ] || fail '--env-file requires a value.'
            ENV_FILE="$2"
            shift 2
            ;;
        --evidence)
            [ "$#" -ge 2 ] || fail '--evidence requires a value.'
            EVIDENCE_PATH="$2"
            shift 2
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            fail "Unknown argument: $1"
            ;;
    esac
done

[ -n "$MODE" ] || fail 'Choose exactly one of --dry-run or --verify.'
[[ "$EXPECTED_SHA" =~ ^[0-9a-f]{40}$ ]] || fail '--expected-sha must be a lowercase 40-hex commit SHA.'
[[ "$ENV_FILE" == /* ]] || fail '--env-file must be an absolute path.'
[ -f "$ENV_FILE" ] && [ ! -L "$ENV_FILE" ] || fail 'Env file must be a regular, non-symlink file.'
read -r env_mode env_owner < <(file_mode_and_owner "$ENV_FILE")
[ "$env_owner" = "$(id -u)" ] || fail 'Env file must be owned by the current user.'
(( (8#$env_mode & 8#077) == 0 )) || fail 'Env file must not grant group or other permissions.'

for command_name in curl jq; do
    command -v "$command_name" >/dev/null 2>&1 || fail "Required command is unavailable: ${command_name}."
done

NODE_ENV_VALUE="$(dotenv_value NODE_ENV)"
STORAGE_PROVIDER_VALUE="$(dotenv_value STORAGE_PROVIDER)"
S3_ACCESS_KEY_ID_VALUE="$(dotenv_value S3_ACCESS_KEY_ID)"
S3_SECRET_ACCESS_KEY_VALUE="$(dotenv_value S3_SECRET_ACCESS_KEY)"
S3_BUCKET_VALUE="$(dotenv_value S3_BUCKET)"
S3_ENDPOINT_VALUE="$(dotenv_value S3_ENDPOINT)"
S3_REGION_VALUE="$(dotenv_value S3_REGION)"
B2_BUCKET_VALUE="$(dotenv_value B2_BUCKET)"

[ "$NODE_ENV_VALUE" = production ] || fail 'NODE_ENV must be production.'
[ "$STORAGE_PROVIDER_VALUE" = s3 ] || fail 'STORAGE_PROVIDER must be s3.'
[ "$S3_BUCKET_VALUE" != "$B2_BUCKET_VALUE" ] || fail 'Application and backup buckets must be distinct.'
[[ "$S3_BUCKET_VALUE" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{4,61}[A-Za-z0-9]$ ]] || fail 'S3_BUCKET has an invalid name.'
[[ "$S3_REGION_VALUE" =~ ^[a-z0-9-]+$ ]] || fail 'S3_REGION has an invalid value.'
[[ "$S3_ENDPOINT_VALUE" =~ ^https://s3\.[a-z0-9-]+\.backblazeb2\.com/?$ ]] ||
    fail 'S3_ENDPOINT must be a credential-free Backblaze HTTPS S3 origin.'

key_id_hash="$(sha256_text "$S3_ACCESS_KEY_ID_VALUE")"
bucket_name_hash="$(sha256_text "$S3_BUCKET_VALUE")"

if [ "$MODE" = dry-run ]; then
    printf 'APP_STORAGE_PREFLIGHT mode=dry-run release=%s bucket_sha256=%s key_id_sha256=%s result=LOCAL_CONFIG_VALID\n' \
        "$EXPECTED_SHA" "$bucket_name_hash" "$key_id_hash"
    exit 0
fi

[ -n "$EVIDENCE_PATH" ] || fail '--evidence is required with --verify.'
[[ "$EVIDENCE_PATH" == /* ]] || fail '--evidence must be an absolute path.'
[ ! -e "$EVIDENCE_PATH" ] || fail 'Evidence path already exists; refusing to overwrite it.'
EVIDENCE_PARENT="$(dirname "$EVIDENCE_PATH")"
[ -d "$EVIDENCE_PARENT" ] && [ ! -L "$EVIDENCE_PARENT" ] ||
    fail 'Evidence parent must already exist as a real directory.'
read -r evidence_parent_mode evidence_parent_owner < <(file_mode_and_owner "$EVIDENCE_PARENT")
[ "$evidence_parent_owner" = "$(id -u)" ] || fail 'Evidence parent must be owned by the current user.'
(( (8#$evidence_parent_mode & 8#077) == 0 )) || fail 'Evidence parent must not grant group or other permissions.'

TEMP_DIR="$(mktemp -d)"
chmod 700 "$TEMP_DIR"
printf 'machine api.backblazeb2.com\nlogin %s\npassword %s\n' \
    "$S3_ACCESS_KEY_ID_VALUE" "$S3_SECRET_ACCESS_KEY_VALUE" > "${TEMP_DIR}/netrc"
unset S3_ACCESS_KEY_ID_VALUE S3_SECRET_ACCESS_KEY_VALUE

http_status="$(curl -q -sS --connect-timeout 10 --max-time 30 --retry 2 \
    -o "${TEMP_DIR}/auth.json" -w '%{http_code}' \
    --netrc-file "${TEMP_DIR}/netrc" \
    'https://api.backblazeb2.com/b2api/v4/b2_authorize_account')" ||
    fail 'Backblaze application-key authorization request failed.'
[ "$http_status" = 200 ] || fail 'Backblaze application-key authorization was rejected.'
rm -f -- "${TEMP_DIR}/netrc"

API_URL="$(jq -er '.apiInfo.storageApi.apiUrl' "${TEMP_DIR}/auth.json")" || fail 'Authorization response has no API URL.'
S3_API_URL="$(jq -er '.apiInfo.storageApi.s3ApiUrl' "${TEMP_DIR}/auth.json")" || fail 'Authorization response has no S3 API URL.'
ACCOUNT_ID="$(jq -er '.accountId' "${TEMP_DIR}/auth.json")" || fail 'Authorization response has no account ID.'
AUTHORIZATION_TOKEN="$(jq -er '.authorizationToken' "${TEMP_DIR}/auth.json")" || fail 'Authorization response has no token.'
case "$API_URL" in
    https://api*.backblazeb2.com) ;;
    *) fail 'Authorization response returned an unexpected API host.' ;;
esac
[ "${S3_API_URL%/}" = "${S3_ENDPOINT_VALUE%/}" ] || fail 'Configured S3 endpoint differs from the provider-authorized endpoint.'

if ! jq -e --arg bucket "$S3_BUCKET_VALUE" --argjson required "$REQUIRED_CAPABILITIES_JSON" '
    .apiInfo.storageApi.allowed as $allowed
    | ($allowed.buckets | type == "array" and length == 1)
      and ($allowed.buckets[0].id | type == "string" and length > 0)
      and $allowed.buckets[0].name == $bucket
      and (($allowed.namePrefix == null) or ($allowed.namePrefix == ""))
      and ($allowed.capabilities | type == "array")
      and (($allowed.capabilities | sort) == ($required | sort))
      and (($allowed.capabilities | length) == ($allowed.capabilities | unique | length))
' "${TEMP_DIR}/auth.json" >/dev/null; then
    fail 'Application key is not exact bucket-scoped least privilege.'
fi
BUCKET_ID="$(jq -er '.apiInfo.storageApi.allowed.buckets[0].id' "${TEMP_DIR}/auth.json")"

printf 'Authorization: %s\nContent-Type: application/json\n' "$AUTHORIZATION_TOKEN" > "${TEMP_DIR}/authorization.headers"
unset AUTHORIZATION_TOKEN
jq -n --arg accountId "$ACCOUNT_ID" --arg bucketName "$S3_BUCKET_VALUE" \
    '{accountId: $accountId, bucketName: $bucketName}' > "${TEMP_DIR}/request.json"
http_status="$(curl -q -sS --connect-timeout 10 --max-time 30 --retry 2 \
    -o "${TEMP_DIR}/bucket.json" -w '%{http_code}' \
    --header "@${TEMP_DIR}/authorization.headers" \
    --data-binary "@${TEMP_DIR}/request.json" \
    "${API_URL}/b2api/v4/b2_list_buckets")" || fail 'Exact application-bucket policy lookup failed.'
[ "$http_status" = 200 ] || fail 'Exact application-bucket policy lookup was rejected.'

if ! jq -e --arg bucketName "$S3_BUCKET_VALUE" --arg bucketId "$BUCKET_ID" '
    (.buckets | type == "array" and length == 1)
    and (.buckets[0] as $bucket
      | $bucket.bucketId == $bucketId
      and $bucket.bucketName == $bucketName
      and $bucket.bucketType == "allPrivate"
      and (($bucket.options // []) | index("s3") != null)
      and $bucket.defaultServerSideEncryption.isClientAuthorizedToRead == true
      and $bucket.defaultServerSideEncryption.value.mode == "SSE-B2"
      and $bucket.defaultServerSideEncryption.value.algorithm == "AES256")
' "${TEMP_DIR}/bucket.json" >/dev/null; then
    fail 'Application bucket must be the exact private, S3-enabled, SSE-B2 AES256 bucket.'
fi

endpoint_status="$(curl -q -sS --head --connect-timeout 10 --max-time 20 --retry 1 \
    -o /dev/null -w '%{http_code}' "$S3_ENDPOINT_VALUE")" || fail 'Configured S3 endpoint is unreachable.'
[[ "$endpoint_status" =~ ^[1-4][0-9][0-9]$ ]] || fail 'Configured S3 endpoint did not return a reachable HTTP response.'

bucket_id_hash="$(sha256_text "$BUCKET_ID")"
created_at="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
evidence_temp="$(mktemp "${EVIDENCE_PARENT}/.app-storage.XXXXXX")"
jq -n \
    --arg releaseSha "$EXPECTED_SHA" \
    --arg createdAt "$created_at" \
    --arg endpoint "${S3_ENDPOINT_VALUE%/}" \
    --arg region "$S3_REGION_VALUE" \
    --arg bucketNameSha256 "$bucket_name_hash" \
    --arg bucketIdSha256 "$bucket_id_hash" \
    --arg keyIdSha256 "$key_id_hash" \
    --argjson capabilities "$REQUIRED_CAPABILITIES_JSON" \
    '{schemaVersion:1,kind:"server-switch-app-storage-preflight",releaseSha:$releaseSha,
      createdAt:$createdAt,result:"PASS",provider:"backblaze-b2-s3",endpoint:$endpoint,
      region:$region,bucketNameSha256:$bucketNameSha256,bucketIdSha256:$bucketIdSha256,
      keyIdSha256:$keyIdSha256,bucketPolicy:{private:true,sse:"SSE-B2/AES256",s3Enabled:true},
      allowedCapabilities:$capabilities,operationsPerformed:["authorizeAccount","listBuckets","headS3Endpoint"]}' \
    > "$evidence_temp"
chmod 600 "$evidence_temp"
ln -- "$evidence_temp" "$EVIDENCE_PATH" || fail 'Evidence path appeared concurrently; refusing to overwrite it.'
rm -f -- "$evidence_temp"

printf 'APP_STORAGE_PREFLIGHT mode=verify release=%s bucket_sha256=%s key_id_sha256=%s result=PASS evidence=%s\n' \
    "$EXPECTED_SHA" "$bucket_name_hash" "$key_id_hash" "$EVIDENCE_PATH"
