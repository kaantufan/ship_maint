const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const mobileRoot = path.resolve(__dirname, '../..');
const read = (relativePath) => fs.readFileSync(path.join(mobileRoot, relativePath), 'utf8');

test('logout recovery owns the root shell before account, delivery, route, and vault surfaces', () => {
  const root = read('src/app/_layout.tsx');
  const tabs = read('src/app/(tabs)/_layout.tsx');
  const signIn = read('src/app/sign-in.tsx');

  assert.match(root, /<LogoutRecoveryGate>[\s\S]*<AccountStateGate>[\s\S]*<DeliveryBridge\s*\/>[\s\S]*<Stack[\s\S]*<\/AccountStateGate>[\s\S]*<\/LogoutRecoveryGate>/);
  assert.match(tabs, /MOBILE_LOGOUT_BLOCKING_PHASES\.some/);
  assert.match(tabs, /logoutBlocked\s*\|\|/);
  assert.match(signIn, /MOBILE_LOGOUT_BLOCKING_PHASES\.some/);
  assert.match(signIn, /!logoutBlocked/);
});

test('the recovery surface has deterministic focus, a token-backed 48pt action, and no raw error channel', () => {
  const gate = read('src/components/LogoutRecoveryGate.tsx');
  const types = read('src/runtime/types.ts');

  assert.match(gate, /<AccountStateFocusHeading/);
  assert.match(gate, /focusKey=\{snapshot\.phase\}/);
  // The shared Button owns the 48pt+ token-backed height and the busy/disabled accessibility state.
  assert.match(gate, /<Button\s+busy=\{busy\}[\s\S]*?testID="logout-recovery-action"/);
  assert.equal((gate.match(/<AccountStateFocusHeading/g) ?? []).length, 1);
  assert.doesNotMatch(gate, /<View\s+[\s\S]*?accessibilityLiveRegion=["']polite["'][\s\S]*?testID=["']logout-recovery-gate["']/);
  assert.match(gate, /snapshot\.logout\?\.serverStatus === 'TIMED_OUT'/);
  assert.match(gate, /snapshot\.logout\?\.serverStatus === 'REJECTED'/);
  assert.match(gate, /logoutRecovery\.serverTimedOutAction/);
  assert.match(gate, /logoutRecovery\.serverRejectedAction/);
  assert.doesNotMatch(gate, /snapshot\.errorCode|result\.errorCode|console\./);
  for (const phase of ['SIGNING_OUT', 'LOGOUT_RECOVERY_REQUIRED', 'SERVER_REVOKE_UNCONFIRMED']) {
    assert.match(types, new RegExp(`'${phase}'`));
  }
});

test('logout snapshots expose only bounded presentation data and keep recovery ownership private', () => {
  const runtime = read('src/runtime/composition.ts');
  const types = read('src/runtime/types.ts');

  assert.match(types, /pendingSteps:\s*readonly MobileLogoutPresentationStep\[\]/);
  assert.match(types, /serverStatus:\s*'CONFIRMED'\s*\|\s*'REJECTED'\s*\|\s*'TIMED_OUT'\s*\|\s*null/);
  assert.doesNotMatch(types, /MobileLogoutRecoveryHandle|refreshToken|accessToken/);
  assert.match(runtime, /private logoutRecoveryHandle:/);
  assert.match(runtime, /publishLogoutDurableFenceRecovery[\s\S]*phase:\s*'SIGNING_OUT'/);
  assert.match(runtime, /completeSparseLogout[\s\S]*freezePendingOperationsForLogout/);
  assert.match(runtime, /completeSparseLogout[\s\S]*prepareEvidenceCredentialPurge/);
  assert.doesNotMatch(runtime, /logout:\s*(?:result|result\.recovery|this\.logoutRecoveryHandle)/);
});
