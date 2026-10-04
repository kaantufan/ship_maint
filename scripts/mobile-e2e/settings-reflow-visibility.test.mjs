import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';

const yaml = createRequire(new URL('../../mobile/package.json', import.meta.url))('js-yaml');

test('Android reacquires the Arabic radio after translated large-font content reflows', () => {
  const [, commands] = yaml.loadAll(fs.readFileSync(
    new URL('../../mobile/e2e/maestro/09-a11y-rtl-tablet.yaml', import.meta.url), 'utf8',
  ));
  const press = commands.findIndex((command) => command?.tapOn?.id === 'settings-locale-ar');
  assert.ok(press >= 0);
  const android = commands.slice(press + 1).find((command) => command?.runFlow?.when?.platform === 'Android').runFlow.commands;
  assert.deepEqual(android[0], { scrollUntilVisible: {
    element: { id: 'settings-locale-ar', enabled: true }, direction: 'DOWN', timeout: 30000,
    visibilityPercentage: 100, centerElement: true,
  } });
  assert.deepEqual(android[1], { extendedWaitUntil: {
    visible: { id: 'settings-locale-ar', checked: true, enabled: true }, timeout: 10000,
  } });
  assert.equal(android.length, 2, 'no extra tap, retry, or state mutation may replace the selected-state assertion');
});
