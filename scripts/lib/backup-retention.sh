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
        "${backup_dir}/uploads_${set_id}.tar.gz.gpg"
}

_backup_set_is_complete() {
    local backup_dir="$1"
    local set_id="$2"

    [ -f "${backup_dir}/db_${set_id}.dump" ] && \
        [ -f "${backup_dir}/uploads_${set_id}.tar.gz" ]
}

_prune_backup_pattern() {
    local backup_dir="$1"
    local filename_pattern="$2"
    local max_sets="$3"
    local archive_path
    local archive_name
    local set_id
    local retained_sets=0

    while IFS= read -r archive_path; do
        archive_name="${archive_path##*/}"
        set_id="${archive_name#db_}"
        set_id="${set_id%.dump}"

        # find(1) patterns are intentionally broad enough for timestamps, so
        # validate again before a filename can count toward or enter retention.
        if [[ ! "$set_id" =~ ^(scheduled_|predeploy_)?[0-9]{8}_[0-9]{6}$ ]]; then
            continue
        fi

        # Never let an orphan consume quota and evict a recoverable set.
        if ! _backup_set_is_complete "$backup_dir" "$set_id"; then
            continue
        fi

        retained_sets=$((retained_sets + 1))
        if (( retained_sets > max_sets )); then
            remove_backup_set "$backup_dir" "$set_id"
        fi
    done < <(
        find "$backup_dir" -maxdepth 1 -type f -name "$filename_pattern" -print \
            | LC_ALL=C sort -r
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
        set_id="${set_id%.dump}"

        # Older releases may have left unrelated archives in the same folder.
        # Only backup IDs produced by Neryth are eligible for paired deletion.
        if [[ "$set_id" =~ ^(scheduled_|predeploy_)?[0-9]{8}_[0-9]{6}$ ]]; then
            remove_backup_set "$backup_dir" "$set_id"
        fi
    done < <(
        find "$backup_dir" -maxdepth 1 -type f -name 'db_*.dump' \
            -mtime "+${retain_days}" -print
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
    _prune_backup_pattern "$backup_dir" 'db_scheduled_[0-9]*.dump' "$scheduled_max"
    _prune_backup_pattern "$backup_dir" 'db_predeploy_[0-9]*.dump' "$predeploy_max"
    _prune_backup_pattern "$backup_dir" 'db_[0-9]*.dump' "$legacy_max"
}
