const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = __dirname;
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');

test('Zapier connector uses the scoped API-key boundary and keeps publish manual', () => {
  const auth = read('authentication.js');
  const index = read('index.js');
  const readme = read('README.md');
  assert.match(auth, /apiKey/);
  assert.match(auth, /apiUrl/);
  assert.match(index, /Authorization.*Bearer/);
  assert.doesNotMatch(index, /whatsapp|telemetry|ocr|sensor/i);
  assert.match(readme, /private beta/i);
  assert.match(readme, /do not publish|approval|review/i);
});

test('connector contract exposes explicit gaps instead of claiming idempotency or pagination', () => {
  const actions = read('actions.js');
  const triggers = read('triggers.js');
  assert.match(actions, /idempotency/i);
  assert.match(triggers, /dedup|cursor|pagination/i);
});
