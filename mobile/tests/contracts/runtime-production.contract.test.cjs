const assert = require('node:assert/strict');
const { Buffer } = require('node:buffer');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const mobileRoot = path.resolve(__dirname, '../..');
const read = (relativePath) => fs.readFileSync(path.join(mobileRoot, relativePath), 'utf8');

test('production My Work never eagerly imports or substitutes development fixture data', () => {
  const route = read('src/app/(tabs)/(home)/index.tsx');
  const production = read('src/components/ProductionMyWork.tsx');
  const preview = read('src/fixtures/DevelopmentMyWorkPreview.tsx');
  assert.doesNotMatch(route, /import\s+\{\s*DevelopmentMyWorkPreview\s*\}/);
  assert.match(route, /const DevelopmentMyWorkPreview = __DEV__/);
  assert.match(route, /isDevelopmentPreviewEnabled\(__DEV__\)/);
  assert.doesNotMatch(`${route}\n${production}`, /00000000-0000-4000-8000-00000000010[1-9]/);
  assert.match(preview, /Development Preview|DevelopmentMyWorkPreview/);
  assert.match(production, /ASSIGNED_WORK_UNAVAILABLE|assigned-work-unavailable/);
});

test('the encrypted vault boundary wraps the complete authenticated tab shell', () => {
  const layout = read('src/app/(tabs)/_layout.tsx');
  const production = read('src/components/ProductionMyWork.tsx');
  assert.match(layout, /<SecureUnlockGate[\s\S]*<Tabs[\s\S]*<\/SecureUnlockGate>/);
  assert.match(layout, /runtime\.lockVault/);
  assert.match(layout, /runtime\.unlock/);
  assert.doesNotMatch(production, /<SecureUnlockGate/);
});

test('facility authority is explicit, durable, CAS-bound, and query cleanup is ordered', () => {
  const layout = read('src/app/(tabs)/_layout.tsx');
  const runtime = read('src/runtime/composition.ts');
  const selection = read('src/runtime/facilitySelection.ts');
  const migrations = read('src/db/migrations.ts');
  const delivery = read('src/delivery/DeliveryBridge.tsx');
  const gate = read('src/components/FacilitySelectionGate.tsx');
  assert.match(layout, /<FacilitySelectionGate>[\s\S]*<Tabs[\s\S]*<\/FacilitySelectionGate>/);
  assert.match(runtime, /switchFacility\(facilityId: string\): Promise<FacilitySwitchReceipt>/);
  assert.match(runtime, /MOBILE_FACILITY_SWITCH_BUSY/);
  assert.match(runtime, /FACILITY_SELECTION_REQUIRED/);
  assert.doesNotMatch(runtime, /bootstrap\.facilities\[0\]/);
  assert.doesNotMatch(runtime, /setActiveFacility/);
  assert.match(selection, /withExclusiveTransactionAsync/);
  assert.match(selection, /WHERE company_id=\? AND principal_id=\? AND revision=\?/);
  assert.doesNotMatch(selection, /DELETE\s+FROM/i);
  assert.match(migrations, /id: 9[\s\S]*CREATE TABLE IF NOT EXISTS facility_selection/);
  assert.match(delivery, /await queryClient\.cancelQueries\([\s\S]*queryClient\.removeQueries/);
  assert.match(runtime, /requireAuthorityRefresh\(eventType: MobileAuthoritySecurityEvent\)[\s\S]*fenceWriteRuntime\(false\)[\s\S]*writeAuthority: 'VERIFYING'/);
  assert.match(runtime, /authorityRefreshEpoch = 0/);
  assert.match(runtime, /authorityRefreshRequired: Readonly<\{[\s\S]*epoch: number;[\s\S]*eventType: MobileAuthoritySecurityEvent/);
  assert.doesNotMatch(runtime, /authorityRefreshRequired: Readonly<\{[\s\S]{0,120}generation: number/);
  assert.match(runtime, /if \(this\.authorityRefreshRequired\) \{[\s\S]*writeAuthority: 'VERIFYING'[\s\S]*return true/);
  assert.match(delivery, /payload\.eventType !== 'RECORD_CHANGED'[\s\S]*await runtime\.handleAuthorityEvent\(payload\.eventType\)[\s\S]*return;/);
  // Only a user tap opens a record; a payload that merely arrives (realtime, foreground push) never navigates.
  assert.match(delivery, /tapped && target/);
  assert.doesNotMatch(delivery, /if \(target\) await authorizeAndNavigate\(target\)/);
  assert.match(gate, /<SafeAreaView[\s\S]*<KeyboardAvoidingView[\s\S]*<ScrollView/);
  assert.match(gate, /<\/ScrollView>[\s\S]*testID="facility-selection-confirm"/);
});

test('development preview requires both a development build and an explicit environment opt-in', () => {
  const context = read('src/runtime/context.tsx');
  assert.match(context, /return development && value === '1'/);
  assert.match(context, /EXPO_PUBLIC_NERYTH_DEVELOPMENT_PREVIEW/);
});

test('production Hermes artifact excludes the development preview module and fixture identities', () => {
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-mobile-production-export-'));
  try {
    const result = spawnSync(process.execPath, [
      require.resolve('expo/bin/cli'), 'export', '--platform', 'android', '--output-dir', output,
    ], {
      cwd: mobileRoot,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        EXPO_PUBLIC_NERYTH_DEVELOPMENT_PREVIEW: '0',
      },
      encoding: 'utf8',
      maxBuffer: 20 * 1024 * 1024,
      timeout: 120_000,
    });
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    const files = [];
    const visit = (directory) => {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const resolved = path.join(directory, entry.name);
        if (entry.isDirectory()) visit(resolved);
        else if (entry.isFile()) files.push(resolved);
      }
    };
    visit(output);
    assert.ok(files.some((file) => file.endsWith('.hbc')), 'Expo export produced no Hermes bundle');
    const markers = [
      'DevelopmentMyWorkPreview',
      'DEVELOPMENT_PREVIEW_ONLY',
      'development-preview-label',
      '00000000-0000-4000-8000-000000000101',
    ].map((value) => Buffer.from(value));
    for (const file of files) {
      const contents = fs.readFileSync(file);
      for (const marker of markers) {
        assert.equal(contents.includes(marker), false, `${path.relative(output, file)} contains development fixture data`);
      }
    }
  } finally {
    fs.rmSync(output, { recursive: true, force: true });
  }
});

test('session locator stores only fixed aliases and bounded opaque random slots', () => {
  const locator = read('src/runtime/sessionLocator.ts');
  assert.match(locator, /neryth\.refresh-token\.active\.v1/);
  assert.match(locator, /neryth\.active-vault-slot\.v1/);
  assert.doesNotMatch(locator, /companyId|principalId|facilityId|email|workspace/);
  assert.match(locator, /version: 1; slot: string \| null/);
});

test('production transport binds the exact shared My Work projection and attachment lifecycle', () => {
  const assignedWork = read('src/runtime/assignedWork.ts');
  const api = read('src/api/client.ts');
  assert.match(assignedWork, /MobileMyWorkSnapshotPayloadSchema/);
  assert.doesNotMatch(assignedWork, /length > 46|max\(46\)/);
  assert.match(api, /\/api\/v1\/mobile\/field\/my-work/);
  assert.match(api, /\/api\/v1\/mobile\/attachments\/init/);
  assert.match(api, /\/complete/);
});
