#!/bin/bash

write_rollback_compose_override() {
    local override_file="${1:-}"
    local staging_file="${2:-}"
    local backend_image_ref="${3:-}"
    local worker_image_ref="${4:-}"
    local frontend_image_ref="${5:-}"

    if [ -z "$override_file" ] || [ -z "$staging_file" ] || \
       [ -z "$backend_image_ref" ] || [ -z "$worker_image_ref" ] || [ -z "$frontend_image_ref" ]; then
        echo "Rollback override paths and image references must all be non-empty." >&2
        return 1
    fi
    if [ ! -f "$override_file" ] || [ -L "$override_file" ]; then
        echo "Rollback override target must be a caller-created regular file." >&2
        return 1
    fi
    if [ -e "$staging_file" ] || [ -L "$staging_file" ]; then
        echo "Rollback override staging path already exists." >&2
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

    if ! (
        umask 077
        set -o noclobber
        : > "$staging_file"
    ) || ! chmod 600 "$staging_file" || ! jq -n \
        --arg backend "$backend_image_ref" \
        --arg worker "$worker_image_ref" \
        --arg frontend "$frontend_image_ref" \
        '{ services: {
            backend: { image: $backend },
            worker: { image: $worker },
            frontend: { image: $frontend }
        } }' > "$staging_file" || ! mv -f -- "$staging_file" "$override_file"; then
        rm -f -- "$staging_file"
        return 1
    fi
}
