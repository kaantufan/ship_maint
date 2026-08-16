#!/bin/bash -p
# Launch the secret-handling staging input producer with the pinned trusted Node runtime.

set -euo pipefail
umask 077
PATH=/usr/bin:/bin
export PATH

NODE_BIN='/opt/neryth/bin/node-22.13.0'
NODE_DIGEST_FILE='/opt/neryth/bin/node-22.13.0.sha256'
ENGINE_ROOT='/opt/neryth/staging-gate'
GENERATOR="${ENGINE_ROOT}/staging-gate-input-package.cjs"

fail() {
    printf 'STAGING_INPUT_BOOTSTRAP_FAILED: %s\n' "$1" >&2
    exit 2
}

trusted_stat() {
    case "$(/usr/bin/uname -s 2>/dev/null)" in
        Darwin) /usr/bin/stat -f '%u:%Lp:%l:%d:%i:%z:%m:%c' -- "$1" 2>/dev/null ;;
        Linux) /usr/bin/stat -c '%u:%a:%h:%d:%i:%s:%Y:%Z' -- "$1" 2>/dev/null ;;
        *) return 1 ;;
    esac
}

secure_ancestor_chain() {
    local current="$1" metadata owner mode
    while true; do
        [ -d "$current" ] && [ ! -L "$current" ] || return 1
        metadata="$(trusted_stat "$current")" || return 1
        IFS=: read -r owner mode _ <<<"$metadata"
        [ "$owner" = 0 ] || return 1
        [ $((8#$mode & 8#022)) -eq 0 ] || return 1
        [ "$current" != / ] || break
        current="${current%/*}"
        [ -n "$current" ] || current=/
    done
}

secure_root_file() {
    local file="$1" executable="$2" parent metadata owner mode links
    [ -f "$file" ] && [ ! -L "$file" ] || return 1
    parent="${file%/*}"
    [ "$(cd -P -- "$parent" 2>/dev/null && pwd)" = "$parent" ] || return 1
    secure_ancestor_chain "$parent" || return 1
    metadata="$(trusted_stat "$file")" || return 1
    IFS=: read -r owner mode links _ <<<"$metadata"
    [ "$owner" = 0 ] && [ "$links" = 1 ] || return 1
    [ $((8#$mode & 8#022)) -eq 0 ] || return 1
    if [ "$executable" = true ]; then
        [ $((8#$mode & 8#100)) -ne 0 ] || return 1
    fi
}

sha256_file() {
    local output
    if [ -x /usr/bin/shasum ]; then
        output="$(/usr/bin/shasum -a 256 -- "$1" 2>/dev/null)" || return 1
    elif [ -x /usr/bin/sha256sum ]; then
        output="$(/usr/bin/sha256sum -- "$1" 2>/dev/null)" || return 1
    else
        return 1
    fi
    [[ "$output" =~ ^([0-9a-f]{64})[[:space:]] ]] || return 1
    printf '%s' "${BASH_REMATCH[1]}"
}

[[ "$-" == *p* ]] || fail 'privileged Bash mode is required.'
[ -z "${NODE_OPTIONS-}" ] || fail 'NODE_OPTIONS is forbidden.'
[ -z "${NODE_PATH-}" ] || fail 'NODE_PATH is forbidden.'
[ -z "${NPM_CONFIG_NODE_OPTIONS-}" ] || fail 'npm Node options are forbidden.'

secure_root_file "$NODE_BIN" true || fail 'pinned Node runtime identity is unsafe.'
secure_root_file "$NODE_DIGEST_FILE" false || fail 'pinned Node digest identity is unsafe.'
secure_root_file "$GENERATOR" false || fail 'input generator identity is unsafe.'

expected_digest="$(<"$NODE_DIGEST_FILE")"
[[ "$expected_digest" =~ ^[0-9a-f]{64}$ ]] || fail 'pinned Node digest is invalid.'
[ "$(/usr/bin/wc -c <"$NODE_DIGEST_FILE")" -eq 65 ] || fail 'pinned Node digest size is invalid.'
before="$(trusted_stat "$NODE_BIN")" || fail 'pinned Node metadata is unavailable.'
actual_digest="$(sha256_file "$NODE_BIN")" || fail 'pinned Node digest could not be measured.'
after="$(trusted_stat "$NODE_BIN")" || fail 'pinned Node metadata readback is unavailable.'
[ "$before" = "$after" ] && [ "$actual_digest" = "$expected_digest" ] \
    || fail 'pinned Node runtime changed or failed digest verification.'

exec /usr/bin/env -i \
    LANG=C LC_ALL=C TZ=UTC PATH=/usr/bin:/bin \
    "$NODE_BIN" "$GENERATOR" "$@"
