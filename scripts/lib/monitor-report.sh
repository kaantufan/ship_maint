#!/bin/bash

# Hands the log lines of this monitor run to the admin "System status" screen
# (backend/dist/scripts/systemStatusReport.js). Needs log(), run_monitor_local_probe,
# LOG_FILE, TIMESTAMP, COMPOSE_FILE and MONITOR_SCHEDULER_LOG_ONLY from monitor.sh.
#
# Sets two globals for the mail decision at the end of the run:
#   PANEL_INGEST        ok | skipped | failed. Anything but ok keeps the old behaviour (mail on every failing run).
#   PANEL_NEW_FAILURES  comma separated check keys that failed for the first time, only when PANEL_INGEST=ok.

PANEL_INGEST=skipped
PANEL_NEW_FAILURES=""

monitor_report_to_panel() {
    local lines out status new_failures
    PANEL_INGEST=skipped
    PANEL_NEW_FAILURES=""
    # Deploy transitions and rollback checks are log-only: their flapping must not reach the panel.
    [ "$MONITOR_SCHEDULER_LOG_ONLY" != true ] || return 0

    # Only this run's lines (every line of a run carries the same timestamp). The tail bounds the read of a large log.
    lines=$(tail -n 2000 "$LOG_FILE" | grep -F "[${TIMESTAMP}] " | grep -E '\] (✅|❌|⚠️|ℹ️)' | cut -c1-200 | head -n 200 || true)
    [ -n "$lines" ] || { PANEL_INGEST=failed; return 0; }

    # shortcut: the lines travel as one argument (about 8 KB, far below the 128 KB limit and holding no secret) because
    # run-bounded-command.sh leaves stdin at /dev/null; switch to `-e NERYTH_STATUS_LINES` if it ever grows.
    # stdin is closed explicitly so the exec can never swallow the rest of a calling loop.
    status=0
    out=$(run_monitor_local_probe docker compose -f "$COMPOSE_FILE" exec -T backend node dist/scripts/systemStatusReport.js "$lines" < /dev/null 2>/dev/null) || status=$?
    if [ "$status" -ne 0 ]; then
        PANEL_INGEST=failed
        log "ℹ️  System status: result not stored (exit ${status}); failure mail keeps its previous behaviour"
        return 0
    fi

    # The CLI prints exactly {"stored":N,"newFailures":["host-tls",...]}; anything else is treated as a failed report.
    local shape='^\{"stored":[0-9]+,"newFailures":\[(("[a-z0-9-]+")(,"[a-z0-9-]+")*)?\]\}$'
    if [[ ! "$out" =~ $shape ]]; then
        PANEL_INGEST=failed
        log "ℹ️  System status: unreadable report result; failure mail keeps its previous behaviour"
        return 0
    fi
    new_failures="${BASH_REMATCH[1]//\"/}"
    PANEL_INGEST=ok
    PANEL_NEW_FAILURES="$new_failures"
}
