import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
const root = new URL('../../', import.meta.url);
const read = (file) => fs.readFileSync(new URL(file, root), 'utf8');

test('public startup probe requires two real launches, embedded UI, and normal sign-in without credentials', () => {
  const flow = read('mobile/e2e/maestro/00-ios-startup-probe.yaml');
  assert.match(flow, /repeat:\n    times: 2\n    commands:\n      - launchApp:\n          clearState: false/);
  assert.match(flow, /visibilityPercentage: 100\n          centerElement: true/);
  assert.match(flow, /text: Load embedded bundle\n          enabled: true\n          point: "50%,20%"/);
  assert.match(flow, /id: production-sign-in\n          timeout: 60000\n      - stopApp\n$/);
  assert.doesNotMatch(flow, /optional|retry|setClipboard|inputText|pasteText|clearKeychain|clearState: true|openLink|\$\{/);
});

test('runner probes both font sizes before fixture credential loading, validates JUnit, and restores the baseline', () => {
  const runner = read('scripts/mobile-e2e/run-ios-simulator.sh');
  const start = runner.indexOf('for startup_font in large accessibility-extra-extra-extra-large; do');
  const stop = runner.indexOf('xcrun simctl ui "$simulator_udid" content_size large', start);
  assert.ok(start > runner.indexOf('xcrun simctl install'));
  assert.ok(stop > start && stop < runner.indexOf('maestro_environment='));
  const probe = runner.slice(start, stop);
  assert.match(probe, /maestro --device "\$simulator_udid" test/);
  assert.match(probe, /ios-startup-probe/);
  assert.match(probe, /maestro-junit/);
  assert.match(probe, /ios-ui-state\.mjs/);
  assert.match(read('scripts/mobile-e2e/run-local.sh'), /ios-startup-probe\.log:ios-startup-probe\.redacted\.log/);
  assert.match(read('scripts/mobile-e2e/evidence-receipt.mjs'), /'ios-startup-probe\.redacted\.log'/);
});
