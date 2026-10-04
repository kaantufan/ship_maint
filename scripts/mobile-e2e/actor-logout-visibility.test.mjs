import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';

const yaml = createRequire(new URL('../../mobile/package.json', import.meta.url))('js-yaml');
const flows = [
  '03-reconnect-applied.yaml', '04-account-read-only-privacy.yaml',
  '05-multi-work-facility.yaml', '06b-relaunch-conflict.yaml', '07-supervisor-approval.yaml',
];

for (const flow of flows) {
  test(`${flow} requires a fully visible enabled sign-out before actor replacement`, () => {
    const documents = yaml.loadAll(fs.readFileSync(new URL(`../../mobile/e2e/maestro/${flow}`, import.meta.url), 'utf8'));
    let count = 0;
    function inspect(commands) {
      if (!Array.isArray(commands)) return;
      for (const [index, command] of commands.entries()) {
        if (command?.tapOn?.id === 'sign-out') {
          count += 1;
          const scroll = commands[index - 1]?.scrollUntilVisible;
          assert.equal(scroll?.element?.id, 'sign-out');
          assert.equal(scroll.visibilityPercentage, 100, 'partial visibility can leave the tap outside the actionable viewport');
          assert.equal(scroll.centerElement, true);
          assert.equal(command.tapOn.enabled, true);
          assert.equal(command.tapOn.point, undefined, 'retain element-aware rather than coordinate taps');
          assert.equal(scroll.timeout, 30000, 'do not increase the existing boundary deadline');
          assert.equal(commands[index + 1]?.extendedWaitUntil?.timeout, 30000);
        }
        inspect(command?.runFlow?.commands);
      }
    }
    inspect(documents[1]);
    assert.equal(count, 1);
  });
}
