#!/bin/bash

set -uo pipefail

if [ "$#" -lt 2 ]; then
    echo 'Usage: run-bounded-command.sh <positive-seconds> <command> [args...]' >&2
    exit 2
fi
if [[ ! "$1" =~ ^[1-9][0-9]*$ ]]; then
    echo 'Usage: run-bounded-command.sh <positive-seconds> <command> [args...]' >&2
    exit 2
fi

deadline_seconds="$1"
shift
child_pid=""
watchdog_pid=""
deadline_marker="$(mktemp "${TMPDIR:-/tmp}/neryth-bounded-command-deadline.XXXXXX")" || exit 1
chmod 600 "$deadline_marker" || {
    rm -f -- "$deadline_marker"
    exit 1
}

command -v pgrep >/dev/null 2>&1 || {
    echo 'pgrep is required for bounded process-tree cleanup.' >&2
    exit 127
}

collect_descendant_pids() {
    local parent_pid="$1"
    local descendant
    kill -STOP "$parent_pid" 2>/dev/null || return 0
    while IFS= read -r descendant; do
        [ -n "$descendant" ] || continue
        collect_descendant_pids "$descendant"
        printf '%s\n' "$descendant"
    done < <(pgrep -P "$parent_pid" 2>/dev/null || true)
}

terminate_process_tree() {
    local signal="$1"
    local root_pid="$2"
    local descendants="${3-}"

    # Freeze the command leader before enumerating descendants. Without this
    # barrier a shell can spawn its next command between pgrep and kill,
    # escaping the bounded process tree while still inheriting our pipes.
    if [ "$#" -lt 3 ]; then
        descendants=$(collect_descendant_pids "$root_pid")
    fi
    if [ -n "$descendants" ]; then
        while IFS= read -r descendant; do
            [ -n "$descendant" ] || continue
            kill "-${signal}" "$descendant" 2>/dev/null || true
        done <<< "$descendants"
    fi
    kill "-${signal}" "$root_pid" 2>/dev/null || true
    if [ "$signal" != "KILL" ]; then
        # TERM is queued while the leader is stopped. Resume it only after all
        # known descendants have received the same terminal signal.
        kill -CONT "$root_pid" 2>/dev/null || true
        while IFS= read -r descendant; do
            [ -n "$descendant" ] || continue
            kill -CONT "$descendant" 2>/dev/null || true
        done <<< "$descendants"
    fi
}

cleanup_bounded_command() {
    local descendants
    if [ -n "$watchdog_pid" ]; then
        if [ ! -s "$deadline_marker" ]; then
            terminate_process_tree TERM "$watchdog_pid"
        fi
        wait "$watchdog_pid" 2>/dev/null || true
    fi
    if [ -n "$child_pid" ] && kill -0 "$child_pid" 2>/dev/null; then
        descendants=$(collect_descendant_pids "$child_pid")
        terminate_process_tree KILL "$child_pid" "$descendants"
        wait "$child_pid" 2>/dev/null || true
    fi
    rm -f -- "$deadline_marker"
}

trap 'cleanup_bounded_command; exit 129' HUP
trap 'cleanup_bounded_command; exit 130' INT
trap 'cleanup_bounded_command; exit 143' TERM

"$@" &
child_pid=$!
(
    sleep "$deadline_seconds"
    kill -0 "$child_pid" 2>/dev/null || exit 0
    printf 'deadline-expired\n' > "$deadline_marker"
    # Freeze before enumeration and terminate without a TERM grace period.
    # A TERM handler could spawn an uncaptured child and exit, leaving a new
    # orphan mutating build output. The caller owns higher-level cleanup.
    descendants=$(collect_descendant_pids "$child_pid")
    terminate_process_tree KILL "$child_pid" "$descendants"
) >/dev/null 2>&1 &
watchdog_pid=$!

wait "$child_pid"
status=$?
if [ ! -s "$deadline_marker" ]; then
    terminate_process_tree TERM "$watchdog_pid"
fi
# After a deadline, finish the watchdog's captured-tree termination even if
# the leader has already exited. The caller can then clean its owned output.
wait "$watchdog_pid" 2>/dev/null || true
watchdog_pid=""
child_pid=""
if [ -s "$deadline_marker" ]; then
    status=124
fi
rm -f -- "$deadline_marker"
exit "$status"
