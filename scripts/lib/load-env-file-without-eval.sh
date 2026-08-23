#!/bin/bash

# Parse simple dotenv KEY=VALUE records as data. Values are never evaluated,
# expanded, sourced, or passed through a shell parser.
load_env_file_without_eval() {
    local env_file="$1"
    local protected_names="${2:-}"
    local mode owner_uid line key value quote
    local seen_keys=$'\n'

    [ -f "$env_file" ] && [ ! -L "$env_file" ] || {
        echo "Environment file must be a regular non-symlink file: ${env_file}" >&2
        return 1
    }
    mode=$(stat -c '%a' "$env_file" 2>/dev/null || stat -f '%Lp' "$env_file") || return 1
    owner_uid=$(stat -c '%u' "$env_file" 2>/dev/null || stat -f '%u' "$env_file") || return 1
    if [ "$owner_uid" -ne "$(id -u)" ] || [ $((8#$mode & 077)) -ne 0 ]; then
        echo "Environment file must be owner-owned and grant no group or other permissions: ${env_file}" >&2
        return 1
    fi

    while IFS= read -r line || [ -n "$line" ]; do
        line="${line%$'\r'}"
        case "$line" in ''|'#'*) continue ;; esac
        [[ "$line" =~ ^([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]] || {
            echo "Environment file contains an unsupported or unsafe line." >&2
            return 1
        }
        key="${BASH_REMATCH[1]}"
        value="${BASH_REMATCH[2]}"

        case "$key" in
            PATH|HOME|BASH*|ENV|SHELLOPTS|IFS|CDPATH|GLOBIGNORE|LD_PRELOAD|LD_LIBRARY_PATH|\
            UID|EUID|PPID|PWD|OLDPWD|SHELL|SHLVL|RANDOM|SECONDS|LINENO|FUNCNAME|GROUPS|PIPESTATUS|\
            DIRSTACK|OPTARG|OPTIND|DOCKER_HOST|DOCKER_CONTEXT|DOCKER_CONFIG|SCRIPT_DIR|PROJECT_DIR|COMPOSE_FILE)
                echo "Environment file may not override runtime control variable ${key}." >&2
                return 1
                ;;
        esac
        case " ${protected_names} " in
            *" ${key} "*)
                echo "Environment file may not override protected variable ${key}." >&2
                return 1
                ;;
        esac
        case "$seen_keys" in
            *$'\n'"$key"$'\n'*)
                echo "Environment file contains a duplicate key: ${key}" >&2
                return 1
                ;;
        esac
        seen_keys="${seen_keys}${key}"$'\n'

        if [[ "$value" == \"* ]] || [[ "$value" == \'* ]]; then
            quote="${value:0:1}"
            [ "${#value}" -ge 2 ] && [ "${value: -1}" = "$quote" ] || {
                echo "Environment file contains an unterminated quoted value for ${key}." >&2
                return 1
            }
            value="${value:1:${#value}-2}"
        fi
        printf -v "$key" '%s' "$value" || return 1
        export "${key?}" || return 1
    done < "$env_file"
}
