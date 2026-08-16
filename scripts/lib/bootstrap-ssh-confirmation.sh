#!/usr/bin/env bash
# Validation helpers for the two-phase host-bootstrap SSH access proof.

bootstrap_stat_uid() {
    stat -c '%u' "$1" 2>/dev/null || stat -f '%u' "$1"
}

bootstrap_stat_mode() {
    stat -c '%a' "$1" 2>/dev/null || stat -f '%Lp' "$1"
}

bootstrap_sha256_stdin() {
    if command -v sha256sum >/dev/null 2>&1; then
        sha256sum | awk '{print $1}'
    elif command -v shasum >/dev/null 2>&1; then
        shasum -a 256 | awk '{print $1}'
    else
        return 1
    fi
}

bootstrap_require_secure_directory() {
    local directory="$1"
    local expected_uid="$2"
    local expected_mode="$3"
    [ -d "$directory" ] && [ ! -L "$directory" ] || return 1
    [ "$(bootstrap_stat_uid "$directory")" = "$expected_uid" ] || return 1
    [ "$(bootstrap_stat_mode "$directory")" = "$expected_mode" ]
}

bootstrap_require_secure_file() {
    local file="$1"
    local expected_uid="$2"
    local expected_mode="$3"
    [ -f "$file" ] && [ ! -L "$file" ] || return 1
    [ "$(bootstrap_stat_uid "$file")" = "$expected_uid" ] || return 1
    [ "$(bootstrap_stat_mode "$file")" = "$expected_mode" ]
}

bootstrap_read_ssh_challenge() {
    local file="$1"
    local line key value
    BOOTSTRAP_CHALLENGE_SCHEMA=""
    BOOTSTRAP_CHALLENGE_INVENTORY_SHA=""
    BOOTSTRAP_CHALLENGE_DEPLOY_USER=""
    BOOTSTRAP_CHALLENGE_SSH_PORT=""
    BOOTSTRAP_CHALLENGE_ALLOWED_CIDRS_SHA=""
    BOOTSTRAP_CHALLENGE_VALUE=""
    BOOTSTRAP_CHALLENGE_ISSUED_AT=""
    BOOTSTRAP_CHALLENGE_EXPIRES_AT=""
    while IFS= read -r line || [ -n "$line" ]; do
        [[ "$line" =~ ^([a-z_][a-z0-9_]*)=([A-Za-z0-9._:-]+)$ ]] || return 1
        key="${BASH_REMATCH[1]}"
        value="${BASH_REMATCH[2]}"
        case "$key" in
            schema_version) [ -z "$BOOTSTRAP_CHALLENGE_SCHEMA" ] || return 1; BOOTSTRAP_CHALLENGE_SCHEMA="$value" ;;
            inventory_sha) [ -z "$BOOTSTRAP_CHALLENGE_INVENTORY_SHA" ] || return 1; BOOTSTRAP_CHALLENGE_INVENTORY_SHA="$value" ;;
            deploy_user) [ -z "$BOOTSTRAP_CHALLENGE_DEPLOY_USER" ] || return 1; BOOTSTRAP_CHALLENGE_DEPLOY_USER="$value" ;;
            ssh_port) [ -z "$BOOTSTRAP_CHALLENGE_SSH_PORT" ] || return 1; BOOTSTRAP_CHALLENGE_SSH_PORT="$value" ;;
            ssh_allowed_cidrs_sha256) [ -z "$BOOTSTRAP_CHALLENGE_ALLOWED_CIDRS_SHA" ] || return 1; BOOTSTRAP_CHALLENGE_ALLOWED_CIDRS_SHA="$value" ;;
            challenge) [ -z "$BOOTSTRAP_CHALLENGE_VALUE" ] || return 1; BOOTSTRAP_CHALLENGE_VALUE="$value" ;;
            issued_at) [ -z "$BOOTSTRAP_CHALLENGE_ISSUED_AT" ] || return 1; BOOTSTRAP_CHALLENGE_ISSUED_AT="$value" ;;
            expires_at) [ -z "$BOOTSTRAP_CHALLENGE_EXPIRES_AT" ] || return 1; BOOTSTRAP_CHALLENGE_EXPIRES_AT="$value" ;;
            *) return 1 ;;
        esac
    done < "$file"
    [ "$BOOTSTRAP_CHALLENGE_SCHEMA" = 2 ] &&
        [[ "$BOOTSTRAP_CHALLENGE_INVENTORY_SHA" =~ ^[0-9a-f]{64}$ ]] &&
        [[ "$BOOTSTRAP_CHALLENGE_DEPLOY_USER" =~ ^[a-z_][a-z0-9_-]{0,30}$ ]] &&
        [[ "$BOOTSTRAP_CHALLENGE_SSH_PORT" =~ ^[1-9][0-9]{0,4}$ ]] &&
        [ "$BOOTSTRAP_CHALLENGE_SSH_PORT" -le 65535 ] &&
        [[ "$BOOTSTRAP_CHALLENGE_ALLOWED_CIDRS_SHA" =~ ^[0-9a-f]{64}$ ]] &&
        [[ "$BOOTSTRAP_CHALLENGE_VALUE" =~ ^[0-9a-f]{64}$ ]] &&
        [[ "$BOOTSTRAP_CHALLENGE_ISSUED_AT" =~ ^(0|[1-9][0-9]{0,11})$ ]] &&
        [[ "$BOOTSTRAP_CHALLENGE_EXPIRES_AT" =~ ^(0|[1-9][0-9]{0,11})$ ]]
}

bootstrap_read_ssh_confirmation() {
    local file="$1"
    local line key value
    BOOTSTRAP_CONFIRM_SCHEMA=""
    BOOTSTRAP_CONFIRM_INVENTORY_SHA=""
    BOOTSTRAP_CONFIRM_DEPLOY_USER=""
    BOOTSTRAP_CONFIRM_SSH_PORT=""
    BOOTSTRAP_CONFIRM_ALLOWED_CIDRS_SHA=""
    BOOTSTRAP_CONFIRM_CHALLENGE=""
    BOOTSTRAP_CONFIRM_CONFIRMED_AT=""
    BOOTSTRAP_CONFIRM_CONNECTION_SHA=""
    BOOTSTRAP_CONFIRM_REMOTE_IP=""
    BOOTSTRAP_CONFIRM_REMOTE_PORT=""
    BOOTSTRAP_CONFIRM_LOCAL_IP=""
    BOOTSTRAP_CONFIRM_LOCAL_PORT=""
    while IFS= read -r line || [ -n "$line" ]; do
        [[ "$line" =~ ^([a-z_][a-z0-9_]*)=([A-Za-z0-9._:-]+)$ ]] || return 1
        key="${BASH_REMATCH[1]}"
        value="${BASH_REMATCH[2]}"
        case "$key" in
            schema_version) [ -z "$BOOTSTRAP_CONFIRM_SCHEMA" ] || return 1; BOOTSTRAP_CONFIRM_SCHEMA="$value" ;;
            inventory_sha) [ -z "$BOOTSTRAP_CONFIRM_INVENTORY_SHA" ] || return 1; BOOTSTRAP_CONFIRM_INVENTORY_SHA="$value" ;;
            deploy_user) [ -z "$BOOTSTRAP_CONFIRM_DEPLOY_USER" ] || return 1; BOOTSTRAP_CONFIRM_DEPLOY_USER="$value" ;;
            ssh_port) [ -z "$BOOTSTRAP_CONFIRM_SSH_PORT" ] || return 1; BOOTSTRAP_CONFIRM_SSH_PORT="$value" ;;
            ssh_allowed_cidrs_sha256) [ -z "$BOOTSTRAP_CONFIRM_ALLOWED_CIDRS_SHA" ] || return 1; BOOTSTRAP_CONFIRM_ALLOWED_CIDRS_SHA="$value" ;;
            challenge) [ -z "$BOOTSTRAP_CONFIRM_CHALLENGE" ] || return 1; BOOTSTRAP_CONFIRM_CHALLENGE="$value" ;;
            confirmed_at) [ -z "$BOOTSTRAP_CONFIRM_CONFIRMED_AT" ] || return 1; BOOTSTRAP_CONFIRM_CONFIRMED_AT="$value" ;;
            ssh_connection_sha256) [ -z "$BOOTSTRAP_CONFIRM_CONNECTION_SHA" ] || return 1; BOOTSTRAP_CONFIRM_CONNECTION_SHA="$value" ;;
            remote_ip) [ -z "$BOOTSTRAP_CONFIRM_REMOTE_IP" ] || return 1; BOOTSTRAP_CONFIRM_REMOTE_IP="$value" ;;
            remote_port) [ -z "$BOOTSTRAP_CONFIRM_REMOTE_PORT" ] || return 1; BOOTSTRAP_CONFIRM_REMOTE_PORT="$value" ;;
            local_ip) [ -z "$BOOTSTRAP_CONFIRM_LOCAL_IP" ] || return 1; BOOTSTRAP_CONFIRM_LOCAL_IP="$value" ;;
            local_port) [ -z "$BOOTSTRAP_CONFIRM_LOCAL_PORT" ] || return 1; BOOTSTRAP_CONFIRM_LOCAL_PORT="$value" ;;
            *) return 1 ;;
        esac
    done < "$file"
    [ "$BOOTSTRAP_CONFIRM_SCHEMA" = 2 ] &&
        [[ "$BOOTSTRAP_CONFIRM_INVENTORY_SHA" =~ ^[0-9a-f]{64}$ ]] &&
        [[ "$BOOTSTRAP_CONFIRM_DEPLOY_USER" =~ ^[a-z_][a-z0-9_-]{0,30}$ ]] &&
        [[ "$BOOTSTRAP_CONFIRM_SSH_PORT" =~ ^[1-9][0-9]{0,4}$ ]] &&
        [ "$BOOTSTRAP_CONFIRM_SSH_PORT" -le 65535 ] &&
        [[ "$BOOTSTRAP_CONFIRM_ALLOWED_CIDRS_SHA" =~ ^[0-9a-f]{64}$ ]] &&
        [[ "$BOOTSTRAP_CONFIRM_CHALLENGE" =~ ^[0-9a-f]{64}$ ]] &&
        [[ "$BOOTSTRAP_CONFIRM_CONFIRMED_AT" =~ ^(0|[1-9][0-9]{0,11})$ ]] &&
        [[ "$BOOTSTRAP_CONFIRM_CONNECTION_SHA" =~ ^[0-9a-f]{64}$ ]] &&
        [[ "$BOOTSTRAP_CONFIRM_REMOTE_IP" =~ ^[0-9A-Fa-f:.]+$ ]] &&
        [[ "$BOOTSTRAP_CONFIRM_REMOTE_PORT" =~ ^[1-9][0-9]{0,4}$ ]] &&
        [ "$BOOTSTRAP_CONFIRM_REMOTE_PORT" -le 65535 ] &&
        [[ "$BOOTSTRAP_CONFIRM_LOCAL_IP" =~ ^[0-9A-Fa-f:.]+$ ]] &&
        [[ "$BOOTSTRAP_CONFIRM_LOCAL_PORT" =~ ^[1-9][0-9]{0,4}$ ]] &&
        [ "$BOOTSTRAP_CONFIRM_LOCAL_PORT" -le 65535 ]
}

bootstrap_validate_ssh_confirmation() {
    local challenge_file="$1"
    local confirmation_file="$2"
    local expected_inventory_sha="$3"
    local expected_deploy_user="$4"
    local expected_deploy_uid="$5"
    local expected_state_uid="$6"
    local now="$7"
    local expected_ssh_port="$8"
    local expected_allowed_cidrs="$9"
    local expected_allowed_cidrs_sha challenge_parent confirmation_parent
    local -a allowed_cidrs

    [[ "$expected_inventory_sha" =~ ^[0-9a-f]{64}$ ]] || return 1
    [[ "$expected_deploy_user" =~ ^[a-z_][a-z0-9_-]{0,30}$ ]] || return 1
    [[ "$expected_deploy_uid" =~ ^[0-9]+$ ]] || return 1
    [[ "$expected_state_uid" =~ ^[0-9]+$ ]] || return 1
    [[ "$now" =~ ^(0|[1-9][0-9]{0,11})$ ]] || return 1
    [[ "$expected_ssh_port" =~ ^[1-9][0-9]{0,4}$ ]] && [ "$expected_ssh_port" -le 65535 ] || return 1
    [ -n "$expected_allowed_cidrs" ] || return 1
    expected_allowed_cidrs_sha="$(printf '%s' "$expected_allowed_cidrs" | bootstrap_sha256_stdin)"
    [[ "$expected_allowed_cidrs_sha" =~ ^[0-9a-f]{64}$ ]] || return 1

    challenge_parent="$(dirname "$challenge_file")"
    confirmation_parent="$(dirname "$confirmation_file")"
    bootstrap_require_secure_directory "$challenge_parent" "$expected_state_uid" 700 || return 1
    bootstrap_require_secure_directory "$confirmation_parent" "$expected_deploy_uid" 700 || return 1
    bootstrap_require_secure_file "$challenge_file" "$expected_state_uid" 600 || return 1
    bootstrap_require_secure_file "$confirmation_file" "$expected_deploy_uid" 600 || return 1
    bootstrap_read_ssh_challenge "$challenge_file" || return 1
    bootstrap_read_ssh_confirmation "$confirmation_file" || return 1

    [ "$BOOTSTRAP_CHALLENGE_INVENTORY_SHA" = "$expected_inventory_sha" ] || return 1
    [ "$BOOTSTRAP_CONFIRM_INVENTORY_SHA" = "$expected_inventory_sha" ] || return 1
    [ "$BOOTSTRAP_CHALLENGE_DEPLOY_USER" = "$expected_deploy_user" ] || return 1
    [ "$BOOTSTRAP_CONFIRM_DEPLOY_USER" = "$expected_deploy_user" ] || return 1
    [ "$BOOTSTRAP_CHALLENGE_SSH_PORT" = "$expected_ssh_port" ] || return 1
    [ "$BOOTSTRAP_CONFIRM_SSH_PORT" = "$expected_ssh_port" ] || return 1
    [ "$BOOTSTRAP_CONFIRM_LOCAL_PORT" = "$expected_ssh_port" ] || return 1
    [ "$BOOTSTRAP_CHALLENGE_ALLOWED_CIDRS_SHA" = "$expected_allowed_cidrs_sha" ] || return 1
    [ "$BOOTSTRAP_CONFIRM_ALLOWED_CIDRS_SHA" = "$expected_allowed_cidrs_sha" ] || return 1
    IFS=',' read -r -a allowed_cidrs <<<"$expected_allowed_cidrs"
    python3 - "$BOOTSTRAP_CONFIRM_REMOTE_IP" "${allowed_cidrs[@]}" <<'PYSSH' >/dev/null || return 1
import ipaddress, sys
address = ipaddress.ip_address(sys.argv[1])
if not any(address in ipaddress.ip_network(value, strict=False) for value in sys.argv[2:]):
    raise SystemExit(1)
PYSSH
    [ "$BOOTSTRAP_CONFIRM_CHALLENGE" = "$BOOTSTRAP_CHALLENGE_VALUE" ] || return 1
    [ $((BOOTSTRAP_CHALLENGE_EXPIRES_AT - BOOTSTRAP_CHALLENGE_ISSUED_AT)) -eq 1800 ] || return 1
    [ "$BOOTSTRAP_CHALLENGE_ISSUED_AT" -le "$BOOTSTRAP_CONFIRM_CONFIRMED_AT" ] || return 1
    [ "$BOOTSTRAP_CONFIRM_CONFIRMED_AT" -le "$now" ] || return 1
    [ "$now" -le "$BOOTSTRAP_CHALLENGE_EXPIRES_AT" ]
}
