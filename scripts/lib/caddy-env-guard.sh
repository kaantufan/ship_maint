#!/bin/bash

_caddy_env_reject() {
    printf '❌ Invalid %s for Caddy runtime configuration.\n' "$1" >&2
    return 1
}

_caddy_env_valid_hostname() {
    local hostname="$1"
    local label
    local previous_ifs="$IFS"
    local -a labels

    [ "${#hostname}" -ge 1 ] && [ "${#hostname}" -le 253 ] || return 1
    [[ "$hostname" =~ ^[a-z0-9.-]+$ ]] || return 1
    [[ "$hostname" != .* && "$hostname" != *. && "$hostname" != *..* ]] || return 1
    IFS='.' read -r -a labels <<<"$hostname"
    IFS="$previous_ifs"
    for label in "${labels[@]}"; do
        [ "${#label}" -ge 1 ] && [ "${#label}" -le 63 ] || return 1
        if [ "${#label}" -eq 1 ]; then
            [[ "$label" =~ ^[a-z0-9]$ ]] || return 1
        else
            [[ "$label" =~ ^[a-z0-9][a-z0-9-]*[a-z0-9]$ ]] || return 1
        fi
    done
}

_caddy_env_valid_email() {
    local email="$1"
    local local_part
    local email_domain

    [ "${#email}" -ge 3 ] && [ "${#email}" -le 254 ] || return 1
    [[ "$email" =~ ^([A-Za-z0-9._%+-]+)@([a-z0-9.-]+)$ ]] || return 1
    local_part="${BASH_REMATCH[1]}"
    email_domain="${BASH_REMATCH[2]}"
    [ "${#local_part}" -le 64 ] || return 1
    [[ "$local_part" != .* && "$local_part" != *. && "$local_part" != *..* ]] || return 1
    _caddy_env_valid_hostname "$email_domain"
}

_caddy_env_valid_ipv4_host_cidr() {
    local value="$1"
    local address
    local previous_ifs="$IFS"
    local -a octets
    local octet

    [[ "$value" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}/32$ ]] || return 1
    address="${value%/32}"
    IFS='.' read -r -a octets <<<"$address"
    IFS="$previous_ifs"
    [ "${#octets[@]}" -eq 4 ] || return 1
    for octet in "${octets[@]}"; do
        [[ "$octet" =~ ^(0|[1-9][0-9]{0,2})$ ]] || return 1
        (( 10#$octet <= 255 )) || return 1
    done
    (( 10#${octets[0]} >= 1 && 10#${octets[0]} <= 223 )) || return 1
}

validate_and_export_caddy_env() {
    local LC_ALL=C
    local effective_app_domain="${APP_DOMAIN:-}"
    local effective_acme_email
    local effective_dns_provider="${DNS_PROVIDER:-cloudflare}"
    local effective_dns_token="${DNS_API_TOKEN:-}"
    local configured_candidate_cidr="${SERVER_SWITCH_CANDIDATE_SOURCE_CIDR:-}"
    local configured_candidate_attestation="${SERVER_SWITCH_CANDIDATE_ORIGIN_ATTESTATION:-}"
    local effective_candidate_cidr
    local effective_candidate_attestation

    _caddy_env_valid_hostname "$effective_app_domain" || {
        _caddy_env_reject APP_DOMAIN
        return 1
    }
    effective_acme_email="${ACME_EMAIL:-admin@${effective_app_domain}}"
    _caddy_env_valid_email "$effective_acme_email" || {
        _caddy_env_reject ACME_EMAIL
        return 1
    }
    [ "$effective_dns_provider" = "cloudflare" ] || {
        _caddy_env_reject DNS_PROVIDER
        return 1
    }
    if [ "${#effective_dns_token}" -lt 1 ] ||
        [ "${#effective_dns_token}" -gt 256 ] ||
        [[ ! "$effective_dns_token" =~ ^[A-Za-z0-9_-]+$ ]]; then
        _caddy_env_reject DNS_API_TOKEN
        return 1
    fi

    if [ -n "$configured_candidate_cidr" ] || [ -n "$configured_candidate_attestation" ]; then
        [ -n "$configured_candidate_cidr" ] && [ -n "$configured_candidate_attestation" ] || {
            _caddy_env_reject SERVER_SWITCH_CANDIDATE_ORIGIN_ACCESS
            return 1
        }
        _caddy_env_valid_ipv4_host_cidr "$configured_candidate_cidr" || {
            _caddy_env_reject SERVER_SWITCH_CANDIDATE_SOURCE_CIDR
            return 1
        }
        if [ "${#configured_candidate_attestation}" -lt 43 ] ||
            [ "${#configured_candidate_attestation}" -gt 128 ] ||
            [[ ! "$configured_candidate_attestation" =~ ^[A-Za-z0-9_-]+$ ]]; then
            _caddy_env_reject SERVER_SWITCH_CANDIDATE_ORIGIN_ATTESTATION
            return 1
        fi
        effective_candidate_cidr="$configured_candidate_cidr"
        effective_candidate_attestation="$configured_candidate_attestation"
    else
        # The disabled default is reachable only from the Caddy container's
        # own loopback namespace. Direct host/Docker-gateway traffic remains
        # denied and no production secret is required outside a bounded soak.
        effective_candidate_cidr="127.0.0.1/32"
        effective_candidate_attestation="neryth-candidate-origin-access-disabled"
    fi

    APP_DOMAIN="$effective_app_domain"
    ACME_EMAIL="$effective_acme_email"
    DNS_PROVIDER="$effective_dns_provider"
    DNS_API_TOKEN="$effective_dns_token"
    SERVER_SWITCH_CANDIDATE_SOURCE_CIDR="$effective_candidate_cidr"
    SERVER_SWITCH_CANDIDATE_ORIGIN_ATTESTATION="$effective_candidate_attestation"
    export APP_DOMAIN ACME_EMAIL DNS_PROVIDER DNS_API_TOKEN
    export SERVER_SWITCH_CANDIDATE_SOURCE_CIDR SERVER_SWITCH_CANDIDATE_ORIGIN_ATTESTATION
    readonly APP_DOMAIN ACME_EMAIL DNS_PROVIDER DNS_API_TOKEN
    readonly SERVER_SWITCH_CANDIDATE_SOURCE_CIDR SERVER_SWITCH_CANDIDATE_ORIGIN_ATTESTATION
}
