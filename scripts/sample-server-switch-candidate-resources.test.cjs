const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const script = path.join(__dirname, 'sample-server-switch-candidate-resources.sh');
const source = fs.readFileSync(script, 'utf8');

test('candidate sampler uses a fixed interpreter suitable for root-only sudo execution', () => {
  assert.ok(source.startsWith('#!/bin/bash\n'));
});

test('candidate sampler binds every sample to release marker and exact runtime images', () => {
  assert.match(source, /deployed-sha/);
  assert.match(source, /release-image-digests\.json/);
  assert.match(source, /"\$DOCKER_BIN" --config "\$DOCKER_CONFIG" ps --no-trunc/);
  assert.match(source, /label=com\.docker\.compose\.project=\$\{PROJECT_NAME\}/);
  assert.match(source, /label=com\.docker\.compose\.service=\$\{service\}/);
  assert.match(source, /--filter status=running --format '\{\{\.ID\}\}'/);
  assert.match(source, /"\$DOCKER_BIN" inspect --format '\{\{\.Image\}\}'/);
  assert.match(source, /\[ "\$runtime_image" = "\$marker_image" \]/);
  assert.match(source, /org\.opencontainers\.image\.revision/);
  assert.match(source, /\[ "\$source_revision" = "\$EXPECTED_SHA" \]/);
  assert.match(source, /imageId: \$imageId, sourceRevision: \$sourceRevision/);
  for (const service of ['backend', 'worker', 'frontend']) assert.ok(source.includes(service));
});

test('candidate sampler is read-only and emits bounded host/container headroom fields', () => {
  assert.doesNotMatch(source, /"\$DOCKER_BIN"\s+(?:compose\s+[^\n]*\s)?(?:up|down|restart|stop|kill|rm|run|exec)\b/);
  assert.doesNotMatch(source, /\brm\s|\bmv\s|\bcp\s|\bcurl\s|\bwget\s/);
  for (const field of [
    'load1PerCore', 'memoryUsedPercent', 'diskUsedPercent', 'containers',
    'server-switch-candidate-resource-sample', 'observedAt', 'restartCount',
    'dependencies_json', 'dependency_health',
  ]) assert.ok(source.includes(field), field);
  for (const dependency of ['db', 'redis', 'clamav']) assert.ok(source.includes(dependency));
  assert.match(source, /dependency_restart_count/);
  assert.match(source, /dependency_image/);
  assert.match(source, /"\$DOCKER_BIN" stats --no-stream/);
  assert.match(source, /PROJECT_NAME='neryth'/);
  assert.match(source, /DISK_PATH='\/var\/lib\/docker'/);
  assert.match(source, /DOCKER_CONFIG='\/etc\/neryth\/docker-cli'/);
  assert.match(source, /AWK_BIN='\/usr\/bin\/mawk'/);
  assert.doesNotMatch(source, /\/usr\/bin\/awk|"\$DOCKER_BIN"[^\n]*\bcompose\b/);
});
