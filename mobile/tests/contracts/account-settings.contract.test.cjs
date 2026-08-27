const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const mobileRoot = path.resolve(__dirname, '../..');
const read = (relativePath) => fs.readFileSync(path.join(mobileRoot, relativePath), 'utf8');

test('account presentation exposes only the reviewed profile whitelist', () => {
  const source = read('src/presentation/accountDetails.ts');
  assert.match(source, /displayName/);
  assert.match(source, /email/);
  assert.match(source, /roleKey/);
  assert.match(source, /facilityName/);
  assert.doesNotMatch(source, /companyName/);

  const card = read('src/components/AccountProfileCard.tsx');
  for (const forbidden of ['companyId', 'principalId', 'authzVersion', 'assignedFacilityIds']) {
    assert.doesNotMatch(card, new RegExp(forbidden));
  }
});

test('subscription UI is display-only and contains no commercial checkout vocabulary', () => {
  const source = read('src/components/SubscriptionDetailsCard.tsx');
  assert.match(source, /trialStartedAt/);
  assert.match(source, /trialEndsAt/);
  assert.match(source, /readOnlyEndsAt/);
  assert.doesNotMatch(source, /checkoutEnabled|purchase|price|renewal|subscribe/i);
});

test('account deletion requires a secret password and clears sensitive state around one request', () => {
  const source = read('src/components/AccountPrivacyControls.tsx');
  assert.match(source, /secureTextEntry/);
  assert.match(source, /currentPassword/);
  assert.match(source, /onRequestDeletion\(password, normalizedReason\)/);
  assert.match(source, /submissionGuard\.current/);
  assert.match(source, /clearSensitiveState\(\)/);
  assert.doesNotMatch(source, /console\.|accessibilityLabel=\{currentPassword\}|accessibilityValue/);
});

test('settings UI binds durable theme and motion preferences to accessible radio groups', () => {
  const source = read('src/components/AccountSettingsCard.tsx');
  assert.match(source, /setThemePreference/);
  assert.match(source, /setMotionPreference/);
  assert.match(source, /accessibilityRole="radiogroup"/);
  assert.match(source, /maximumScale/);
  assert.match(source, /minimumTouchTarget/);
});

test('privacy recovery state is never presented as no deletion request', () => {
  const source = read('src/components/PrivacyStatusCard.tsx');
  const runtimeTypes = read('src/runtime/types.ts');
  assert.match(source, /STATUS_RECOVERY_REQUIRED/);
  assert.match(source, /status\.receiptSource === 'DURABLE'/);
  assert.match(source, /stale/);
  assert.match(source, /deletionRequestId/);
  assert.match(source, /deletionRequestStatus/);
  assert.match(source, /requestedAt/);
  assert.match(source, /lastVerified/);
  assert.match(source, /requestState === 'RETRYABLE_ERROR'/);
  assert.match(runtimeTypes, /receiptSource:\s*'EPHEMERAL'\s*\|\s*'DURABLE'/);
});
