#!/usr/bin/env bash
# Remove the temporary server-switch signing/decryption secrets after a signed
# target restore, while preserving every public key and the target backup signer.

set -Eeuo pipefail
umask 077

for ambient_docker_variable in \
    COMPOSE_PROJECT_NAME COMPOSE_FILE COMPOSE_PROFILES COMPOSE_PATH_SEPARATOR \
    DOCKER_HOST DOCKER_CONTEXT DOCKER_CONFIG DOCKER_CERT_PATH DOCKER_TLS_VERIFY; do
    if [ "${!ambient_docker_variable+x}" = x ]; then
        printf 'ERROR: refusing inherited Docker/Compose routing variable: %s\n' "$ambient_docker_variable" >&2
        exit 1
    fi
done

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
COMPOSE_FILE="${PROJECT_DIR}/docker-compose.prod.yml"
ENV_FILE="${PROJECT_DIR}/.env"
STATE_DIR="${NERYTH_STATE_DIR:-${HOME}/.local/state/neryth}"
HOST_IDENTITY_FILE="${NERYTH_SERVER_SWITCH_HOST_IDENTITY_FILE:-/etc/machine-id}"
ACTION_APPROVAL="${SERVER_SWITCH_RECOVERY_KEY_REVOCATION_APPROVAL:-}"

EXECUTION_MODE=""
EXPECTED_SHA=""
TARGET_EVIDENCE=""
TARGET_SIGNATURE=""
SOURCE_BACKUP_SIGNER=""
RECOVERY_RECIPIENT=""
RECOVERY_ENCRYPTION_SUBKEY=""
RECOVERY_ENCRYPTION_SUBKEY_KEYGRIP=""
TARGET_BACKUP_SIGNER=""
RELEASE_EVIDENCE_SIGNER=""
ENV_CUTOVER_WRITE_MODE=""
ENV_COMMISSIONING=""
ENV_BACKUP_SIGNER=""
ENV_RECOVERY_RECIPIENT=""
ENV_RECOVERY_SUBKEY=""
ENV_RELEASE_SIGNER=""
BACKUP_SET_ID=""
HOST_IDENTITY_SHA256=""
TARGET_EVIDENCE_SHA256=""
TARGET_SIGNATURE_SHA256=""
PREFLIGHT_SHA256=""
SOURCE_SECRET_COMPONENTS_BEFORE=0
RECEIPT=""
RECEIPT_DIGEST=""
RECEIPT_CREATED=false
RECEIPT_DIGEST_CREATED=false
MUTATION_STARTED=false
REVOCATION_COMPLETE=false
RECEIPT_TEMP=""
DIGEST_TEMP=""

fail() { printf 'ERROR: %s\n' "$1" >&2; exit 1; }
usage() {
    cat <<'USAGE'
Usage:
  revoke-server-switch-recovery-keys.sh (--dry-run|--apply) \
    --expected-sha <40hex> \
    --target-evidence <absolute-v4-json> \
    --target-signature <absolute-json.asc> \
    --source-backup-signer <40hex-fingerprint> \
    --recovery-recipient <40hex-primary-fingerprint> \
    --recovery-encryption-subkey <40hex-fingerprint> \
    --target-backup-signer <40hex-primary-fingerprint>

Dry-run performs the complete read-only preflight and prints the action-time
SERVER_SWITCH_RECOVERY_KEY_REVOCATION_APPROVAL value required by --apply.
USAGE
}

while [ "$#" -gt 0 ]; do
    case "$1" in
        --dry-run|--apply)
            [ -z "$EXECUTION_MODE" ] || fail 'Choose exactly one execution mode.'
            EXECUTION_MODE="${1#--}"
            ;;
        --expected-sha|--target-evidence|--target-signature|--source-backup-signer|--recovery-recipient|--recovery-encryption-subkey|--target-backup-signer)
            [ "$#" -ge 2 ] || fail "$1 requires a value."
            case "$1" in
                --expected-sha) EXPECTED_SHA="$2" ;;
                --target-evidence) TARGET_EVIDENCE="$2" ;;
                --target-signature) TARGET_SIGNATURE="$2" ;;
                --source-backup-signer) SOURCE_BACKUP_SIGNER="$(printf '%s' "$2" | tr '[:lower:]' '[:upper:]')" ;;
                --recovery-recipient) RECOVERY_RECIPIENT="$(printf '%s' "$2" | tr '[:lower:]' '[:upper:]')" ;;
                --recovery-encryption-subkey) RECOVERY_ENCRYPTION_SUBKEY="$(printf '%s' "$2" | tr '[:lower:]' '[:upper:]')" ;;
                --target-backup-signer) TARGET_BACKUP_SIGNER="$(printf '%s' "$2" | tr '[:lower:]' '[:upper:]')" ;;
            esac
            shift
            ;;
        -h|--help) usage; exit 0 ;;
        *) usage >&2; fail "Unknown argument: $1" ;;
    esac
    shift
done

[ "$EXECUTION_MODE" = dry-run ] || [ "$EXECUTION_MODE" = apply ] || fail 'Choose exactly one of --dry-run or --apply.'
[[ "$EXPECTED_SHA" =~ ^[a-f0-9]{40}$ ]] || fail '--expected-sha must be a full lowercase Git SHA.'
for fingerprint in "$SOURCE_BACKUP_SIGNER" "$RECOVERY_RECIPIENT" "$RECOVERY_ENCRYPTION_SUBKEY" "$TARGET_BACKUP_SIGNER"; do
    [[ "$fingerprint" =~ ^[0-9A-F]{40}$ ]] || fail 'Every key fingerprint must be full uppercase/lowercase 40-hex.'
done
[[ "$TARGET_EVIDENCE" == /* ]] && [[ "$TARGET_SIGNATURE" == /* ]] || fail 'Target evidence paths must be absolute.'
[ "$TARGET_SIGNATURE" = "${TARGET_EVIDENCE}.asc" ] || fail 'Target signature must be the detached .asc sibling of target evidence.'

require_owner_only_path() {
    local path="$1" kind="$2" mode owner canonical
    if [ "$kind" = directory ]; then
        [ -d "$path" ] && [ ! -L "$path" ] || fail "$path must be a real directory."
    else
        [ -f "$path" ] && [ ! -L "$path" ] && [ -s "$path" ] || fail "$path must be a non-empty regular non-symlink file."
    fi
    canonical="$(realpath "$path")" || fail "$path cannot be canonicalized."
    [ "$canonical" = "$path" ] || fail "$path must be an exact canonical path."
    mode="$(stat -c '%a' "$path" 2>/dev/null || stat -f '%Lp' "$path")" || fail "Could not inspect $path permissions."
    owner="$(stat -c '%u' "$path" 2>/dev/null || stat -f '%u' "$path")" || fail "Could not inspect $path owner."
    [ "$owner" = "$(id -u)" ] && [ $((8#$mode & 077)) -eq 0 ] || fail "$path must be current-user-owned and owner-only."
}

file_sha256() { sha256sum "$1" | awk '{print tolower($1)}'; }

trim_spaces() {
    local value="$1"
    value="${value#"${value%%[![:space:]]*}"}"
    value="${value%"${value##*[![:space:]]}"}"
    printf '%s' "$value"
}

# Parse production dotenv as data, never as shell. Every non-comment line must
# be syntactically valid and every key must be unique, including keys this
# command does not consume. Values remain literal: no expansion or evaluation.
parse_production_dotenv() {
    local line key raw value seen_keys=$'\n'
    ENV_CUTOVER_WRITE_MODE=""
    ENV_COMMISSIONING=""
    ENV_BACKUP_SIGNER=""
    ENV_RECOVERY_RECIPIENT=""
    ENV_RECOVERY_SUBKEY=""
    ENV_RELEASE_SIGNER=""
    while IFS= read -r line || [ -n "$line" ]; do
        line="${line%$'\r'}"
        [[ "$line" =~ ^[[:space:]]*$ ]] && continue
        [[ "$line" =~ ^[[:space:]]*# ]] && continue
        [[ "$line" =~ ^[[:space:]]*([A-Za-z_][A-Za-z0-9_]*)[[:space:]]*=(.*)$ ]] \
            || fail 'Production .env contains a malformed data line.'
        key="${BASH_REMATCH[1]}"
        raw="$(trim_spaces "${BASH_REMATCH[2]}")"
        case "$seen_keys" in
            *$'\n'"$key"$'\n'*) fail "Production .env assigns ${key} more than once." ;;
        esac
        seen_keys="${seen_keys}${key}"$'\n'
        if [[ "$raw" == \"* ]]; then
            [[ "$raw" =~ ^\"[^\"]*\"$ ]] || fail "Production .env has an invalid quoted value for ${key}."
            value="${raw:1:${#raw}-2}"
        elif [[ "$raw" == \'* ]]; then
            [[ "$raw" =~ ^\'[^\']*\'$ ]] || fail "Production .env has an invalid quoted value for ${key}."
            value="${raw:1:${#raw}-2}"
        else
            [[ "$raw" != *'$('* && "$raw" != *'${'* && "$raw" != *'`'* ]] \
                || fail "Production .env contains forbidden shell expansion syntax in ${key}."
            value="$raw"
        fi
        case "$key" in
            CUTOVER_WRITE_MODE) ENV_CUTOVER_WRITE_MODE="$value" ;;
            CUTOVER_CONTROL_PLANE_COMMISSIONING) ENV_COMMISSIONING="$value" ;;
            BACKUP_SIGNING_FINGERPRINT) ENV_BACKUP_SIGNER="$value" ;;
            BACKUP_GPG_RECIPIENT) ENV_RECOVERY_RECIPIENT="$value" ;;
            BACKUP_GPG_ENCRYPTION_SUBKEY_FINGERPRINT) ENV_RECOVERY_SUBKEY="$value" ;;
            RELEASE_EVIDENCE_SIGNING_FINGERPRINT) ENV_RELEASE_SIGNER="$value" ;;
        esac
    done < "$ENV_FILE"
}

public_components() {
    gpg --batch --with-colons --fixed-list-mode --fingerprint --list-keys "$1" 2>/dev/null \
        | awk -F: '$1 == "fpr" { print toupper($10) }'
}

usable_secret_components() {
    gpg --batch --with-colons --fixed-list-mode --fingerprint --list-secret-keys "$1" 2>/dev/null \
        | awk -F: '
            $1 == "sec" || $1 == "ssb" {
                usable = index($15, "+") > 0
                next
            }
            usable && $1 == "fpr" {
                print toupper($10)
                usable = 0
            }
        ' || true
}

# The target intentionally imports only the recovery encryption subkey. GnuPG
# represents its public primary key as a secret-key stub ("sec#"), so deleting
# by primary fingerprint is neither reliable nor appropriately scoped. Pair
# the configured subkey fingerprint with exactly one usable ssb keygrip.
recovery_encryption_subkey_keygrips() {
    gpg --batch --with-colons --with-keygrip --fingerprint --list-secret-keys "$RECOVERY_RECIPIENT" 2>/dev/null \
        | awk -F: -v expected="$RECOVERY_ENCRYPTION_SUBKEY" '
            $1 == "sec" || $1 == "ssb" {
                component = $1
                usable = index($15, "+") > 0
                waiting_for_keygrip = 0
                next
            }
            $1 == "fpr" {
                waiting_for_keygrip = component == "ssb" && usable && toupper($10) == expected
                component = ""
                usable = 0
                next
            }
            waiting_for_keygrip && $1 == "grp" {
                print toupper($10)
                waiting_for_keygrip = 0
                next
            }
            $1 != "grp" { waiting_for_keygrip = 0 }
        ' || true
}

validate_recovery_encryption_subkey_keygrip() {
    RECOVERY_ENCRYPTION_SUBKEY_KEYGRIP="$(recovery_encryption_subkey_keygrips)"
    [ "$(component_count "$RECOVERY_ENCRYPTION_SUBKEY_KEYGRIP")" -eq 1 ] \
        && [[ "$RECOVERY_ENCRYPTION_SUBKEY_KEYGRIP" =~ ^[0-9A-F]{40}$ ]] \
        || fail 'Recovery encryption subkey must map to exactly one usable secret keygrip.'
}

primary_public_fingerprint() {
    gpg --batch --with-colons --fixed-list-mode --fingerprint --list-keys "$1" 2>/dev/null \
        | awk -F: '$1 == "pub" { want=1; next } want && $1 == "fpr" { print toupper($10); exit }'
}

has_exact_component() {
    local expected="$1" components="$2"
    [ "$(grep -Fxc "$expected" <<< "$components" || true)" -eq 1 ]
}

component_count() {
    local components="$1"
    if [ -z "$components" ]; then
        printf '0\n'
    else
        grep -c . <<< "$components"
    fi
}

verify_exact_signature() {
    local status count actual
    status="$(gpg --batch --status-fd 1 --verify "$TARGET_SIGNATURE" "$TARGET_EVIDENCE" 2>/dev/null)" \
        || fail 'Target restore RELEASE signature verification failed.'
    count="$(awk '$1 == "[GNUPG:]" && $2 == "VALIDSIG" {n++} END {print n+0}' <<< "$status")"
    actual="$(awk '$1 == "[GNUPG:]" && $2 == "VALIDSIG" {print toupper($3)}' <<< "$status")"
    [ "$count" -eq 1 ] && [ "$actual" = "$RELEASE_EVIDENCE_SIGNER" ] \
        || fail 'Target restore signature fingerprint does not match RELEASE_EVIDENCE_SIGNING_FINGERPRINT.'
}

validate_repository_and_state() {
    local actual_sha
    actual_sha="$(git -C "$PROJECT_DIR" rev-parse HEAD)"
    [ "$actual_sha" = "$EXPECTED_SHA" ] || fail 'Repository HEAD does not match --expected-sha.'
    [ -z "$(git -C "$PROJECT_DIR" status --porcelain --untracked-files=no)" ] \
        || fail 'Tracked worktree changes make recovery-key revocation unsafe.'
    require_owner_only_path "$ENV_FILE" file
    require_owner_only_path "$STATE_DIR" directory
    require_owner_only_path "${STATE_DIR}/deployed-sha" file
    require_owner_only_path "${STATE_DIR}/release-image-digests.json" file
    [ "$(tr -d '[:space:]' < "${STATE_DIR}/deployed-sha")" = "$EXPECTED_SHA" ] \
        || fail 'Deployed SHA marker does not match --expected-sha.'
    jq -e --arg sha "$EXPECTED_SHA" '
      type == "object" and .version == 1 and .sha == $sha
      and (.images | keys == ["backend","frontend","worker"])
      and all(.images[]; test("^sha256:[a-f0-9]{64}$"))
    ' "${STATE_DIR}/release-image-digests.json" >/dev/null \
        || fail 'Release image digest marker is invalid or belongs to another SHA.'
}

load_and_validate_environment() {
    parse_production_dotenv
    [ "$ENV_CUTOVER_WRITE_MODE" = blocked ] || fail 'CUTOVER_WRITE_MODE must be exactly blocked.'
    [ "$ENV_COMMISSIONING" = false ] \
        || fail 'CUTOVER_CONTROL_PLANE_COMMISSIONING must be exactly false.'
    RELEASE_EVIDENCE_SIGNER="$(printf '%s' "$ENV_RELEASE_SIGNER" | tr '[:lower:]' '[:upper:]')"
    [[ "$RELEASE_EVIDENCE_SIGNER" =~ ^[0-9A-F]{40}$ ]] \
        || fail 'RELEASE_EVIDENCE_SIGNING_FINGERPRINT must pin one full fingerprint.'
    [ "$(printf '%s' "$ENV_BACKUP_SIGNER" | tr '[:lower:]' '[:upper:]')" = "$TARGET_BACKUP_SIGNER" ] \
        || fail 'BACKUP_SIGNING_FINGERPRINT must already select the distinct target backup signer.'
    [ "$(printf '%s' "$ENV_RECOVERY_RECIPIENT" | tr '[:lower:]' '[:upper:]')" = "$RECOVERY_RECIPIENT" ] \
        || fail 'Expected recovery recipient does not match BACKUP_GPG_RECIPIENT.'
    [ "$(printf '%s' "$ENV_RECOVERY_SUBKEY" | tr '[:lower:]' '[:upper:]')" = "$RECOVERY_ENCRYPTION_SUBKEY" ] \
        || fail 'Expected recovery encryption subkey does not match production configuration.'
    [ "$SOURCE_BACKUP_SIGNER" != "$RECOVERY_RECIPIENT" ] \
        && [ "$SOURCE_BACKUP_SIGNER" != "$TARGET_BACKUP_SIGNER" ] \
        && [ "$SOURCE_BACKUP_SIGNER" != "$RELEASE_EVIDENCE_SIGNER" ] \
        && [ "$RECOVERY_RECIPIENT" != "$TARGET_BACKUP_SIGNER" ] \
        && [ "$RECOVERY_RECIPIENT" != "$RELEASE_EVIDENCE_SIGNER" ] \
        && [ "$TARGET_BACKUP_SIGNER" != "$RELEASE_EVIDENCE_SIGNER" ] \
        || fail 'Source, recovery, target-backup and RELEASE trust roles must be distinct.'
    case "$RECOVERY_ENCRYPTION_SUBKEY" in
        "$SOURCE_BACKUP_SIGNER"|"$TARGET_BACKUP_SIGNER"|"$RELEASE_EVIDENCE_SIGNER")
            fail 'Recovery encryption subkey must not overlap another trust role.' ;;
    esac
}

validate_target_evidence() {
    local expected_path evidence_digest_file digest_recorded now restored_epoch
    require_owner_only_path "$TARGET_EVIDENCE" file
    require_owner_only_path "$TARGET_SIGNATURE" file
    evidence_digest_file="${TARGET_EVIDENCE}.sha256"
    require_owner_only_path "$evidence_digest_file" file
    TARGET_EVIDENCE_SHA256="$(file_sha256 "$TARGET_EVIDENCE")"
    TARGET_SIGNATURE_SHA256="$(file_sha256 "$TARGET_SIGNATURE")"
    digest_recorded="$(awk 'NF == 2 {print tolower($1) " " $2}' "$evidence_digest_file")"
    [ "$digest_recorded" = "${TARGET_EVIDENCE_SHA256} $(basename "$TARGET_EVIDENCE")" ] \
        || fail 'Target evidence digest sibling is invalid.'
    BACKUP_SET_ID="$(jq -er '.backup_set_id | select(test("^predeploy_[0-9]{8}_[0-9]{6}$"))' "$TARGET_EVIDENCE")" \
        || fail 'Target evidence backup_set_id is invalid.'
    expected_path="${STATE_DIR}/server-switch-target-${BACKUP_SET_ID}.json"
    [ "$TARGET_EVIDENCE" = "$expected_path" ] || fail 'Target evidence is not the canonical state artifact.'
    jq -e --arg sha "$EXPECTED_SHA" --arg releaseSigner "$RELEASE_EVIDENCE_SIGNER" '
      type == "object"
      and keys == ["application_readiness","backup_set_id","counts","evidence_signing_requirement","existing_secret_encryption","identity_invalidation","kind","protected_media_migration","release_sha","restored_at","source_backup_manifest_sha256","source_checkpoint_sha256","source_release_sha","version","write_mode"]
      and .version == 4 and .kind == "server-switch-target-restore"
      and .release_sha == $sha and .write_mode == "blocked"
      and (.source_release_sha | test("^[a-f0-9]{40}$"))
      and (.source_checkpoint_sha256 | test("^[a-f0-9]{64}$"))
      and (.source_backup_manifest_sha256 | test("^[a-f0-9]{64}$"))
      and .evidence_signing_requirement == {scheme:"openpgp-detached",fingerprint:$releaseSigner}
      and .application_readiness == "passed" and .protected_media_migration == "passed"
      and (.counts | type == "object" and length == 8 and all(.[]; type == "number" and . >= 0 and floor == .))
      and (.identity_invalidation.access_tokens == "security_version_epoch_verified")
      and (.identity_invalidation.refresh_tokens == "zero_active")
      and (.identity_invalidation.device_sessions == "zero_active")
      and (.identity_invalidation.admin_sessions == "zero_active")
      and .existing_secret_encryption.plaintextRemaining == 0
    ' "$TARGET_EVIDENCE" >/dev/null || fail 'Target evidence v4 schema or restore security proof is invalid.'
    verify_exact_signature
    now="$(date -u +%s)"
    restored_epoch="$(jq -er '.restored_at | fromdateiso8601' "$TARGET_EVIDENCE")" \
        || fail 'Target restore timestamp is invalid.'
    [ "$restored_epoch" -le "$now" ] && [ "$((now - restored_epoch))" -le 86400 ] \
        || fail 'Target restore evidence is stale or future-dated.'
}

validate_runtime_block() {
    local service container expected actual env commissioning probe
    for service in backend worker frontend; do
        expected="$(jq -er --arg service "$service" '.images[$service]' "${STATE_DIR}/release-image-digests.json")"
        container="$(docker compose -f "$COMPOSE_FILE" ps -aq "$service")"
        [ -n "$container" ] || fail "$service container is missing."
        actual="$(docker inspect --format '{{.Image}}' "$container")"
        [ "$actual" = "$expected" ] || fail "$service runtime image is not the attested release image."
        if [ "$service" != frontend ]; then
            env="$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$container")"
            [ "$(grep -Fxc 'CUTOVER_WRITE_MODE=blocked' <<< "$env" || true)" -eq 1 ] \
                || fail "$service runtime is not exactly write-blocked."
            commissioning="$(grep -Fxc 'CUTOVER_CONTROL_PLANE_COMMISSIONING=false' <<< "$env" || true)"
            [ "$commissioning" -eq 1 ] || fail "$service runtime commissioning is not exactly false."
        fi
    done
    probe="$(docker compose -f "$COMPOSE_FILE" exec -T backend node -e '
      fetch("http://127.0.0.1:3001/api/health", {method:"POST"})
        .then(async r => { const b=await r.json().catch(()=>({})); process.stdout.write(`${r.status}:${b?.error?.code ?? ""}`); })
        .catch(()=>process.exit(2));
    ')"
    [ "$probe" = '503:CUTOVER_WRITES_BLOCKED' ] || fail 'Runtime mutation probe did not prove the write freeze.'
}

validate_host_identity() {
    local machine_id hostname_value canonical
    [[ "$HOST_IDENTITY_FILE" == /* ]] || fail 'Host identity file path must be absolute.'
    [ -f "$HOST_IDENTITY_FILE" ] && [ ! -L "$HOST_IDENTITY_FILE" ] || fail 'Host identity file must be a regular non-symlink file.'
    canonical="$(realpath "$HOST_IDENTITY_FILE")"
    [ "$canonical" = "$HOST_IDENTITY_FILE" ] || fail 'Host identity file path must be canonical.'
    machine_id="$(tr -d '[:space:]' < "$HOST_IDENTITY_FILE" | tr '[:upper:]' '[:lower:]')"
    [[ "$machine_id" =~ ^[a-f0-9]{32}$ ]] || fail 'Host identity file must contain one 32-hex machine id.'
    hostname_value="$(hostname -f 2>/dev/null || hostname)"
    hostname_value="$(printf '%s' "$hostname_value" | tr '[:upper:]' '[:lower:]')"
    [[ "$hostname_value" =~ ^[a-z0-9][a-z0-9.-]*$ ]] || fail 'Canonical hostname is unsafe.'
    HOST_IDENTITY_SHA256="$(printf '%s\n%s\n%s\n' "$machine_id" "$hostname_value" "$EXPECTED_SHA" | sha256sum | awk '{print tolower($1)}')"
}

validate_key_inventory() {
    local source_public source_secret recovery_public recovery_secret target_public target_secret release_public release_secret
    source_public="$(public_components "$SOURCE_BACKUP_SIGNER")"
    source_secret="$(usable_secret_components "$SOURCE_BACKUP_SIGNER")"
    recovery_public="$(public_components "$RECOVERY_RECIPIENT")"
    recovery_secret="$(usable_secret_components "$RECOVERY_RECIPIENT")"
    target_public="$(public_components "$TARGET_BACKUP_SIGNER")"
    target_secret="$(usable_secret_components "$TARGET_BACKUP_SIGNER")"
    release_public="$(public_components "$RELEASE_EVIDENCE_SIGNER")"
    release_secret="$(usable_secret_components "$RELEASE_EVIDENCE_SIGNER")"
    [ "$(primary_public_fingerprint "$SOURCE_BACKUP_SIGNER")" = "$SOURCE_BACKUP_SIGNER" ] \
        || fail 'Source backup signer must identify a public primary key.'
    [ "$(primary_public_fingerprint "$RECOVERY_RECIPIENT")" = "$RECOVERY_RECIPIENT" ] \
        || fail 'Recovery recipient must identify a public primary key.'
    [ "$(primary_public_fingerprint "$TARGET_BACKUP_SIGNER")" = "$TARGET_BACKUP_SIGNER" ] \
        || fail 'Target backup signer must identify a public primary key.'
    has_exact_component "$SOURCE_BACKUP_SIGNER" "$source_public" \
        || fail 'Source backup signing public key material is not exactly available.'
    SOURCE_SECRET_COMPONENTS_BEFORE="$(component_count "$source_secret")"
    has_exact_component "$RECOVERY_RECIPIENT" "$recovery_public" \
        && has_exact_component "$RECOVERY_ENCRYPTION_SUBKEY" "$recovery_public" \
        && has_exact_component "$RECOVERY_ENCRYPTION_SUBKEY" "$recovery_secret" \
        || fail 'Recovery recipient public/decryption secret material is incomplete.'
    validate_recovery_encryption_subkey_keygrip
    has_exact_component "$TARGET_BACKUP_SIGNER" "$target_public" \
        && has_exact_component "$TARGET_BACKUP_SIGNER" "$target_secret" \
        || fail 'Distinct target backup signing key is incomplete.'
    has_exact_component "$RELEASE_EVIDENCE_SIGNER" "$release_public" \
        || fail 'RELEASE_EVIDENCE public verification key is unavailable.'
    [ "$(component_count "$release_secret")" -eq 0 ] || fail 'RELEASE_EVIDENCE private key must never be present on the target.'
}

calculate_preflight_digest() {
    local inventory runtime
    inventory="$(for fingerprint in "$SOURCE_BACKUP_SIGNER" "$RECOVERY_RECIPIENT" "$TARGET_BACKUP_SIGNER" "$RELEASE_EVIDENCE_SIGNER"; do
        printf 'public:%s:' "$fingerprint"; public_components "$fingerprint" | sort | tr '\n' ','; printf '\n'
        printf 'usable-secret:%s:' "$fingerprint"; usable_secret_components "$fingerprint" | sort | tr '\n' ','; printf '\n'
    done)"
    runtime="$(for service in backend worker frontend; do
        container="$(docker compose -f "$COMPOSE_FILE" ps -aq "$service")"
        printf '%s:%s\n' "$service" "$(docker inspect --format '{{.Image}}' "$container")"
    done)"
    PREFLIGHT_SHA256="$(printf '%s\n' \
        "$EXPECTED_SHA" "$HOST_IDENTITY_SHA256" "$TARGET_EVIDENCE_SHA256" "$TARGET_SIGNATURE_SHA256" \
        "$(file_sha256 "$ENV_FILE")" "$(file_sha256 "${STATE_DIR}/release-image-digests.json")" \
        "$SOURCE_BACKUP_SIGNER" "$RECOVERY_RECIPIENT" "$RECOVERY_ENCRYPTION_SUBKEY" \
        "$TARGET_BACKUP_SIGNER" "$RELEASE_EVIDENCE_SIGNER" "$inventory" "$runtime" \
        | sha256sum | awk '{print tolower($1)}')"
}

run_preflight() {
    local required
    for required in date docker git gpg gpg-connect-agent hostname jq realpath sha256sum stat; do
        command -v "$required" >/dev/null 2>&1 || fail "$required is required."
    done
    validate_repository_and_state
    load_and_validate_environment
    validate_target_evidence
    validate_runtime_block
    validate_host_identity
    validate_key_inventory
    calculate_preflight_digest
    RECEIPT="${STATE_DIR}/server-switch-recovery-key-revocation-${BACKUP_SET_ID}.json"
    RECEIPT_DIGEST="${RECEIPT}.sha256"
    [ ! -e "$RECEIPT" ] && [ ! -e "$RECEIPT_DIGEST" ] \
        || fail 'Canonical recovery-key revocation receipt already exists.'
}

stop_writers_after_partial_failure() {
    docker compose -f "$COMPOSE_FILE" stop backend worker >/dev/null 2>&1 || true
}

cleanup() {
    local status=$?
    [ -z "$RECEIPT_TEMP" ] || rm -f -- "$RECEIPT_TEMP"
    [ -z "$DIGEST_TEMP" ] || rm -f -- "$DIGEST_TEMP"
    if [ "$REVOCATION_COMPLETE" != true ]; then
        [ "$RECEIPT_CREATED" = false ] || rm -f -- "$RECEIPT"
        [ "$RECEIPT_DIGEST_CREATED" = false ] || rm -f -- "$RECEIPT_DIGEST"
        if [ "$MUTATION_STARTED" = true ]; then
            printf 'ERROR: recovery-key revocation was incomplete; backend and worker remain stopped.\n' >&2
            stop_writers_after_partial_failure
        fi
    fi
    exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

run_preflight
approval_token="revoke-server-switch-recovery-keys:${EXPECTED_SHA}:${HOST_IDENTITY_SHA256}:${TARGET_EVIDENCE_SHA256}:${PREFLIGHT_SHA256}"
if [ "$EXECUTION_MODE" = dry-run ]; then
    printf 'RECOVERY_KEY_REVOCATION_PREFLIGHT result=PASS release=%s set=%s host_identity_sha256=%s evidence_sha256=%s\n' \
        "$EXPECTED_SHA" "$BACKUP_SET_ID" "$HOST_IDENTITY_SHA256" "$TARGET_EVIDENCE_SHA256"
    printf 'SERVER_SWITCH_RECOVERY_KEY_REVOCATION_APPROVAL=%s\n' "$approval_token"
    exit 0
fi
[ "$ACTION_APPROVAL" = "$approval_token" ] || fail 'Missing or stale host/evidence-bound action-time approval token.'

# Re-read every mutable input immediately before the first destructive GPG action.
original_preflight="$PREFLIGHT_SHA256"
run_preflight
[ "$PREFLIGHT_SHA256" = "$original_preflight" ] || fail 'Revocation preflight changed after approval; obtain a fresh token.'

MUTATION_STARTED=true
# Close the last TOCTOU window while the action is in its fail-closed state:
# malformed, missing, or ambiguous keygrip data leaves writers stopped.
validate_recovery_encryption_subkey_keygrip
if [ "$SOURCE_SECRET_COMPONENTS_BEFORE" -gt 0 ]; then
    gpg --batch --yes --delete-secret-keys "$SOURCE_BACKUP_SIGNER" \
        || fail 'Failed to delete source BACKUP signing secret components.'
fi
gpg-connect-agent "DELETE_KEY --force ${RECOVERY_ENCRYPTION_SUBKEY_KEYGRIP}" /bye >/dev/null \
    || fail 'Failed to delete recovery encryption subkey secret material by keygrip.'

source_secret_after="$(usable_secret_components "$SOURCE_BACKUP_SIGNER")"
recovery_secret_after="$(usable_secret_components "$RECOVERY_RECIPIENT")"
target_secret_after="$(usable_secret_components "$TARGET_BACKUP_SIGNER")"
release_secret_after="$(usable_secret_components "$RELEASE_EVIDENCE_SIGNER")"
source_public_after="$(public_components "$SOURCE_BACKUP_SIGNER")"
recovery_public_after="$(public_components "$RECOVERY_RECIPIENT")"
target_public_after="$(public_components "$TARGET_BACKUP_SIGNER")"
release_public_after="$(public_components "$RELEASE_EVIDENCE_SIGNER")"
target_secret_count="$(component_count "$target_secret_after")"

[ "$(component_count "$source_secret_after")" -eq 0 ] || fail 'Source BACKUP secret components remain after deletion.'
[ "$(component_count "$recovery_secret_after")" -eq 0 ] || fail 'Recovery recipient secret components remain after deletion.'
[ "$target_secret_count" -gt 0 ] \
    && has_exact_component "$TARGET_BACKUP_SIGNER" "$target_secret_after" \
    || fail 'Target backup signing secret was not preserved.'
[ "$(component_count "$release_secret_after")" -eq 0 ] || fail 'RELEASE_EVIDENCE private key appeared during revocation.'
has_exact_component "$SOURCE_BACKUP_SIGNER" "$source_public_after" \
    && has_exact_component "$RECOVERY_RECIPIENT" "$recovery_public_after" \
    && has_exact_component "$RECOVERY_ENCRYPTION_SUBKEY" "$recovery_public_after" \
    && has_exact_component "$TARGET_BACKUP_SIGNER" "$target_public_after" \
    && has_exact_component "$RELEASE_EVIDENCE_SIGNER" "$release_public_after" \
    || fail 'One or more required public verification/encryption keys were not preserved.'

# Repeat the signed evidence and runtime boundary read-back after secret deletion.
verify_exact_signature
[ "$(file_sha256 "$TARGET_EVIDENCE")" = "$TARGET_EVIDENCE_SHA256" ] \
    && [ "$(file_sha256 "$TARGET_SIGNATURE")" = "$TARGET_SIGNATURE_SHA256" ] \
    || fail 'Signed target restore evidence changed during revocation.'
validate_runtime_block

revoked_at="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
RECEIPT_TEMP="$(mktemp "${STATE_DIR}/.server-switch-recovery-key-revocation.XXXXXX")"
DIGEST_TEMP="$(mktemp "${STATE_DIR}/.server-switch-recovery-key-revocation-digest.XXXXXX")"
jq -n -S \
    --arg targetReleaseSha "$EXPECTED_SHA" --arg setId "$BACKUP_SET_ID" \
    --arg evidenceSha "$TARGET_EVIDENCE_SHA256" --arg signatureSha "$TARGET_SIGNATURE_SHA256" \
    --arg hostIdentitySha "$HOST_IDENTITY_SHA256" --arg revokedAt "$revoked_at" \
    --arg sourceSigner "$SOURCE_BACKUP_SIGNER" --arg recoveryRecipient "$RECOVERY_RECIPIENT" \
    --arg recoverySubkey "$RECOVERY_ENCRYPTION_SUBKEY" --arg recoverySubkeyKeygrip "$RECOVERY_ENCRYPTION_SUBKEY_KEYGRIP" \
    --arg targetSigner "$TARGET_BACKUP_SIGNER" \
    --arg releaseSigner "$RELEASE_EVIDENCE_SIGNER" \
    --argjson sourceSecretsBefore "$SOURCE_SECRET_COMPONENTS_BEFORE" \
    --argjson targetSecrets "$target_secret_count" '
    {version:1,kind:"server-switch-recovery-key-revocation",status:"passed",
     target_release_sha:$targetReleaseSha,backup_set_id:$setId,
     target_restore_evidence_sha256:$evidenceSha,target_restore_signature_sha256:$signatureSha,
     host_identity_sha256:$hostIdentitySha,revoked_at:$revokedAt,write_mode:"blocked",commissioning:false,
     source_backup_signer_fingerprint:$sourceSigner,recovery_recipient_fingerprint:$recoveryRecipient,
     recovery_encryption_subkey_fingerprint:$recoverySubkey,
     recovery_encryption_subkey_keygrip:$recoverySubkeyKeygrip,target_backup_signer_fingerprint:$targetSigner,
     release_evidence_signer_fingerprint:$releaseSigner,
     readback:{source_backup_secret_components_before:$sourceSecretsBefore,
       source_backup_secret_components_remaining:0,recovery_secret_components_remaining:0,
       target_backup_secret_components_present:$targetSecrets,release_evidence_secret_components_remaining:0,
       source_backup_public_key_present:true,recovery_public_key_present:true,
       recovery_encryption_public_subkey_present:true,target_backup_public_key_present:true,
       release_evidence_public_key_present:true}}
  ' > "$RECEIPT_TEMP"
chmod 600 "$RECEIPT_TEMP"
if ! mv -n -- "$RECEIPT_TEMP" "$RECEIPT" || [ -e "$RECEIPT_TEMP" ]; then
    fail 'Could not publish canonical revocation receipt without overwriting state.'
fi
RECEIPT_CREATED=true
receipt_sha256="$(file_sha256 "$RECEIPT")"
RECEIPT_TEMP=""
printf '%s  %s\n' "$receipt_sha256" "$(basename "$RECEIPT")" > "$DIGEST_TEMP"
chmod 600 "$DIGEST_TEMP"
if ! mv -n -- "$DIGEST_TEMP" "$RECEIPT_DIGEST" || [ -e "$DIGEST_TEMP" ]; then
    fail 'Could not publish canonical revocation receipt digest without overwriting state.'
fi
RECEIPT_DIGEST_CREATED=true
DIGEST_TEMP=""
REVOCATION_COMPLETE=true
printf 'RECOVERY_KEY_REVOCATION result=PASS release=%s set=%s receipt=%s receipt_sha256=%s writers=blocked\n' \
    "$EXPECTED_SHA" "$BACKUP_SET_ID" "$RECEIPT" "$receipt_sha256"
