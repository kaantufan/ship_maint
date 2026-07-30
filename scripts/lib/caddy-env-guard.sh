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

validate_and_export_caddy_env() {
    local LC_ALL=C
    local effective_app_domain="${APP_DOMAIN:-}"
    local effective_acme_email
    local effective_dns_provider="${DNS_PROVIDER:-cloudflare}"
    local effective_dns_token="${DNS_API_TOKEN:-}"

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

    APP_DOMAIN="$effective_app_domain"
    ACME_EMAIL="$effective_acme_email"
    DNS_PROVIDER="$effective_dns_provider"
    DNS_API_TOKEN="$effective_dns_token"
    export APP_DOMAIN ACME_EMAIL DNS_PROVIDER DNS_API_TOKEN
    readonly APP_DOMAIN ACME_EMAIL DNS_PROVIDER DNS_API_TOKEN
}
