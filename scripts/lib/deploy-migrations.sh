#!/bin/bash
# Exact source pins for schema boundaries incompatible with old application writers.
MOBILE_MIGRATION_NAMES=(
    20260827010000_mobile_attachment_evidence_manifest
    20260827020000_mobile_sync_append_only_recovery
    20260827030000_mobile_work_order_review_receipts
    20261003202000_mobile_attachment_pending_scan_rescan
)
MOBILE_MIGRATION_CHECKSUMS=()
MOBILE_MIGRATION_STATE=""
QUIESCENCE_MIGRATION_NAMES=()
QUIESCENCE_MIGRATION_CHECKSUMS=()

load_quiescence_migration_checksums() {
    local name checksum migration_file index=0
    QUIESCENCE_MIGRATION_NAMES=("$EMAIL_MIGRATION_ONE" "$EMAIL_MIGRATION_TWO" "$MANUAL_APPROVAL_MIGRATION" "${MOBILE_MIGRATION_NAMES[@]}")
    QUIESCENCE_MIGRATION_CHECKSUMS=()
    MOBILE_MIGRATION_CHECKSUMS=()
    for name in "${QUIESCENCE_MIGRATION_NAMES[@]}"; do
        migration_file="${PROJECT_DIR}/backend/prisma/migrations/${name}/migration.sql"
        [ -f "$migration_file" ] && [ ! -L "$migration_file" ] || return 1
        checksum="$(sha256_file "$migration_file")" || return 1
        [[ "$checksum" =~ ^[0-9a-f]{64}$ ]] || return 1
        QUIESCENCE_MIGRATION_CHECKSUMS+=("$checksum")
        if [ "$index" -ge 3 ]; then MOBILE_MIGRATION_CHECKSUMS+=("$checksum"); fi
        index=$((index + 1))
    done
    EMAIL_MIGRATION_ONE_CHECKSUM="${QUIESCENCE_MIGRATION_CHECKSUMS[0]}"
    EMAIL_MIGRATION_TWO_CHECKSUM="${QUIESCENCE_MIGRATION_CHECKSUMS[1]}"
    MANUAL_APPROVAL_MIGRATION_CHECKSUM="${QUIESCENCE_MIGRATION_CHECKSUMS[2]}"
}

quiescence_migration_source_manifest() {
    local index
    for ((index = 0; index < ${#QUIESCENCE_MIGRATION_NAMES[@]}; index += 1)); do
        printf '%s|%s\n' "${QUIESCENCE_MIGRATION_NAMES[index]}" "${QUIESCENCE_MIGRATION_CHECKSUMS[index]}"
    done | jq -Rn '[inputs | split("|") | {name: .[0], checksum: .[1]}]'
}

classify_mobile_migrations() {
    local output line name checksum started_at finished rolled_back extra separators index found
    local previous_state="$MANUAL_APPROVAL_MIGRATION_STATE" previous_success_at="$MANUAL_APPROVAL_MIGRATION_SUCCESS_AT"
    local rows=(0 0 0 0) successes=(0 0 0 0) success_at=(0 0 0 0)
    local min_started_at=("" "" "" "") max_rollback_at=(0 0 0 0) invalid=(false false false false)
    local states=()
    MOBILE_MIGRATION_STATE=""
    output="$(owner_psql \
        -v migration_one="${MOBILE_MIGRATION_NAMES[0]}" -v migration_two="${MOBILE_MIGRATION_NAMES[1]}" \
        -v migration_three="${MOBILE_MIGRATION_NAMES[2]}" -v migration_four="${MOBILE_MIGRATION_NAMES[3]}" <<'SQL'
/* neryth:mobile-migration-history */
WITH expected(migration_name, ordinal) AS (
  VALUES (:'migration_one'::text, 1), (:'migration_two'::text, 2),
         (:'migration_three'::text, 3), (:'migration_four'::text, 4)
)
SELECT history.migration_name || '|' || history.checksum || '|' ||
       ((extract(epoch FROM history.started_at) * 1000000)::bigint)::text || '|' ||
       CASE WHEN history.finished_at IS NULL THEN '0' ELSE '1' END || '|' ||
       CASE WHEN history.rolled_back_at IS NULL THEN '0' ELSE '1' END
  FROM "_prisma_migrations" AS history
  JOIN expected ON expected.migration_name = history.migration_name
 ORDER BY expected.ordinal, history.started_at, history.id;
SQL
    )" || return 1
    while IFS= read -r line; do
        [ -n "$line" ] || continue
        separators="${line//[^|]/}"
        [ "${#separators}" -eq 4 ] || return 1
        IFS='|' read -r name checksum started_at finished rolled_back extra <<<"$line"
        [ -z "$extra" ] && [[ "$checksum" =~ ^[0-9a-f]{64}$ ]] &&
            [[ "$started_at" =~ ^[1-9][0-9]{0,17}$ ]] && [[ "$finished" =~ ^[01]$ ]] &&
            [[ "$rolled_back" =~ ^[01]$ ]] || return 1
        found=false
        for ((index = 0; index < 4; index += 1)); do
            if [ "$name" = "${MOBILE_MIGRATION_NAMES[index]}" ]; then found=true; break; fi
        done
        [ "$found" = true ] || return 1
        rows[index]=$((rows[index] + 1))
        [ "$checksum" = "${MOBILE_MIGRATION_CHECKSUMS[index]}" ] || invalid[index]=true
        if [ -z "${min_started_at[index]}" ] || [ "$started_at" -lt "${min_started_at[index]}" ]; then
            min_started_at[index]="$started_at"
        fi
        if [ "$rolled_back" = 1 ]; then
            [ "$finished" = 0 ] || invalid[index]=true
            [ "$started_at" -le "${max_rollback_at[index]}" ] || max_rollback_at[index]="$started_at"
        elif [ "$finished" = 1 ]; then
            successes[index]=$((successes[index] + 1))
            success_at[index]="$started_at"
        else
            invalid[index]=true
        fi
    done <<<"$output"
    MOBILE_MIGRATION_STATE=applied
    for ((index = 0; index < 4; index += 1)); do
        if [ "${rows[index]}" -eq 0 ]; then
            states[index]=pending
        elif [ "${invalid[index]}" = true ] || [ "${successes[index]}" -ne 1 ] ||
             [ "${max_rollback_at[index]}" -ge "${success_at[index]}" ] ||
             [ "$previous_state" != applied ] || [[ ! "$previous_success_at" =~ ^[0-9]+$ ]] ||
             [ "$previous_success_at" -ge "${min_started_at[index]}" ]; then
            states[index]=invalid
        else
            states[index]=applied
        fi
        if [ "${states[index]}" = invalid ]; then MOBILE_MIGRATION_STATE=invalid
        elif [ "${states[index]}" = pending ] && [ "$MOBILE_MIGRATION_STATE" != invalid ]; then MOBILE_MIGRATION_STATE=pending
        fi
        previous_state="${states[index]}"
        previous_success_at="${success_at[index]}"
    done
}
