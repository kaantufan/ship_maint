#!/bin/bash

# Keep public availability distinct from full release readiness. A failed
# backup, scanner or telemetry dependency must still fail the monitor and page
# the operator, but it must not be reported as an HTTP outage when the public
# application is reachable.

monitor_status_reset() {
    availability_errors=0
    readiness_errors=0
}

monitor_record_readiness_failure() {
    readiness_errors=$((readiness_errors + 1))
}

monitor_record_availability_failure() {
    availability_errors=$((availability_errors + 1))
    readiness_errors=$((readiness_errors + 1))
}

monitor_availability_status() {
    if [ "$availability_errors" -eq 0 ]; then
        printf 'UP\n'
    else
        printf 'DOWN\n'
    fi
}

monitor_readiness_status() {
    if [ "$readiness_errors" -eq 0 ]; then
        printf 'READY\n'
    else
        printf 'DEGRADED\n'
    fi
}
