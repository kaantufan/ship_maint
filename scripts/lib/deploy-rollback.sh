#!/bin/bash

create_rollback_compose_override() {
    local backend_image_ref="${1:-}"
    local worker_image_ref="${2:-}"
    local frontend_image_ref="${3:-}"
    local override_file

    if [ -z "$backend_image_ref" ] || [ -z "$worker_image_ref" ] || [ -z "$frontend_image_ref" ]; then
        echo "Rollback image references must all be non-empty." >&2
        return 1
    fi
    case "${backend_image_ref}${worker_image_ref}${frontend_image_ref}" in
        *$'\n'*|*$'\r'*)
            echo "Rollback image references must not contain line breaks." >&2
            return 1
            ;;
    esac
    if ! command -v jq >/dev/null 2>&1; then
        echo "jq is required to create the rollback Compose override." >&2
        return 1
    fi

    override_file="$(
        umask 077
        mktemp "${TMPDIR:-/tmp}/neryth-rollback-compose.XXXXXX"
    )" || return 1
    if ! chmod 600 "$override_file" || ! jq -n \
        --arg backend "$backend_image_ref" \
        --arg worker "$worker_image_ref" \
        --arg frontend "$frontend_image_ref" \
        '{ services: {
            backend: { image: $backend },
            worker: { image: $worker },
            frontend: { image: $frontend }
        } }' > "$override_file"; then
        rm -f "$override_file"
        return 1
    fi

    printf '%s\n' "$override_file"
}
