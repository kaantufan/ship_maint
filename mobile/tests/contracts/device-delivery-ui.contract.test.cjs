const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const mobileRoot = path.resolve(__dirname, '../..');
const read = (relativePath) => fs.readFileSync(path.join(mobileRoot, relativePath), 'utf8');

test('device recovery is a native-header screen in the account stack and leaves the five route IDs unchanged', () => {
  const layout = read('src/app/(tabs)/_layout.tsx');
  const routes = JSON.parse(read('src/navigation/routes.json'));
  assert.deepEqual(routes.tabs.map(({ id }) => id), ['my-work', 'work', 'assets', 'inbox', 'more']);
  assert.doesNotMatch(layout, /<Tabs\.Screen\s+name="devices"/);
  assert.match(read('src/app/(tabs)/more/_layout.tsx'), /<Stack\.Screen name="devices"/);
  assert.match(read('src/app/(tabs)/more/devices.tsx'), /presentation="stack"[\s\S]*<DeviceRecoveryPanel \/>/);
  assert.match(read('src/components/MorePanel.tsx'), /router\.push\('\/\(tabs\)\/more\/devices'\)/);
  assert.match(layout, /<SecureUnlockGate[\s\S]*snapshot\.phase === 'ACCESS_DISABLED'[\s\S]*<DeviceRecoveryPanel\s*\/>/);
  assert.match(layout, /deviceRoute[\s\S]*<DeviceRecoveryPanel\s*\/>[\s\S]*<FacilitySelectionGate>/);
  assert.match(read('src/components/DeviceRecoveryPanel.tsx'), /testID="device-recovery-sign-out"/);
  assert.match(layout, /<DeviceRecoveryPanel onBack=\{\(\) => router\.back\(\)\}/);
  assert.match(layout, /testID="facility-manage-devices"/);
  assert.match(layout, /router\.push\('\/\(tabs\)\/more\/devices'\)/);
  assert.match(layout, /facilitySelection\.status === 'UNAVAILABLE'/);
  assert.doesNotMatch(layout, /if \(snapshot\.phase === 'ACCESS_DISABLED'\)/);
});

test('root delivery bridge always mounts a visible localized denial notice', () => {
  const bridge = read('src/delivery/DeliveryBridge.tsx');
  assert.match(bridge, /<DeliveryNotice\s*\/>/);
  assert.match(bridge, /parseNativeDeepLinkAttempt/);
  assert.match(bridge, /MOBILE_DEEP_LINK_INVALID/);
  assert.doesNotMatch(bridge, /MOBILE_REALTIME_UNAUTHORIZED[\s\S]{0,160}resumeOnline/);
});

test('delivery boundary strictly normalizes direct, APNs, and FCM envelopes', () => {
  const notifications = read('src/delivery/notifications.ts');
  assert.match(notifications, /MAX_PUSH_ENVELOPE_BYTES/);
  assert.match(notifications, /MobilePushPayloadSchema/);
  assert.match(notifications, /JSON\.parse/);
  assert.doesNotMatch(notifications, /title|body|facilityName|personName/);
});

test('deep-link size checks run before URL parsing and preserve ownership semantics', () => {
  const deepLinks = read('src/delivery/deepLinks.ts');
  const lengthCheck = deepLinks.indexOf('value.length > 512');
  const parserCall = deepLinks.indexOf('new URL(value)');
  assert.ok(lengthCheck >= 0 && parserCall >= 0 && lengthCheck < parserCall);
  assert.ok(deepLinks.indexOf('slice(0, 32)') < lengthCheck);
  assert.match(deepLinks, /ownedScheme \? 'MOBILE_DEEP_LINK_INVALID' : 'NOT_OURS'/);
});

test('read-only recovery is narrowly available and remains vault-gated', () => {
  const accountGate = read('src/components/AccountStateGate.tsx');
  assert.match(accountGate, /accountAccess\?\.mode === 'READ_ONLY'/);
  assert.match(accountGate, /segments\.at\(-1\) === 'devices'[\s\S]*<SecureUnlockGate/);
  assert.match(accountGate, /<DeviceRecoveryPanel onBack=\{\(\) => router\.back\(\)\}/);
  assert.match(accountGate, /readOnlyRecovery \? \{ onManageDevices:/);
  assert.doesNotMatch(read('src/components/AccountAccessPanel.tsx'), /mode === 'BLOCKED'[\s\S]*onManageDevices/);
});
