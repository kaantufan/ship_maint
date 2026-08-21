#!/usr/bin/env bash
# Emit one sanitized, read-only resource sample from the candidate host.

set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
STATE_DIR="${NERYTH_STATE_DIR:-${HOME}/.local/state/neryth}"
COMPOSE_FILE="${PROJECT_DIR}/docker-compose.prod.yml"
EXPECTED_SHA=""

fail() {
    printf 'ERROR: %s\n' "$1" >&2
    exit 1
}

if [ "$#" -eq 2 ] && [ "$1" = --expected-sha ]; then
    EXPECTED_SHA="$2"
else
    fail 'Usage: sample-server-switch-candidate-resources.sh --expected-sha <40hex>'
fi
[[ "$EXPECTED_SHA" =~ ^[0-9a-f]{40}$ ]] || fail 'Expected SHA must be lowercase 40-hex.'

for command_name in docker jq awk df date; do
    command -v "$command_name" >/dev/null 2>&1 || fail "Required command is unavailable: ${command_name}."
done
[ -f "${STATE_DIR}/deployed-sha" ] && [ ! -L "${STATE_DIR}/deployed-sha" ] || fail 'Deployed SHA marker is missing or unsafe.'
[ -f "${STATE_DIR}/release-image-digests.json" ] && [ ! -L "${STATE_DIR}/release-image-digests.json" ] ||
    fail 'Release image marker is missing or unsafe.'
[ "$(tr -d '[:space:]' < "${STATE_DIR}/deployed-sha")" = "$EXPECTED_SHA" ] || fail 'Deployed SHA marker mismatch.'
jq -e --arg sha "$EXPECTED_SHA" '
  .sha == $sha
  and (.images | keys | sort) == (["backend", "frontend", "worker"] | sort)
  and (.images | all(.[]; type == "string" and test("^sha256:[a-f0-9]{64}$")))
' "${STATE_DIR}/release-image-digests.json" >/dev/null || fail 'Release image marker contract mismatch.'

containers_json='{}'
for service in backend worker frontend; do
    container_id="$(docker compose -f "$COMPOSE_FILE" ps -q "$service")"
    [[ "$container_id" =~ ^[a-f0-9]{12,64}$ ]] || fail "Candidate ${service} container is missing or ambiguous."
    runtime_image="$(docker inspect --format '{{.Image}}' "$container_id")"
    marker_image="$(jq -er --arg service "$service" '.images[$service]' "${STATE_DIR}/release-image-digests.json")"
    [ "$runtime_image" = "$marker_image" ] || fail "Candidate ${service} runtime image mismatch."
    memory_percent="$(docker stats --no-stream --format '{{.MemPerc}}' "$container_id" | tr -d '%')"
    [[ "$memory_percent" =~ ^[0-9]+([.][0-9]+)?$ ]] || fail "Candidate ${service} memory sample is invalid."
    running="$(docker inspect --format '{{.State.Running}}' "$container_id")"
    health="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$container_id")"
    restart_count="$(docker inspect --format '{{.RestartCount}}' "$container_id")"
    [ "$running" = true ] || fail "Candidate ${service} container is not running."
    [[ "$restart_count" =~ ^[0-9]+$ ]] || fail "Candidate ${service} restart sample is invalid."
    [ "$restart_count" = 0 ] || fail "Candidate ${service} container restarted."
    if [ "$service" = frontend ]; then
        [ "$health" = none ] || [ "$health" = healthy ] || fail 'Candidate frontend health is not green.'
    else
        [ "$health" = healthy ] || fail "Candidate ${service} health is not green."
    fi
    containers_json="$(jq -c --arg service "$service" --argjson memory "$memory_percent" \
        --argjson restarts "$restart_count" \
        '. + {($service): {memoryUsedPercent: $memory, running: true, healthy: true, restartCount: $restarts}}' \
        <<<"$containers_json")"
done

dependencies_json='{}'
for dependency in db redis clamav; do
    dependency_id="$(docker compose -f "$COMPOSE_FILE" ps -q "$dependency")"
    [[ "$dependency_id" =~ ^[a-f0-9]{12,64}$ ]] || fail "Candidate ${dependency} container is missing or ambiguous."
    dependency_running="$(docker inspect --format '{{.State.Running}}' "$dependency_id")"
    dependency_health="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$dependency_id")"
    [ "$dependency_running" = true ] && [ "$dependency_health" = healthy ] ||
        fail "Candidate ${dependency} dependency health is not green."
    dependencies_json="$(jq -c --arg key "${dependency}Healthy" '. + {($key): true}' <<<"$dependencies_json")"
done

cpu_count="$(getconf _NPROCESSORS_ONLN 2>/dev/null || true)"
[[ "$cpu_count" =~ ^[1-9][0-9]*$ ]] || fail 'Host CPU count is invalid.'
read -r load_one _ < /proc/loadavg
[[ "$load_one" =~ ^[0-9]+([.][0-9]+)?$ ]] || fail 'Host load sample is invalid.'
load_per_core="$(jq -n --argjson load "$load_one" --argjson cpus "$cpu_count" '$load / $cpus')"

memory_total="$(awk '/^MemTotal:/ {print $2}' /proc/meminfo)"
memory_available="$(awk '/^MemAvailable:/ {print $2}' /proc/meminfo)"
[[ "$memory_total" =~ ^[1-9][0-9]*$ && "$memory_available" =~ ^[0-9]+$ ]] || fail 'Host memory sample is invalid.'
memory_percent="$(jq -n --argjson total "$memory_total" --argjson available "$memory_available" \
    '((($total - $available) / $total) * 100)')"

disk_percent="$(df -P "$PROJECT_DIR" | awk 'NR == 2 {gsub(/%/, "", $5); print $5}')"
[[ "$disk_percent" =~ ^[0-9]+$ ]] || fail 'Host disk sample is invalid.'
observed_at="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
images="$(jq -c '.images' "${STATE_DIR}/release-image-digests.json")"

jq -cn \
    --arg releaseSha "$EXPECTED_SHA" \
    --arg observedAt "$observed_at" \
    --argjson images "$images" \
    --argjson load1PerCore "$load_per_core" \
    --argjson memoryUsedPercent "$memory_percent" \
    --argjson diskUsedPercent "$disk_percent" \
    --argjson containers "$containers_json" \
    --argjson dependencies "$dependencies_json" \
    '{schemaVersion:1,kind:"server-switch-candidate-resource-sample",releaseSha:$releaseSha,
      observedAt:$observedAt,images:$images,
      host:{load1PerCore:$load1PerCore,memoryUsedPercent:$memoryUsedPercent,diskUsedPercent:$diskUsedPercent},
      containers:$containers,dependencies:$dependencies}'
