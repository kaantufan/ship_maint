import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const repository = path.resolve(scriptDirectory, '../..');
const read = (relativePath) => fs.readFileSync(path.join(repository, relativePath), 'utf8');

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
  const receipt = read('scripts/mobile-e2e/evidence-receipt.mjs');

  assert.match(parent, /--device-profile (?:phone\|tablet|\[phone\|tablet\])/);
  assert.match(parent, /NERYTH_MOBILE_E2E_DEVICE_PROFILE/);
  assert.match(iosRunner, /NERYTH_MOBILE_E2E_DEVICE_PROFILE/);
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
  assert.match(accessibility, /tab-layout-tablet/);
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
  const multiWork = read('mobile/e2e/maestro/05-multi-work-facility.yaml');
  const multipartStart = read('mobile/e2e/maestro/06a-multipart-checkpoint.yaml');
  const multipartRecovery = read('mobile/e2e/maestro/06b-relaunch-conflict.yaml');
  const approval = read('mobile/e2e/maestro/07-supervisor-approval.yaml');
  const deviceDelivery = read('mobile/e2e/maestro/08-device-deep-link-push.yaml');
  const accessibility = read('mobile/e2e/maestro/09-a11y-rtl-tablet.yaml');

  assert.match(account, /MAESTRO_E2E_READ_ONLY_/);
  assert.match(account, /MAESTRO_E2E_PRIVACY_/);
  assert.match(account, /account-access-state-readOnlyAccess/);
  assert.match(account, /privacy-deletion-status-PSEUDONYMIZATION_PENDING/);
  assert.match(account, /privacy-status-(?:result|error)/);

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
  assert.match(multipartStart, /evidence-ready/);
  assert.match(multipartStart, /receipt-PENDING_EVIDENCE/);
  assert.match(multipartRecovery, /clearState:\s*false/);
  assert.match(multipartRecovery, /sync-attention-/);
  assert.match(multipartRecovery, /conflict|correction/i);

  assert.match(approval, /MAESTRO_E2E_MANAGER_/);
  assert.match(approval, /work-approve/);
  assert.match(approval, /work-review-receipt/);

  assert.match(deviceDelivery, /MAESTRO_E2E_ANDROID_PUSH_LINK/);
  assert.match(read('scripts/mobile-e2e/run-android-emulator.sh'), /e2e\/push/);
  assert.match(deviceDelivery, /device-list-/);
  assert.match(deviceDelivery, /arm-device-revoke-/);
  assert.match(deviceDelivery, /device-recovery-sign-out/);

  assert.match(accessibility, /settings-locale-ar/);
  assert.match(accessibility, /settings-theme-dark/);
  assert.match(accessibility, /tab-label-/);
});
