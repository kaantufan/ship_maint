const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');

const mobileRoot = path.resolve(__dirname, '../..');
const fixtures = require(path.join(mobileRoot, 'src/fixtures/foundation.json'));
const navigation = require(path.join(mobileRoot, 'src/navigation/routes.json'));

test('fixture status labels remain translation keys rather than backend claims', () => {
  for (const state of [...fixtures.saveStates, ...fixtures.galleryStates]) {
    assert.match(fixtures.stateTranslationKeys[state], /^states\.[a-zA-Z]+\.(title|label)$/);
  }
});

test('navigation labels are localized keys', () => {
  for (const tab of navigation.tabs) {
    assert.match(tab.labelKey, /^navigation\./);
    assert.match(tab.accessibilityLabelKey, /^accessibility\./);
  }
});
