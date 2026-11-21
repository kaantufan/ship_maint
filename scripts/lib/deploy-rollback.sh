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

# Rollback must not reuse the failed release's Compose file: on 2026-11-06 an
# invalid new file broke both the deploy and its rollback. Put the running
# release's tracked file back in the checkout so rollback, monitor.sh and every
# `docker compose -f` probe parse the configuration the old containers came from.
restore_release_compose_file() {
    local project_dir="${1:-}"
    local release_sha="${2:-}"
    local compose_file="${3:-}"
    local relative_path="${compose_file#"${project_dir}/"}"
    local staging_file="${compose_file}.rollback-$$"

    if [ -z "$project_dir" ] || [[ ! "$release_sha" =~ ^[0-9a-f]{40}$ ]] || \
       [ "$relative_path" = "$compose_file" ] || [ ! -f "$compose_file" ] || [ -L "$compose_file" ]; then
        echo "Release Compose restore needs a project dir, a full release SHA and a regular tracked file." >&2
        return 1
    fi
    if [ -e "$staging_file" ] || [ -L "$staging_file" ]; then
        echo "Release Compose staging path already exists." >&2
        return 1
    fi
    if ! git -C "$project_dir" show "${release_sha}:${relative_path}" > "$staging_file"; then
        rm -f -- "$staging_file"
        return 1
    fi
    if cmp -s -- "$staging_file" "$compose_file"; then
        rm -f -- "$staging_file"
        return 0
    fi
    if ! mv -f -- "$staging_file" "$compose_file"; then
        rm -f -- "$staging_file"
        return 1
    fi
}
