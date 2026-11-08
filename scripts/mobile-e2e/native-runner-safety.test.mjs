import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const directory = path.dirname(new URL(import.meta.url).pathname);
const repository = path.resolve(directory, '../..');
const read = (relative) => fs.readFileSync(path.join(repository, relative), 'utf8');
test('persistence probe failures retain the pre-probe scope baseline and stop before backend startup', () => {
  const runner = read('scripts/mobile-e2e/run-local.sh');
  const baseline = runner.indexOf('mobile:e2e:fixture:scope-state >"$scope_before"');
  const probe = runner.indexOf('npx ts-node --files prisma/mobile-e2e-fixture.ts verify-exact-persistence');
  const started = runner.indexOf('node dist/index.js');
  assert.ok(baseline >= 0 && probe > baseline && started > probe);
  assert.match(runner.slice(probe, started), /phase='fixture-exact-persistence-verified'/);
  assert.doesNotMatch(runner.slice(probe, started), /\|\| true/);
  assert.match(runner, /gateway lifecycle initialized; process not started/);
});
const iosLinkPrompt = String.raw`(?:“Neryth CMMS” ile Açılsın[ \u00a0]+mı\?|Open in ["“]Neryth CMMS["”]\??)`;
const iosLinkConfirmation = '- runFlow:\n    when:\n      platform: iOS\n      visible:\n        text: \'(?:“Neryth CMMS” ile Açılsın[ \\u00a0]+mı\\?|Open in ["“]Neryth CMMS["”]\\??)\'\n    commands:\n      - tapOn:\n          text: \'^(Aç|Open)$\'\n          enabled: true\n          below:\n            text: \'(?:“Neryth CMMS” ile Açılsın[ \\u00a0]+mı\\?|Open in ["“]Neryth CMMS["”]\\??)\'\n      - assertNotVisible:\n          text: \'(?:“Neryth CMMS” ile Açılsın[ \\u00a0]+mı\\?|Open in ["“]Neryth CMMS["”]\\??)\'\n';
const iosUnmatchedRecovery = "- runFlow:\n    when:\n      platform: iOS\n      visible:\n        id: expo-router-unmatched\n    commands:\n      - tapOn:\n          text: '^Go back$'\n          enabled: true\n          below:\n            text: '^Unmatched Route$'\n      - assertNotVisible:\n          id: expo-router-unmatched\n";

test('native runner keeps secrets out of argv and binds the persistent fault stages', () => {
  const runner = read('scripts/mobile-e2e/run-ios-simulator.sh');
  const offlineFlow = read('mobile/e2e/maestro/01-offline-submit.yaml');
  const relaunchFlow = read('mobile/e2e/maestro/02-relaunch-recovery.yaml');
  const flows = [
    offlineFlow,
    relaunchFlow,
    read('mobile/e2e/maestro/03-reconnect-applied.yaml'),
  ].join('\n');
  assert.doesNotMatch(runner, /-e\s+[^\n]*PASSWORD/);
  assert.match(runner, /export MAESTRO_E2E_PASSWORD=/);
  assert.match(flows, /\$\{MAESTRO_E2E_PASSWORD\}/);
  assert.match(flows, /state=offline/);
  assert.match(flows, /stopApp/);
  assert.match(flows, /clearState: false/);
  assert.match(flows, /state=online/);
  assert.match(flows, /receipt-applied-work/);
  assert.match(
    offlineFlow.replaceAll(iosLinkConfirmation, '').replaceAll(iosUnmatchedRecovery, ''),
    /state=offline[^\n]*\n- back\n- extendedWaitUntil:[\s\S]*?id: secure-unlock-action[\s\S]*?- tapOn:[\s\S]*?id: secure-unlock-action[\s\S]*?- assertVisible:[\s\S]*?id: offline-cached-work-label/,
    'the offline control link must return from Expo Router and reopen the background-locked vault before checking runtime state',
  );
  assert.match(
    read('mobile/e2e/maestro/03-reconnect-applied.yaml').replaceAll(iosLinkConfirmation, '').replaceAll(iosUnmatchedRecovery, ''),
    /state=online[^\n]*\n- back\n- extendedWaitUntil:[\s\S]*?id: secure-unlock-action[\s\S]*?- tapOn:[\s\S]*?id: secure-unlock-action[\s\S]*?- extendedWaitUntil:[\s\S]*?id: receipt-applied-work/,
    'the online control link must return from Expo Router and reopen the background-locked vault before checking the applied receipt',
  );
  assert.match(offlineFlow, /text: Load embedded bundle/);
  assert.match(relaunchFlow, /text: Load embedded bundle/);
  assert.ok(
    offlineFlow.indexOf('text: Load embedded bundle') < offlineFlow.indexOf('id: production-sign-in'),
    'the development client must load the retained embedded bundle before app assertions',
  );
  assert.ok(
    relaunchFlow.indexOf('text: Load embedded bundle') < relaunchFlow.indexOf('id: secure-unlock-action'),
    'a cold relaunch must reload the retained embedded bundle before recovery assertions',
  );
  for (const sequence of [
    /id: sign-in-workspace[\s\S]*?setClipboard: "\$\{MAESTRO_E2E_WORKSPACE\}"[\s\S]*?- pasteText[\s\S]*?- hideKeyboard[\s\S]*?id: sign-in-identifier/,
    /id: sign-in-identifier[\s\S]*?setClipboard: "\$\{MAESTRO_E2E_IDENTIFIER\}"[\s\S]*?- pasteText[\s\S]*?- hideKeyboard[\s\S]*?id: sign-in-password/,
    /id: sign-in-password[\s\S]*?setClipboard: "\$\{MAESTRO_E2E_PASSWORD\}"[\s\S]*?- pasteText[\s\S]*?- hideKeyboard[\s\S]*?id: sign-in-submit/,
  ]) assert.match(offlineFlow, sequence);
  assert.match(
    offlineFlow,
    /id: meter-input[\s\S]*?inputText: \$\{MAESTRO_E2E_METER_READING\}[\s\S]*?- hideKeyboard[\s\S]*?id: add-evidence/,
    'the numeric keyboard must be dismissed before Maestro scrolls to photo evidence',
  );
  const meterScroll = offlineFlow.indexOf('id: meter-input\n    direction: DOWN\n    timeout: 20000\n    visibilityPercentage: 100\n    centerElement: true');
  const meterEnabledWait = offlineFlow.indexOf('visible:\n      id: meter-input\n      enabled: true\n    timeout: 20000', meterScroll);
  const meterTap = offlineFlow.indexOf('- tapOn:\n    id: meter-input', meterEnabledWait);
  assert.ok(meterScroll > 0 && meterEnabledWait > meterScroll && meterTap > meterEnabledWait,
    'meter input must be fully visible, centered, enabled, and ready before tapping');
  assert.match(
    offlineFlow,
    /id: camera-use-photo[\s\S]*?- scrollUntilVisible:[\s\S]*?id: evidence-ready[\s\S]*?direction: DOWN[\s\S]*?timeout: 60000[\s\S]*?- openLink:/,
    'the remounted work form must scroll back to the protected-evidence confirmation before asserting visibility',
  );
  assert.match(
    offlineFlow,
    /id: offline-cached-work-label[\s\S]*?- assertNotVisible:\n {4}id: evidence-item-1[\s\S]*?neryth-e2e-multipart\.pdf[\s\S]*?- scrollUntilVisible:[\s\S]*?id: evidence-ready[\s\S]*?direction: DOWN[\s\S]*?timeout: 60000\n- extendedWaitUntil:[\s\S]*?id: evidence-ready[\s\S]*?timeout: 60000\n- scrollUntilVisible:[\s\S]*?id: review-completion[\s\S]*?direction: DOWN[\s\S]*?timeout: 60000\n- extendedWaitUntil:[\s\S]*?id: review-completion[\s\S]*?timeout: 60000[\s\S]*?- assertNotVisible:\n {4}id: evidence-item-1[\s\S]*?neryth-e2e-multipart\.pdf[\s\S]*?- tapOn:[\s\S]*?id: review-completion/,
    'offline unlock must reject unexpected second evidence, target restored evidence and completion controls with bounded scrolls, and verify the exact completion action before tapping it',
  );
  const checklistIds = [
    'checklist-0-affirmative',
    'checklist-1-affirmative',
    'checklist-2-affirmative',
  ];
  let checklistCursor = offlineFlow.indexOf('- tapOn:\n    id: start-work');
  assert.ok(checklistCursor >= 0, 'offline flow must start work before completing its checklist');
  for (const checklistId of checklistIds) {
    const scrollBlock = `- scrollUntilVisible:\n    element:\n      id: ${checklistId}\n    direction: DOWN\n    timeout: 20000`;
    const tapBlock = `- tapOn:\n    id: ${checklistId}`;
    const scrollIndex = offlineFlow.indexOf(scrollBlock, checklistCursor + 1);
    assert.ok(
      scrollIndex > checklistCursor,
      `offline flow must scroll ${checklistId} into the viewport before tapping it`,
    );
    const tapIndex = offlineFlow.indexOf(tapBlock, scrollIndex + scrollBlock.length);
    assert.ok(tapIndex > scrollIndex, `offline flow must tap ${checklistId} after scrolling to it`);
    checklistCursor = tapIndex + tapBlock.length;
  }
});

test('native Maestro login blocks scroll password and submit controls into the exact viewport', () => {
  const maestroDirectory = path.join(repository, 'mobile/e2e/maestro');
  const loginFlows = fs.readdirSync(maestroDirectory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.yaml'))
    .map((entry) => entry.name)
    .sort()
    .map((file) => ({ file, source: read(`mobile/e2e/maestro/${file}`) }))
    .filter(({ source }) => /id: sign-in-(?:identifier|password|submit)\b/.test(source));
  assert.ok(loginFlows.length > 0, 'Maestro login-flow discovery must find at least one flow');
  const keyboardDismissal = '- runFlow:\n    when:\n      platform: iOS\n    commands:\n      - tapOn:\n          id: dismiss-keyboard\n      - assertNotVisible:\n          id: dismiss-keyboard\n- runFlow:\n    when:\n      platform: Android\n    commands:\n      - hideKeyboard\n';
  const passwordScroll = '- scrollUntilVisible:\n    element:\n      id: sign-in-password\n    direction: DOWN\n    timeout: 20000\n- tapOn:\n    id: sign-in-password';
  const submitScroll = '- scrollUntilVisible:\n    element:\n      id: sign-in-submit\n    direction: DOWN\n    timeout: 20000\n- tapOn:\n    id: sign-in-submit';
  let totalLoginBlocks = 0;
  for (const { file, source } of loginFlows) {
    const identifiers = source.match(/- tapOn:\n {4}id: sign-in-identifier/g) || [];
    const passwords = source.match(/- tapOn:\n {4}id: sign-in-password/g) || [];
    const submits = source.match(/- tapOn:\n {4}id: sign-in-submit/g) || [];
    assert.ok(identifiers.length > 0, `${file} must contain at least one login identifier control`);
    assert.equal(passwords.length, identifiers.length, `${file} must have one password control per identifier control`);
    assert.equal(submits.length, identifiers.length, `${file} must have one submit control per identifier control`);
    totalLoginBlocks += identifiers.length;

    const blocks = [...source.matchAll(/- tapOn:\n {4}id: sign-in-identifier[\s\S]*?- tapOn:\n {4}id: sign-in-submit/g)];
    assert.equal(blocks.length, identifiers.length, `${file} login blocks must have a one-to-one identifier-to-submit mapping`);
    for (const [index, match] of blocks.entries()) {
      const block = match[0];
      const identifierPaste = block.match(/^- tapOn:\n {4}id: sign-in-identifier\n- setClipboard: "\$\{[^\n]+\}"\n- pasteText\n- setClipboard: "NERYTH_E2E_CLIPBOARD_CLEARED"\n/);
      assert.ok(identifierPaste, `${file} login block ${index + 1} must paste and clear the identifier`);
      const identifierEnd = identifierPaste[0].length;
      assert.equal(block.slice(identifierEnd, identifierEnd + keyboardDismissal.length), keyboardDismissal,
        `${file} login block ${index + 1} must dismiss with the explicit iOS control and retain Android dismissal`);
      const passwordScrollIndex = block.indexOf(passwordScroll);
      assert.ok(passwordScrollIndex >= identifierEnd + keyboardDismissal.length,
        `${file} login block ${index + 1} must scroll after dismissing the identifier keyboard`);
      assert.ok(block.includes(passwordScroll),
        `${file} login block ${index + 1} must scroll to and tap the password control`);
      const passwordInput = '- tapOn:\n    id: sign-in-password\n- setClipboard: "${MAESTRO_E2E_PASSWORD}"\n- pasteText\n- setClipboard: "NERYTH_E2E_CLIPBOARD_CLEARED"\n';
      const passwordInputIndex = block.indexOf(passwordInput, passwordScrollIndex);
      assert.ok(passwordInputIndex > passwordScrollIndex,
        `${file} login block ${index + 1} must paste and clear the password after viewport recovery`);
      const passwordEnd = passwordInputIndex + passwordInput.length;
      assert.equal(block.slice(passwordEnd, passwordEnd + keyboardDismissal.length), keyboardDismissal,
        `${file} login block ${index + 1} must verify keyboard dismissal before submit recovery`);
      const submitScrollIndex = block.indexOf(submitScroll);
      assert.ok(submitScrollIndex >= passwordEnd + keyboardDismissal.length,
        `${file} login block ${index + 1} must scroll after dismissing the password keyboard`);
      assert.ok(
        block.includes(submitScroll),
        `${file} login block ${index + 1} must scroll to and tap the submit control`,
      );
    }
  }
  assert.deepEqual(
    loginFlows.map(({ file }) => file),
    [
      '01-offline-submit.yaml',
      '04-account-read-only-privacy.yaml',
      '05-multi-work-facility.yaml',
      '06a-multipart-checkpoint.yaml',
      '07-supervisor-approval.yaml',
      '08-device-deep-link-push.yaml',
    ],
    'the current login-flow snapshot must stay explicit while discovery covers future YAML files',
  );
  assert.equal(totalLoginBlocks, 7, 'the current login-flow snapshot must contain seven login blocks');

  const verifier = read('scripts/mobile-e2e/verify-backend.mjs');
  const verifierLoginCalls = verifier.match(/await loginPersona\(\{/g) || [];
  assert.equal(verifierLoginCalls.length, 5, 'the backend verifier must perform exactly five login calls');
  assert.equal(
    verifierLoginCalls.length + totalLoginBlocks,
    12,
    'the attested native login ceiling must cover the verifier and native login calls exactly',
  );
});

test('native Maestro recovery flows scroll receipt and conflict attention into the exact viewport', () => {
  const recoveryFlows = [
    {
      file: '02-relaunch-recovery.yaml',
      receiptId: 'receipt-pending-evidence',
      receiptTimeout: 60000,
    },
    {
      file: '03-reconnect-applied.yaml',
      receiptId: 'receipt-applied-work',
      receiptTimeout: 240000,
    },
    {
      file: '06b-relaunch-conflict.yaml',
      receiptId: 'receipt-pending-evidence',
      receiptTimeout: 60000,
      attentionId: '"sync-attention-state-.*"',
      attentionText: '"^(Conflict|Çakışma)$"',
      attentionTimeout: 240000,
    },
  ];
  const requireScrolledBeforeWait = (source, id, timeout, message, afterIndex = -1, text = null) => {
    const label = text ? `      text: ${text}\n` : '';
    const scrollBlock = `- scrollUntilVisible:\n    element:\n      id: ${id}\n${label}    direction: DOWN\n    timeout: ${timeout}`;
    const waitBlock = `- extendedWaitUntil:\n    visible:\n      id: ${id}\n${label}    timeout: ${timeout}`;
    const scrollIndex = source.indexOf(scrollBlock, afterIndex + 1);
    const waitIndex = source.indexOf(waitBlock, scrollIndex + scrollBlock.length);
    assert.ok(scrollIndex > afterIndex, `${message} must scroll its target into the viewport after its prerequisite`);
    assert.ok(waitIndex > scrollIndex, `${message} must wait for its target after scrolling`);
    return { scrollIndex, waitIndex, waitEnd: waitIndex + waitBlock.length };
  };

  for (const recovery of recoveryFlows) {
    const source = read(`mobile/e2e/maestro/${recovery.file}`);
    const unlockTapBlock = '- tapOn:\n    id: secure-unlock-action';
    const unlockTapIndex = source.indexOf(unlockTapBlock);
    assert.ok(unlockTapIndex >= 0, `${recovery.file} must unlock the retained vault before recovery assertions`);
    const receipt = requireScrolledBeforeWait(
      source,
      recovery.receiptId,
      recovery.receiptTimeout,
      `${recovery.file} receipt`,
      unlockTapIndex,
    );
    assert.ok(
      receipt.waitIndex > unlockTapIndex,
      `${recovery.file} receipt wait must occur after the retained-vault unlock tap`,
    );
    if (recovery.attentionId) {
      const moreNavigationBlock = '- tapOn:\n    id: tab-label-more';
      const moreNavigationIndex = source.indexOf(moreNavigationBlock, receipt.waitEnd);
      assert.ok(
        moreNavigationIndex > receipt.waitEnd,
        `${recovery.file} must navigate to the rendered More tab after its exact pending receipt`,
      );
      const attention = requireScrolledBeforeWait(
        source,
        recovery.attentionId,
        recovery.attentionTimeout,
        `${recovery.file} sync attention`,
        moreNavigationIndex,
        recovery.attentionText,
      );
      assert.ok(
        attention.scrollIndex > moreNavigationIndex,
        `${recovery.file} must scroll sync attention only after navigating to More`,
      );
      const attentionStateAssertion = '- assertVisible:\n    id: "sync-attention-state-.*"';
      const attentionStateIndex = source.indexOf(attentionStateAssertion, attention.waitEnd);
      assert.ok(
        attentionStateIndex > attention.waitEnd,
        `${recovery.file} must retain the exact rendered sync-attention state assertion`,
      );
      const conflictCorrectionAssertion = '- assertVisible:\n    id: "sync-attention-state-.*"\n    text: "^(Conflict|Çakışma)$"';
      const conflictCorrectionIndex = source.indexOf(
        conflictCorrectionAssertion,
        attentionStateIndex + attentionStateAssertion.length,
      );
      assert.ok(
        conflictCorrectionIndex > attentionStateIndex,
        `${recovery.file} must retain the exact conflict/correction assertion`,
      );
    }
  }
});

test('parent lifecycle owns exact simulator and generated CNG cleanup before run-root removal', () => {
  const runner = read('scripts/mobile-e2e/run-local.sh');
  const simulatorCleanup = runner.indexOf('simulator-control.mjs" cleanup');
  const cngCleanup = runner.indexOf('generated-ios-control.mjs" cleanup');
  const rootRemoval = runner.indexOf('mobile_e2e_remove_run_root');
  assert.ok(simulatorCleanup > 0 && cngCleanup > simulatorCleanup && rootRemoval > cngCleanup);
  for (const failpoint of [
    'after-simulator-create', 'after-simulator-cert', 'after-app-install',
    'after-offline-submit', 'after-relaunch', 'after-native-attachment',
  ]) assert.match(read('scripts/mobile-e2e/run-ios-simulator.sh'), new RegExp(failpoint));
  assert.match(read('scripts/mobile-e2e/simulator-control.mjs'), /Neryth-Mobile-E2E-/);
  assert.match(read('scripts/mobile-e2e/simulator-control.mjs'), /stat\.uid !== process\.getuid\(\)/);
  assert.match(read('scripts/mobile-e2e/simulator-control.mjs'), /\(stat\.mode & 0o777\) !== 0o600/);
  assert.match(read('scripts/mobile-e2e/simulator-control.mjs'), /\/private\/tmp\/neryth-mobile-e2e\.\$\{value\.runNonce\}\/native\/simulator\.json/);
  assert.doesNotMatch(read('scripts/mobile-e2e/simulator-control.mjs'), /delete unavailable|delete all|erase all/);
  assert.match(read('scripts/mobile-e2e/run-ios-simulator.sh'), /tail -c 4194304 .*xcodebuild\.log/);
  assert.match(runner, /xcodebuild-tail\.log:xcodebuild-tail\.redacted\.log/);
});

test('simulator cleanup rejects a forged absolute identity before any simctl side effect', () => {
  const root = fs.mkdtempSync('/private/tmp/neryth-simulator-forgery-');
  try {
    fs.chmodSync(root, 0o700);
    const bin = path.join(root, 'bin');
    fs.mkdirSync(bin, { mode: 0o700 });
    const calls = path.join(root, 'xcrun.calls');
    const xcrun = path.join(bin, 'xcrun');
    fs.writeFileSync(xcrun, `#!/bin/sh\nprintf '%s\\n' "$*" >>'${calls}'\nexit 0\n`, { mode: 0o700 });
    const runNonce = 'f'.repeat(32);
    const identity = path.join(root, 'simulator.json');
    fs.writeFileSync(identity, JSON.stringify({
      schemaVersion: 2,
      runNonce,
      deviceProfile: 'phone',
      deviceType: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro',
      udid: 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE',
      name: `Neryth-Mobile-E2E-phone-${runNonce.slice(0, 12)}`,
      runtime: 'com.apple.CoreSimulator.SimRuntime.iOS-26-1',
    }), { mode: 0o600 });
    const result = spawnSync(process.execPath, [
      path.join(repository, 'scripts/mobile-e2e/simulator-control.mjs'), 'cleanup', identity,
    ], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /identity path is not owned/);
    assert.equal(fs.existsSync(calls), false, 'forged identity must not reach xcrun simctl');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('simulator cleanup accepts the canonical tablet identity and deletes only that owned device', () => {
  const runNonce = crypto.randomBytes(16).toString('hex');
  const runRoot = `/private/tmp/neryth-mobile-e2e.${runNonce}`;
  const nativeRoot = path.join(runRoot, 'native');
  const bin = path.join(runRoot, 'bin');
  const calls = path.join(runRoot, 'xcrun.calls');
  const deleted = path.join(runRoot, 'deleted');
  const udid = 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE';
  const name = `Neryth-Mobile-E2E-tablet-${runNonce.slice(0, 12)}`;
  const tabletDeviceType = 'com.apple.CoreSimulator.SimDeviceType.iPad-Pro-13-inch-M5-12GB';
  fs.mkdirSync(nativeRoot, { recursive: true, mode: 0o700 });
  fs.mkdirSync(bin, { recursive: true, mode: 0o700 });
  fs.chmodSync(runRoot, 0o700);
  try {
    const xcrun = path.join(bin, 'xcrun');
    fs.writeFileSync(xcrun, `#!/bin/sh
printf '%s\n' "$*" >>'${calls}'
if [ "$*" = 'simctl list devices -j' ]; then
  if [ -e '${deleted}' ]; then
    printf '%s\n' '{"devices":{}}'
  else
    printf '%s\n' '{"devices":{"com.apple.CoreSimulator.SimRuntime.iOS-26-1":[{"udid":"${udid}","name":"${name}"}]}}'
  fi
elif [ "$*" = 'simctl delete ${udid}' ]; then
  : >'${deleted}'
fi
`, { mode: 0o700 });
    const identity = path.join(nativeRoot, 'simulator.json');
    fs.writeFileSync(identity, JSON.stringify({
      schemaVersion: 2,
      runNonce,
      deviceProfile: 'tablet',
      deviceType: tabletDeviceType,
      udid,
      name,
      runtime: 'com.apple.CoreSimulator.SimRuntime.iOS-26-1',
    }), { mode: 0o600 });
    const result = spawnSync(process.execPath, [
      path.join(repository, 'scripts/mobile-e2e/simulator-control.mjs'), 'cleanup', identity,
    ], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).status, 'DELETED');
    assert.deepEqual(fs.readFileSync(calls, 'utf8').trim().split('\n'), [
      'simctl list devices -j',
      `simctl shutdown ${udid}`,
      `simctl delete ${udid}`,
      'simctl list devices -j',
    ]);
  } finally { fs.rmSync(runRoot, { recursive: true, force: true }); }
});

test('parent rebuilds Android Maestro summaries from the redacted JUnit artifacts', () => {
  const runner = read('scripts/mobile-e2e/run-local.sh');
  assert.match(
    runner,
    /native_stage_ids=\(offline relaunch reconnect account multi-work multipart-checkpoint multipart-conflict approval device-delivery accessibility\)/,
  );
  assert.match(runner, /native_stage_flows=\([\s\S]*?'P0 offline submit'[\s\S]*?'P1 accessibility RTL and responsive layout'[\s\S]*?\)/);
  assert.match(runner, /--tmpfs \/var\/lib\/postgresql\/data:rw,noexec,nosuid,size=2g/);
  assert.match(runner, /--tmpfs \/data:rw,noexec,nosuid,size=256m/);
  assert.match(read('scripts/mobile-e2e/lib.sh'), /docker rm --force --volumes/);
  assert.match(runner, /for stage_index in "\$\{!native_stage_ids\[@\]\}"/);
  assert.match(runner, /maestro_stage="\$\{native_stage_ids\[\$stage_index\]\}"/);
  assert.match(runner, /expected_flow="\$\{native_stage_flows\[\$stage_index\]\}"/);
  assert.match(
    runner,
    /redacted_junit="\$artifact_dir\/maestro-\$maestro_stage\.xml"[\s\S]{0,500}maestro-junit-cleanup[\s\S]{0,300}--input "\$redacted_junit"[\s\S]{0,300}maestro-\$maestro_stage-summary\.json/,
  );
  assert.match(
    runner,
    /maestro_summary_validation_status=1[\s\S]{0,200}redaction_status=1/,
    'cleanup summary validation must be tracked separately before it is folded into redaction status',
  );
});

test('Android receipt trusts parsed package semantics instead of decoded XML whitespace', () => {
  const receipt = read('scripts/mobile-e2e/evidence-receipt.mjs');
  assert.match(receipt, /debugScan\.semantics\.network\.trustAnchors/);
  assert.match(receipt, /debugScan\.semantics\.network\.debugTrustAnchors/);
  assert.doesNotMatch(receipt, /debugNetwork\.includes\('certificates src=/);
});

test('parent pins audited disposable images and cleanup supports empty secret argv on Bash 3', () => {
  const runner = read('scripts/mobile-e2e/run-local.sh');
  assert.match(
    runner,
    /pg_image_id='sha256:1d533553fefe4f12e5d80c7b80622ba0c382abb5758856f52983d8789179f0fb'/,
  );
  assert.match(
    runner,
    /redis_image_id='sha256:6ab0b6e7381779332f97b8ca76193e45b0756f38d4c0dcda72dbb3c32061ab99'/,
  );
  assert.equal(
    runner.split('"${redactor_secret_args[@]+"${redactor_secret_args[@]}"}"').length - 1,
    10,
  );
  const emptyArray = spawnSync('/bin/bash', [
    '-c',
    'set -u; redactor_secret_args=(); printf ok "${redactor_secret_args[@]+"${redactor_secret_args[@]}"}"',
  ], { encoding: 'utf8' });
  assert.equal(emptyArray.status, 0, emptyArray.stderr);
  assert.equal(emptyArray.stdout, 'ok');
  const populatedArray = spawnSync('/bin/bash', [
    '-c',
    'set -u; redactor_secret_args=(--secret-file /tmp/one --secret-file /tmp/two); printf "<%s>" "${redactor_secret_args[@]+"${redactor_secret_args[@]}"}"',
  ], { encoding: 'utf8' });
  assert.equal(populatedArray.status, 0, populatedArray.stderr);
  assert.equal(populatedArray.stdout, '<--secret-file></tmp/one><--secret-file></tmp/two>');
  assert.match(runner, /npm --prefix backend run --silent mobile:e2e:fixture:verify-zero/);
  assert.match(
    runner,
    /run_android_control "\$android_cleanup_command"[\s\S]{0,180}>"\$android_emulator_cleanup\.outer" 2>>"\$backend_log"/,
  );
  assert.match(
    runner,
    /run_android_control\(\) \{[\s\S]*run_bounded_process "\$android_control_timeout_seconds" node "\$script_dir\/android-emulator-control\.mjs"/,
  );
 assert.match(
   runner,
    /run_bounded_process "\$android_control_timeout_seconds" node \\\n\s+"\$script_dir\/generated-android-control\.mjs" cleanup/,
 );
  assert.match(runner, /android_cleanup_command='verify-cleanup'/);
  assert.match(runner, /run-android-emulator\.sh" >>"\$backend_log" 2>&1/);
  assert.match(runner, /run-ios-simulator\.sh" >>"\$backend_log" 2>&1/);
  const androidRunner = read('scripts/mobile-e2e/run-android-emulator.sh');
  assert.match(androidRunner, /android_adb_timeout_seconds=30/);
  assert.match(androidRunner, /android_boot_timeout_seconds=180/);
  assert.match(androidRunner, /maestro_timeout_seconds=900/);
  assert.match(androidRunner, /run_bounded_process\(\)/);
  assert.match(androidRunner, /run_android_command\(\) \{[\s\S]*run_bounded_process "\$android_adb_timeout_seconds"/);
  assert.match(androidRunner, /wait_for_android_boot\(\) \{[\s\S]*deadline_seconds=\$\(\(SECONDS \+ android_boot_timeout_seconds\)\)/);
  assert.match(androidRunner, /run_android_command_with_timeout "\$probe_timeout" -s "\$serial" shell getprop sys\.boot_completed/);
  assert.match(androidRunner, /did not finish booting within \$\{android_boot_timeout_seconds\}s aggregate deadline/);
  assert.match(androidRunner, /run_maestro_command\(\) \{[\s\S]*run_bounded_process "\$maestro_timeout_seconds"/);
  assert.match(androidRunner, /run_bounded_process "\$android_adb_timeout_seconds" node \\\n\s+"\$script_dir\/android-emulator-control\.mjs" cleanup/);
  assert.match(
    androidRunner,
    /release_android_build_lock\(\) \{[\s\S]*run_bounded_process "\$android_adb_timeout_seconds" node \\\n\s+"\$script_dir\/android-build-control\.mjs" release-run-lock/,
  );
  assert.match(
    androidRunner,
    /cleanup_generated_android_tree\(\) \{[\s\S]*run_bounded_process "\$android_adb_timeout_seconds" node \\\n\s+"\$script_dir\/generated-android-control\.mjs" cleanup/,
  );
 assert.match(
   androidRunner,
    /run_bounded_process "\$android_adb_timeout_seconds" node \\\n\s+"\$script_dir\/android-build-control\.mjs" recover-acquire-failure/,
 );
  assert.doesNotMatch(androidRunner, /\n\s*if ! maestro\b/);
  assert.doesNotMatch(androidRunner, /\n\s*"\$adb_binary"\s+-s/);
  assert.equal(androidRunner.split("run_android_logged_step '").length - 1, 4);
  assert.match(androidRunner, /tail -c 4194304 "\$log" >&2/);
  assert.match(androidRunner, /maestro-android-failure-ui\.xml/);
  assert.match(androidRunner, /maestro-android-failure\.png/);
  assert.match(androidRunner, /pidof com\.neryth\.cmms/);
  assert.match(androidRunner, /application_pid.*\^\[1-9\]\[0-9\]\{0,9\}\$/s);
  assert.match(androidRunner, /logcat --pid="\$application_pid" -d -t 4000/);
  assert.doesNotMatch(androidRunner, /logcat\s+-b\s+crash/);
  assert.match(androidRunner, /tail -c 4194304/);
  assert.match(androidRunner, /NERYTH_MOBILE_LOGCAT_UNAVAILABLE_NO_APPLICATION_PID/);
  assert.match(androidRunner, /NERYTH_MOBILE_LOGCAT_STALE_NO_NEW_RECORD/);
  assert.match(androidRunner, /PID_MISMATCH/);
  assert.match(androidRunner, /PID_POST_UNAVAILABLE/);
  assert.match(androidRunner, /PID_LIFECYCLE_UNBOUND/);
  assert.match(androidRunner, /launchApp\|stopApp\|clearState/);
  assert.match(androidRunner, /android-failure-logcat\.raw\.log/);
  assert.match(androidRunner, /android-failure-tombstone\.raw\.log/);
  assert.match(androidRunner, /android-failure-application-exit-info\.raw\.log/);
  assert.match(androidRunner, /shell ls -t \/data\/tombstones\/tombstone_/);
  assert.match(androidRunner, /shell dumpsys activity exit-info com\.neryth\.cmms/);
  assert.match(androidRunner, /android-package-provenance\.json/);
  assert.match(runner, /maestro-android-failure-ui\.xml:maestro-failure-ui\.xml/);
  assert.match(runner, /source_file="\$native_dir\/maestro-android-failure\.png"/);
  assert.match(runner, /android-failure-logcat\.raw\.log:android-failure-logcat\.redacted\.log/);
  const optionalFailureEvidence = runner.match(
    /for copy_spec in \\\n\s+"\$native_dir\/maestro-android-failure-stage\.json:maestro-failure-stage\.json"[\s\S]*?\n\s+done\n\s+for copy_spec in \\\n\s+"\$native_dir\/android-debug-ca\.crt:android-debug-ca\.crt"/,
  );
  assert.ok(optionalFailureEvidence, 'Android failure-only redaction must use a separate optional copy loop');
  assert.doesNotMatch(optionalFailureEvidence[0], /primary_phase/);
  const optionalFailureScreenshot = runner.match(
    /local source_file="\$native_dir\/maestro-android-failure\.png"[\s\S]*?\n\s+fi/,
  );
  assert.ok(optionalFailureScreenshot, 'the failure screenshot must remain optional on a successful run');
  assert.doesNotMatch(optionalFailureScreenshot[0], /primary_phase/);
});

test('early parent failures preserve their primary error without redacting an uninitialized manifest', () => {
  const runner = read('scripts/mobile-e2e/run-local.sh');
  assert.match(runner, /"\$target_name" == 'manifest\.json' \|\| "\$target_name" == 'verification\.json'/);
  assert.match(runner, /! -s "\$source_file" && "\$primary_phase" != 'complete'/);
});

test('backend verifier binds both current mobile wire versions for restricted account recovery', () => {
  const verifier = read('scripts/mobile-e2e/verify-backend.mjs');
  assert.match(verifier, /'x-neryth-mobile-protocol-version': '2'/);
  assert.match(verifier, /'x-neryth-mobile-contract-version': '2'/);
});

test('receipt hashes the published redacted config and scope artifacts', () => {
  const runner = read('scripts/mobile-e2e/run-local.sh');
  assert.match(runner, /config_sha="\$\(shasum -a 256 "\$artifact_dir\/config\.json"/);
  assert.match(runner, /scope_sha="\$\(shasum -a 256 "\$artifact_dir\/scope-before\.json"/);
});

test('Android native command wrapper terminates a hanging child with a bounded status', () => {
  const runner = read('scripts/mobile-e2e/run-android-emulator.sh');
  const start = runner.indexOf('run_bounded_process() {');
  const end = runner.indexOf('\nrun_android_command() {', start);
  assert.ok(start >= 0 && end > start, 'bounded process helper must be extractable');
  const helper = runner.slice(start, end);
  const root = fs.mkdtempSync('/private/tmp/neryth-android-bounded-command-');
  try {
    const harness = path.join(root, 'harness.sh');
    fs.writeFileSync(harness, `#!/usr/bin/env bash
set -u
repository_root="$1"
bounded_command_runner="$repository_root/scripts/lib/run-bounded-command.sh"
${helper}
run_bounded_process 1 /bin/sh -c 'sleep 5'
`, { mode: 0o700 });
    const result = spawnSync('/bin/bash', [harness, repository], { encoding: 'utf8' });
    assert.equal(result.status, 124, result.stderr);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('parent Android cleanup wrapper bounds the control process tree', (t) => {
  const runner = read('scripts/mobile-e2e/run-local.sh');
  const start = runner.indexOf('android_control_timeout_seconds=30');
  const end = runner.indexOf("\npg_image_id=", start);
  assert.ok(start >= 0 && end > start, 'parent Android control helper must be extractable');
  const helper = runner.slice(start, end);
  const root = fs.mkdtempSync('/private/tmp/neryth-parent-android-bounded-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'android-emulator-control.mjs'), 'await new Promise((resolve) => setTimeout(resolve, 5000));\n', { mode: 0o600 });
  const harness = path.join(root, 'harness.sh');
  fs.writeFileSync(harness, `#!/usr/bin/env bash
set -u
repository_root="$1"
script_dir="$2"
bounded_command_runner="$repository_root/scripts/lib/run-bounded-command.sh"
${helper}
android_control_timeout_seconds=1
run_android_control cleanup "$repository_root/identity.json"
`, { mode: 0o700 });
  const result = spawnSync('/bin/bash', [harness, repository, root], { encoding: 'utf8' });
  assert.equal(result.status, 124, result.stderr);
});

test('outer generated Android cleanup wrapper bounds the control process tree', (t) => {
  const runner = read('scripts/mobile-e2e/run-local.sh');
  const start = runner.indexOf('if run_bounded_process "$android_control_timeout_seconds" node \\\n      "$script_dir/generated-android-control.mjs" cleanup');
  const end = runner.indexOf('\n    [[ ! -e "$repository_root/mobile/android"', start);
  assert.ok(start >= 0 && end > start, 'outer generated Android cleanup call must be extractable');
  const cleanup = runner.slice(start, end);
  const root = fs.mkdtempSync('/private/tmp/neryth-outer-generated-android-bounded-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'generated-android-control.mjs'), 'await new Promise((resolve) => setTimeout(resolve, 5000));\n', { mode: 0o600 });
  const harness = path.join(root, 'harness.sh');
  fs.writeFileSync(harness, `#!/usr/bin/env bash
set -u
repository_root="$1"
script_dir="$1"
native_dir="$1"
backend_log="$1/backend.log"
android_control_timeout_seconds=1
bounded_command_runner="$2/scripts/lib/run-bounded-command.sh"
generated_android_marker="$1/generated-marker.json"
generated_android_cleanup="$1/generated-cleanup.json"
native_tree_status=0
run_bounded_process() { /bin/bash "$bounded_command_runner" "$@"; }
${cleanup}
printf '%s' "$native_tree_status"
`, { mode: 0o700 });
  const result = spawnSync('/bin/bash', [harness, root, repository], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '1');
});

test('inner generated Android cleanup wrapper bounds the control process tree', (t) => {
  const runner = read('scripts/mobile-e2e/run-android-emulator.sh');
  const start = runner.indexOf('cleanup_generated_android_tree() {');
  const end = runner.indexOf('\ncleanup() {', start);
  assert.ok(start >= 0 && end > start, 'inner generated Android cleanup helper must be extractable');
  const cleanup = runner.slice(start, end);
  const root = fs.mkdtempSync('/private/tmp/neryth-inner-generated-android-bounded-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'native'), { mode: 0o700 });
  fs.writeFileSync(path.join(root, 'generated-android-control.mjs'), 'await new Promise((resolve) => setTimeout(resolve, 5000));\n', { mode: 0o600 });
  const harness = path.join(root, 'harness.sh');
  fs.writeFileSync(harness, `#!/usr/bin/env bash
set -u
repository_root="$1"
script_dir="$1"
native_dir="$1/native"
generated_cleanup="$1/native/generated-cleanup.json"
generated_marker="$1/native/generated-marker.json"
android_adb_timeout_seconds=1
bounded_command_runner="$2/scripts/lib/run-bounded-command.sh"
run_bounded_process() { /bin/bash "$bounded_command_runner" "$@"; }
${cleanup}
cleanup_generated_android_tree
`, { mode: 0o700 });
  const startedAt = Date.now();
  const result = spawnSync('/bin/bash', [harness, root, repository], { encoding: 'utf8' });
  const elapsedMs = Date.now() - startedAt;
  assert.equal(result.status, 1, `${result.stderr}${result.stdout}`);
  assert.ok(elapsedMs < 10000, `bounded cleanup exceeded test ceiling: ${elapsedMs}ms`);
  assert.match(fs.readFileSync(path.join(root, 'native', 'android-cleanup.log'), 'utf8'), /exhausted 3\/3 attempts/);
});

test('Android boot readiness fails closed at its aggregate deadline', (t) => {
  const runner = read('scripts/mobile-e2e/run-android-emulator.sh');
  const start = runner.indexOf('wait_for_android_boot() {');
  const end = runner.indexOf('\nwait_for_android_boot', start + 1);
  assert.ok(start >= 0 && end > start, 'Android boot wait helper must be extractable');
  const helper = runner.slice(start, end);
  const root = fs.mkdtempSync('/private/tmp/neryth-android-boot-deadline-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const harness = path.join(root, 'harness.sh');
  fs.writeFileSync(harness, `#!/usr/bin/env bash
set -u
android_boot_timeout_seconds=1
android_adb_timeout_seconds=1
serial='emulator-5554'
emulator_pid=$$
run_android_command_with_timeout() { return 1; }
mobile_e2e_die() { printf 'mobile E2E: %s\\n' "$1" >&2; return 1; }
${helper}
wait_for_android_boot
`, { mode: 0o700 });
  const result = spawnSync('/bin/bash', [harness], { encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /aggregate deadline/);
});

function extractRunMaestro() {
  const androidRunner = read('scripts/mobile-e2e/run-android-emulator.sh');
  const functionStart = androidRunner.indexOf('run_maestro() {');
  const functionEnd = androidRunner.indexOf('\n\nrun_maestro offline', functionStart);
  assert.ok(functionStart >= 0 && functionEnd > functionStart, 'run_maestro function must be extractable');
  return androidRunner.slice(functionStart, functionEnd);
}

function writeRunMaestroHarness(root, runMaestro, options = {}) {
  const harness = path.join(root, 'harness.sh');
  const flow = options.flow ?? '03-reconnect-applied.yaml';
  const expectedFlow = options.expectedFlow ?? 'P0 reconnect to immutable applied receipt';
  const readPid = options.readPid ?? `read_android_application_pid() {
  local raw_pid
  raw_pid="$(run_android_command -s "$serial" shell pidof com.neryth.cmms 2>/dev/null | tr -d '\\r\\n')" || return 1
  [[ "$raw_pid" =~ ^[1-9][0-9]{0,9}$ ]] || return 1
  printf '%s\\n' "$raw_pid"
}`;
  fs.writeFileSync(harness, `#!/usr/bin/env bash
set -euo pipefail
native_dir="$1"
adb_binary="$2"
serial='emulator-5554'
repository_root="$3"
script_dir="$3/scripts/mobile-e2e"
maestro() { return 1; }
run_android_command() { "$adb_binary" "$@"; }
run_maestro_command() { maestro "$@"; }
${readPid}
${runMaestro}
run_maestro offline ${flow} '${expectedFlow}'
`, { mode: 0o700 });
  return { harness };
}

function runCrashHarness(root, runMaestro, fakeAdb, options = {}) {
  const nativeDir = path.join(root, 'native');
  fs.mkdirSync(nativeDir, { mode: 0o700 });
  const { harness } = writeRunMaestroHarness(root, runMaestro, { ...options, fakeAdb });
  return spawnSync('/bin/bash', [harness, nativeDir, fakeAdb, repository], {
    encoding: 'utf8',
    env: {
      ...process.env,
      NERYTH_FAKE_ADB_CALLS: path.join(root, 'adb-calls.log'),
      NERYTH_FAKE_ADB_STATE: path.join(root, 'adb-state'),
    },
  });
}

function writeAttributedFakeAdb(root, mode) {
  const fakeAdb = path.join(root, 'adb');
  fs.mkdirSync(path.join(root, 'adb-state'), { mode: 0o700 });
  fs.writeFileSync(fakeAdb, `#!/usr/bin/env bash
set -euo pipefail
: "\${NERYTH_FAKE_ADB_CALLS:?}"
: "\${NERYTH_FAKE_ADB_STATE:?}"
printf '%s\\n' "$*" >>"$NERYTH_FAKE_ADB_CALLS"
next_call() {
  local file="$NERYTH_FAKE_ADB_STATE/$1" count=0
  if [[ -f "$file" ]]; then count="$(<"$file")"; fi
  count=$((count + 1))
  printf '%s\\n' "$count" >"$file"
  printf '%s' "$count"
}
  case " $* " in
  *" shell pidof com.neryth.cmms "*)
    if [[ "$(next_call pidof)" == 1 && '${mode}' == 'post-only' ]]; then exit 1;
    elif [[ "$(<"$NERYTH_FAKE_ADB_STATE/pidof")" == 1 ]]; then printf '111\\n';
    elif [[ '${mode}' == 'mismatch' || '${mode}' == 'post-only' ]]; then printf '222\\n';
    elif [[ '${mode}' == 'stable' ]]; then printf '111\\n';
    else exit 1; fi ;;
  *" shell ls -t /data/tombstones/tombstone_"*)
    if [[ "$(next_call tombstones)" == 1 ]]; then printf '/data/tombstones/tombstone_41\\n';
    elif [[ '${mode}' == 'stale' ]]; then printf '/data/tombstones/tombstone_41\\n';
    else printf '/data/tombstones/tombstone_42\\n'; fi ;;
  *" shell cat /data/tombstones/tombstone_42 "*) printf 'tombstone header pid: 111 neryth-test-crash-marker\\n' ;;
  *" logcat --pid=111 -d -t 4000 "*)
    if [[ "$(next_call logcat)" == 1 || '${mode}' == 'stale' ]]; then printf '111 F DEBUG baseline\\n';
    else printf '111 F DEBUG neryth-test-crash-marker\\n'; fi ;;
  *" shell dumpsys activity exit-info com.neryth.cmms "*)
    if [[ "$(next_call exit-info)" == 1 || '${mode}' == 'stale' ]]; then printf 'ApplicationExitInfo: pid=111 package=com.neryth.cmms seq=1\\n';
    else printf 'ApplicationExitInfo: pid=111 package=com.neryth.cmms seq=2 neryth-test-crash-marker\\n'; fi ;;
  *" exec-out screencap -p "*) printf '\\211PNG\\r\\n\\032\\n' ;;
  *" shell uiautomator dump "*) exit 1 ;;
  *) exit 0 ;;
esac
`, { mode: 0o700 });
  return fakeAdb;
}

test('Android failure evidence stays unavailable when no app PID can bind global buffers', (t) => {
  const root = fs.mkdtempSync('/private/tmp/neryth-android-pid-evidence-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const fakeAdb = path.join(root, 'adb');
  fs.writeFileSync(fakeAdb, `#!/usr/bin/env bash
set -euo pipefail
: "\${NERYTH_FAKE_ADB_CALLS:?}"
printf '%s\\n' "$*" >>"$NERYTH_FAKE_ADB_CALLS"
case " $* " in
  *" shell pidof com.neryth.cmms "*) exit 1 ;;
  *" exec-out screencap -p "*) printf '\\211PNG\\r\\n\\032\\n' ;;
  *" shell uiautomator dump "*) exit 1 ;;
  *) exit 0 ;;
esac
`, { mode: 0o700 });

  const result = runCrashHarness(root, extractRunMaestro(), fakeAdb);
  assert.notEqual(result.status, 0, 'the simulated Maestro failure must remain a failure');
  const nativeDir = path.join(root, 'native');
  const evidencePath = path.join(nativeDir, 'android-failure-logcat.raw.log');
  assert.equal(fs.existsSync(evidencePath), true, result.stderr);
  const evidence = fs.readFileSync(evidencePath, 'utf8');
  assert.match(evidence, /^NERYTH_MOBILE_LOGCAT_UNAVAILABLE_NO_APPLICATION_PID$/m);
  assert.ok(fs.statSync(evidencePath).size <= 4194400, 'crash evidence must remain bounded');
  const stage = JSON.parse(fs.readFileSync(path.join(nativeDir, 'maestro-android-failure-stage.json'), 'utf8'));
  assert.equal(stage.crashAttestation.status, 'UNAVAILABLE');
  assert.equal(stage.crashAttestation.applicationPid, null);
  assert.equal(stage.crashAttestation.postFailureApplicationPid, null);
  assert.equal(stage.crashAttestation.pidAttribution, 'PID_UNAVAILABLE');
  for (const source of Object.values(stage.crashAttestation.sources)) assert.equal(source.status, 'UNAVAILABLE');
  for (const name of [
    'android-failure-tombstone.raw.log', 'android-failure-application-exit-info.raw.log',
  ]) assert.ok(fs.statSync(path.join(nativeDir, name)).size <= 4194304, `${name} must remain bounded`);
  const logcatCalls = fs.readFileSync(path.join(root, 'adb-calls.log'), 'utf8')
    .split('\n')
    .filter((line) => line.includes(' logcat '));
  assert.deepEqual(logcatCalls, [], 'global logcat buffers must not be used without a bound app PID');
});

test('Android failure evidence normalizes a post-failure-only PID to unavailable', (t) => {
  const root = fs.mkdtempSync('/private/tmp/neryth-android-post-only-pid-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const fakeAdb = writeAttributedFakeAdb(root, 'post-only');
  const result = runCrashHarness(root, extractRunMaestro(), fakeAdb);
  assert.notEqual(result.status, 0, 'the simulated Maestro failure must remain a failure');
  const stage = JSON.parse(fs.readFileSync(path.join(root, 'native', 'maestro-android-failure-stage.json'), 'utf8'));
  assert.equal(stage.crashAttestation.status, 'UNAVAILABLE');
  assert.equal(stage.crashAttestation.applicationPid, null);
  assert.equal(stage.crashAttestation.postFailureApplicationPid, null);
  assert.equal(stage.crashAttestation.pidAttribution, 'PID_UNAVAILABLE');
  for (const source of Object.values(stage.crashAttestation.sources)) assert.equal(source.status, 'UNAVAILABLE');
});

test('Android lifecycle-reset flow never captures pre-lifecycle crash records', (t) => {
  const root = fs.mkdtempSync('/private/tmp/neryth-android-lifecycle-pid-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const fakeAdb = writeAttributedFakeAdb(root, 'pre-only');
  const result = runCrashHarness(root, extractRunMaestro(), fakeAdb, {
    flow: '01-offline-submit.yaml',
    expectedFlow: 'P0 offline submit',
  });
  assert.notEqual(result.status, 0, 'the simulated Maestro failure must remain a failure');
  const stage = JSON.parse(fs.readFileSync(path.join(root, 'native', 'maestro-android-failure-stage.json'), 'utf8'));
  assert.equal(stage.crashAttestation.status, 'AMBIGUOUS');
  assert.equal(stage.crashAttestation.applicationPid, 111);
  assert.equal(stage.crashAttestation.postFailureApplicationPid, null);
  assert.equal(stage.crashAttestation.pidAttribution, 'PID_LIFECYCLE_UNBOUND');
  for (const source of Object.values(stage.crashAttestation.sources)) assert.equal(source.status, 'AMBIGUOUS');
});

test('Android stable flow requires the same post-failure PID before CAPTURED', (t) => {
  const root = fs.mkdtempSync('/private/tmp/neryth-android-post-pid-required-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const fakeAdb = writeAttributedFakeAdb(root, 'pre-only');
  const result = runCrashHarness(root, extractRunMaestro(), fakeAdb);
  assert.notEqual(result.status, 0, 'the simulated Maestro failure must remain a failure');
  const stage = JSON.parse(fs.readFileSync(path.join(root, 'native', 'maestro-android-failure-stage.json'), 'utf8'));
  assert.equal(stage.crashAttestation.status, 'AMBIGUOUS');
  assert.equal(stage.crashAttestation.applicationPid, 111);
  assert.equal(stage.crashAttestation.postFailureApplicationPid, null);
  assert.equal(stage.crashAttestation.pidAttribution, 'PID_POST_UNAVAILABLE');
  for (const source of Object.values(stage.crashAttestation.sources)) assert.equal(source.status, 'AMBIGUOUS');
});

test('Android failure evidence captures only new records bound to the pre-failure app PID', (t) => {
  const root = fs.mkdtempSync('/private/tmp/neryth-android-pid-bound-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const fakeAdb = writeAttributedFakeAdb(root, 'stable');
  const result = runCrashHarness(root, extractRunMaestro(), fakeAdb);
  assert.notEqual(result.status, 0, 'the simulated Maestro failure must remain a failure');
  const nativeDir = path.join(root, 'native');
  const stage = JSON.parse(fs.readFileSync(path.join(nativeDir, 'maestro-android-failure-stage.json'), 'utf8'));
  assert.equal(stage.crashAttestation.status, 'CAPTURED');
  assert.equal(stage.crashAttestation.applicationPid, 111);
  assert.equal(stage.crashAttestation.postFailureApplicationPid, 111);
  assert.equal(stage.crashAttestation.pidAttribution, 'PID_BOUND');
  for (const source of Object.values(stage.crashAttestation.sources)) assert.equal(source.status, 'CAPTURED');
  assert.match(fs.readFileSync(path.join(nativeDir, 'android-failure-tombstone.raw.log'), 'utf8'), /pid: 111/);
  assert.match(fs.readFileSync(path.join(nativeDir, 'android-failure-application-exit-info.raw.log'), 'utf8'), /seq=2/);
  const logcatCalls = fs.readFileSync(path.join(root, 'adb-calls.log'), 'utf8')
    .split('\n')
    .filter((line) => line.includes(' logcat '));
  assert.deepEqual(logcatCalls, [
    '-s emulator-5554 logcat --pid=111 -d -t 4000',
    '-s emulator-5554 logcat --pid=111 -d -t 4000',
  ]);
  assert.equal(logcatCalls.some((line) => line.includes(' -b crash ')), false);
});

test('Android stale crash buffers become AMBIGUOUS instead of CAPTURED', (t) => {
  const root = fs.mkdtempSync('/private/tmp/neryth-android-pid-stale-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const fakeAdb = writeAttributedFakeAdb(root, 'stale');
  const result = runCrashHarness(root, extractRunMaestro(), fakeAdb);
  assert.notEqual(result.status, 0, 'the simulated Maestro failure must remain a failure');
  const nativeDir = path.join(root, 'native');
  const stage = JSON.parse(fs.readFileSync(path.join(nativeDir, 'maestro-android-failure-stage.json'), 'utf8'));
  assert.equal(stage.crashAttestation.status, 'AMBIGUOUS');
  assert.equal(stage.crashAttestation.applicationPid, 111);
  assert.equal(stage.crashAttestation.pidAttribution, 'PID_POST_UNAVAILABLE');
  assert.equal(stage.crashAttestation.sources.logcat.status, 'AMBIGUOUS');
  assert.equal(stage.crashAttestation.sources.applicationExitInfo.status, 'AMBIGUOUS');
  assert.equal(stage.crashAttestation.sources.tombstone.status, 'AMBIGUOUS');
  assert.doesNotMatch(
    fs.readFileSync(path.join(nativeDir, 'android-failure-logcat.raw.log'), 'utf8'),
    /neryth-test-crash-marker/,
  );
});

test('Android PID replacement downgrades otherwise matching crash evidence to AMBIGUOUS', (t) => {
  const root = fs.mkdtempSync('/private/tmp/neryth-android-pid-mismatch-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const fakeAdb = writeAttributedFakeAdb(root, 'mismatch');
  const result = runCrashHarness(root, extractRunMaestro(), fakeAdb);
  assert.notEqual(result.status, 0, 'the simulated Maestro failure must remain a failure');
  const stage = JSON.parse(fs.readFileSync(path.join(root, 'native', 'maestro-android-failure-stage.json'), 'utf8'));
  assert.equal(stage.crashAttestation.status, 'AMBIGUOUS');
  assert.equal(stage.crashAttestation.applicationPid, 111);
  assert.equal(stage.crashAttestation.postFailureApplicationPid, 222);
  assert.equal(stage.crashAttestation.pidAttribution, 'PID_MISMATCH');
  for (const source of Object.values(stage.crashAttestation.sources)) assert.equal(source.status, 'AMBIGUOUS');
});

test('parent selects exactly one native platform and cleans Android ownership before removing the run root', () => {
  const runner = read('scripts/mobile-e2e/run-local.sh');
  const androidCleanup = runner.indexOf('run_android_control "$android_cleanup_command"');
  const androidTreeCleanup = runner.indexOf('generated-android-control.mjs" cleanup');
  const rootRemoval = runner.indexOf('mobile_e2e_remove_run_root');
  assert.ok(androidCleanup > 0 && androidTreeCleanup > androidCleanup && rootRemoval > androidTreeCleanup);
  assert.match(
    runner,
    /if \[\[ "\$native_device_status" -eq 0 && "\$native_tree_status" -eq 0 && "\$process_status" -eq 0 \]\]; then[\s\S]*?mobile_e2e_remove_run_root[\s\S]*?else[\s\S]*?Preserving the private run root/,
  );
  assert.match(runner, /--ios-simulator\|--android-emulator/);
  assert.match(runner, /native_platform='NONE'/);
  assert.match(runner, /nativePlatform: process\.env\.NERYTH_MOBILE_E2E_NATIVE_PLATFORM === 'NONE'/);
  assert.match(runner, /node - "\$manifest_path" "\$config_path" <<'NODE'/);
  assert.match(runner, /nativePlatform: normalizedNativePlatform/);
  assert.match(runner, /config\[key\] !== value/);
  assert.match(runner, /manifest\.nativePlatform !== nativePlatform/);
  assert.match(runner, /NERYTH_DISPOSABLE_ANDROID_CAMERA_HASH_DISCOVERY/);
  assert.match(runner, /actual verified hash is preserved in the FAILED receipt/);
  const diagnosticPending = runner.indexOf('camera_hash_diagnostic_pending=1');
  const postgresRace = runner.indexOf('NERYTH_MOBILE_PUSH_RACE_TEST_DATABASE_URL');
  const diagnosticFailure = runner.indexOf("phase='native-camera-hash-unpinned'");
  const success = runner.lastIndexOf("run_status='PASS'");
  assert.ok(diagnosticPending > 0 && postgresRace > diagnosticPending
    && diagnosticFailure > postgresRace && success > diagnosticFailure);
  assert.doesNotMatch(
    runner.slice(diagnosticPending, postgresRace),
    /mobile_e2e_die 'Android camera sanitized hash is unpinned/,
  );
  const hostile = spawnSync('bash', [
    path.join(directory, 'run-local.sh'), '--ios-simulator', '--android-emulator',
  ], { encoding: 'utf8' });
  assert.notEqual(hostile.status, 0);
  assert.match(hostile.stderr, /at most one exact native platform flag/);
});

test('parent canonicalizes the actual hostname setup before origin, certificate and allowlist consumers', () => {
  const runner = read('scripts/mobile-e2e/run-local.sh');
  const setup = runner.match(/local_hostname="\$\(scutil --get LocalHostName[^\n]+\n[\s\S]*?export ALLOWED_ORIGINS="\$NERYTH_MOBILE_E2E_UPLOAD_ORIGIN"/);
  assert.ok(setup, 'the actual hostname/origin setup block must be exercised');
  assert.ok(setup.index + setup[0].length < runner.indexOf("phase='certificates-generate'"));
  for (const [input, status, expected] of [
    ['NERYTH-MacBook-PRO', '0', 'neryth-macbook-pro.local'],
    ['neryth-lowercase', '0', 'neryth-lowercase.local'],
    ['', '0', 'neryth-mobile-e2e.local'],
    ['ignored-on-scutil-failure', '1', 'neryth-mobile-e2e.local'],
    ['invalid host', '0', 'neryth-mobile-e2e.local'],
    ['Host.local.', '0', 'neryth-mobile-e2e.local'],
    ['Host\nInjected', '0', 'neryth-mobile-e2e.local'],
  ]) {
    const result = spawnSync('/bin/bash', ['-c', `
set -euo pipefail
scutil() { [[ "$TEST_SCUTIL_STATUS" == 0 ]] || return "$TEST_SCUTIL_STATUS"; printf '%s' "$TEST_LOCAL_HOSTNAME"; }
mobile_e2e_reserve_port() { printf '44001'; }
${setup[0]}
printf '%s\\n' "$NERYTH_MOBILE_E2E_UPLOAD_HOSTNAME" "$NERYTH_MOBILE_E2E_UPLOAD_ORIGIN" "$MOBILE_ATTACHMENT_UPLOAD_HOSTS" "$ALLOWED_ORIGINS"
`], { encoding: 'utf8', timeout: 5000,
      env: { PATH: process.env.PATH, TEST_LOCAL_HOSTNAME: input, TEST_SCUTIL_STATUS: status } });
    assert.equal(result.status, 0, result.stderr);
    const origin = `https://${expected}:44001/`;
    assert.deepEqual(result.stdout.trim().split('\n'), [expected, origin, expected, origin]);
  }
});

test('parent keeps mixed-case and trailing-dot hostname identity bound across config and fixture readback', (t) => {
  const runner = read('scripts/mobile-e2e/run-local.sh');
  const configBlock = runner.match(/node - "\$config_path" <<'NODE'\n([\s\S]*?)\nNODE/);
  const readbackBlock = runner.match(/node - "\$manifest_path" "\$config_path" <<'NODE'\n([\s\S]*?)\nNODE/);
  assert.ok(configBlock && readbackBlock, 'runner must expose both identity readback heredocs');

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-hostname-readback-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const storageRoot = path.join(root, 'storage');
  fs.mkdirSync(storageRoot, { mode: 0o700 });
  const configPath = path.join(root, 'config.json');
  const manifestPath = path.join(root, 'manifest.json');
  const runNonce = 'a'.repeat(32);
  const uploadHostname = 'Kaan-MacBook-Pro.local.';
  const canonicalHostname = 'kaan-macbook-pro.local';
  const uploadOrigin = 'https://Kaan-MacBook-Pro.local:44001/';
  const environment = {
    ...process.env,
    NERYTH_MOBILE_E2E_RUN_NONCE: runNonce,
    NERYTH_MOBILE_E2E_SOURCE_COMMIT: 'b'.repeat(40),
    NERYTH_MOBILE_E2E_SOURCE_TREE: 'c'.repeat(40),
    NERYTH_MOBILE_E2E_NATIVE_PLATFORM: 'NONE',
    NERYTH_MOBILE_E2E_DEVICE_PROFILE: 'NONE',
    DATABASE_URL: `postgresql://neryth_e2e:password@127.0.0.1:5432/neryth_mobile_e2e_${runNonce.slice(0, 12)}`,
    NERYTH_MOBILE_E2E_UPLOAD_HOSTNAME: uploadHostname,
    NERYTH_MOBILE_E2E_UPLOAD_ORIGIN: uploadOrigin,
    NERYTH_MOBILE_E2E_STORAGE_ROOT: storageRoot,
    AUDIT_COMPANY_ID: '00000000-0000-4000-8000-000000000000',
    AUDIT_DB_FINGERPRINT: 'd'.repeat(64),
    NERYTH_MOBILE_E2E_GATEWAY_PORT: '44001',
    NERYTH_MOBILE_E2E_BACKEND_PORT: '44002',
  };

  const writeConfig = spawnSync(process.execPath, ['-', configPath], {
    input: configBlock[1], encoding: 'utf8', env: environment,
  });
  assert.equal(writeConfig.status, 0, writeConfig.stderr);
  assert.equal(JSON.parse(fs.readFileSync(configPath, 'utf8')).uploadHostname, canonicalHostname);

  fs.writeFileSync(manifestPath, JSON.stringify({
    schemaVersion: 2,
    runNonce,
    nativePlatform: 'NONE',
    companyId: environment.AUDIT_COMPANY_ID,
    databaseFingerprint: environment.AUDIT_DB_FINGERPRINT,
    uploadHostname: canonicalHostname,
    uploadOrigin: new URL(uploadOrigin).toString(),
    storageRoot: fs.realpathSync(storageRoot),
    fixture: {
      accounts: { readOnly: {}, privacy: {} },
      scenarios: {
        baseline: {},
        multiWork: {},
        multipartConflict: {},
        approval: {},
        deviceRevocation: {},
        nativeVerification: { baseline: {}, multipartConflict: {}, approval: {} },
      },
    },
  }), { mode: 0o600 });
  const readback = spawnSync(process.execPath, ['-', manifestPath, configPath], {
    input: readbackBlock[1], encoding: 'utf8', env: environment,
  });
  assert.equal(readback.status, 0, readback.stderr);
});

test('parent rejects missing, duplicate, unsupported and platformless device profiles before startup', () => {
  const runner = path.join(directory, 'run-local.sh');
  for (const { arguments_: args, message } of [
    { arguments_: ['--device-profile'], message: /exactly phone or tablet/ },
    { arguments_: ['--ios-simulator', '--device-profile', 'desktop'], message: /exactly phone or tablet/ },
    {
      arguments_: ['--ios-simulator', '--device-profile', 'phone', '--device-profile', 'tablet'],
      message: /exactly phone or tablet/,
    },
    { arguments_: ['--device-profile', 'tablet'], message: /requires a native platform/ },
  ]) {
    const hostile = spawnSync('/bin/bash', [runner, ...args], { encoding: 'utf8' });
    assert.notEqual(hostile.status, 0);
    assert.match(hostile.stderr, message);
  }
});

test('Android canonical evidence retains exact debug and release packages and their package-derived scans', () => {
  const runner = read('scripts/mobile-e2e/run-local.sh');
  for (const artifact of [
    'android-debug-scan.json', 'index.android.bundle', 'neryth-debug.apk',
    'android-release-scan.json', 'neryth-release-boundary.apk', 'neryth-release-boundary.aab',
  ]) {
    const escaped = artifact.replaceAll('.', '\\.');
    assert.match(runner, new RegExp(`${escaped}:${escaped}`));
  }
  const androidRunner = read('scripts/mobile-e2e/run-android-emulator.sh');
  const debugScan = androidRunner.indexOf('android-debug-scan.mjs" create');
  const markerCheck = androidRunner.indexOf('for marker in NERYTH_DISPOSABLE_MOBILE_E2E');
  assert.ok(debugScan > 0 && markerCheck > debugScan);
  assert.match(androidRunner.slice(debugScan, markerCheck), /--bundle-output "\$native_dir\/index\.android\.bundle"/);
  assert.doesNotMatch(androidRunner.slice(0, markerCheck), /unzip -p[^\n]*index\.android\.bundle/);
  assert.match(androidRunner, /reverse_list=.*reverse --list/);
  assert.match(androidRunner, /\^host-\[1-9\]\[0-9\]\*\\ tcp:/);
  assert.match(androidRunner, /printf '%s\\n' "\$expected_reverse" >"\$native_dir\/android-adb-reverse\.txt"/);
  assert.doesNotMatch(androidRunner, /reverse --list >"\$native_dir\/android-adb-reverse\.txt"/);
  assert.equal((androidRunner.match(/verify-android-package-provenance/g) || []).length, 4);
  const debugPrebuild = androidRunner.indexOf("run_android_logged_step 'Debug CNG prebuild'");
  const debugBuild = androidRunner.indexOf("run_android_logged_step 'Debug Gradle build'");
  const releasePrebuild = androidRunner.indexOf("run_android_logged_step 'Release CNG prebuild'");
  const releaseBuild = androidRunner.indexOf("run_android_logged_step 'Release Gradle build'");
  assert.ok(debugPrebuild > 0 && debugBuild > debugPrebuild && releasePrebuild > debugBuild && releaseBuild > releasePrebuild);
});

test('generated CNG cleanup deletes only a marked, ignored, run-owned mobile/ios tree', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-native-tree-'));
  try {
    fs.mkdirSync(path.join(root, 'mobile', 'ios'), { recursive: true });
    fs.writeFileSync(path.join(root, '.gitignore'), 'mobile/ios/\n');
    fs.writeFileSync(path.join(root, 'mobile', 'ios', 'partial-prebuild'), 'owned');
    execFileSync('git', ['init', '-q'], { cwd: root });
    const marker = path.join(root, 'marker.json');
    fs.writeFileSync(marker, JSON.stringify({ schemaVersion: 1, runNonce: 'a'.repeat(32), relativePath: 'mobile/ios' }));
    const result = JSON.parse(execFileSync(process.execPath, [
      path.join(directory, 'generated-ios-control.mjs'), 'cleanup', root, marker,
    ], { encoding: 'utf8' }));
    assert.equal(result.status, 'DELETED');
    assert.equal(fs.existsSync(path.join(root, 'mobile', 'ios')), false);

    fs.mkdirSync(path.join(root, 'mobile', 'ios'), { recursive: true });
    fs.writeFileSync(marker, JSON.stringify({ schemaVersion: 1, runNonce: 'wrong', relativePath: 'mobile/ios' }));
    const hostile = spawnSync(process.execPath, [
      path.join(directory, 'generated-ios-control.mjs'), 'cleanup', root, marker,
    ], { encoding: 'utf8' });
    assert.notEqual(hostile.status, 0);
    assert.equal(fs.existsSync(path.join(root, 'mobile', 'ios')), true);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('disposable gateway certificate uses an actual CA and covers Android loopback', (t) => {
  const nonce = crypto.randomBytes(16).toString('hex');
  const root = `/private/tmp/neryth-mobile-e2e.${nonce}`;
  fs.mkdirSync(root, { mode: 0o700 });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  execFileSync(path.join(directory, 'generate-certs.sh'), [root, 'neryth-cert-contract.local']);
  const ca = new crypto.X509Certificate(fs.readFileSync(path.join(root, 'tls/ca.cert.pem')));
  const leaf = new crypto.X509Certificate(fs.readFileSync(path.join(root, 'tls/leaf.cert.pem')));
  assert.equal(ca.ca, true);
  assert.match(leaf.subjectAltName, /DNS:neryth-cert-contract\.local/);
  assert.match(leaf.subjectAltName, /IP Address:127\.0\.0\.1/);
});


for (const name of ['01-offline-submit.yaml', '06a-multipart-checkpoint.yaml']) {
  test(`${name} bounds the start-work hit and waits for the draft before checklist actions`, () => {
    const flow = read(`mobile/e2e/maestro/${name}`);
    assert.equal((flow.match(/- tapOn:\n {4}id: start-work\n/g) ?? []).length, 1);
    assert.match(flow, /- extendedWaitUntil:\n {4}visible:\n {6}id: work-detail\n {4}timeout: 60000\n- scrollUntilVisible:\n {4}element:\n {6}id: start-work\n {4}direction: DOWN\n {4}timeout: 20000\n {4}visibilityPercentage: 100\n {4}centerElement: true\n- tapOn:\n {4}id: start-work\n- extendedWaitUntil:\n {4}visible:\n {6}id: work-runner\n {4}timeout: 20000\n/);
    const firstChecklistAction = name === '01-offline-submit.yaml'
      ? '- scrollUntilVisible:\n    element:\n      id: checklist-0-affirmative\n    direction: DOWN\n    timeout: 20000\n- tapOn:\n    id: checklist-0-affirmative'
      : '- tapOn:\n    id: checklist-0-affirmative';
    assert.ok(flow.includes(`- extendedWaitUntil:\n    visible:\n      id: work-runner\n    timeout: 20000\n${firstChecklistAction}`));
  });
}


for (const [name, questionCount, evidenceAction] of [
  ['01-offline-submit.yaml', 3, 'add-evidence'],
  ['06a-multipart-checkpoint.yaml', 1, 'add-document-evidence'],
]) {
  test(`${name} advances only persisted guided answers and meter details before evidence`, () => {
    const flow = read(`mobile/e2e/maestro/${name}`);
    const forward = '- scrollUntilVisible:\n    element:\n      id: guided-continue\n    direction: DOWN\n    timeout: 20000\n    visibilityPercentage: 100\n    centerElement: true\n- extendedWaitUntil:\n    visible:\n      id: guided-continue\n      enabled: true\n    timeout: 20000\n- tapOn:\n    id: guided-continue\n    enabled: true\n';
    assert.equal(flow.split(forward).length - 1, questionCount + 1,
      'every question and the detail stage require one bounded, enabled forward action');
    assert.doesNotMatch(flow, /assigned-work-card/,
      'explicit list selection opens details without a redundant card or automatic start');
    let cursor = flow.indexOf('- tapOn:\n    id: start-work\n');
    assert.ok(cursor >= 0);
    for (let index = 0; index < questionCount; index += 1) {
      const answer = `- tapOn:\n    id: checklist-${index}-affirmative\n`;
      const answerIndex = flow.indexOf(answer, cursor);
      assert.ok(answerIndex > cursor, 'fixture answers retain their original order');
      assert.equal(flow.slice(answerIndex + answer.length, answerIndex + answer.length + forward.length), forward,
        'a persist-disabled Continue must never be tapped to skip the current answer');
      cursor = answerIndex + answer.length + forward.length;
    }
    const meterReadback = name === '01-offline-submit.yaml'
      ? '- runFlow:\n    when:\n      platform: iOS\n    commands:\n      - tapOn:\n          id: dismiss-keyboard\n      - assertNotVisible:\n          id: dismiss-keyboard\n      - scrollUntilVisible:\n          element:\n            id: meter-input\n          direction: DOWN\n          timeout: 20000\n          visibilityPercentage: 100\n          centerElement: true\n      - takeScreenshot: ios-meter-checkpoint\n- assertVisible:\n    id: meter-input\n    text: "^${MAESTRO_E2E_METER_READING}$"\n'
      : '';
    const meterInput = name === '01-offline-submit.yaml'
      ? '- runFlow:\n    when:\n      platform: iOS\n    commands:\n      - setClipboard: "${MAESTRO_E2E_METER_READING}"\n      - pasteText\n      - extendedWaitUntil:\n          visible:\n            id: meter-input\n            text: "^${MAESTRO_E2E_METER_READING}$"\n            enabled: true\n          timeout: 10000\n      - setClipboard: "NERYTH_E2E_CLIPBOARD_CLEARED"\n- runFlow:\n    when:\n      platform: Android\n    commands:\n      - inputText: ${MAESTRO_E2E_METER_READING}\n'
      : '- inputText: ${MAESTRO_E2E_METER_READING}\n';
    const iosDismissal = name === '01-offline-submit.yaml' ? '' : '- runFlow:\n    when:\n      platform: iOS\n    commands:\n      - tapOn:\n          id: dismiss-keyboard\n      - assertNotVisible:\n          id: dismiss-keyboard\n';
    const meterHistory = name === '01-offline-submit.yaml'
      ? '# The last recorded reading and the change since then come from the cached snapshot or the online detail.\n- scrollUntilVisible:\n    element:\n      id: meter-delta\n    direction: DOWN\n    timeout: 20000\n    visibilityPercentage: 100\n- assertVisible:\n    id: meter-previous\n'
      : '';
    const meter = meterInput + meterReadback + iosDismissal + '- runFlow:\n    when:\n      platform: Android\n    commands:\n      - hideKeyboard\n' + meterHistory;
    const meterIndex = flow.indexOf(meter, cursor);
    assert.ok(meterIndex > cursor);
    assert.equal(flow.slice(meterIndex + meter.length, meterIndex + meter.length + forward.length), forward);
    assert.ok(flow.indexOf(`- tapOn:\n    id: ${evidenceAction}`, meterIndex + meter.length + forward.length) > meterIndex);
    assert.ok(flow.indexOf('id: review-completion', meterIndex) > meterIndex);
    assert.ok(flow.indexOf('id: receipt-pending-evidence', meterIndex) > meterIndex);
  });
}

test('multi-work selection retains isolation assertions and opens details without starting a draft', () => {
  const flow = read('mobile/e2e/maestro/05-multi-work-facility.yaml');
  assert.match(flow, /- tapOn:\n {4}id: assigned-work-item-\$\{MAESTRO_E2E_MULTI_WORK_ORDER_2_ID\}\n- extendedWaitUntil:\n {4}visible:\n {6}id: work-detail\n {4}timeout: 20000\n- assertNotVisible:\n {4}id: work-runner/);
  assert.doesNotMatch(flow, /- tapOn:\n {4}id: start-work/);
});


test('iOS links confirm only the named application prompt before continuing strict recovery', () => {
  const expected = new Map([
    ['01-offline-submit.yaml', 1], ['03-reconnect-applied.yaml', 1],
    ['06a-multipart-checkpoint.yaml', 1], ['06b-relaunch-conflict.yaml', 2],
    ['08-device-deep-link-push.yaml', 1],
  ]);
  let total = 0;
  for (const file of fs.readdirSync(path.join(repository, 'mobile/e2e/maestro')).filter((name) => name.endsWith('.yaml'))) {
    const flow = read(`mobile/e2e/maestro/${file}`);
    const links = [...flow.matchAll(/^- openLink:\n {4}link: [^\n]+\n/gm)];
    assert.equal(links.length, expected.get(file) ?? 0, `${file} link inventory must remain explicit`);
    for (const link of links) {
      const end = link.index + link[0].length;
      assert.equal(flow.slice(end, end + iosLinkConfirmation.length), iosLinkConfirmation,
        `${file} must accept only its own iOS prompt and verify dismissal before the next action`);
      const following = flow.slice(end + iosLinkConfirmation.length);
      if (link[0].includes('e2e/transport')) {
        assert.ok(following.startsWith('- back\n'), 'existing Android back action must remain');
        assert.match(following, /- extendedWaitUntil:\n {4}visible:\n {6}id: secure-unlock-action\n {4}timeout: 60000/,
          'system prompt handling must not replace the runtime unlock assertion');
      } else {
        const unlockGuard = "- extendedWaitUntil:\n    visible:\n      id: '^(work-detail-card|secure-unlock-action)$'\n    timeout: 60000\n- runFlow:\n    when:\n      visible:\n        id: secure-unlock-action\n    commands:\n      - tapOn:\n          id: secure-unlock-action\n          enabled: true\n";
        assert.ok(following.startsWith(unlockGuard + '- extendedWaitUntil:\n    visible:\n      id: work-detail-card\n    timeout: 60000\n'),
          'legitimate foreground unlock must still finish at the authorized detail view');
      }
      total += 1;
    }
  }
  assert.equal(total, 6);
  const delivery = read('mobile/e2e/maestro/08-device-deep-link-push.yaml');
  assert.ok(delivery.includes('- runFlow:\n    when:\n      platform: Android\n    commands:\n      - tapOn:\n          id: tab-label-more\n      - assertNotVisible:\n          id: work-detail-card\n      - openLink:\n          link: ${MAESTRO_E2E_ANDROID_PUSH_LINK}\n      - extendedWaitUntil:\n          visible:\n            id: \'^(work-detail-card|secure-unlock-action)$\'\n          timeout: 60000\n      - runFlow:\n          when:\n            visible:\n              id: secure-unlock-action\n          commands:\n            - tapOn:\n                id: secure-unlock-action\n                enabled: true\n      - extendedWaitUntil:\n          visible:\n            id: work-detail-card\n          timeout: 60000\n'));
  const titleRegex = new RegExp(`^${iosLinkPrompt}$`, 'u');
  assert.ok(titleRegex.test('“Neryth CMMS” ile Açılsın\u00a0mı?'));
  assert.ok(titleRegex.test('Open in "Neryth CMMS"'));
  assert.ok(titleRegex.test('Open in “Neryth CMMS”?'));
  assert.ok(!titleRegex.test('“Another App” ile Açılsın mı?'));
  assert.ok(!titleRegex.test('Neryth CMMS'));
});


test('iOS transport links leave only the observed unmatched page before mandatory runtime recovery', () => {
  const expected = new Map([
    ['01-offline-submit.yaml', 1], ['03-reconnect-applied.yaml', 1],
    ['06a-multipart-checkpoint.yaml', 1], ['06b-relaunch-conflict.yaml', 2],
  ]);
  let total = 0;
  for (const file of fs.readdirSync(path.join(repository, 'mobile/e2e/maestro')).filter((name) => name.endsWith('.yaml'))) {
    const source = read(`mobile/e2e/maestro/${file}`);
    const links = [...source.matchAll(/^- openLink:\n {4}link: "neryth:\/\/e2e\/transport\?state=(offline|online)&sentinel=NERYTH_DISPOSABLE_MOBILE_E2E"\n/gm)];
    assert.equal(links.length, expected.get(file) ?? 0, `${file} transport control inventory must remain explicit`);
    assert.equal(source.split(iosUnmatchedRecovery).length - 1, links.length,
      `${file} recovery must be limited to transport links`);
    for (const link of links) {
      const end = link.index + link[0].length;
      const expectedRecovery = iosLinkConfirmation + '- back\n' + iosUnmatchedRecovery;
      assert.equal(source.slice(end, end + expectedRecovery.length), expectedRecovery,
        `${file} must retain Android back and use only the visible iOS unmatched page control`);
      const next = source.slice(end + expectedRecovery.length);
      if (file === '06b-relaunch-conflict.yaml' && link[1] === 'offline') {
        assert.ok(next.startsWith('- launchApp:\n    clearState: false\n'),
          'the existing offline cold relaunch must preserve persisted evidence');
      } else {
        assert.ok(next.startsWith('- extendedWaitUntil:\n    visible:\n      id: secure-unlock-action\n    timeout: 60000\n- tapOn:\n    id: secure-unlock-action\n'),
          'leaving the unmatched page must not replace mandatory vault recovery');
      }
      total += 1;
    }
  }
  assert.equal(total, 5);
  assert.doesNotMatch(read('mobile/e2e/maestro/08-device-deep-link-push.yaml'), /expo-router-unmatched|\^Go back\$/,
    'business deep links are outside the transport-only recovery change');
});
