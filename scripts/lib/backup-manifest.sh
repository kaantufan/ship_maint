#!/bin/bash
# Canonical, signed provenance manifests for encrypted Neryth backup sets.
#
# Public interface:
#   create_backup_manifest SET_ID DB_CIPHERTEXT UPLOADS_CIPHERTEXT OUTPUT_JSON
#   sign_backup_manifest MANIFEST_JSON OUTPUT_ASC SIGNING_FINGERPRINT
#   verify_backup_manifest MANIFEST_JSON SIGNATURE_ASC EXPECTED_FINGERPRINT \
#       SET_ID DB_CIPHERTEXT UPLOADS_CIPHERTEXT

backup_manifest_validate_set_id() {
    local set_id="${1:-}"
    [[ "$set_id" =~ ^(scheduled_|predeploy_)?[0-9]{8}_[0-9]{6}$ ]]
}

backup_manifest_remote_path() {
    local set_id="${1:-}"
    if ! backup_manifest_validate_set_id "$set_id"; then
        echo "Refusing unsafe backup set id." >&2
        return 2
    fi
    printf 'manifests/backup_%s.manifest.json\n' "$set_id"
}

backup_manifest_signature_remote_path() {
    local set_id="${1:-}"
    if ! backup_manifest_validate_set_id "$set_id"; then
        echo "Refusing unsafe backup set id." >&2
        return 2
    fi
    printf 'manifests/backup_%s.manifest.json.asc\n' "$set_id"
}

_backup_manifest_set_fields() {
    local set_id="$1"
    local kind_variable="$2"
    local timestamp_variable="$3"
    local resolved_kind resolved_timestamp

    case "$set_id" in
        scheduled_*)
            resolved_kind='scheduled'
            resolved_timestamp="${set_id#scheduled_}"
            ;;
        predeploy_*)
            resolved_kind='predeploy'
            resolved_timestamp="${set_id#predeploy_}"
            ;;
        *)
            resolved_kind='legacy'
            resolved_timestamp="$set_id"
            ;;
    esac

    printf -v "$kind_variable" '%s' "$resolved_kind"
    printf -v "$timestamp_variable" '%s' "$resolved_timestamp"
}

_backup_manifest_sha256() {
    local input_path="$1"
    if command -v sha256sum >/dev/null 2>&1; then
        sha256sum -- "$input_path" | awk '{print tolower($1)}'
    elif command -v shasum >/dev/null 2>&1; then
        shasum -a 256 -- "$input_path" | awk '{print tolower($1)}'
    else
        echo "sha256sum or shasum is required for backup manifests." >&2
        return 1
    fi
}

_backup_manifest_require_ciphertext() {
    local input_path="$1"
    if [ -L "$input_path" ] || [ ! -f "$input_path" ] || [ ! -s "$input_path" ]; then
        echo "Backup manifest inputs must be non-empty regular ciphertext files." >&2
        return 1
    fi
}

_backup_manifest_require_fingerprint() {
    local fingerprint="${1:-}"
    [[ "$fingerprint" =~ ^([A-Fa-f0-9]{40}|[A-Fa-f0-9]{64})$ ]] || {
        echo "BACKUP_SIGNING_FINGERPRINT must be a pinned full 40- or 64-character fingerprint." >&2
        return 1
    }
}

# Resolve one exact usable encryption subkey under the configured primary. The
# optional second argument pins a specific encryption subkey when more than one
# usable subkey exists. Output is: PRIMARY_FINGERPRINT<TAB>ENCRYPTION_FINGERPRINT.
resolve_backup_encryption_recipient() {
    local configured_fingerprint="${1:-}"
    local explicit_subkey_fingerprint="${2:-}"
    local normalized_configured normalized_explicit key_listing resolution

    [[ "$configured_fingerprint" =~ ^([A-Fa-f0-9]{40}|[A-Fa-f0-9]{64})$ ]] || {
        echo "BACKUP_GPG_RECIPIENT must be a pinned full GPG fingerprint." >&2
        return 1
    }
    if [ -n "$explicit_subkey_fingerprint" ] \
        && [[ ! "$explicit_subkey_fingerprint" =~ ^([A-Fa-f0-9]{40}|[A-Fa-f0-9]{64})$ ]]; then
        echo "BACKUP_GPG_ENCRYPTION_SUBKEY_FINGERPRINT must be a pinned full GPG fingerprint." >&2
        return 1
    fi
    normalized_configured=$(printf '%s' "$configured_fingerprint" | tr '[:lower:]' '[:upper:]')
    normalized_explicit=$(printf '%s' "$explicit_subkey_fingerprint" | tr '[:lower:]' '[:upper:]')
    key_listing=$(gpg --batch --with-colons --fixed-list-mode --fingerprint \
        --list-options no-show-unusable-subkeys --list-keys "$normalized_configured" 2>/dev/null) || {
        echo "BACKUP_GPG_RECIPIENT does not resolve to an installed public key." >&2
        return 1
    }

    resolution=$(awk -F: -v configured="$normalized_configured" -v explicit="$normalized_explicit" '
        function usable(caps) { return caps ~ /[eE]/ && caps !~ /D/ }
        $1 == "pub" { kind = "pub"; caps = $12; next }
        $1 == "sub" { kind = "sub"; caps = $12; next }
        $1 == "fpr" && kind == "pub" {
            primary = toupper($10)
            kind = ""
            next
        }
        $1 == "fpr" && kind == "sub" {
            fingerprint = toupper($10)
            sub_count += 1
            sub_fingerprint[sub_count] = fingerprint
            sub_caps[sub_count] = caps
            kind = ""
            next
        }
        END {
            if (primary == "") exit 1
            configured_is_primary = configured == primary
            configured_is_sub = 0
            for (i = 1; i <= sub_count; i += 1) {
                if (sub_fingerprint[i] == configured) configured_is_sub = 1
            }
            if (!configured_is_primary && !configured_is_sub) exit 1

            selected = ""
            if (explicit != "") {
                for (i = 1; i <= sub_count; i += 1) {
                    if (sub_fingerprint[i] == explicit && usable(sub_caps[i])) selected = explicit
                }
            } else if (configured_is_sub) {
                for (i = 1; i <= sub_count; i += 1) {
                    if (sub_fingerprint[i] == configured && usable(sub_caps[i])) selected = configured
                }
            } else {
                usable_subkeys = 0
                for (i = 1; i <= sub_count; i += 1) {
                    if (usable(sub_caps[i])) {
                        usable_subkeys += 1
                        selected = sub_fingerprint[i]
                    }
                }
                if (usable_subkeys > 1) selected = ""
            }
            if (selected == "") exit 1
            print primary "\t" selected
        }
    ' <<< "$key_listing") || {
        echo "BACKUP_GPG_RECIPIENT must resolve to one usable encryption subkey; set an explicit encryption subkey fingerprint when ambiguous." >&2
        return 1
    }
    unset key_listing
    printf '%s\n' "$resolution"
}

_backup_manifest_write_canonical() {
    local set_id="$1"
    local database_ciphertext="$2"
    local uploads_ciphertext="$3"
    local output_path="$4"
    local release_sha="${5:-}"
    local kind timestamp database_hash uploads_hash database_bytes uploads_bytes
    local temporary_output output_directory manifest_json
    if [ -z "$output_path" ] || [ -e "$output_path" ] || [ -L "$output_path" ]; then
        echo "Refusing to overwrite an existing backup manifest." >&2
        return 1
    fi
    for ciphertext_input in "$database_ciphertext" "$uploads_ciphertext"; do
        if [ -L "$ciphertext_input" ] || [ ! -f "$ciphertext_input" ] || [ ! -s "$ciphertext_input" ]; then
            echo "Backup manifest inputs must be non-empty regular ciphertext files." >&2
            return 1
        fi
    done
    _backup_manifest_set_fields "$set_id" kind timestamp

    database_hash=$(_backup_manifest_sha256 "$database_ciphertext") || return
    uploads_hash=$(_backup_manifest_sha256 "$uploads_ciphertext") || return
    database_bytes=$(wc -c < "$database_ciphertext" | tr -d '[:space:]')
    uploads_bytes=$(wc -c < "$uploads_ciphertext" | tr -d '[:space:]')
    [[ "$database_bytes" =~ ^[1-9][0-9]*$ && "$uploads_bytes" =~ ^[1-9][0-9]*$ ]] || {
        echo "Backup manifest byte sizes must be positive integers." >&2
        return 1
    }

    output_directory=$(dirname -- "$output_path")
    if [ -L "$output_directory" ] || [ ! -d "$output_directory" ]; then
        echo "Backup manifest output directory must be a real directory." >&2
        return 1
    fi
    temporary_output=$(mktemp "${output_path}.tmp.XXXXXX") || return
    chmod 600 "$temporary_output"

    if [ -n "$release_sha" ]; then
        [[ "$release_sha" =~ ^[0-9a-f]{40}$ ]] || {
            rm -f -- "$temporary_output"
            echo "Logical backup manifest release SHA is invalid." >&2
            return 1
        }
        manifest_json="{\"artifacts\":{\"database\":{\"bytes\":${database_bytes},\"path\":\"db/db_${set_id}.dump.gpg\",\"sha256\":\"${database_hash}\"},\"uploads\":{\"bytes\":${uploads_bytes},\"path\":\"uploads/uploads_${set_id}.tar.gz.gpg\",\"sha256\":\"${uploads_hash}\"}},\"kind\":\"${kind}\",\"release_sha\":\"${release_sha}\",\"set_id\":\"${set_id}\",\"timestamp\":\"${timestamp}\",\"version\":2}"
    else
        # Four-argument compatibility remains read/verify-only for pre-v2 sets.
        # New production writers always supply the release SHA and emit v2.
        manifest_json="{\"version\":1,\"set_id\":\"${set_id}\",\"kind\":\"${kind}\",\"timestamp\":\"${timestamp}\",\"artifacts\":{\"database\":{\"path\":\"db/db_${set_id}.dump.gpg\",\"sha256\":\"${database_hash}\",\"bytes\":${database_bytes}},\"uploads\":{\"path\":\"uploads/uploads_${set_id}.tar.gz.gpg\",\"sha256\":\"${uploads_hash}\",\"bytes\":${uploads_bytes}}}}"
    fi
    if ! printf '%s\n' "$manifest_json" > "$temporary_output"; then
        rm -f -- "$temporary_output"
        return 1
    fi

    if ! mv -n -- "$temporary_output" "$output_path" || [ -e "$temporary_output" ]; then
        rm -f -- "$temporary_output"
        echo "Backup manifest destination appeared concurrently." >&2
        return 1
    fi
    chmod 600 "$output_path"
}

create_backup_manifest() {
    local set_id="${1:-}"
    local database_ciphertext="${2:-}"
    local uploads_ciphertext="${3:-}"
    local output_path="${4:-}"

    if { [ "$#" -ne 4 ] && [ "$#" -ne 5 ]; } || ! backup_manifest_validate_set_id "$set_id"; then
        echo "create_backup_manifest requires a safe SET_ID, three file paths, and optional release SHA." >&2
        return 2
    fi
    _backup_manifest_require_ciphertext "$database_ciphertext" || return
    _backup_manifest_require_ciphertext "$uploads_ciphertext" || return
    _backup_manifest_write_canonical \
        "$set_id" "$database_ciphertext" "$uploads_ciphertext" "$output_path" "${5:-}"
}

_backup_manifest_has_exact_secret_key() {
    local expected_fingerprint="$1"
    local key_listing

    key_listing=$(gpg --batch --with-colons --fingerprint --list-secret-keys "$expected_fingerprint" 2>/dev/null) || return 1
    awk -F: -v expected="$expected_fingerprint" '
        $1 == "sec" || $1 == "ssb" { awaiting_secret = 1; next }
        awaiting_secret && $1 == "fpr" {
            if (toupper($10) == expected) found = 1
            awaiting_secret = 0
        }
        END { exit(found ? 0 : 1) }
    ' <<< "$key_listing"
}

sign_backup_manifest() {
    local manifest_path="${1:-}"
    local signature_path="${2:-}"
    local fingerprint="${3:-}"
    local normalized_fingerprint temporary_signature

    if [ "$#" -ne 3 ]; then
        echo "sign_backup_manifest requires MANIFEST, SIGNATURE, and SIGNING_FINGERPRINT." >&2
        return 2
    fi
    _backup_manifest_require_fingerprint "$fingerprint" || return
    normalized_fingerprint=$(printf '%s' "$fingerprint" | tr '[:lower:]' '[:upper:]')
    if [ -L "$manifest_path" ] || [ ! -s "$manifest_path" ]; then
        echo "Cannot sign a missing, empty, or symlinked backup manifest." >&2
        return 1
    fi
    if [ -z "$signature_path" ] || [ -e "$signature_path" ] || [ -L "$signature_path" ]; then
        echo "Refusing to overwrite an existing backup manifest signature." >&2
        return 1
    fi
    command -v gpg >/dev/null 2>&1 || {
        echo "gpg is required to sign backup manifests." >&2
        return 1
    }
    if ! _backup_manifest_has_exact_secret_key "$normalized_fingerprint"; then
        echo "BACKUP_SIGNING_FINGERPRINT does not resolve to the exact pinned secret key." >&2
        return 1
    fi

    temporary_signature=$(mktemp "${signature_path}.tmp.XXXXXX") || return
    rm -f -- "$temporary_signature"
    if ! gpg --batch --yes --armor --detach-sign \
        --local-user "${normalized_fingerprint}!" \
        --output "$temporary_signature" "$manifest_path"; then
        rm -f -- "$temporary_signature"
        echo "Backup manifest signing failed." >&2
        return 1
    fi
    if [ -L "$temporary_signature" ] || [ ! -s "$temporary_signature" ]; then
        rm -f -- "$temporary_signature"
        echo "Backup manifest signing produced no detached signature." >&2
        return 1
    fi
    chmod 600 "$temporary_signature"
    if ! mv -n -- "$temporary_signature" "$signature_path" || [ -e "$temporary_signature" ]; then
        rm -f -- "$temporary_signature"
        echo "Backup manifest signature destination appeared concurrently." >&2
        return 1
    fi
    chmod 600 "$signature_path"
}

verify_backup_manifest() {
    local manifest_path="${1:-}"
    local signature_path="${2:-}"
    local fingerprint="${3:-}"
    local set_id="${4:-}"
    local database_ciphertext="${5:-}"
    local uploads_ciphertext="${6:-}"
    local normalized_fingerprint status_file status_directory expected_manifest valid_signature_count manifest_version manifest_release_sha

    if [ "$#" -ne 6 ] || ! backup_manifest_validate_set_id "$set_id"; then
        echo "verify_backup_manifest requires signed provenance and an exact safe backup set." >&2
        return 2
    fi
    _backup_manifest_require_fingerprint "$fingerprint" || return
    normalized_fingerprint=$(printf '%s' "$fingerprint" | tr '[:lower:]' '[:upper:]')
    for signed_input in "$manifest_path" "$signature_path"; do
        if [ -L "$signed_input" ] || [ ! -s "$signed_input" ]; then
            echo "Signed backup provenance must use non-empty regular files." >&2
            return 1
        fi
    done
    command -v gpg >/dev/null 2>&1 || {
        echo "gpg is required to verify signed backup manifests." >&2
        return 1
    }

    status_directory=$(cd -P -- "${TMPDIR:-/tmp}" 2>/dev/null && pwd -P) || {
        echo "Backup manifest temporary directory is unavailable." >&2
        return 1
    }
    if [ -L "$status_directory" ] || [ ! -d "$status_directory" ]; then
        echo "Backup manifest temporary directory must resolve to a real directory." >&2
        return 1
    fi
    status_file=$(mktemp "${status_directory}/neryth-manifest-status.XXXXXX") || return
    expected_manifest="${status_file}.expected.json"
    if ! gpg --batch --status-fd 1 --verify "$signature_path" "$manifest_path" \
        > "$status_file" 2>/dev/null; then
        rm -f -- "$status_file" "$expected_manifest"
        echo "Backup manifest signature verification failed." >&2
        return 1
    fi
    valid_signature_count=$(awk -v expected="$normalized_fingerprint" '
        $1 == "[GNUPG:]" && $2 == "VALIDSIG" {
            total += 1
            if (toupper($3) == expected) exact += 1
        }
        END {
            if (total == 1 && exact == 1) print 1
            else print 0
        }
    ' "$status_file")
    if [ "$valid_signature_count" != 1 ]; then
        rm -f -- "$status_file" "$expected_manifest"
        echo "Backup manifest was not signed by the exact pinned fingerprint." >&2
        return 1
    fi

    manifest_version=$(jq -er '.version | select(. == 1 or . == 2)' "$manifest_path") || {
        rm -f -- "$status_file" "$expected_manifest"
        echo "Backup manifest logical version is invalid." >&2
        return 1
    }
    manifest_release_sha=""
    if [ "$manifest_version" = 2 ]; then
        manifest_release_sha=$(jq -er '.release_sha | select(type == "string")' "$manifest_path") || {
            rm -f -- "$status_file" "$expected_manifest"
            echo "Backup manifest release SHA is missing." >&2
            return 1
        }
    fi
    if ! _backup_manifest_write_canonical \
        "$set_id" "$database_ciphertext" "$uploads_ciphertext" "$expected_manifest" "$manifest_release_sha"; then
        rm -f -- "$status_file" "$expected_manifest"
        return 1
    fi
    if ! cmp -s -- "$manifest_path" "$expected_manifest"; then
        rm -f -- "$status_file" "$expected_manifest"
        echo "Backup manifest metadata, ciphertext hash, or byte size does not match this exact set." >&2
        return 1
    fi

    rm -f -- "$status_file" "$expected_manifest"
    echo "✅ Signed backup manifest verified."
}

# Re-verify the immutable owner-Mac Ed25519 acknowledgement before any
# readiness, deployment, cutover, or upgrade consumer trusts a committed v2
# marker. Selection is intentionally limited to the two fixed state markers;
# no caller-supplied identity, namespace, hash, set, provider, or trust root is
# accepted by the verifier.
verify_owner_mac_recovery_evidence() {
    local marker_kind="${1:-}" node_bin=/usr/bin/node command
    [ "$#" -eq 1 ] || return 2
    case "$marker_kind" in
        latest) command=verify-latest-committed ;;
        durable) command=verify-durable-committed ;;
        *) echo "Owner-Mac recovery evidence selection is invalid." >&2; return 2 ;;
    esac
    [ -f "$node_bin" ] && [ ! -L "$node_bin" ] && [ -x "$node_bin" ] || {
        echo "A trusted absolute Node.js runtime is required for owner-Mac recovery verification." >&2
        return 1
    }
    /usr/bin/env -i \
        HOME="${HOME}" \
        NERYTH_STATE_DIR="${NERYTH_STATE_DIR:-${HOME}/.local/state/neryth}" \
        PATH=/usr/bin:/bin \
        "$node_bin" "${SCRIPT_DIR}/lib/owner-mac-recovery-contract.cjs" "$command"
}
