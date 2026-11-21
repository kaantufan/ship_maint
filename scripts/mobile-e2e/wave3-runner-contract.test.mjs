import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const repository = path.resolve(scriptDirectory, '../..');
const read = (relativePath) => fs.readFileSync(path.join(repository, relativePath), 'utf8');
const iosSettingsRelaunch = '- runFlow:\n    when:\n      platform: iOS\n    commands:\n      - stopApp\n      - launchApp:\n          clearState: false\n      - extendedWaitUntil:\n          visible:\n            text: Load embedded bundle\n          timeout: 30000\n      - scrollUntilVisible:\n          element:\n            text: Load embedded bundle\n          direction: DOWN\n          timeout: 30000\n          visibilityPercentage: 100\n          centerElement: true\n      - tapOn:\n          text: Load embedded bundle\n          enabled: true\n          point: "50%,20%"\n';
test('account logout centers the exact enabled action before its mandatory sign-in proof', () => {
  const flow = read('mobile/e2e/maestro/04-account-read-only-privacy.yaml');
  assert.ok(flow.includes('- scrollUntilVisible:\n    element:\n      id: sign-out\n    direction: DOWN\n    timeout: 30000\n    visibilityPercentage: 100\n    centerElement: true\n- tapOn:\n    id: sign-out\n    enabled: true\n- extendedWaitUntil:\n    visible:\n      id: production-sign-in'));
});
test('restored iOS facilities use the supported atomic switch without dropping scope assertions', () => {
  const more = read('mobile/src/components/MorePanel.tsx');
  assert.ok(more.includes('testID={`facility-switch-option-${facility.id}`}'));
  assert.ok(more.includes('await runtime.switchFacility(facility.id)'));
  for (const [file, target] of [['05-multi-work-facility.yaml', 'SECONDARY'], ['08-device-deep-link-push.yaml', 'BASELINE']]) {
    const flow = read(`mobile/e2e/maestro/${file}`);
    assert.ok(flow.includes(`id: facility-switch-option-\${MAESTRO_E2E_${target}_FACILITY_ID}`));
    assert.ok(flow.includes(`id: facility-selection-option-\${MAESTRO_E2E_${target}_FACILITY_ID}`));
    assert.ok(flow.indexOf('id: facility-switch-option-') < flow.indexOf('when:\n      visible:\n        id: facility-selection-confirm'));
    assert.doesNotMatch(flow, /optional:/);
  }
  const work = read('mobile/e2e/maestro/05-multi-work-facility.yaml');
  for (const denied of ['UNAUTHORIZED', 'OTHER_PRINCIPAL', 'DECOY', 'BASELINE']) {
    assert.ok(work.includes(`- assertNotVisible:\n    id: assigned-work-item-\${MAESTRO_E2E_${denied}_WORK_ORDER_ID}`));
  }
});
test('privacy actor exit completes supported logout before the next native launch', () => {
  const flow = read('mobile/e2e/maestro/04-account-read-only-privacy.yaml');
  assert.ok(flow.endsWith('- tapOn:\n    id: privacy-exit-action\n- extendedWaitUntil:\n    visible:\n      id: sign-in-workspace\n      enabled: true\n    timeout: 30000\n'));
});
const iosActorLogout = '- runFlow:\n    when:\n      platform: iOS\n    commands:\n      - tapOn:\n          id: tab-label-more\n      - scrollUntilVisible:\n          element:\n            id: sign-out\n          direction: DOWN\n          timeout: 30000\n          visibilityPercentage: 100\n          centerElement: true\n      - tapOn:\n          id: sign-out\n          enabled: true\n      - extendedWaitUntil:\n          visible:\n            id: sign-in-workspace\n            enabled: true\n          timeout: 30000\n';
test('iOS actor boundaries use supported logout before the following fresh-login scenario', () => {
  const logout = iosActorLogout;
  for (const name of ['03-reconnect-applied.yaml', '05-multi-work-facility.yaml', '06b-relaunch-conflict.yaml', '07-supervisor-approval.yaml']) {
    assert.ok(read(`mobile/e2e/maestro/${name}`).endsWith(logout), `${name} must close the previous iOS session through the supported UI`);
  }
  const devices = read('mobile/e2e/maestro/08-device-deep-link-push.yaml');
  assert.ok(devices.endsWith('- assertVisible:\n    id: device-recovery-sign-out\n'), 'device recovery must retain its authenticated session for the following settings scenario');
});
test('iOS actor launches preserve paired vault files and Keychain while Android keeps clean-state launch', () => {
  const launch = '- runFlow:\n    when:\n      platform: Android\n    commands:\n      - launchApp:\n          clearState: true\n- runFlow:\n    when:\n      platform: iOS\n    commands:\n      - launchApp:\n          clearState: false\n';
  for (const file of ['04-account-read-only-privacy.yaml', '05-multi-work-facility.yaml',
    '06a-multipart-checkpoint.yaml', '07-supervisor-approval.yaml', '08-device-deep-link-push.yaml']) {
    const flow = read(`mobile/e2e/maestro/${file}`);
    assert.ok(flow.includes(launch), `${file} must not orphan iOS Keychain keys by deleting paired vault files`);
    assert.equal((flow.match(/clearState: true/g) ?? []).length, 1);
  }
});
test('device recovery reveals the exact footer after revocation without weakening either assertion', () => {
  const flow = read('mobile/e2e/maestro/08-device-deep-link-push.yaml');
  const expected = [
    '- assertNotVisible:',
    '    id: device-${MAESTRO_E2E_REVOKE_TARGET_DEVICE_ID}',
    '- scrollUntilVisible:',
    '    element:',
    '      id: device-recovery-sign-out',
    '    direction: DOWN',
    '    timeout: 30000',
    '    visibilityPercentage: 100',
    '    centerElement: true',
    '- assertVisible:',
    '    id: device-recovery-sign-out',
  ].join('\n');
  assert.ok(flow.includes(expected), 'the recovery footer must be brought into the viewport after target removal');
  assert.ok(flow.indexOf('id: confirm-device-revoke-${MAESTRO_E2E_REVOKE_TARGET_DEVICE_ID}') < flow.indexOf(expected));
  assert.match(read('mobile/src/components/DeviceRecoveryPanel.tsx'), /testID="device-recovery-sign-out"/);
});
const iosLinkConfirmation = '- runFlow:\n    when:\n      platform: iOS\n      visible:\n        text: \'(?:“Neryth CMMS” ile Açılsın[ \\u00a0]+mı\\?|Open in ["“]Neryth CMMS["”]\\??)\'\n    commands:\n      - tapOn:\n          text: \'^(Aç|Open)$\'\n          enabled: true\n          below:\n            text: \'(?:“Neryth CMMS” ile Açılsın[ \\u00a0]+mı\\?|Open in ["“]Neryth CMMS["”]\\??)\'\n      - assertNotVisible:\n          text: \'(?:“Neryth CMMS” ile Açılsın[ \\u00a0]+mı\\?|Open in ["“]Neryth CMMS["”]\\??)\'\n';
const iosUnmatchedRecovery = "- runFlow:\n    when:\n      platform: iOS\n      visible:\n        id: expo-router-unmatched\n    commands:\n      - tapOn:\n          text: '^Go back$'\n          enabled: true\n          below:\n            text: '^Unmatched Route$'\n      - assertNotVisible:\n          id: expo-router-unmatched\n";

const renderedSources = Object.freeze({
  assignedWorkList: read('mobile/src/components/AssignedWorkList.tsx'),
  workExecutionRunner: read('mobile/src/components/WorkExecutionRunner.tsx'),
  syncCenter: read('mobile/src/components/SyncCenter.tsx'),
  deviceRecoveryPanel: read('mobile/src/components/DeviceRecoveryPanel.tsx'),
});

const expectedFlows = Object.freeze([
  ['offline', '01-offline-submit.yaml', 'P0 offline submit'],
  ['relaunch', '02-relaunch-recovery.yaml', 'P0 durable relaunch recovery'],
  ['reconnect', '03-reconnect-applied.yaml', 'P0 reconnect to immutable applied receipt'],
  ['account', '04-account-read-only-privacy.yaml', 'P1 account read-only privacy recovery'],
  ['multi-work', '05-multi-work-facility.yaml', 'P1 multi work and facility isolation'],
  ['multipart-checkpoint', '06a-multipart-checkpoint.yaml', 'P1 multipart checkpoint before relaunch'],
  ['multipart-conflict', '06b-relaunch-conflict.yaml', 'P1 multipart relaunch and conflict recovery'],
  ['approval', '07-supervisor-approval.yaml', 'P1 supervisor operational approval'],
  ['device-delivery', '08-device-deep-link-push.yaml', 'P1 device deep link and push recovery'],
  ['accessibility', '09-a11y-rtl-tablet.yaml', 'P1 accessibility RTL and responsive layout'],
]);

test('native runners bind the complete ordered Wave 3 Maestro stage set', () => {
  const iosRunner = read('scripts/mobile-e2e/run-ios-simulator.sh');
  const androidRunner = read('scripts/mobile-e2e/run-android-emulator.sh');
  const receipt = read('scripts/mobile-e2e/evidence-receipt.mjs');

  for (const [stage, file, flow] of expectedFlows) {
    const source = read(`mobile/e2e/maestro/${file}`);
    assert.match(source, new RegExp(`name: ${flow.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    for (const runner of [iosRunner, androidRunner]) {
      assert.ok(
        runner.includes(`run_maestro ${stage} ${file} '${flow}'`),
        `${file} must run with an exact stage and expected-flow binding`,
      );
    }
    assert.ok(receipt.includes(`['${stage}', '${flow}']`), `${stage} must be receipt-bound`);
  }
  for (const runner of [iosRunner, androidRunner]) {
    const observed = [...runner.matchAll(/^run_maestro (\S+) (\S+) '([^']+)'$/gm)]
      .map((match) => match.slice(1));
    assert.deepEqual(observed, expectedFlows, 'native stage execution must be exact, ordered and duplicate-free');
  }
});

test('native runs are profile-bound and never imply physical-device or store evidence', () => {
  const parent = read('scripts/mobile-e2e/run-local.sh');
  const iosRunner = read('scripts/mobile-e2e/run-ios-simulator.sh');
  const androidRunner = read('scripts/mobile-e2e/run-android-emulator.sh');
  const simulatorControl = read('scripts/mobile-e2e/simulator-control.mjs');
  const receipt = read('scripts/mobile-e2e/evidence-receipt.mjs');
  const tabletDeviceType = 'com.apple.CoreSimulator.SimDeviceType.iPad-Pro-13-inch-M5-12GB';

  assert.match(parent, /--device-profile (?:phone\|tablet|\[phone\|tablet\])/);
  assert.match(parent, /NERYTH_MOBILE_E2E_DEVICE_PROFILE/);
  assert.match(iosRunner, /NERYTH_MOBILE_E2E_DEVICE_PROFILE/);
  assert.match(iosRunner, new RegExp(`device_type='${tabletDeviceType.replaceAll('.', '\\.')}'`));
  assert.equal(iosRunner.split(tabletDeviceType).length - 1, 1, 'iOS runner must have one canonical tablet device identity');
  assert.match(simulatorControl, new RegExp(`tablet: '${tabletDeviceType.replaceAll('.', '\\.')}'`));
  assert.equal(simulatorControl.split(tabletDeviceType).length - 1, 1, 'simulator cleanup must have one canonical tablet device identity');
  for (const source of [iosRunner, simulatorControl]) {
    assert.doesNotMatch(source, /iPad-Pro-13-inch-M5(?:'|$)/, 'stale unqualified M5 tablet identity must be rejected');
  }
  assert.match(androidRunner, /NERYTH_MOBILE_E2E_DEVICE_PROFILE/);
  assert.match(receipt, /deviceProfile/);
  assert.match(receipt, /physicalDeviceClaimed/);
  assert.match(receipt, /storeReleaseClaimed/);
  assert.doesNotMatch(receipt, /physicalDeviceClaimed:\s*true|storeReleaseClaimed:\s*true/);
  for (const runner of [iosRunner, androidRunner]) {
    assert.match(runner, /MAESTRO_E2E_DEVICE_PROFILE:\s*process\.env\.NERYTH_MOBILE_E2E_DEVICE_PROFILE/);
  }
  const accessibility = read('mobile/e2e/maestro/09-a11y-rtl-tablet.yaml');
  assert.match(accessibility, /MAESTRO_E2E_DEVICE_PROFILE/);
  assert.match(accessibility, /tab-layout-phone/);
  assert.ok(accessibility.includes('id: ^tab-layout-(tablet|wide)$'));
});

test('Maestro selectors bind rendered native testIDs and reject legacy enum selectors', () => {
  const offline = read('mobile/e2e/maestro/01-offline-submit.yaml');
  const relaunch = read('mobile/e2e/maestro/02-relaunch-recovery.yaml');
  const reconnect = read('mobile/e2e/maestro/03-reconnect-applied.yaml');
  const multipartStart = read('mobile/e2e/maestro/06a-multipart-checkpoint.yaml');
  const multipartRecovery = read('mobile/e2e/maestro/06b-relaunch-conflict.yaml');
  const deviceDelivery = read('mobile/e2e/maestro/08-device-deep-link-push.yaml');
  const iosRunner = read('scripts/mobile-e2e/run-ios-simulator.sh');
  const androidRunner = read('scripts/mobile-e2e/run-android-emulator.sh');
  const fixtureSource = read('backend/prisma/mobile-e2e-fixture.ts');

  assert.match(
    renderedSources.assignedWorkList,
    /testID=\{`assigned-work-item-\$\{work\.workOrderId\}`\}/,
    'assigned-work item selector must follow the rendered work-order identity',
  );
  assert.match(renderedSources.workExecutionRunner, /YES:\s*'affirmative'/);
  assert.match(renderedSources.workExecutionRunner, /NO:\s*'negative'/);
  assert.match(
    renderedSources.workExecutionRunner,
    /testID=\{`checklist-\$\{index\}-\$\{CHECKLIST_ANSWER_PRESENTATION_IDS\[answer\]\}`\}/,
  );
  const recordStatus = read('mobile/src/components/RecordStatus.tsx');
  assert.match(recordStatus, /PENDING_EVIDENCE:\s*\{ id: 'pending-evidence'/);
  assert.match(recordStatus, /APPLIED:\s*\{ id: 'applied-work'/);
  assert.match(renderedSources.syncCenter, /import \{ RecordStatus, receiptPresentation \} from '.\/RecordStatus'/);
  assert.match(recordStatus, /<StatusLabel label=\{label\} tone=\{receiptPresentation\(state\).tone\} testID=\{testID\}/);
  assert.match(
    renderedSources.syncCenter,
    /testID=\{`receipt-\$\{receiptPresentation\(state\).id\}`\}/,
  );
  assert.match(
    renderedSources.deviceRecoveryPanel,
    /testID=\{`device-\$\{device\.deviceId\}`\}/,
  );

  assert.match(
    offline,
    /- extendedWaitUntil:\n {4}visible:\n {6}id: assigned-work-item-\$\{MAESTRO_E2E_BASELINE_WORK_ORDER_ID\}\n {4}timeout:/,
    'clean-state offline flow must wait for its exact assigned work item',
  );
  const requireOrderedBlocks = (source, blocks, message) => {
    let cursor = -1;
    for (const block of blocks) {
      const index = source.indexOf(block, cursor + 1);
      assert.ok(index > cursor, `${message}: missing or out-of-order ${block}`);
      cursor = index + block.length;
    }
  };
  requireOrderedBlocks(offline, [
    '- extendedWaitUntil:\n    visible:\n      id: assigned-work-item-${MAESTRO_E2E_BASELINE_WORK_ORDER_ID}\n    timeout: 60000',
    '- tapOn:\n    id: assigned-work-item-${MAESTRO_E2E_BASELINE_WORK_ORDER_ID}',
    '- extendedWaitUntil:\n    visible:\n      id: work-detail\n    timeout: 60000',
    '- tapOn:\n    id: start-work',
  ], 'offline flow must select and open its exact assigned work before starting');

  assert.match(
    fixtureSource,
    /multipartConflict:\s*\{[\s\S]*?workOrderId:\s*secondaryWorkOrders\[2\]\.id/,
    'fixture manifest must publish a dedicated multipart conflict work order',
  );
  for (const [runnerName, runner] of [['iOS', iosRunner], ['Android', androidRunner]]) {
    assert.match(
      runner,
      /MAESTRO_E2E_MULTIPART_CONFLICT_WORK_ORDER_ID:\s*scenarios\.multipartConflict\.workOrderId,/,
      `${runnerName} runner must export the manifest multipart conflict work order`,
    );
    assert.ok(
      runner.indexOf('MAESTRO_E2E_MULTIPART_CONFLICT_WORK_ORDER_ID:') < runner.indexOf('const safe ='),
      `${runnerName} conflict work-order export must remain inside the guarded values object`,
    );
  }
  requireOrderedBlocks(multipartStart, [
    '- extendedWaitUntil:\n    visible:\n      id: assigned-work-item-${MAESTRO_E2E_MULTIPART_CONFLICT_WORK_ORDER_ID}\n    timeout: 60000',
    '- tapOn:\n    id: assigned-work-item-${MAESTRO_E2E_MULTIPART_CONFLICT_WORK_ORDER_ID}',
    '- extendedWaitUntil:\n    visible:\n      id: work-detail\n    timeout: 60000',
    '- tapOn:\n    id: start-work',
  ], 'multipart checkpoint must select and open its exact conflict work before starting');
  assert.doesNotMatch(multipartStart, /assigned-work-item-\$\{MAESTRO_E2E_BASELINE_WORK_ORDER_ID\}/);

  for (const flow of [offline, relaunch, reconnect, multipartStart, multipartRecovery]) {
    assert.doesNotMatch(flow, /receipt-(?:PENDING_EVIDENCE|APPLIED)/, 'legacy receipt enum ID must not be used');
  }
  assert.match(offline, /id: receipt-pending-evidence/);
  assert.match(relaunch, /id: receipt-pending-evidence/);
  assert.match(reconnect, /id: receipt-applied-work/);
  assert.match(multipartStart, /id: receipt-pending-evidence/);
  assert.match(multipartRecovery, /id: receipt-pending-evidence/);

  for (const flow of [offline, multipartStart]) {
    assert.match(flow, /id: checklist-0-affirmative/);
    assert.doesNotMatch(flow, /id: checklist-0-YES/);
  }
  assert.doesNotMatch(offline, /id: checklist-[012]-YES/);

  const targetDeviceWait = /- extendedWaitUntil:\n {4}visible:\n {6}id: device-\$\{MAESTRO_E2E_REVOKE_TARGET_DEVICE_ID\}\n {4}timeout:/;
  const targetDeviceWaitIndex = deviceDelivery.search(targetDeviceWait);
  const targetDeviceScroll = '- scrollUntilVisible:\n    element:\n      id: device-${MAESTRO_E2E_REVOKE_TARGET_DEVICE_ID}\n    direction: DOWN\n    timeout: 30000\n    visibilityPercentage: 100\n    centerElement: true\n';
  const targetDeviceScrollIndex = deviceDelivery.indexOf(targetDeviceScroll);
  assert.ok(targetDeviceScrollIndex > deviceDelivery.indexOf('- tapOn:\n    id: device-recovery-guidance'),
    'device recovery opens before searching its exact target below the current-device card');
  assert.equal(targetDeviceScrollIndex + targetDeviceScroll.length, targetDeviceWaitIndex,
    'bounded centered scrolling precedes the original mandatory device wait');
  const armTargetIndex = deviceDelivery.indexOf(
    '- tapOn:\n    id: arm-device-revoke-${MAESTRO_E2E_REVOKE_TARGET_DEVICE_ID}',
  );
  assert.ok(targetDeviceWaitIndex >= 0 && targetDeviceWaitIndex < armTargetIndex,
    'device flow must wait for the rendered target card before arming revoke');
  const recoveryFooterScroll = '- scrollUntilVisible:\n    element:\n      id: device-recovery-sign-out\n    direction: DOWN\n    timeout: 30000\n    visibilityPercentage: 100\n    centerElement: true\n';
  assert.ok(deviceDelivery.replace(recoveryFooterScroll, '').includes('- tapOn:\n    id: arm-device-revoke-${MAESTRO_E2E_REVOKE_TARGET_DEVICE_ID}\n- tapOn:\n    id: confirm-device-revoke-${MAESTRO_E2E_REVOKE_TARGET_DEVICE_ID}\n- assertNotVisible:\n    id: device-${MAESTRO_E2E_REVOKE_TARGET_DEVICE_ID}\n- assertVisible:\n    id: device-recovery-sign-out'),
    'the exact arm, confirmation, target removal and sign-out assertions remain mandatory');
  assert.doesNotMatch(deviceDelivery, /id: device-list-ready/);
});

test('native credential flows use the Maestro clipboard path for stable Android input', () => {
  const keyboardDismissal = '- runFlow:\n    when:\n      platform: iOS\n    commands:\n      - tapOn:\n          id: dismiss-keyboard\n      - assertNotVisible:\n          id: dismiss-keyboard\n- runFlow:\n    when:\n      platform: Android\n    commands:\n      - hideKeyboard\n';
  const credentialFlows = [
    ['01-offline-submit.yaml', ['MAESTRO_E2E_WORKSPACE', 'MAESTRO_E2E_IDENTIFIER', 'MAESTRO_E2E_PASSWORD']],
    ['04-account-read-only-privacy.yaml', [
      'MAESTRO_E2E_READ_ONLY_WORKSPACE', 'MAESTRO_E2E_READ_ONLY_IDENTIFIER', 'MAESTRO_E2E_PASSWORD',
      'MAESTRO_E2E_PRIVACY_WORKSPACE', 'MAESTRO_E2E_PRIVACY_IDENTIFIER', 'MAESTRO_E2E_PASSWORD',
    ]],
    ['05-multi-work-facility.yaml', ['MAESTRO_E2E_WORKSPACE', 'MAESTRO_E2E_IDENTIFIER', 'MAESTRO_E2E_PASSWORD']],
    ['06a-multipart-checkpoint.yaml', ['MAESTRO_E2E_WORKSPACE', 'MAESTRO_E2E_CONFLICT_IDENTIFIER', 'MAESTRO_E2E_PASSWORD']],
    ['07-supervisor-approval.yaml', ['MAESTRO_E2E_WORKSPACE', 'MAESTRO_E2E_MANAGER_IDENTIFIER', 'MAESTRO_E2E_PASSWORD']],
    ['08-device-deep-link-push.yaml', ['MAESTRO_E2E_WORKSPACE', 'MAESTRO_E2E_IDENTIFIER', 'MAESTRO_E2E_PASSWORD']],
  ];
  for (const [file, values] of credentialFlows) {
    const source = read(`mobile/e2e/maestro/${file}`);
    const lines = source.split('\n');
    assert.doesNotMatch(source, /^- hideKeyboard$/m, `${file} must not depend on geometric iOS keyboard dismissal`);
    const credentialLoads = lines.filter((line) => /^- setClipboard: "\$\{MAESTRO_E2E_/.test(line));
    assert.equal(credentialLoads.length, values.length, `${file} must retain every expected credential input`);
    for (const [index, line] of lines.entries()) {
      if (line !== '- pasteText') continue;
      assert.equal(lines[index + 1], '- setClipboard: "NERYTH_E2E_CLIPBOARD_CLEARED"',
        `${file} must overwrite the disposable credential immediately after every paste`);
      assert.equal(lines.slice(index + 2, index + 2 + keyboardDismissal.trimEnd().split('\n').length).join('\n') + '\n', keyboardDismissal,
        `${file} must use the visible iOS dismiss control and assert its disappearance after every credential paste`);
    }
    for (const value of values) {
      assert.match(source, new RegExp(`setClipboard: "\\$\\{${value}\\}"`), `${file} must clipboard-load ${value}`);
      const clipboardIndex = source.indexOf(`setClipboard: "\${${value}}"`);
      const pasteIndex = source.indexOf('- pasteText', clipboardIndex);
      assert.ok(pasteIndex > clipboardIndex, `${file} must paste ${value}`);
    }
    assert.doesNotMatch(
      source.slice(0, source.indexOf('- tapOn:\n    id: sign-in-submit')),
      /inputText: \$\{MAESTRO_E2E_/,
      `${file} must not type dynamic credentials through the flaky Android inputText path`,
    );
  }
});

test('fixture v2, scenario verification and cleanup are mandatory receipt evidence', () => {
  const parent = read('scripts/mobile-e2e/run-local.sh');
  const receipt = read('scripts/mobile-e2e/evidence-receipt.mjs');
  const redactor = read('scripts/mobile-e2e/redact-evidence.mjs');

  assert.match(parent, /manifest\.schemaVersion\s*!==\s*2/);
  assert.match(parent, /mobile:e2e:fixture:verify-native/);
  assert.match(parent, /mobile:e2e:fixture:verify-zero/);
  assert.match(parent, /mobile:e2e:fixture:scope-state/);
  for (const runner of [read('scripts/mobile-e2e/run-ios-simulator.sh'), read('scripts/mobile-e2e/run-android-emulator.sh')]) {
    const checkpoint = runner.indexOf('run_maestro multipart-checkpoint 06a-multipart-checkpoint.yaml');
    const inject = runner.indexOf('mobile:e2e:fixture:inject-version-conflict');
    const recovery = runner.indexOf('run_maestro multipart-conflict 06b-relaunch-conflict.yaml');
    assert.ok(checkpoint >= 0 && checkpoint < inject && inject < recovery, 'host injection must be ordered between 06a and 06b');
    assert.match(runner.slice(inject, recovery), /evidence-receipt\.mjs" conflict-injection/);
    assert.match(runner.slice(inject, recovery), /--manifest "\$NERYTH_MOBILE_E2E_MANIFEST"/);
  }
  assert.match(parent, /conflict-injection\.json:conflict-injection\.json/);
  assert.match(receipt, /'conflict-injection\.json'/);
  assert.match(receipt, /schemaVersion:\s*2/);
  assert.match(receipt, /scenarioVerification/);
  assert.match(receipt, /fixtureCleanup/);
  assert.match(redactor, /schemaVersion\s*!==\s*2/);
  assert.match(redactor, /nativeVerification/);
});

test('expanded flows exercise only bounded development controls and truthful UI checkpoints', () => {
  const account = read('mobile/e2e/maestro/04-account-read-only-privacy.yaml');
  const backendVerifier = read('scripts/mobile-e2e/verify-backend.mjs');
  const multiWork = read('mobile/e2e/maestro/05-multi-work-facility.yaml');
  const multipartStart = read('mobile/e2e/maestro/06a-multipart-checkpoint.yaml');
  const multipartRecovery = read('mobile/e2e/maestro/06b-relaunch-conflict.yaml');
  const approval = read('mobile/e2e/maestro/07-supervisor-approval.yaml');
  const deviceDelivery = read('mobile/e2e/maestro/08-device-deep-link-push.yaml');
  const accessibility = read('mobile/e2e/maestro/09-a11y-rtl-tablet.yaml');

  assert.match(account, /MAESTRO_E2E_READ_ONLY_/);
  assert.match(account, /MAESTRO_E2E_PRIVACY_/);
  const stopAppIndex = account.indexOf('- stopApp');
  const launchIndex = account.indexOf('- launchApp:\n          clearState: true');
  const iosLaunchIndex = account.indexOf('- launchApp:\n          clearState: false');
  assert.ok(
    stopAppIndex >= 0 && stopAppIndex < launchIndex && stopAppIndex < iosLaunchIndex,
    'account flow must stop the previous native process before either platform launch',
  );
  assert.match(account, /id: secure-unlock-action/);
  assert.match(account, /id: tab-label-more/);
  assert.match(account, /id: read-only-access-banner/);
  assert.match(account, /id: sign-out/);
  assert.doesNotMatch(account, /- extendedWaitUntil:\n {4}visible:\n {6}id: account-access-panel/);
  assert.doesNotMatch(account, /id: account-use-another/);
  assert.match(account, /privacy-deletion-status-PSEUDONYMIZATION_PENDING/);
  assert.match(account, /privacy-status-(?:result|error)/);

  const requireOrderedBlocks = (source, blocks, message) => {
    let cursor = -1;
    for (const block of blocks) {
      const index = source.indexOf(block, cursor + 1);
      assert.ok(index > cursor, `${message}: missing or out-of-order ${block}`);
      cursor = index + block.length;
    }
  };
  requireOrderedBlocks(account, [
    '- tapOn:\n    id: sign-in-submit',
    '- extendedWaitUntil:\n    visible:\n      id: secure-unlock-action\n    timeout: 60000',
    '- tapOn:\n    id: secure-unlock-action',
    '- extendedWaitUntil:\n    visible:\n      id: tab-label-more\n    timeout: 60000',
    '- tapOn:\n    id: tab-label-more',
    '- extendedWaitUntil:\n    visible:\n      id: read-only-access-banner\n    timeout: 60000',
    '- assertVisible:\n    id: read-only-access-banner',
    '- scrollUntilVisible:\n    element:\n      id: sign-out\n    direction: DOWN\n    timeout: 30000',
    '- tapOn:\n    id: sign-out',
    '- extendedWaitUntil:\n    visible:\n      id: production-sign-in\n    timeout: 30000',
  ], 'account read-only recovery must unlock, verify More, and sign out before privacy login');

  const signOutIndex = account.indexOf('- tapOn:\n    id: sign-out');
  assert.ok(signOutIndex >= 0, 'account flow must sign out the read-only session');
  const privacyLogin = account.slice(signOutIndex);
  assert.match(
    privacyLogin,
    /id: sign-in-workspace[\s\S]*?setClipboard: "\$\{MAESTRO_E2E_PRIVACY_WORKSPACE\}"[\s\S]*?- pasteText/,
    'privacy login must begin only after read-only sign-out',
  );
  assert.match(
    privacyLogin,
    /id: sign-in-identifier[\s\S]*?setClipboard: "\$\{MAESTRO_E2E_PRIVACY_IDENTIFIER\}"[\s\S]*?- pasteText/,
    'privacy login must use the exact fixture identity',
  );
  assert.match(backendVerifier, /readOnlyLogin\.outcome !== 'SESSION'/);
  assert.match(backendVerifier, /readOnlyLogin\.accountAccess\?\.state !== 'READ_ONLY_GRACE'/);
  assert.match(backendVerifier, /readOnlyLogin\.accountAccess\?\.mode !== 'READ_ONLY'/);

  assert.match(multiWork, /facility-selection-option-\$\{MAESTRO_E2E_SECONDARY_FACILITY_ID\}/);
  assert.match(multiWork, /assigned-work-item-\$\{MAESTRO_E2E_MULTI_WORK_ORDER_1_ID\}/);
  assert.match(multiWork, /assigned-work-item-\$\{MAESTRO_E2E_MULTI_WORK_ORDER_2_ID\}/);
  for (const forbidden of [
    'MAESTRO_E2E_BASELINE_WORK_ORDER_ID',
    'MAESTRO_E2E_UNAUTHORIZED_WORK_ORDER_ID',
    'MAESTRO_E2E_DECOY_WORK_ORDER_ID',
    'MAESTRO_E2E_UNAUTHORIZED_FACILITY_ID',
  ]) assert.match(multiWork, new RegExp(`assertNotVisible:[\\s\\S]{0,80}${forbidden}`));

  assert.match(multipartStart, /add-document-evidence/);
  assert.match(
    multipartStart,
    /id: assigned-work-item-\$\{MAESTRO_E2E_MULTIPART_CONFLICT_WORK_ORDER_ID\}[\s\S]*?id: mobile-online-sync-state-complete-stage-complete[\s\S]*?id: work-detail/,
    'multipart checkpoint must wait for the post-switch authoritative pull to settle before editing the draft',
  );
  assert.match(
    multipartStart,
    /id: meter-input[\s\S]*?inputText: \$\{MAESTRO_E2E_METER_READING\}[\s\S]*?- hideKeyboard[\s\S]*?id: add-document-evidence/,
    'multipart checkpoint must complete the metered work form before adding protected evidence',
  );
  assert.match(multipartStart, /evidence-ready/);
  assert.match(multipartStart, /receipt-pending-evidence/);
  assert.match(multipartRecovery, /clearState:\s*false/);
  assert.match(multipartRecovery, /sync-attention-/);
  assert.match(multipartRecovery, /conflict|correction/i);
  assert.match(
    multipartRecovery,
    /state=offline[\s\S]*?id: receipt-pending-evidence[\s\S]*?state=online/,
    'multipart recovery must unlock the retained pending receipt offline before reconnecting for conflict discovery',
  );
  assert.match(
    multipartRecovery,
    /id: secure-unlock-action[\s\S]*?id: offline-cached-work-label[\s\S]*?id: receipt-pending-evidence/,
    'multipart recovery must visibly confirm the offline retained projection before checking its pending receipt',
  );

  assert.match(approval, /MAESTRO_E2E_MANAGER_/);
  assert.match(approval, /work-approve/);
  assert.match(approval, /work-review-receipt/);

  assert.match(deviceDelivery, /MAESTRO_E2E_ANDROID_PUSH_LINK/);
  assert.match(read('scripts/mobile-e2e/run-android-emulator.sh'), /e2e\/push/);
  assert.match(deviceDelivery, /device-\$\{MAESTRO_E2E_REVOKE_TARGET_DEVICE_ID\}/);
  assert.match(deviceDelivery, /arm-device-revoke-/);
  assert.match(deviceDelivery, /device-recovery-sign-out/);

  assert.match(accessibility, /settings-locale-ar/);
  assert.match(accessibility, /settings-theme-dark/);
  assert.match(accessibility, /tab-label-/);
});


test('settings smoke recovers only authorized lifecycle states and never signs in around a lost session', () => {
  const flow = read('mobile/e2e/maestro/09-a11y-rtl-tablet.yaml');
  assert.equal(flow.split(iosSettingsRelaunch).length - 1, 1);
  assert.ok(flow.includes(`---\n${iosSettingsRelaunch}- extendedWaitUntil:`));
  const prefix = flow.slice(0, flow.indexOf('- tapOn:\n    id: tab-label-more\n'));
  const allowed = "id: '^(secure-unlock-gate|device-offline-boundary|device-recovery-back|device-recovery-sign-out|tab-label-more)$'";
  assert.ok(prefix.includes(allowed), 'font-scale recreation must await a real authorized screen');
  assert.ok(prefix.includes("id: '^(device-offline-boundary|device-recovery-back|device-recovery-sign-out)$'"));
  assert.match(prefix, /element:\n {12}id: secure-unlock-action\n {10}direction: DOWN\n {10}timeout: 30000\n {10}visibilityPercentage: 100\n {10}centerElement: true/);
  assert.match(prefix, /- tapOn:\n {10}id: secure-unlock-action\n {10}enabled: true/);
  assert.equal((prefix.match(/- tapOn:\n {10}id: secure-unlock-action/g) ?? []).length, 1);
  assert.match(prefix, /element:\n {12}id: device-recovery-back\n {10}direction: UP\n {10}timeout: 30000\n {10}visibilityPercentage: 100\n {10}centerElement: true/);
  assert.match(prefix, /- tapOn:\n {10}id: device-recovery-back\n {10}enabled: true/);
  assert.match(prefix, /- extendedWaitUntil:\n {4}visible:\n {6}id: tab-label-more\n {4}timeout: 60000/);
  assert.doesNotMatch(flow.replace(iosSettingsRelaunch, ''), /production-sign-in|sign-in-|clearState|launchApp|stopApp|optional:|password-fallback|openLink|\$\{MAESTRO_E2E_(?:PASSWORD|IDENTIFIER|WORKSPACE)/);
  assert.ok(prefix.indexOf('id: tab-label-more\n    timeout: 60000') < prefix.indexOf('id: tab-layout-phone'));
});

test('settings smoke targets every radio at large text rather than assuming a whole card fits', () => {
  const flow = read('mobile/e2e/maestro/09-a11y-rtl-tablet.yaml');
  // The tall profile card is only a scroll origin; each real radio still needs 100% visibility.
  assert.match(flow, /element:\n {6}id: account-profile-card\n {4}direction: UP\n {4}timeout: 30000\n {4}visibilityPercentage: 1\n {4}centerElement: false/);
  assert.doesNotMatch(flow, /element:\n {6}id: account-settings-card/);
  for (const [id, direction] of [['settings-locale-en','DOWN'], ['settings-theme-light','DOWN'],
    ['settings-locale-tr','UP'], ['settings-theme-dark','DOWN'], ['settings-locale-ar','UP']]) {
    const scroll = `- scrollUntilVisible:\n    element:\n      id: ${id}\n    direction: ${direction}\n    timeout: 30000\n    visibilityPercentage: 100\n    centerElement: true\n- waitForAnimationToEnd:\n    timeout: 2000\n- tapOn:\n    id: ${id}\n    enabled: true\n`;
    assert.ok(flow.includes(scroll), `${id} must be fully visible before tapping`);
  }
  assert.ok(flow.endsWith('- scrollUntilVisible:\n    element:\n      id: settings-theme-dark\n    direction: DOWN\n    timeout: 30000\n    visibilityPercentage: 100\n    centerElement: true\n- assertVisible:\n    id: settings-theme-dark\n'));
});

test('tablet settings accepts both tablet orientations but rejects phone and unrelated layouts', () => {
  const flow = read('mobile/e2e/maestro/09-a11y-rtl-tablet.yaml');
  const branch = flow.split("true: ${MAESTRO_E2E_DEVICE_PROFILE == 'tablet'}")[1];
  const selector = branch?.match(/commands:\n {6}- assertVisible:\n {10}id: ([^\n]+)/)?.[1];
  assert.ok(selector, 'tablet branch must assert its actual navigation layout');
  const matches = new RegExp(`^(?:${selector})$`);
  for (const layout of ['tab-layout-tablet', 'tab-layout-wide']) assert.ok(matches.test(layout), layout);
  for (const layout of ['tab-layout-phone', 'tab-layout', 'unrelated-tab-layout-wide', 'tab-layout-wide-hidden']) {
    assert.equal(matches.test(layout), false, layout);
  }
});

test('settings smoke waits for each committed native radio choice rather than visible controls alone', () => {
  const flow = read('mobile/e2e/maestro/09-a11y-rtl-tablet.yaml');
  const card = read('mobile/src/components/AccountSettingsCard.tsx');
  assert.match(card, /accessibilityRole="radio"/);
  assert.match(card, /accessibilityState=\{\{ checked: selected, disabled \}\}/);
  assert.match(card, /selected=\{i18n.language.startsWith\(locale\)\}/);
  assert.match(card, /selected=\{themePreference === value\}/);
  const recoveryBack = '- tapOn:\n          id: device-recovery-back\n          enabled: true\n';
  assert.equal(flow.split(recoveryBack).length - 1, 1, 'return from the previous device flow exactly once');
  assert.ok(flow.indexOf(recoveryBack) < flow.indexOf('id: tab-layout-phone'),
    'return from device management before checking the normal phone navigation');
  assert.ok(flow.indexOf(recoveryBack) < flow.indexOf('id: ^tab-layout-(tablet|wide)$'),
    'return from device management before checking the normal tablet navigation');
  const choices = ['settings-locale-en', 'settings-theme-light', 'settings-locale-tr', 'settings-theme-dark', 'settings-locale-ar'];
  let previous = -1;
  for (const id of choices) {
    const tap = `- tapOn:\n    id: ${id}\n    enabled: true\n`;
    const index = flow.indexOf(tap);
    assert.ok(index > previous);
    let expected = tap;
    for (const [platform, state] of [['Android', 'checked: true'], ['iOS', 'text: "^radio button, checked$"']]) {
      expected += `- runFlow:\n    when:\n      platform: ${platform}\n    commands:\n`;
      if (platform === 'iOS' || id === 'settings-locale-ar') {
        expected += `      - scrollUntilVisible:\n          element:\n            id: ${id}\n            enabled: true\n          direction: DOWN\n          timeout: 30000\n          visibilityPercentage: 100\n          centerElement: true\n`;
      }
      expected += `      - extendedWaitUntil:\n          visible:\n            id: ${id}\n            ${state}\n            enabled: true\n          timeout: 10000\n`;
    }
    assert.ok(flow.slice(index).startsWith(expected), `${id} must finish its selected/enabled readback before the next action`);
    previous = index + expected.length - 1;
  }
  assert.equal((flow.match(/timeout: 10000/g) ?? []).length, 10);
  assert.doesNotMatch(flow.replace(iosSettingsRelaunch, ''), /optional:|clearState:|launchApp:|selected: true/);
  for (const id of ['tab-layout-phone', '^tab-layout-(tablet|wide)$', 'tab-label-my-work', 'tab-label-assets', 'tab-label-more']) {
    assert.ok(flow.includes(`id: ${id}`), 'existing layout/navigation checks must remain');
  }
  assert.ok(flow.endsWith('- assertVisible:\n    id: settings-theme-dark\n'));
});

test('native receipt assertions bind English and Turkish labels to their rendered state', () => {
  const reconnect = read('mobile/e2e/maestro/03-reconnect-applied.yaml');
  const recovery = read('mobile/e2e/maestro/06b-relaunch-conflict.yaml');
  const locales = ['en', 'tr'].map((locale) => JSON.parse(read(`mobile/src/i18n/locales/${locale}.json`)));
  const cases = [
    [reconnect, /id: receipt-applied-work\n {4}text: "([^"]+)"/, (locale) => locale.workExecution.receipts.APPLIED.label],
    [recovery, /text: "([^"]+)"\n {10}above:\n {12}id: secure-unlock-evidence-retry/, (locale) => locale.workExecution.receipts.PENDING_EVIDENCE.label],
    [recovery, /id: secure-unlock-action\n {10}text: "([^"]+)"\n {10}enabled: true/, (locale) => locale.actions.retry],
    [recovery, /id: "sync-attention-state-\.\*"\n {4}text: "([^"]+)"/, (locale) => locale.workExecution.receipts.CONFLICT.label],
  ];
  for (const [source, selector, label] of cases) {
    const matched = source.match(selector);
    assert.ok(matched, 'localized assertion must remain bound to its semantic ID');
    const expectedLabels = locales.map(label);
    assert.equal(matched[1], `^(${expectedLabels.join('|')})$`);
    const accepted = new RegExp(matched[1]);
    for (const value of expectedLabels) assert.ok(accepted.test(value));
    for (const value of ['Accepted', 'Sunucu teslim aldı', 'Rejected', 'Reddedildi', 'Queued', 'Sırada']) {
      assert.equal(accepted.test(value), false, 'nonterminal or unrelated states must not satisfy the assertion');
    }
  }
  const gate = read('mobile/src/components/SecureUnlockGate.tsx');
  assert.match(gate, /evidenceRetry \|\| keyRetry \? 'actions\.retry'/);
  assert.match(gate, /const keyRetry = effectiveState === 'KEY_UNAVAILABLE' && initialState === 'LOCKED';/);
  assert.match(gate, /const titleKey = evidenceRetry\s*\? 'workExecution.receipts.PENDING_EVIDENCE.label'/);
  assert.match(renderedSources.syncCenter, /label=\{t\(`workExecution.receipts.\$\{item.state\}.label`\)\}/);
});

test('multipart relaunch retries only the typed evidence state at most twice before mandatory conflict assertions', () => {
  const flow = read('mobile/e2e/maestro/06b-relaunch-conflict.yaml');
  const gate = read('mobile/src/components/SecureUnlockGate.tsx');
  const online = flow.slice(flow.indexOf('transport?state=online'));
  const repeat = online.slice(online.indexOf('- repeat:'), online.indexOf('- extendedWaitUntil:\n    visible:\n      id: tab-label-more'));
  assert.match(gate, /testID=\{evidenceRetry \? 'secure-unlock-evidence-retry' : undefined\}/);
  assert.match(online, /id: "tab-label-more\|secure-unlock-evidence-retry"/);
  assert.equal((repeat.match(/times: 2/g) ?? []).length, 1);
  assert.match(repeat, /while:\n {6}visible:\n {8}id: secure-unlock-evidence-retry/);
  assert.ok(repeat.includes('assertVisible:\n          text: "^(Uploading evidence|Kanıt yükleniyor)$"\n          above:\n            id: secure-unlock-evidence-retry'));
  assert.match(repeat, /assertVisible:\n {10}id: secure-unlock-action\n {10}text: "\^\(Retry\|Yeniden dene\)\$"\n {10}enabled: true/);
  assert.equal((repeat.match(/- tapOn:/g) ?? []).length, 1);
  assert.match(repeat, /label: "Retry typed pending evidence"/);
  assert.match(repeat, /extendedWaitUntil:[\s\S]*id: "tab-label-more\|secure-unlock-evidence-retry"/);
  assert.ok(online.includes(iosLinkConfirmation));
  assert.ok(online.includes(iosUnmatchedRecovery));
  assert.doesNotMatch(online.replace(iosLinkConfirmation, '').replace(iosUnmatchedRecovery, '').replace(iosActorLogout, ''), /optional:|clearState:|launchApp:|runFlow:|keyUnavailable|KEY_UNAVAILABLE|GENERATION_STALE/);
  const mandatory = online.slice(online.indexOf('- extendedWaitUntil:\n    visible:\n      id: tab-label-more'));
  assert.match(mandatory, /^- extendedWaitUntil:\n {4}visible:\n {6}id: tab-label-more\n {4}timeout: 60000\n- tapOn:\n {4}id: tab-label-more/);
  assert.match(mandatory, /scrollUntilVisible:[\s\S]*id: "sync-attention-state-\.\*"[\s\S]*timeout: 240000/);
  assert.match(mandatory, /assertVisible:\n {4}id: "sync-attention-state-\.\*"/);
  assert.ok(mandatory.includes('assertVisible:\n    id: "sync-attention-state-.*"\n    text: "^(Conflict|Çakışma)$"'));
});


test('conflict recovery scrolls past unrelated attention and filter labels', () => {
  const source = read('mobile/e2e/maestro/06b-relaunch-conflict.yaml');
  const target = '      id: "sync-attention-state-.*"\n      text: "^(Conflict|Çakışma)$"';
  assert.ok(source.includes(`- scrollUntilVisible:\n    element:\n${target}\n    direction: DOWN\n    timeout: 240000`));
  assert.ok(source.includes(`- extendedWaitUntil:\n    visible:\n${target}\n    timeout: 240000`));
  assert.doesNotMatch(source, /id: "sync-attention-\.\*"/);
  const matches = (id, text) => /^sync-attention-state-.*$/.test(id) && /^(Conflict|Çakışma)$/.test(text);
  assert.equal(matches('sync-attention-state-fixture', 'Rejected'), false);
  assert.equal(matches('sync-attention-state-fixture', 'Reddedildi'), false);
  assert.equal(matches('sync-filter-review-conflict', 'Conflict'), false);
  assert.equal(matches('sync-attention-fixture', 'Conflict'), false);
  assert.equal(matches('sync-attention-state-fixture', 'Conflict'), true);
  assert.equal(matches('sync-attention-state-fixture', 'Çakışma'), true);
});

test('supervisor approval centers exact work and approval targets before strict assertions and taps', () => {
  const source = read('mobile/e2e/maestro/07-supervisor-approval.yaml');
  for (const target of ['work-${MAESTRO_E2E_APPROVAL_WORK_ORDER_ID}', 'work-approve']) {
    const boundedScroll = `- scrollUntilVisible:\n    element:\n      id: ${target}\n    direction: DOWN\n    timeout: 20000\n    visibilityPercentage: 100\n    centerElement: true\n`;
    const exactAssertionAndTap = `- extendedWaitUntil:\n    visible:\n      id: ${target}\n    timeout: 60000\n- tapOn:\n    id: ${target}`;
    assert.ok(source.includes(boundedScroll + exactAssertionAndTap), `${target} must be centered before its unchanged assertion and tap`);
  }
  assert.ok(source.includes('- extendedWaitUntil:\n    visible:\n      id: work-review-receipt\n    timeout: 60000'));
  assert.equal((source.match(/id: work-approve/g) ?? []).length, 3);
});
