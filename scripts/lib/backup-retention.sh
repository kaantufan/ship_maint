#!/bin/bash

require_positive_integer() {
    local name="$1"
    local value="$2"
    if [[ ! "$value" =~ ^[1-9][0-9]*$ ]]; then
        echo "❌ ${name} must be a positive integer." >&2
        return 2
    fi
}

remove_backup_set() {
    local backup_dir="$1"
    local set_id="$2"
    if [[ ! "$set_id" =~ ^(scheduled_|predeploy_)?[0-9]{8}_[0-9]{6}$ ]]; then
        echo "❌ Refusing unsafe backup set id: ${set_id}" >&2
        return 2
    fi
    rm -f -- \
        "${backup_dir}/db_${set_id}.dump" \
        "${backup_dir}/db_${set_id}.dump.gpg" \
        "${backup_dir}/uploads_${set_id}.tar.gz" \
        "${backup_dir}/uploads_${set_id}.tar.gz.gpg" \
        "${backup_dir}/backup_${set_id}.manifest.json" \
        "${backup_dir}/backup_${set_id}.manifest.json.asc"
}

_backup_set_is_complete() {
    local backup_dir="$1"
    local set_id="$2"

    if [ -f "${backup_dir}/db_${set_id}.dump.gpg" ] && \
       [ -f "${backup_dir}/uploads_${set_id}.tar.gz.gpg" ] && \
       [ -f "${backup_dir}/backup_${set_id}.manifest.json" ] && \
       [ -f "${backup_dir}/backup_${set_id}.manifest.json.asc" ]; then
        return 0
    fi

    # Legacy plaintext sets remain recoverable and count toward the bounded
    # quota until they are migrated. Mixed or unsigned encrypted sets do not.
    [ -f "${backup_dir}/db_${set_id}.dump" ] && \
        [ -f "${backup_dir}/uploads_${set_id}.tar.gz" ]
}

_prune_backup_pattern() {
    local backup_dir="$1"
    local backup_kind="$2"
    local max_sets="$3"
    local archive_path
    local archive_name
    local set_id
    local retained_sets=0

    while IFS= read -r archive_path; do
        archive_name="${archive_path##*/}"
        set_id="${archive_name#db_}"
        set_id="${set_id%.gpg}"
        set_id="${set_id%.dump}"

        # find(1) patterns are intentionally broad enough for timestamps, so
        # validate again before a filename can count toward or enter retention.
        if [[ ! "$set_id" =~ ^(scheduled_|predeploy_)?[0-9]{8}_[0-9]{6}$ ]]; then
            continue
        fi

        case "$backup_kind" in
            scheduled) [[ "$set_id" == scheduled_* ]] || continue ;;
            predeploy) [[ "$set_id" == predeploy_* ]] || continue ;;
            legacy) [[ "$set_id" != scheduled_* && "$set_id" != predeploy_* ]] || continue ;;
            *) echo "❌ Unknown backup kind: ${backup_kind}" >&2; return 2 ;;
        esac

        # Never let an orphan, mixed pair, or unsigned ciphertext consume quota
        # and evict a recoverable set.
        if ! _backup_set_is_complete "$backup_dir" "$set_id"; then
            continue
        fi

        retained_sets=$((retained_sets + 1))
        if (( retained_sets > max_sets )); then
            remove_backup_set "$backup_dir" "$set_id"
        fi
    done < <(
        find "$backup_dir" -maxdepth 1 -type f \
            \( -name 'db_*.dump' -o -name 'db_*.dump.gpg' \) -print \
            | sed -E 's/[.]gpg$//' \
            | LC_ALL=C sort -ru
    )
}

_prune_backup_sets_by_age() {
    local backup_dir="$1"
    local retain_days="$2"
    local archive_path
    local archive_name
    local set_id

    while IFS= read -r archive_path; do
        archive_name="${archive_path##*/}"
        set_id="${archive_name#db_}"
        set_id="${set_id%.gpg}"
        set_id="${set_id%.dump}"

        # Older releases may have left unrelated archives in the same folder.
        # Only backup IDs produced by Neryth are eligible for paired deletion.
        if [[ "$set_id" =~ ^(scheduled_|predeploy_)?[0-9]{8}_[0-9]{6}$ ]]; then
            remove_backup_set "$backup_dir" "$set_id"
        fi
    done < <(
        find "$backup_dir" -maxdepth 1 -type f \
            \( -name 'db_*.dump' -o -name 'db_*.dump.gpg' \) \
            -mtime "+${retain_days}" -print \
            | sed -E 's/[.]gpg$//' \
            | LC_ALL=C sort -u
    )
}

prune_local_backup_sets() {
    local backup_dir="$1"
    local retain_days="$2"
    local scheduled_max="$3"
    local predeploy_max="$4"
    local legacy_max="$5"

    require_positive_integer BACKUP_RETAIN_DAYS "$retain_days" || return
    require_positive_integer BACKUP_SCHEDULED_MAX_SETS "$scheduled_max" || return
    require_positive_integer BACKUP_PREDEPLOY_MAX_SETS "$predeploy_max" || return
    require_positive_integer BACKUP_LEGACY_MAX_SETS "$legacy_max" || return

    if [ ! -d "$backup_dir" ]; then
        echo "❌ Backup directory does not exist: ${backup_dir}" >&2
        return 2
    fi

    _prune_backup_sets_by_age "$backup_dir" "$retain_days"
    _prune_backup_pattern "$backup_dir" scheduled "$scheduled_max"
    _prune_backup_pattern "$backup_dir" predeploy "$predeploy_max"
    _prune_backup_pattern "$backup_dir" legacy "$legacy_max"
}
