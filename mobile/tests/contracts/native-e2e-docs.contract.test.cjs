const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const mobileRoot = path.resolve(__dirname, '../..');
const repositoryRoot = path.resolve(mobileRoot, '..');
const readRepository = (relativePath) => fs.readFileSync(path.join(repositoryRoot, relativePath), 'utf8');

const ownedDocs = [
  'mobile/README.md',
  'docs/runbooks/mobile-device-signing-store-gates.md',
  'docs/mobile/design/CLAUDE_DESIGN_PROMPT_PACK.md',
  'docs/reports/mobile-release/README.md',
  'docs/reports/mobile-release/native-development-e2e.md',
];

const nativeFlows = Object.freeze([
  ['01-offline-submit.yaml', 'P0 offline submit'],
  ['02-relaunch-recovery.yaml', 'P0 durable relaunch recovery'],
  ['03-reconnect-applied.yaml', 'P0 reconnect to immutable applied receipt'],
  ['04-account-read-only-privacy.yaml', 'P1 account read-only privacy recovery'],
  ['05-multi-work-facility.yaml', 'P1 multi work and facility isolation'],
  ['06a-multipart-checkpoint.yaml', 'P1 multipart checkpoint before relaunch'],
  ['06b-relaunch-conflict.yaml', 'P1 multipart relaunch and conflict recovery'],
  ['07-supervisor-approval.yaml', 'P1 supervisor operational approval'],
  ['08-device-deep-link-push.yaml', 'P1 device deep link and push recovery'],
  ['09-a11y-rtl-tablet.yaml', 'P1 accessibility RTL and responsive layout'],
]);

test('mobile README describes the implemented runtime without a full-offline or store claim', () => {
  const readme = readRepository('mobile/README.md');
  assert.doesNotMatch(
    readme,
    /Authentication, backend connectivity, durable synchronization, and the SQLCipher offline vault are deliberately reserved/,
  );
  for (const implementedBoundary of [
    'login', 'session', 'biometric', 'facility', 'My Work', 'offline queue', 'evidence',
    'multipart', 'recovery', 'requests', 'assets', 'Inbox', 'approval', 'devices',
    'privacy', 'settings', 'accessibility',
  ]) assert.match(readme, new RegExp(implementedBoundary, 'i'), implementedBoundary);
  assert.match(readme, /Requests, QR authorization, supervisor approval, device revocation and privacy mutations remain online-only/);
  assert.match(readme, /DEVELOPMENT_BUILD_PASS/);
  assert.match(readme, /does not mean production-ready, store-ready or release-approved/);
});

test('native development evidence documents and source bind the complete ordered 01-09 scenario set', () => {
  const report = readRepository('docs/reports/mobile-release/native-development-e2e.md');
  const iosRunner = readRepository('scripts/mobile-e2e/run-ios-simulator.sh');
  const androidRunner = readRepository('scripts/mobile-e2e/run-android-emulator.sh');
  for (const [file, flow] of nativeFlows) {
    const maestro = readRepository(`mobile/e2e/maestro/${file}`);
    assert.match(maestro, new RegExp(`name: ${flow.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    assert.match(report, new RegExp(`\`${file}\`[\\s\\S]{0,220}${flow}`));
    assert.ok(iosRunner.includes(file), `iOS runner is missing ${file}`);
    assert.ok(androidRunner.includes(file), `Android runner is missing ${file}`);
  }
  assert.ok(report.indexOf('`01-offline-submit.yaml`') < report.indexOf('`09-a11y-rtl-tablet.yaml`'));
});

test('native evidence keeps fixture, receipt, cleanup and external boundaries explicit', () => {
  const report = readRepository('docs/reports/mobile-release/native-development-e2e.md');
  for (const required of [
    'fixture schema v2', 'development-only controls', 'source ownership', 'scenario verification',
    'fixture cleanup', 'source verification', 'DEVELOPMENT_BUILD_PASS',
    'physical iOS', 'physical Android', 'APNs', 'FCM', 'VoiceOver', 'TalkBack',
    'signed IPA', 'signed AAB', 'hostile PostgreSQL', 'Node 22',
  ]) assert.match(report, new RegExp(required, 'i'), required);
  assert.match(report, /physicalDeviceClaimed[^\n]*false/);
  assert.match(report, /storeReleaseClaimed[^\n]*false/);
  assert.match(report, /No simulator or emulator receipt may be relabelled as production or store evidence/);
});

test('native documentation pins the profile CLI and receipt v2 boundary', () => {
  const report = readRepository('docs/reports/mobile-release/native-development-e2e.md');
  const parent = readRepository('scripts/mobile-e2e/run-local.sh');
  const receipt = readRepository('scripts/mobile-e2e/evidence-receipt.mjs');
  for (const platform of ['--ios-simulator', '--android-emulator']) {
    for (const profile of ['phone', 'tablet']) {
      assert.match(report, new RegExp(`${platform} --device-profile ${profile}`));
    }
  }
  assert.match(parent, /--device-profile (?:phone\|tablet|\[phone\|tablet\])/);
  for (const field of [
    'deviceProfile', 'stages', 'scenarioVerification', 'fixtureCleanup',
    'physicalDevice', 'storeRelease', 'biometric', 'airplaneMode',
  ]) {
    assert.match(receipt, new RegExp(field), field);
    assert.match(report, new RegExp(`\`${field}\``), field);
  }
});

test('native documentation bounds the server batch digest evidence without a recompute claim', () => {
  const report = readRepository('docs/reports/mobile-release/native-development-e2e.md');
  assert.match(report, /stored immutable full-wire batch digest/);
  assert.match(report, /non-zero digest shape and exact device, scope, operation membership and operation order/);
  assert.match(report, /does not persist the offline lease token or `deviceSignature`/);
  assert.match(report, /cannot independently recompute that full-wire digest/);
  assert.match(report, /must not claim an independent exact wire-digest recomputation/);
});

test('native evidence status is pinned to committed source gates and exact native receipts', () => {
  const report = readRepository('docs/reports/mobile-release/native-development-e2e.md');
  assert.match(report, /8fedb36ce98864e6c88ea4d1c53e1a73a447b012/);
  assert.match(report, /bd429d966df7c6aab631fb8fc45f43123d1ff970/);
  assert.match(report, /159\/159/);
  assert.match(report, /15\/15/);
  assert.match(report, /24\/24/);
  assert.match(report, /13\/13/);
  assert.match(report, /ten YAML/);
  assert.match(report, /byte-equal[\s\S]{0,40}SQLCipher CNG/);
  assert.match(report, /11f4760713123a311a676c954606f1faa3b6ca20/);
  assert.match(report, /full runner source[\s\S]{0,20}168\/168/);
  assert.match(report, /runner exited with status 130/);
  assert.match(report, /phone `BLOCKED_ENVIRONMENT` by SDK\/runtime mismatch with tablet\n`NOT_RUN` and no receipt/);
  // Earlier failed iOS runs stay recorded next to the passing receipts.
  assert.match(report, /iOS Simulator phone \(earlier\) \| `2018e58c93a7919e5147c40bc1abaa1bc5643ca4`: run `9264ae845056b33a930071db8472ad19` `FAILED`[\s\S]{0,120}run `575d595d3fd6b92ed0f44bfab2cb9017` `FAILED`[\s\S]{0,80}no receipt/);
  for (const [profile, nonce, receipt] of [
    ['phone', 'cc3bb6ff51931cc6c5508a51a84fac06', '8ddfee2bb233c1b0ee6b6349c9654751c7bab651662903d530c43922eb942dc2'],
    ['tablet', 'f0471b2dc3c36793c8a09dbf0c3ded27', '21ce0d18352a3ef9bc5f033f8962814e6ca650b9f3624a0ab8bb08ea852fca58'],
  ]) {
    assert.match(report, new RegExp(`\\| iOS Simulator ${profile} \\| \`DEVELOPMENT_BUILD_PASS\` at \`86f0685f3359fae76d65a133c9ca8a358d708b7b\`, run \`${nonce}\`, receipt SHA-256 \`${receipt}\`; stages 01–09 \\(10\\/10\\) \`PASS\` \\|`));
  }
  assert.match(report, /Android Emulator phone\/tablet \| Phone `INTERRUPTED_NO_RECEIPT`[\s\S]{0,100}tablet `NOT_RUN`/);
  assert.match(report, /interrupted run produced no valid receipt/);
  assert.match(report, /Android `NOT_ESTABLISHED`, no Android `DEVELOPMENT_BUILD_PASS` receipt was produced/);
  assert.match(report, /iOS Simulator phone and tablet `DEVELOPMENT_BUILD_PASS` \(development evidence only\)/);
});

test('release docs link development evidence without weakening the external receipt gate', () => {
  for (const relativePath of [
    'mobile/README.md',
    'docs/runbooks/mobile-device-signing-store-gates.md',
    'docs/reports/mobile-release/README.md',
  ]) {
    const source = readRepository(relativePath);
    assert.match(source, /native-development-e2e\.md/);
  }
  const runbook = readRepository('docs/runbooks/mobile-device-signing-store-gates.md');
  const receipt = readRepository('docs/reports/mobile-release/README.md');
  for (const source of [runbook, receipt]) {
    assert.match(source, /BLOCKED_EXTERNAL_INPUT/);
    assert.match(source, /releaseAllowed[^\n]*false/);
  }
});

test('design prompt pack retains its approved prompt and adds a source-aligned reusable UI crosswalk', () => {
  const pack = readRepository('docs/mobile/design/CLAUDE_DESIGN_PROMPT_PACK.md');
  for (const component of [
    'AppScaffold', 'OperationalContext', 'FieldProjectionState', 'FieldStatePanel',
    'FieldRecordCard', 'WorkExecutionRunner', 'SyncCenter', 'DeviceRecoveryPanel',
    'AccessibleStateMessage',
  ]) assert.match(pack, new RegExp(`\`${component}\``), component);
  for (const state of [
    'offline-no-cache', 'stale', 'interrupted', 'queued', 'partial', 'conflict',
    'rejected', 'recovered', 'rate-limit',
  ]) assert.match(pack, new RegExp(state, 'i'), state);
  assert.match(pack, /minimumTouchTarget/);
  assert.match(pack, /maximumScale/);
  assert.match(pack, /focusIndicatorWidth/);
});

test('owned documentation links resolve to tracked or newly owned local files', () => {
  for (const relativePath of ownedDocs) {
    const absolutePath = path.join(repositoryRoot, relativePath);
    assert.equal(fs.existsSync(absolutePath), true, `${relativePath} is missing`);
    const source = fs.readFileSync(absolutePath, 'utf8');
    for (const match of source.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
      const target = match[1];
      if (/^(?:https?:|mailto:|#)/.test(target)) continue;
      const withoutAnchor = target.split('#')[0];
      assert.equal(
        fs.existsSync(path.resolve(path.dirname(absolutePath), withoutAnchor)),
        true,
        `${relativePath} has a broken link: ${target}`,
      );
    }
  }
});
