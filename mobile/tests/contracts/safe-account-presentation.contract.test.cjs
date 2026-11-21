const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const mobileRoot = path.resolve(__dirname, '../..');
const read = (relativePath) => fs.readFileSync(path.join(mobileRoot, relativePath), 'utf8');

test('account-action and privacy-only outcomes cannot enter the authenticated tab or vault shell', () => {
  const root = read('src/app/_layout.tsx');
  const tabs = read('src/app/(tabs)/_layout.tsx');
  const signIn = read('src/app/sign-in.tsx');

  assert.match(root, /<AccountStateGate>[\s\S]*<DeliveryBridge\s*\/>[\s\S]*<Stack[\s\S]*<\/AccountStateGate>/);
  assert.match(tabs, /ACCOUNT_ACTION_REQUIRED/);
  assert.match(tabs, /PRIVACY_STATUS_ONLY/);
  assert.match(tabs, /<Redirect href="\/sign-in"\s*\/>/);
  assert.match(signIn, /ACCOUNT_ACTION_REQUIRED|PRIVACY_STATUS_ONLY/);
});

test('owned UI surfaces never interpolate or encode raw runtime errors and server enums', () => {
  const files = [
    'src/components/MobileSignIn.tsx',
    'src/components/ProductionMyWork.tsx',
    'src/components/WorkExecutionRunner.tsx',
    'src/components/RecoveryActionButtons.tsx',
    'src/components/MorePanel.tsx',
    'src/components/SyncCenter.tsx',
    'src/components/AccountAccessPanel.tsx',
    'src/components/AccountStateGate.tsx',
    'src/components/PrivacyStatusCard.tsx',
  ];
  const source = files.map(read).join('\n');

  assert.doesNotMatch(source, /\{\s*code:\s*snapshot\.errorCode\s*\}/);
  assert.doesNotMatch(source, /testID=\{`[^`]*\$\{(?:diagnosticCode|errorCode|state|action)\}/);
  assert.doesNotMatch(source, /SAFE_DIAGNOSTIC_CODE|diagnosticMarker|sync-error-/);
  assert.doesNotMatch(source, /console\.(?:log|warn|error)[\s\S]{0,120}(?:errorCode|accountAccess\.state)/);
});

test('read-only account mode has explicit presentation and mutation guards', () => {
  const source = [
    'src/components/ProductionMyWork.tsx',
    'src/components/WorkExecutionRunner.tsx',
    'src/components/RequestComposer.tsx',
    'src/components/WorkBoard.tsx',
    'src/components/RecoveryActionButtons.tsx',
    'src/components/MorePanel.tsx',
  ].map(read).join('\n');

  assert.match(source, /writeAuthority/);
  assert.match(source, /accountAccess\?\.mode/);
  assert.match(source, /readOnly|writeEnabled|canWrite/);
});

test('account state headings share deterministic native accessibility focus', () => {
  const heading = read('src/components/AccountStateFocusHeading.tsx');
  const focus = read('src/presentation/accountStateAccessibility.ts');
  const accountPanel = read('src/components/AccountAccessPanel.tsx');
  const privacyBoundary = read('src/components/AccountStateGate.tsx');
  const privacyPanel = read('src/components/PrivacyStatusCard.tsx');
  const panels = `${accountPanel}\n${privacyPanel}`;

  assert.match(heading, /focusAccountStateHeading\(headingRef\.current\)/);
  assert.match(focus, /findNodeHandle\(target\)/);
  assert.match(focus, /AccessibilityInfo\.setAccessibilityFocus\(node\)/);
  assert.equal((panels.match(/<AccountStateFocusHeading/g) ?? []).length, 2);
  assert.doesNotMatch(heading, /accessibilityLiveRegion/);
  assert.doesNotMatch(accountPanel, /<View\s+accessibilityLiveRegion="assertive"[\s\S]{0,180}testID="account-access-panel"/);
  assert.doesNotMatch(privacyPanel, /<View\s+accessibilityLiveRegion="assertive"[\s\S]{0,180}testID="privacy-access-panel"/);
  assert.doesNotMatch(accountPanel, /accessibilityRole="alert"[^>]*>[\s\S]{0,120}resolved\.guidanceKey/);
  assert.doesNotMatch(privacyPanel, /accessibilityRole="alert"[^>]*>\{t\('accountAccess\.privacy\.guidance'\)\}/);
  assert.match(accountPanel, /accessibilityRole="alert"[^>]*testID="account-action-error"/);
  assert.match(privacyBoundary, /<PrivacyStatusCard/);
  assert.match(privacyPanel, /accessibilityRole="alert"[^>]*testID="privacy-status-error"/);
  assert.match(privacyPanel, /accessibilityLiveRegion=\{announceResult \? 'polite' : 'none'\}/);
  assert.equal((privacyPanel.match(/accessibilityLiveRegion=/g) ?? []).length, 1);
  // The shared Button owns the 48pt+ token-backed height.
  assert.match(privacyPanel, /<Button[\s\S]*?testID="privacy-retry-action"[\s\S]*?<Button[\s\S]*?testID="privacy-exit-action"/);
  assert.doesNotMatch(privacyPanel, /\{(?:status|deletionRequestStatus|errorCode)\}/);
});
