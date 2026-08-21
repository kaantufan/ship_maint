const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const script = path.join(__dirname, 'sample-server-switch-candidate-resources.sh');
const source = fs.readFileSync(script, 'utf8');

test('candidate sampler binds every sample to release marker and exact runtime images', () => {
  assert.match(source, /deployed-sha/);
  assert.match(source, /release-image-digests\.json/);
  assert.match(source, /docker compose -f "\$COMPOSE_FILE" ps -q "\$service"/);
  assert.match(source, /docker inspect --format '\{\{\.Image\}\}'/);
  assert.match(source, /\[ "\$runtime_image" = "\$marker_image" \]/);
  for (const service of ['backend', 'worker', 'frontend']) assert.ok(source.includes(service));
});

test('candidate sampler is read-only and emits bounded host/container headroom fields', () => {
  assert.doesNotMatch(source, /docker\s+(?:compose\s+[^\n]*\s)?(?:up|down|restart|stop|kill|rm|run|exec)\b/);
  assert.doesNotMatch(source, /\brm\s|\bmv\s|\bcp\s|\bcurl\s|\bwget\s/);
  for (const field of [
    'load1PerCore', 'memoryUsedPercent', 'diskUsedPercent', 'containers',
    'server-switch-candidate-resource-sample', 'observedAt', 'restartCount',
    'dependencies_json', 'dependency}Healthy',
  ]) assert.ok(source.includes(field), field);
  for (const dependency of ['db', 'redis', 'clamav']) assert.ok(source.includes(dependency));
  assert.match(source, /docker stats --no-stream/);
});
