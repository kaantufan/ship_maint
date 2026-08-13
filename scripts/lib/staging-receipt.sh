#!/usr/bin/env bash
# Local file helpers for staging-gate receipt producers and consumers.

staging_receipt_stat_uid() {
    stat -c '%u' "$1" 2>/dev/null || stat -f '%u' "$1"
}

staging_receipt_stat_mode() {
    stat -c '%a' "$1" 2>/dev/null || stat -f '%Lp' "$1"
}

staging_receipt_require_absolute_path() {
    [[ "${1:-}" == /* ]]
}

staging_receipt_require_private_file() {
    local file="${1:-}"
    local expected_uid="${2:-$(id -u)}"
    staging_receipt_require_absolute_path "$file" || return 1
    [ -f "$file" ] && [ ! -L "$file" ] || return 1
    [ "$(staging_receipt_stat_uid "$file")" = "$expected_uid" ] || return 1
    [ "$(staging_receipt_stat_mode "$file")" = 600 ]
}

staging_receipt_write_exclusive() {
    local output="${1:-}"
    local parent temporary
    staging_receipt_require_absolute_path "$output" || return 1
    parent="$(dirname "$output")"
    [ -d "$parent" ] && [ ! -L "$parent" ] || return 1
    [ "$(staging_receipt_stat_uid "$parent")" = "$(id -u)" ] || return 1
    [ "$(staging_receipt_stat_mode "$parent")" = 700 ] || return 1
    [ ! -e "$output" ] && [ ! -L "$output" ] || return 1
    temporary="$(mktemp "${output}.tmp.XXXXXX")" || return 1
    if ! chmod 600 "$temporary" || ! cat > "$temporary" || ! ln -- "$temporary" "$output"; then
        rm -f -- "$temporary"
        return 1
    fi
    rm -f -- "$temporary"
    staging_receipt_require_private_file "$output"
}
