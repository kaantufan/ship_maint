const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const mobileRoot = path.resolve(__dirname, '../..');
const repositoryRoot = path.resolve(mobileRoot, '..');
const read = (relativePath) => fs.readFileSync(path.join(repositoryRoot, relativePath), 'utf8');

const offlineControl = '- openLink:\n    link: "neryth://e2e/transport?state=offline&sentinel=NERYTH_DISPOSABLE_MOBILE_E2E"';
const pendingEvidenceCheckpoint = '- extendedWaitUntil:\n    visible:\n      id: receipt-pending-evidence\n    timeout: 60000';
const offlineUnlockCheckpoint = '- extendedWaitUntil:\n    visible:\n      id: secure-unlock-action\n    timeout: 60000';
const offlineUnlockAction = '- tapOn:\n    id: secure-unlock-action';
const offlineCachedWorkCheckpoint = '- extendedWaitUntil:\n    visible:\n      id: offline-cached-work-label\n    timeout: 60000';

test('multipart checkpoint stages its offline transport fence before relaunch', () => {
  const checkpoint = read('mobile/e2e/maestro/06a-multipart-checkpoint.yaml');
  const recovery = read('mobile/e2e/maestro/06b-relaunch-conflict.yaml');
  const pendingEvidenceIndex = checkpoint.indexOf(pendingEvidenceCheckpoint);
  const offlineControlIndex = checkpoint.indexOf(offlineControl);
  const offlineUnlockIndex = checkpoint.indexOf(offlineUnlockCheckpoint, offlineControlIndex);
  const offlineUnlockActionIndex = checkpoint.indexOf(offlineUnlockAction, offlineControlIndex);
  const offlineCachedWorkIndex = checkpoint.indexOf(offlineCachedWorkCheckpoint, offlineControlIndex);
  const stopAppIndex = checkpoint.indexOf('- stopApp');

  assert.ok(pendingEvidenceIndex >= 0, '06a must retain the pending-evidence checkpoint');
  assert.ok(offlineControlIndex > pendingEvidenceIndex,
    '06a must set the persistent offline transport fault after the pending-evidence checkpoint');
  assert.ok(offlineUnlockIndex > offlineControlIndex,
    '06a must wait for the post-transport secure unlock gate');
  assert.ok(offlineUnlockActionIndex > offlineUnlockIndex,
    '06a must explicitly unlock the vault after the transport fault');
  assert.ok(offlineCachedWorkIndex > offlineUnlockActionIndex,
    '06a must verify cached work only after the vault is unlocked');
  assert.ok(stopAppIndex > offlineCachedWorkIndex,
    '06a must stage the offline transport fault before stopping the process');
  assert.match(recovery, /clearState:\s*false/);
});

test('multipart recovery reopens the background-locked vault after its online control link', () => {
  const recovery = read('mobile/e2e/maestro/06b-relaunch-conflict.yaml');
  const onlineControl = '- openLink:\n    link: "neryth://e2e/transport?state=online&sentinel=NERYTH_DISPOSABLE_MOBILE_E2E"';
  const onlineControlIndex = recovery.indexOf(onlineControl);
  assert.ok(onlineControlIndex >= 0, '06b must restore transport before checking conflict recovery');
  const afterReconnect = recovery.slice(onlineControlIndex + onlineControl.length);
  const requiredTransitions = [
    '- back',
    offlineUnlockCheckpoint,
    offlineUnlockAction,
    '- extendedWaitUntil:\n    visible:\n      id: tab-label-more\n    timeout: 60000',
    '- tapOn:\n    id: tab-label-more',
  ];
  let cursor = 0;
  for (const transition of requiredTransitions) {
    const index = afterReconnect.indexOf(transition, cursor);
    assert.ok(index >= cursor,
      `06b must return, explicitly unlock, and await navigation after the online link: ${transition}`);
    cursor = index + transition.length;
  }
  assert.doesNotMatch(afterReconnect, /- (?:launchApp|stopApp)|clearState:\s*true/,
    'online recovery must reopen the retained vault without resetting the native process or data');
});
