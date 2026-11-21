const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '../..');
const en = require('../../src/i18n/locales/en.json');
const tr = require('../../src/i18n/locales/tr.json');
const flow = (name) => fs.readFileSync(path.join(root, 'e2e/maestro', name), 'utf8');
const pattern = (state) => `^(${en.workExecution.receipts[state].label}|${tr.workExecution.receipts[state].label})$`;

test('native applied assertion binds both receipt identity and current explicit server-save copy', () => {
  const reconnect = flow('03-reconnect-applied.yaml');
  assert.ok(reconnect.includes(`- assertVisible:\n    id: receipt-applied-work\n    text: "${pattern('APPLIED')}"`));
  const matcher = new RegExp(pattern('APPLIED'));
  for (const state of ['LOCAL_DRAFT', 'QUEUED', 'ACCEPTED', 'PENDING_EVIDENCE']) {
    assert.equal(matcher.test(en.workExecution.receipts[state].label), false);
    assert.equal(matcher.test(tr.workExecution.receipts[state].label), false);
  }
});

test('offline native assertions still reject server processing after copy changes', () => {
  for (const name of ['01-offline-submit.yaml', '02-relaunch-recovery.yaml']) {
    assert.ok(flow(name).includes(`- assertNotVisible: "${pattern('ACCEPTED')}"`));
  }
  assert.ok(flow('06b-relaunch-conflict.yaml').includes(`text: "${pattern('PENDING_EVIDENCE')}"`));
});
