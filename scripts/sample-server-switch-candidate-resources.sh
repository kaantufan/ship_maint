#!/bin/bash
# Emit one sanitized, read-only resource sample from the candidate host.

set -euo pipefail
umask 077

readonly PROJECT_NAME='neryth'
readonly DISK_PATH='/var/lib/docker'
readonly STATE_DIR='/home/nerythdeploy/.local/state/neryth'
readonly DOCKER_CONFIG='/etc/neryth/docker-cli'
readonly DOCKER_BIN='/usr/bin/docker'
readonly JQ_BIN='/usr/bin/jq'
readonly AWK_BIN='/usr/bin/mawk'
readonly DF_BIN='/usr/bin/df'
readonly DATE_BIN='/bin/date'
readonly TR_BIN='/usr/bin/tr'
readonly GETCONF_BIN='/usr/bin/getconf'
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

for command_path in "$DOCKER_BIN" "$JQ_BIN" "$AWK_BIN" "$DF_BIN" "$DATE_BIN" "$TR_BIN" "$GETCONF_BIN"; do
    [ -x "$command_path" ] && [ ! -L "$command_path" ] || fail "Required fixed command is unavailable: ${command_path}."
done
[ -f "${STATE_DIR}/deployed-sha" ] && [ ! -L "${STATE_DIR}/deployed-sha" ] || fail 'Deployed SHA marker is missing or unsafe.'
[ -f "${STATE_DIR}/release-image-digests.json" ] && [ ! -L "${STATE_DIR}/release-image-digests.json" ] ||
    fail 'Release image marker is missing or unsafe.'
[ "$("$TR_BIN" -d '[:space:]' < "${STATE_DIR}/deployed-sha")" = "$EXPECTED_SHA" ] || fail 'Deployed SHA marker mismatch.'
"$JQ_BIN" -e --arg sha "$EXPECTED_SHA" '
  .sha == $sha
  and (.images | keys | sort) == (["backend", "frontend", "worker"] | sort)
  and (.images | all(.[]; type == "string" and test("^sha256:[a-f0-9]{64}$")))
' "${STATE_DIR}/release-image-digests.json" >/dev/null || fail 'Release image marker contract mismatch.'

containers_json='{}'
for service in backend worker frontend; do
    container_id="$("$DOCKER_BIN" --config "$DOCKER_CONFIG" ps --no-trunc \
        --filter "label=com.docker.compose.project=${PROJECT_NAME}" \
        --filter "label=com.docker.compose.service=${service}" \
        --filter status=running --format '{{.ID}}')"
    [[ "$container_id" =~ ^[a-f0-9]{64}$ ]] || fail "Candidate ${service} container is missing or ambiguous."
    runtime_image="$("$DOCKER_BIN" inspect --format '{{.Image}}' "$container_id")"
    marker_image="$("$JQ_BIN" -er --arg service "$service" '.images[$service]' "${STATE_DIR}/release-image-digests.json")"
    [ "$runtime_image" = "$marker_image" ] || fail "Candidate ${service} runtime image mismatch."
    source_revision="$("$DOCKER_BIN" image inspect --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}' "$runtime_image")"
    [ "$source_revision" = "$EXPECTED_SHA" ] || fail "Candidate ${service} image source revision mismatch."
    memory_percent="$("$DOCKER_BIN" stats --no-stream --format '{{.MemPerc}}' "$container_id" | "$TR_BIN" -d '%')"
    [[ "$memory_percent" =~ ^[0-9]+([.][0-9]+)?$ ]] || fail "Candidate ${service} memory sample is invalid."
    running="$("$DOCKER_BIN" inspect --format '{{.State.Running}}' "$container_id")"
    health="$("$DOCKER_BIN" inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$container_id")"
    restart_count="$("$DOCKER_BIN" inspect --format '{{.RestartCount}}' "$container_id")"
    [ "$running" = true ] || fail "Candidate ${service} container is not running."
    [[ "$restart_count" =~ ^[0-9]+$ ]] || fail "Candidate ${service} restart sample is invalid."
    [ "$restart_count" = 0 ] || fail "Candidate ${service} container restarted."
    if [ "$service" = frontend ]; then
        [ "$health" = none ] || [ "$health" = healthy ] || fail 'Candidate frontend health is not green.'
    else
        [ "$health" = healthy ] || fail "Candidate ${service} health is not green."
    fi
    containers_json="$("$JQ_BIN" -c --arg service "$service" --arg imageId "$runtime_image" \
        --arg sourceRevision "$source_revision" --argjson memory "$memory_percent" \
        --argjson restarts "$restart_count" \
        '. + {($service): {imageId: $imageId, sourceRevision: $sourceRevision,
          memoryUsedPercent: $memory, running: true, healthy: true, restartCount: $restarts}}' \
        <<<"$containers_json")"
done

dependencies_json='{}'
for dependency in db redis clamav; do
    dependency_id="$("$DOCKER_BIN" --config "$DOCKER_CONFIG" ps --no-trunc \
        --filter "label=com.docker.compose.project=${PROJECT_NAME}" \
        --filter "label=com.docker.compose.service=${dependency}" \
        --filter status=running --format '{{.ID}}')"
    [[ "$dependency_id" =~ ^[a-f0-9]{64}$ ]] || fail "Candidate ${dependency} container is missing or ambiguous."
    dependency_running="$("$DOCKER_BIN" inspect --format '{{.State.Running}}' "$dependency_id")"
    dependency_health="$("$DOCKER_BIN" inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$dependency_id")"
    dependency_restart_count="$("$DOCKER_BIN" inspect --format '{{.RestartCount}}' "$dependency_id")"
    dependency_image="$("$DOCKER_BIN" inspect --format '{{.Image}}' "$dependency_id")"
    [ "$dependency_running" = true ] && [ "$dependency_health" = healthy ] ||
        fail "Candidate ${dependency} dependency health is not green."
    [ "$dependency_restart_count" = 0 ] || fail "Candidate ${dependency} dependency restarted."
    [[ "$dependency_image" =~ ^sha256:[a-f0-9]{64}$ ]] || fail "Candidate ${dependency} image ID is invalid."
    dependencies_json="$("$JQ_BIN" -c --arg key "$dependency" --arg image "$dependency_image" \
        '. + {($key): {imageId:$image,running:true,healthy:true,restartCount:0}}' <<<"$dependencies_json")"
done

cpu_count="$("$GETCONF_BIN" _NPROCESSORS_ONLN 2>/dev/null || true)"
[[ "$cpu_count" =~ ^[1-9][0-9]*$ ]] || fail 'Host CPU count is invalid.'
read -r load_one _ < /proc/loadavg
[[ "$load_one" =~ ^[0-9]+([.][0-9]+)?$ ]] || fail 'Host load sample is invalid.'
load_per_core="$("$JQ_BIN" -n --argjson load "$load_one" --argjson cpus "$cpu_count" '$load / $cpus')"

memory_total="$("$AWK_BIN" '/^MemTotal:/ {print $2}' /proc/meminfo)"
memory_available="$("$AWK_BIN" '/^MemAvailable:/ {print $2}' /proc/meminfo)"
[[ "$memory_total" =~ ^[1-9][0-9]*$ && "$memory_available" =~ ^[0-9]+$ ]] || fail 'Host memory sample is invalid.'
memory_percent="$("$JQ_BIN" -n --argjson total "$memory_total" --argjson available "$memory_available" \
    '((($total - $available) / $total) * 100)')"

disk_percent="$("$DF_BIN" -P "$DISK_PATH" | "$AWK_BIN" 'NR == 2 {gsub(/%/, "", $5); print $5}')"
[[ "$disk_percent" =~ ^[0-9]+$ ]] || fail 'Host disk sample is invalid.'
observed_at="$("$DATE_BIN" -u '+%Y-%m-%dT%H:%M:%SZ')"
images="$("$JQ_BIN" -c '.images' "${STATE_DIR}/release-image-digests.json")"

"$JQ_BIN" -cn \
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
