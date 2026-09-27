#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  nativeLibraryInventoryEvidence,
  validateAndroidDebugScan,
} from './android-debug-scan.mjs';
import { validateAndroidReleaseScan } from './android-release-scan.mjs';
import { validateAutoFillEvidence } from './ios-autofill-setup.mjs';

const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const COMMIT_PATTERN = /^[0-9a-f]{40}$/;
const IMAGE_PATTERN = /^sha256:[0-9a-f]{64}$/;
const SCRIPT_DIRECTORY = path.dirname(fileURLToPath(import.meta.url));
export const CLEANUP_STATUS_KEYS = [
  'artifact', 'container', 'dockerLogs', 'fixture', 'inventory', 'nativeDevice', 'nativeTree',
  'process', 'redaction', 'runRoot', 'scope', 'source', 'verifyZero',
];
export const NATIVE_MAESTRO_STAGES = Object.freeze([
  ['offline', 'P0 offline submit'],
  ['relaunch', 'P0 durable relaunch recovery'],
  ['reconnect', 'P0 reconnect to immutable applied receipt'],
  ['account', 'P1 account read-only privacy recovery'],
  ['multi-work', 'P1 multi work and facility isolation'],
  ['multipart-checkpoint', 'P1 multipart checkpoint before relaunch'],
  ['multipart-conflict', 'P1 multipart relaunch and conflict recovery'],
  ['approval', 'P1 supervisor operational approval'],
  ['device-delivery', 'P1 device deep link and push recovery'],
  ['accessibility', 'P1 accessibility RTL and responsive layout'],
]);
const RUN_METADATA_KEYS = Object.freeze([
  'cleanupPhase', 'cleanupStatuses', 'commit', 'configSha256', 'manifestSha256',
  'native', 'pgImage', 'postgresRace', 'primaryPhase', 'redactionValidated',
  'redisImage', 'runNonce', 'scopeDigestSha256', 'sourceSha256', 'sourceVerified',
  'status', 'tree',
]);
const RECEIPT_V2_KEYS = Object.freeze([
  ...RUN_METADATA_KEYS, 'artifacts', 'claims', 'deviceProfile', 'fixtureCleanup',
  'crashAttestation', 'receiptSha256', 'scenarioVerification', 'schemaVersion', 'stages',
]);
export const FIXTURE_ZERO_COUNT_KEYS = Object.freeze([
  'companies', 'users', 'facilityTypes', 'facilities', 'assignments', 'systems',
  'parts', 'workOrders', 'checklistItems', 'maintenanceRecords', 'runningHoursLogs',
  'activityLogs', 'devices', 'pushTokens', 'syncBatches', 'syncOperations',
  'syncRecoveryReceipts', 'workOrderReviewReceipts', 'changeEvents', 'snapshots',
  'attachments', 'deletionRequests', 'subscriptions', 'selfServiceEnrollments',
  'subscriptionEvents', 'subscriptionUsageSnapshots',
]);
const RUN_CONFIG_KEYS = Object.freeze([
  'apiOrigin', 'backendPort', 'commit', 'databaseName', 'deviceProfile', 'gatewayPort',
  'nativePlatform', 'runNonce', 'schemaVersion', 'tree', 'uploadHostname',
]);
const CONFLICT_INJECTION_KEYS = Object.freeze([
  'fromVersion', 'scenario', 'schemaVersion', 'status', 'toVersion', 'workOrderId',
]);
export const SOURCE_INPUT_REGISTRY = Object.freeze({
  files: Object.freeze([
    'backend/eslint.config.js',
    'backend/package-lock.json',
    'backend/package.json',
    'backend/prisma/mobile-e2e-fixture.ts',
    'backend/prisma/schema.prisma',
    'backend/tsconfig.json',
    'backend/vitest.config.ts',
    'mobile/app.config.js',
    'mobile/app.json',
    'mobile/eas.json',
    'mobile/eslint.config.js',
    'mobile/expo-env.d.ts',
    'mobile/jest.config.js',
    'mobile/metro.config.cjs',
    'mobile/package-lock.json',
    'mobile/package.json',
    'mobile/tsconfig.json',
    'scripts/lib/run-bounded-command.sh',
    'shared/package-lock.json',
    'shared/package.json',
    'shared/tsconfig.json',
  ]),
  // These are complete tracked input roots, not a hand-picked file list. They
  // bind backend compilation/tests, Prisma deployment, shared mobile types,
  // Expo/CNG source and assets, and the disposable native evidence harness.
  roots: Object.freeze([
    'backend/prisma/migrations/',
    'backend/src/',
    'mobile/assets/',
    'mobile/e2e/',
    'mobile/native-locales/',
    'mobile/patches/',
    'mobile/plugins/',
    'mobile/scripts/',
    'mobile/src/',
    'mobile/tests/',
    'scripts/mobile-e2e/',
    'shared/types/',
  ]),
});

const RECEIPT_ARTIFACT_NAMES = new Set([
  'backend.redacted.log', 'gateway.redacted.log', 'verification.json', 'cleanup.json',
  'source-inventory.json', 'manifest.json', 'config.json', 'scope-before.json',
  'scope-after.json', 'sync-state.json', 'postgres-race.json', 'process-identity.json', 'run-metadata.json',
  'native-summary.json', 'native-db-verification.json', 'conflict-injection.json',
  'simulator.json', 'simulator-cleanup.json', 'generated-ios-cleanup.json',
  'xcode-build-settings.redacted.log', 'xcode-package-resolution.redacted.log', 'xcodebuild-tail.redacted.log',
  'simulator-signing.redacted.log',
  'ios-autofill-setup.redacted.log', 'ios-autofill-setup.json',
  'ios-startup-probe.redacted.log',
  'ios-startup-large.redacted.log', 'ios-startup-accessibility.redacted.log',
  'ios-autofill-before.json', 'ios-autofill-after.json',
  'ios-autofill-after-reopen.json', 'ios-autofill-after-reopen.png',
  'prebuild.redacted.log', 'pods.redacted.log', 'ios-final.png', 'ios-meter-checkpoint.png',
  'android-emulator.json', 'android-emulator-cleanup.json', 'generated-android-cleanup.json',
  'android-build-template-provenance.json', 'android-sdk-inventory.json',
  'android-debug-manifest.xml', 'android-native-libs-sha256.json',
  'android-adb-reverse.txt', 'android-debug-network-security.xml', 'android-debug-ca.crt',
  'android-release-manifest.xml', 'android-release-network-security.xml',
  'android-avd-config.ini', 'android-final.png', 'android-debug-scan.json', 'index.android.bundle',
  'neryth-debug.apk', 'android-release-scan.json', 'neryth-release-boundary.apk',
  'neryth-release-boundary.aab', 'android-package-provenance.json',
  'android-failure-tombstone.redacted.log', 'android-failure-application-exit-info.redacted.log',
  'android-failure-logcat.redacted.log',
  'maestro-failure-stage.json', 'maestro-failure-ui.xml', 'maestro-failure.png',
  ...NATIVE_MAESTRO_STAGES.flatMap(([stage]) => [
    `maestro-${stage}.xml`, `maestro-${stage}-summary.json`, `maestro-${stage}.redacted.log`,
  ]),
]);
// A late failure can retain all ten flow packets plus platform diagnostics.
// Keep the count bounded by the finite filename registry, not an older flow count.
const MAX_RECEIPT_ARTIFACTS = RECEIPT_ARTIFACT_NAMES.size;
const MAX_RELEASE_APK_BYTES = 192 * 1024 * 1024;
const MAX_RELEASE_AAB_BYTES = 112 * 1024 * 1024;
const MAX_RELEASE_PACKAGE_BYTES = MAX_RELEASE_APK_BYTES + MAX_RELEASE_AAB_BYTES;

const ANDROID_TEMPLATE_PROVENANCE = Object.freeze({
  schemaVersion: 1,
  expoVersion: '57.0.25',
  unmodifiedBytes: 8192,
  unmodifiedSha256: 'a110a28b5fde94f5a971c5cf7bb8d10dabe80f0b909b1e6888e955f8e29ddbe4',
  patchedBytes: 8265,
  patchedSha256: '507b02cfe39324d99194ec4f1b2bff767419300d220857c6928c2b3e7688e136',
});

const ANDROID_PACKAGE_LOCK_ENTRY = Object.freeze({
  version: '57.0.3',
  resolved: 'https://registry.npmjs.org/expo-screen-capture/-/expo-screen-capture-57.0.3.tgz',
  integrity: 'sha512-EpTd6tBgX2nWKJUvYDIrnsC2xWGJnlOLqN48EzLwPTQlbbwDUeWwt+4RDZOyFkWCa67XiUbrzIEOJApNBVZSow==',
  license: 'MIT',
  peerDependencies: { expo: '*', react: '*' },
});

export const ANDROID_PACKAGE_PROVENANCE = Object.freeze({
  schemaVersion: 1,
  package: {
    name: 'expo-screen-capture',
    version: '57.0.3',
    lock: {
      relativePath: 'mobile/package-lock.json',
      packagePath: 'node_modules/expo-screen-capture',
      entrySha256: 'e480a6c37dc63aea1da24d87e8ca9954d64218ab750ec4c1eb05c287550c0dd7',
      ...ANDROID_PACKAGE_LOCK_ENTRY,
    },
    installed: [
      {
        relativePath: 'mobile/node_modules/expo-screen-capture/android/build.gradle',
        bytes: 311,
        sha256: '6232636f10d40013fb7c8238b5e1909247d786245bbbf72ffb79abc50fa7a27f',
      },
      {
        relativePath: 'mobile/node_modules/expo-screen-capture/android/src/main/AndroidManifest.xml',
        bytes: 419,
        sha256: 'b78e1fb55b63bed161eb0c0daf2be87ffdf87becf06f5f25ff852b2b51cf8013',
      },
      {
        relativePath: 'mobile/node_modules/expo-screen-capture/android/src/main/java/expo/modules/screencapture/ScreenCaptureModule.kt',
        bytes: 5919,
        sha256: 'deaadbbf37126bb0afffe2a692bbe40984274af461ef5ce2d3239ef3c5ce87ab',
      },
      {
        relativePath: 'mobile/node_modules/expo-screen-capture/android/src/main/java/expo/modules/screencapture/ScreenShotEventEmitter.kt',
        bytes: 3432,
        sha256: 'b6a5202ffde5c6479cb94beb3c2a168e0d5715401d49e08cab18037efb8cc60b',
      },
      {
        relativePath: 'mobile/node_modules/expo-screen-capture/build/ExpoScreenCapture.js',
        bytes: 159,
        sha256: '3c61feeb82b395ace2ae9233fcddafa81acac889f9108004c061f93eb98b22b0',
      },
      {
        relativePath: 'mobile/node_modules/expo-screen-capture/build/ExpoScreenCapture.web.js',
        bytes: 68,
        sha256: 'a1c2d3e5a353108b455fe6daa9e359df6e0b1e39e25d0117d4eb698e09bea5ba',
      },
      {
        relativePath: 'mobile/node_modules/expo-screen-capture/build/ScreenCapture.js',
        bytes: 8539,
        sha256: 'bf6ba2c2d600f2df00aa4b2de9205693f2530797fa2501400dde714089d85474',
      },
      {
        relativePath: 'mobile/node_modules/expo-screen-capture/expo-module.config.json',
        bytes: 372,
        sha256: '82516fbff1ee2380a95f6221d320240287f39706a55a7e20c32705702d8dd230',
      },
      {
        relativePath: 'mobile/node_modules/expo-screen-capture/local-maven-repo/host/exp/exponent/expo.modules.screencapture/57.0.3/expo.modules.screencapture-57.0.3-sources.jar',
        bytes: 3683,
        sha256: '523bb4157d2d87571c9392390ab3d5cfd3a7fc74b91c0145f93a16930c32a0f7',
      },
      {
        relativePath: 'mobile/node_modules/expo-screen-capture/local-maven-repo/host/exp/exponent/expo.modules.screencapture/57.0.3/expo.modules.screencapture-57.0.3-sources.jar.md5',
        bytes: 32,
        sha256: '03783a576792c31e43fb676e5ba9825d2bcc4850bce874aab9b77f720f0e3565',
      },
      {
        relativePath: 'mobile/node_modules/expo-screen-capture/local-maven-repo/host/exp/exponent/expo.modules.screencapture/57.0.3/expo.modules.screencapture-57.0.3-sources.jar.sha1',
        bytes: 40,
        sha256: 'c90f14e34b4a51991a24cc4aa0332fdcface453caa4b97c6d95475e34e14347a',
      },
      {
        relativePath: 'mobile/node_modules/expo-screen-capture/local-maven-repo/host/exp/exponent/expo.modules.screencapture/57.0.3/expo.modules.screencapture-57.0.3-sources.jar.sha256',
        bytes: 64,
        sha256: 'fe6d6737f371d30544bb18f0cb58892030c891460e51ccffd05d5ee80a691f23',
      },
      {
        relativePath: 'mobile/node_modules/expo-screen-capture/local-maven-repo/host/exp/exponent/expo.modules.screencapture/57.0.3/expo.modules.screencapture-57.0.3-sources.jar.sha512',
        bytes: 128,
        sha256: '83b36cd79e18122e47f890cd831f5b78647684c192b0dc438573c531762c3901',
      },
      {
        relativePath: 'mobile/node_modules/expo-screen-capture/local-maven-repo/host/exp/exponent/expo.modules.screencapture/57.0.3/expo.modules.screencapture-57.0.3.aar',
        bytes: 29264,
        sha256: '37128441084ec294ca575577ec2fa571975111f6529bf5173b099a3c5477eeb1',
      },
      {
        relativePath: 'mobile/node_modules/expo-screen-capture/local-maven-repo/host/exp/exponent/expo.modules.screencapture/57.0.3/expo.modules.screencapture-57.0.3.aar.md5',
        bytes: 32,
        sha256: '38876866035df73e91e924e49726af74fbfeb9f79f00a116d73ac0202432a646',
      },
      {
        relativePath: 'mobile/node_modules/expo-screen-capture/local-maven-repo/host/exp/exponent/expo.modules.screencapture/57.0.3/expo.modules.screencapture-57.0.3.aar.sha1',
        bytes: 40,
        sha256: '71bd0672ac7c24f004f2615e46c959ca6674b21396a7a70b1444fca3d4cf7ace',
      },
      {
        relativePath: 'mobile/node_modules/expo-screen-capture/local-maven-repo/host/exp/exponent/expo.modules.screencapture/57.0.3/expo.modules.screencapture-57.0.3.aar.sha256',
        bytes: 64,
        sha256: '16f76e223504df9a7afcc0b1d46bdd6a61894f5b218d3a0cee0fc004806bbb87',
      },
      {
        relativePath: 'mobile/node_modules/expo-screen-capture/local-maven-repo/host/exp/exponent/expo.modules.screencapture/57.0.3/expo.modules.screencapture-57.0.3.aar.sha512',
        bytes: 128,
        sha256: '4e34c7dbdb66aa51976c75c0be274f6ed9b96377494ab50bb3cb3a689c811da1',
      },
      {
        relativePath: 'mobile/node_modules/expo-screen-capture/local-maven-repo/host/exp/exponent/expo.modules.screencapture/57.0.3/expo.modules.screencapture-57.0.3.module',
        bytes: 3488,
        sha256: '8e41dd9519b31680faabb9b73b0a7a6c2c982d327922b82202c3d936a1c44646',
      },
      {
        relativePath: 'mobile/node_modules/expo-screen-capture/local-maven-repo/host/exp/exponent/expo.modules.screencapture/57.0.3/expo.modules.screencapture-57.0.3.module.md5',
        bytes: 32,
        sha256: 'a1509812be32e6e5f64b22fb56cfeafbea90222631c0c59da37dafa130cce474',
      },
      {
        relativePath: 'mobile/node_modules/expo-screen-capture/local-maven-repo/host/exp/exponent/expo.modules.screencapture/57.0.3/expo.modules.screencapture-57.0.3.module.sha1',
        bytes: 40,
        sha256: '60eee808e998b3b3d9a0e4e4b37da74ee53a35f20767bf47f2b43febeaf8ace6',
      },
      {
        relativePath: 'mobile/node_modules/expo-screen-capture/local-maven-repo/host/exp/exponent/expo.modules.screencapture/57.0.3/expo.modules.screencapture-57.0.3.module.sha256',
        bytes: 64,
        sha256: '720521298f61d485dcb5fc986001845aebe62e169d8401672a6f9cdd9a7287c5',
      },
      {
        relativePath: 'mobile/node_modules/expo-screen-capture/local-maven-repo/host/exp/exponent/expo.modules.screencapture/57.0.3/expo.modules.screencapture-57.0.3.module.sha512',
        bytes: 128,
        sha256: 'b26b452566d21f9185d7cea31a541276b3dfa2bb73ea4bc7c13f08b3400d2c4e',
      },
      {
        relativePath: 'mobile/node_modules/expo-screen-capture/local-maven-repo/host/exp/exponent/expo.modules.screencapture/57.0.3/expo.modules.screencapture-57.0.3.pom',
        bytes: 2408,
        sha256: '8a3496f6f34cc49a0994536fae06ced9e831a3a6232445749e3186c6d782eff7',
      },
      {
        relativePath: 'mobile/node_modules/expo-screen-capture/local-maven-repo/host/exp/exponent/expo.modules.screencapture/57.0.3/expo.modules.screencapture-57.0.3.pom.md5',
        bytes: 32,
        sha256: '44d14984db8c763262949d05ca8a8af60cedc2f3e477e4586717523c72d2f1a7',
      },
      {
        relativePath: 'mobile/node_modules/expo-screen-capture/local-maven-repo/host/exp/exponent/expo.modules.screencapture/57.0.3/expo.modules.screencapture-57.0.3.pom.sha1',
        bytes: 40,
        sha256: '5f8a364866b48107b8851eda8506d2d9343526ee88426c92a258cfedb9c8c360',
      },
      {
        relativePath: 'mobile/node_modules/expo-screen-capture/local-maven-repo/host/exp/exponent/expo.modules.screencapture/57.0.3/expo.modules.screencapture-57.0.3.pom.sha256',
        bytes: 64,
        sha256: '6ec4a61801e496dc0457b5ab16b582768d0ed319796808f27d8cefbe296db955',
      },
      {
        relativePath: 'mobile/node_modules/expo-screen-capture/local-maven-repo/host/exp/exponent/expo.modules.screencapture/57.0.3/expo.modules.screencapture-57.0.3.pom.sha512',
        bytes: 128,
        sha256: '24395ed3c312f68b944b7a86700f8d28930aa24f06480426c9afcafccecb9685',
      },
      {
        relativePath: 'mobile/node_modules/expo-screen-capture/local-maven-repo/host/exp/exponent/expo.modules.screencapture/maven-metadata.xml',
        bytes: 353,
        sha256: '04fcfb002f184055d1ace0180b3a37da9d8dd938709ff31199557550245f2cd5',
      },
      {
        relativePath: 'mobile/node_modules/expo-screen-capture/local-maven-repo/host/exp/exponent/expo.modules.screencapture/maven-metadata.xml.md5',
        bytes: 32,
        sha256: '2046d70fe74fb4cb518fc4a69b61546684f2f1eb71f0e63f862153b8c52b6433',
      },
      {
        relativePath: 'mobile/node_modules/expo-screen-capture/local-maven-repo/host/exp/exponent/expo.modules.screencapture/maven-metadata.xml.sha1',
        bytes: 40,
        sha256: '7f94e17effc5950188cfada1d2793d6e31e1adc730ed22b4d0f056c88f5ceeb7',
      },
      {
        relativePath: 'mobile/node_modules/expo-screen-capture/local-maven-repo/host/exp/exponent/expo.modules.screencapture/maven-metadata.xml.sha256',
        bytes: 64,
        sha256: 'c3a532dfe3c1ded1478cbe91dd57d99de8929b14864922e496aca17ed0340275',
      },
      {
        relativePath: 'mobile/node_modules/expo-screen-capture/local-maven-repo/host/exp/exponent/expo.modules.screencapture/maven-metadata.xml.sha512',
        bytes: 128,
        sha256: '7dd3bbab24375bc2c821a9cc192e48e024159c9b55e0e4758db7414e6d22adaa',
      },
      {
        relativePath: 'mobile/node_modules/expo-screen-capture/package.json',
        bytes: 1212,
        sha256: 'af09822fd648e6c4ab39fae9a0d0943c341fc53971306db9e8e1af4095ea74c6',
      },
      {
        relativePath: 'mobile/node_modules/expo-screen-capture/src/ExpoScreenCapture.ts',
        bytes: 114,
        sha256: '7c11df9ca8602b02f98b483526df6961bad19f3201505566dd0aae8b17331a11',
      },
      {
        relativePath: 'mobile/node_modules/expo-screen-capture/src/ExpoScreenCapture.web.ts',
        bytes: 19,
        sha256: '450f0af4f4c1ecc4c7180f2e364c8a59bfed69dd350fb6b47bce8641c2a37786',
      },
      {
        relativePath: 'mobile/node_modules/expo-screen-capture/src/ScreenCapture.ts',
        bytes: 8792,
        sha256: '821e4f2590467082b541d7d96294988595274de9f79090872074f6c574fa0ca4',
      },
      {
        relativePath: 'mobile/node_modules/expo-screen-capture/tsconfig.json',
        bytes: 263,
        sha256: 'c47e79bd86e360fc929d8bef85e0c111e005c324ff450109e8a821aa64096992',
      },
    ],
    patch: {
      relativePath: 'mobile/patches/expo-screen-capture+57.0.3.patch',
      bytes: 4432,
      sha256: '352db276383726513e52a6336b28495f8ef205f8ea17a53bc7578135b432b7c3',
    },
  },
});

const CRASH_ATTESTATION_SOURCE_NAMES = Object.freeze([
  'tombstone', 'applicationExitInfo', 'logcat',
]);
const CRASH_ATTESTATION_SOURCE_STATUSES = Object.freeze([
  'CAPTURED', 'EMPTY', 'UNAVAILABLE', 'FAILED', 'AMBIGUOUS',
]);
const CRASH_ATTESTATION_PID_ATTRIBUTIONS = Object.freeze([
  'PID_BOUND', 'PID_LIFECYCLE_UNBOUND', 'PID_MISMATCH', 'PID_POST_UNAVAILABLE', 'PID_UNAVAILABLE',
]);
const CRASH_ATTESTATION_ARTIFACTS = Object.freeze({
  tombstone: 'android-failure-tombstone.redacted.log',
  applicationExitInfo: 'android-failure-application-exit-info.redacted.log',
  logcat: 'android-failure-logcat.redacted.log',
});

export function isConsumedSourcePath(relativePath) {
  return SOURCE_INPUT_REGISTRY.files.includes(relativePath)
    || SOURCE_INPUT_REGISTRY.roots.some((root) => relativePath.startsWith(root));
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function assertExactObjectKeys(value, expectedKeys, message) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || canonical(Object.keys(value).sort()) !== canonical([...expectedKeys].sort())) {
    throw new Error(message);
  }
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function gitBlobObjectId(value) {
  const header = Buffer.from(`blob ${value.byteLength}\0`, 'utf8');
  return crypto.createHash('sha1').update(header).update(value).digest('hex');
}

function fileSha256(file) {
  return sha256(fs.readFileSync(file));
}

const ANDROID_PACKAGE_ROOT_FILES = Object.freeze([
  'package.json', 'expo-module.config.json', 'tsconfig.json',
]);
const ANDROID_PACKAGE_FORBIDDEN_ROOT_FILES = Object.freeze([
  'react-native.config.js', 'react-native.config.ts',
]);
const ANDROID_PACKAGE_INPUT_DIRECTORIES = Object.freeze([
  'android', 'build', 'src', 'local-maven-repo',
]);
const ANDROID_PACKAGE_MAX_FILES = 128;
const ANDROID_PACKAGE_MAX_FILE_BYTES = 16 * 1024 * 1024;

function androidPackageRoot(repository) {
  const packageRoot = path.join(fs.realpathSync(repository), 'mobile/node_modules/expo-screen-capture');
  const stat = fs.lstatSync(packageRoot);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Android package root is unsafe');
  return packageRoot;
}

function addAndroidPackageInput(packageRoot, relativePath, records) {
  const file = path.join(packageRoot, relativePath);
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size === 0 || stat.size > ANDROID_PACKAGE_MAX_FILE_BYTES) {
    throw new Error('Android package provenance path is unsafe');
  }
  const bytes = fs.readFileSync(file);
  records.push({
    relativePath: `mobile/node_modules/expo-screen-capture/${relativePath}`,
    bytes: stat.size,
    sha256: sha256(bytes),
  });
}

function collectAndroidPackageInputs(repository) {
  const packageRoot = androidPackageRoot(repository);
  const records = [];
  for (const relativePath of ANDROID_PACKAGE_FORBIDDEN_ROOT_FILES) {
    const file = path.join(packageRoot, relativePath);
    try {
      const stat = fs.lstatSync(file);
      if (stat.isSymbolicLink()) throw new Error('Android package provenance path is unsafe');
      throw new Error('Android package provenance root executable input is not allowed');
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
  }
  for (const relativePath of ANDROID_PACKAGE_ROOT_FILES) {
    addAndroidPackageInput(packageRoot, relativePath, records);
  }
  const visit = (relativeDirectory) => {
    const directory = path.join(packageRoot, relativeDirectory);
    const directoryStat = fs.lstatSync(directory);
    if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()) {
      throw new Error('Android package provenance directory is unsafe');
    }
    const entries = fs.readdirSync(directory, { withFileTypes: true }).sort((left, right) => (
      left.name < right.name ? -1 : left.name > right.name ? 1 : 0
    ));
    for (const entry of entries) {
      const relativePath = path.posix.join(relativeDirectory, entry.name);
      const file = path.join(packageRoot, relativePath);
      const stat = fs.lstatSync(file);
      // Gradle intermediates/cache are intentionally excluded. The clean CNG
      // input is android/src and android/build.gradle, not android/build.
      if (relativePath === 'android/build' && stat.isDirectory()) continue;
      if (stat.isSymbolicLink()) throw new Error('Android package provenance path is unsafe');
      if (stat.isDirectory()) {
        visit(relativePath);
      } else if (stat.isFile()) {
        if (relativePath.startsWith('build/')
            && (relativePath.endsWith('.map') || relativePath.endsWith('.d.ts'))) continue;
        addAndroidPackageInput(packageRoot, relativePath, records);
      } else {
        throw new Error('Android package provenance path is unsafe');
      }
      if (records.length > ANDROID_PACKAGE_MAX_FILES) throw new Error('Android package provenance inventory is too large');
    }
  };
  for (const relativeDirectory of ANDROID_PACKAGE_INPUT_DIRECTORIES) visit(relativeDirectory);
  records.sort((left, right) => (
    left.relativePath < right.relativePath ? -1 : left.relativePath > right.relativePath ? 1 : 0
  ));
  return records;
}

function readAndroidProvenanceFile(repository, relativePath) {
  if (path.isAbsolute(relativePath) || relativePath.split('/').some((segment) => segment === '..')) {
    throw new Error('Android package provenance path is unsafe');
  }
  let file = fs.realpathSync(repository);
  const segments = relativePath.split('/');
  for (const [index, segment] of segments.entries()) {
    file = path.join(file, segment);
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink() || (index < segments.length - 1 && !stat.isDirectory())) {
      throw new Error('Android package provenance path is unsafe');
    }
  }
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size === 0 || stat.size > 16 * 1024 * 1024) {
    throw new Error('Android package provenance file is unsafe');
  }
  return { bytes: fs.readFileSync(file), size: stat.size };
}

function buildAndroidPackageProvenance(repository) {
  const lockBytes = readAndroidProvenanceFile(repository, 'mobile/package-lock.json').bytes;
  let lock;
  try { lock = JSON.parse(lockBytes.toString('utf8')); } catch {
    throw new Error('Android package lock is not valid JSON');
  }
  const packagePath = ANDROID_PACKAGE_PROVENANCE.package.lock.packagePath;
  const lockEntry = lock?.packages?.[packagePath];
  if (!lockEntry || canonical(lockEntry) !== canonical(ANDROID_PACKAGE_LOCK_ENTRY)) {
    throw new Error(`Android package lock entry is not the exact expo-screen-capture ${ANDROID_PACKAGE_PROVENANCE.package.version} result`);
  }
  const manifestPath = 'mobile/node_modules/expo-screen-capture/package.json';
  const manifestFile = readAndroidProvenanceFile(repository, manifestPath);
  let manifest;
  try { manifest = JSON.parse(manifestFile.bytes.toString('utf8')); } catch {
    throw new Error('Installed expo-screen-capture manifest is not valid JSON');
  }
  if (manifest.name !== ANDROID_PACKAGE_PROVENANCE.package.name
      || manifest.version !== ANDROID_PACKAGE_PROVENANCE.package.version) {
    throw new Error('Installed expo-screen-capture manifest identity is invalid');
  }
  const installed = collectAndroidPackageInputs(repository);
  const patchPath = ANDROID_PACKAGE_PROVENANCE.package.patch.relativePath;
  const patchFile = readAndroidProvenanceFile(repository, patchPath);
  const provenance = {
    schemaVersion: 1,
    package: {
      name: manifest.name,
      version: manifest.version,
      lock: {
        relativePath: ANDROID_PACKAGE_PROVENANCE.package.lock.relativePath,
        packagePath,
        entrySha256: sha256(canonical(lockEntry)),
        ...lockEntry,
      },
      installed,
      patch: { relativePath: patchPath, bytes: patchFile.size, sha256: sha256(patchFile.bytes) },
    },
  };
  return provenance;
}

export function captureAndroidPackageProvenance({ repository, output }) {
  const provenance = buildAndroidPackageProvenance(repository);
  if (canonical(provenance) !== canonical(ANDROID_PACKAGE_PROVENANCE)) {
    throw new Error('Installed expo-screen-capture bytes are not the exact patched result');
  }
  writePrivateJson(output, provenance);
  return provenance;
}

export function verifyAndroidPackageProvenance({ repository, provenance }) {
  const expected = validateAndroidPackageProvenance(provenance);
  const actual = buildAndroidPackageProvenance(repository);
  if (canonical(actual) !== canonical(expected)) {
    throw new Error('Installed expo-screen-capture bytes changed after provenance capture');
  }
  return actual;
}

function writePrivateJson(file, value) {
  const parent = fs.lstatSync(path.dirname(file));
  if (!parent.isDirectory() || parent.isSymbolicLink()) throw new Error('Receipt output parent is unsafe');
  const descriptor = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  try {
    fs.writeFileSync(descriptor, `${canonical(value)}\n`, 'utf8');
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
}

function git(repository, arguments_) {
  return execFileSync('git', ['-C', repository, ...arguments_], { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 }).trim();
}

export function assertCleanRepository(repository) {
  const head = git(repository, ['rev-parse', 'HEAD']);
  try {
    execFileSync('git', ['-C', repository, 'diff-index', '--cached', '--quiet', head, '--'], {
      stdio: 'ignore', maxBuffer: 4 * 1024 * 1024,
    });
  } catch {
    throw new Error('Mobile E2E immutable evidence rejects staged index tree drift');
  }
  const flags = execFileSync('git', ['-C', repository, 'ls-files', '-v', '-z'], {
    encoding: 'buffer', maxBuffer: 4 * 1024 * 1024,
  }).toString('utf8').split('\0').filter(Boolean);
  if (flags.some((entry) => !entry.startsWith('H '))) {
    throw new Error('Mobile E2E immutable evidence rejects skip-worktree or assume-unchanged index flags');
  }
  if (git(repository, ['status', '--porcelain=v1', '--untracked-files=all']) !== '') {
    throw new Error('Mobile E2E immutable evidence requires a clean committed worktree');
  }
}

function committedSourceEntries(repository) {
  // assertCleanRepository() has already verified that the index matches HEAD
  // and that no skip-worktree/assume-unchanged flags are present. Read the
  // committed entries from that validated index instead of recursively
  // mmap'ing every tree object. On cloud-backed macOS worktrees, an older
  // loose tree object may be dataless and block indefinitely even though the
  // clean index and working bytes are available.
  const records = execFileSync(
    'git', ['-C', repository, 'ls-files', '--stage', '-z'],
    { encoding: 'buffer', maxBuffer: 4 * 1024 * 1024 },
  ).toString('utf8').split('\0').filter(Boolean).filter((record) => {
    const separator = record.indexOf('\t');
    return separator >= 0 && isConsumedSourcePath(record.slice(separator + 1));
  });
  return records.map((record) => {
    const match = /^(100644|100755) ([0-9a-f]{40}) 0\t(.+)$/.exec(record);
    if (!match) throw new Error('Mobile E2E validated index contains an unsupported entry');
    const [, mode, objectId, relativePath] = match;
    if (path.isAbsolute(relativePath) || relativePath.split('/').some((segment) => segment === '..')) {
      throw new Error('Mobile E2E committed source tree contains an unsafe path');
    }
    return { mode, objectId, relativePath };
  }).sort((left, right) => left.relativePath.localeCompare(right.relativePath));
}

function sourceInventory(repository, expectedCommit, expectedTree, pgImage, redisImage) {
  const realRepository = fs.realpathSync(repository);
  assertCleanRepository(realRepository);
  const commit = git(realRepository, ['rev-parse', 'HEAD']);
  const tree = git(realRepository, ['rev-parse', 'HEAD^{tree}']);
  if (commit !== expectedCommit || tree !== expectedTree || !COMMIT_PATTERN.test(commit) || !COMMIT_PATTERN.test(tree)) {
    throw new Error('Mobile E2E source commit or tree changed');
  }
  if (!IMAGE_PATTERN.test(pgImage) || !IMAGE_PATTERN.test(redisImage)) {
    throw new Error('Mobile E2E immutable image identity is invalid');
  }
  const committed = committedSourceEntries(realRepository);
  if (committed.length < 10) throw new Error('Mobile E2E committed source inventory is incomplete');
  const files = committed.map(({ mode, objectId, relativePath }) => {
    const absolute = path.join(realRepository, relativePath);
    const stat = fs.lstatSync(absolute);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Mobile E2E source inventory contains an unsafe path');
    const workingBytes = fs.readFileSync(absolute);
    // Cloud-backed macOS Git object files can block inside cat-file's mmap even
    // though the clean worktree bytes are available. The HEAD tree already
    // binds this path to objectId; hash the bytes with Git's blob framing to
    // retain that exact identity check without touching the loose object.
    const committedBytes = workingBytes;
    if (gitBlobObjectId(committedBytes) !== objectId) {
      throw new Error('Mobile E2E working source bytes or mode differ from the committed HEAD blob');
    }
    const workingMode = (stat.mode & 0o111) === 0 ? '100644' : '100755';
    if (workingMode !== mode || stat.size !== committedBytes.byteLength || !workingBytes.equals(committedBytes)) {
      throw new Error('Mobile E2E working source bytes or mode differ from the committed HEAD blob');
    }
    return {
      path: relativePath,
      bytes: committedBytes.byteLength,
      mode: mode.slice(3),
      sha256: sha256(committedBytes),
    };
  });
  const identity = { commit, tree, pgImage, redisImage, files };
  return { schemaVersion: 1, ...identity, sourceSha256: sha256(canonical(identity)) };
}

export function captureSourceInventory(options) {
  const inventory = sourceInventory(options.repository, options.commit, options.tree, options.pgImage, options.redisImage);
  writePrivateJson(options.output, inventory);
  return inventory;
}

export function verifySourceInventory(options) {
  const expected = JSON.parse(fs.readFileSync(options.inventory, 'utf8'));
  const actual = sourceInventory(options.repository, options.commit, options.tree, options.pgImage, options.redisImage);
  if (canonical(actual) !== canonical(expected)) throw new Error('Mobile E2E committed source inventory changed');
  return actual;
}

export function writePostgresRaceSummary(input, output) {
  const report = JSON.parse(fs.readFileSync(input, 'utf8'));
  const expectedNames = [
    'lists only safe current-principal devices and hides foreign principal or tenant targets as not found',
    'leaves no active token when revocation races after registration acquires the device row lock',
    'rejects registration after revocation commits first and never recreates an active token',
    'serializes live authority revocation before device effects and leaves the target untouched',
    'serializes opposite-device revocations without deadlock and emits one audit',
    'rolls back device and push revocation when the audit sink fails',
  ];
  const results = report.testResults?.flatMap((file) => file.assertionResults ?? []) ?? [];
  const observedNames = results.map((test) => test.fullName);
  const expectedFullNames = expectedNames.map((name) => `mobile push registration and revocation serialization on PostgreSQL ${name}`);
  if (report.success !== true || report.numTotalTests !== expectedNames.length
      || report.numPassedTests !== expectedNames.length || report.numFailedTests !== 0
      || results.length !== expectedNames.length
      || new Set(observedNames).size !== expectedNames.length
      || observedNames.some((name) => typeof name !== 'string')
      || expectedFullNames.some((name) => !observedNames.includes(name))
      || results.some((test) => test.status !== 'passed' || test.pending === true || test.todo === true)) {
    throw new Error('Authoritative PostgreSQL push revocation result is not the exact six-test PASS set');
  }
  const summary = { schemaVersion: 1, passed: expectedNames.length, total: expectedNames.length, failed: 0, status: 'PASS' };
  writePrivateJson(output, summary);
  return summary;
}

export function writeNativeScenarioSummary(options) {
  const manifestBytes = fs.readFileSync(options.manifest);
  const manifest = JSON.parse(manifestBytes);
  const baseline = JSON.parse(fs.readFileSync(options.baseline, 'utf8'));
  const multipartConflict = JSON.parse(fs.readFileSync(options.multipartConflict, 'utf8'));
  const approval = JSON.parse(fs.readFileSync(options.approval, 'utf8'));
  const expected = Object.fromEntries(['baseline', 'multipartConflict', 'approval'].map((name) => [
    name, nativeScenarioExpectation(manifest, name),
  ]));
  if (manifest.schemaVersion !== 2 || !manifest.fixture?.scenarios?.nativeVerification
      || baseline.schemaVersion !== 1 || !['PASS', 'EXPECTED_HASH_UNPINNED'].includes(baseline.status)
      || baseline.batches?.completed !== expected.baseline.batches
      || baseline.operations?.applied !== expected.baseline.operations
      || multipartConflict.schemaVersion !== 1 || multipartConflict.status !== 'PASS'
      || multipartConflict.scenario !== 'multipartConflict'
      || multipartConflict.batches?.completed !== expected.multipartConflict.batches
      || multipartConflict.operations?.observed !== expected.multipartConflict.operations
      || multipartConflict.receipts?.recovery !== expected.multipartConflict.recoveryReceipts
      || multipartConflict.receipts?.review !== expected.multipartConflict.reviewReceipts
      || approval.schemaVersion !== 1 || approval.status !== 'PASS' || approval.scenario !== 'approval'
      || approval.batches?.completed !== expected.approval.batches
      || approval.operations?.observed !== expected.approval.operations
      || approval.receipts?.recovery !== expected.approval.recoveryReceipts
      || approval.receipts?.review !== expected.approval.reviewReceipts) {
    throw new Error('Native scenario verification set is not exact');
  }
  const summary = {
    schemaVersion: 2,
    status: baseline.status,
    fixture: { schemaVersion: 2, manifestSha256: sha256(manifestBytes) },
    expected,
    scenarios: { baseline, multipartConflict, approval },
  };
  writePrivateJson(options.output, summary);
  return summary;
}

function xmlAttributes(source) {
  const attributes = {};
  for (const match of source.matchAll(/\s([A-Za-z_:][A-Za-z0-9_.:-]*)=(?:"([^"]*)"|'([^']*)')/g)) {
    attributes[match[1]] = match[2] ?? match[3] ?? '';
  }
  return attributes;
}

export function writeMaestroJunitSummary(input, output, expectedFlow, options = undefined) {
  const cleanupCapture = options?.mode === 'cleanup';
  const stat = fs.lstatSync(input);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 32 || stat.size > 1024 * 1024
      || !/^[A-Za-z0-9][A-Za-z0-9 ._-]{2,80}$/.test(expectedFlow)) {
    throw new Error('Maestro JUnit input or expected flow is unsafe');
  }
  const xml = fs.readFileSync(input, 'utf8');
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('Maestro JUnit cannot contain declarations or entities');
  const suiteMatches = [...xml.matchAll(/<testsuite\b([^>]*)>([\s\S]*?)<\/testsuite\s*>/g)];
  const suiteOpenings = [...xml.matchAll(/<testsuite\b/g)].length;
  const suiteClosings = [...xml.matchAll(/<\/testsuite\s*>/g)].length;
  if (suiteMatches.length === 0 || suiteMatches.length !== suiteOpenings || suiteMatches.length !== suiteClosings) {
    throw new Error('Maestro JUnit suite structure is invalid');
  }
  let tests = 0;
  let failures = 0;
  let errors = 0;
  let skipped = 0;
  let expectedFlowExecuted = false;
  for (const suiteMatch of suiteMatches) {
    const suite = xmlAttributes(suiteMatch[1]);
    const body = suiteMatch[2];
    if (/<\/?testsuite\b/.test(body)) throw new Error('Maestro JUnit nested suites are unsupported');
    for (const key of ['tests', 'failures']) {
      if (!/^[0-9]+$/.test(suite[key] ?? '')) throw new Error(`Maestro JUnit lacks strict ${key} status`);
    }
    for (const key of ['errors', 'skipped']) {
      if (suite[key] === undefined) suite[key] = '0';
      else if (!/^[0-9]+$/.test(suite[key])) throw new Error(`Maestro JUnit lacks strict ${key} status`);
    }
    const testcaseMatches = [...body.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase\s*>)/g)];
    if (testcaseMatches.length !== [...body.matchAll(/<testcase\b/g)].length
        || [...body.matchAll(/<\/testcase\s*>/g)].length
          !== testcaseMatches.filter((match) => match[2] !== undefined).length) {
      throw new Error('Maestro JUnit testcase structure is invalid');
    }
    const observed = { failures: 0, errors: 0, skipped: 0 };
    for (const testcaseMatch of testcaseMatches) {
      const testcase = xmlAttributes(testcaseMatch[1]);
      const testcaseBody = testcaseMatch[2] ?? '';
      let statusNodes = 0;
      for (const [tag, counter] of [['failure', 'failures'], ['error', 'errors'], ['skipped', 'skipped']]) {
        const nodes = [...testcaseBody.matchAll(new RegExp(`<${tag}\\b[^>]*(?:\\/>|>[\\s\\S]*?<\\/${tag}\\s*>)`, 'g'))];
        if (nodes.length !== [...testcaseBody.matchAll(new RegExp(`<${tag}\\b`, 'g'))].length
            || nodes.length !== [...testcaseBody.matchAll(new RegExp(`<\\/${tag}\\s*>`, 'g'))].length
              + [...testcaseBody.matchAll(new RegExp(`<${tag}\\b[^>]*/>`, 'g'))].length) {
          throw new Error(`Maestro JUnit ${tag} structure is invalid`);
        }
        statusNodes += nodes.length;
        if (nodes.length > 0) observed[counter] += 1;
      }
      if (statusNodes > 1) throw new Error('Maestro JUnit testcase has conflicting result nodes');
      if (testcase.name === expectedFlow && (cleanupCapture || statusNodes === 0)) expectedFlowExecuted = true;
    }
    if (Number(suite.tests) !== testcaseMatches.length
        || Number(suite.failures) !== observed.failures
        || Number(suite.errors) !== observed.errors
        || Number(suite.skipped) !== observed.skipped) {
      throw new Error('Maestro JUnit suite counters do not match testcase result nodes');
    }
    tests += testcaseMatches.length;
    failures += observed.failures;
    errors += observed.errors;
    skipped += observed.skipped;
    if (!cleanupCapture && (observed.failures !== 0 || observed.errors !== 0 || observed.skipped !== 0)) {
      throw new Error('Maestro JUnit contains a failed, errored or skipped test');
    }
  }
  if (tests < 1 || !expectedFlowExecuted) {
    throw new Error('Maestro JUnit does not bind the expected executed flow');
  }
  const summary = {
    schemaVersion: 1, status: failures !== 0 || errors !== 0 || skipped !== 0 ? 'FAILED' : 'PASS',
    expectedFlow, tests, failures, errors, skipped, junitSha256: fileSha256(input),
  };
  writePrivateJson(output, summary);
  return summary;
}

export function writeMaestroJunitCleanupSummary(input, output, expectedFlow) {
  return writeMaestroJunitSummary(input, output, expectedFlow, { mode: 'cleanup' });
}

export function finalizeScopeVerification(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 2 || stat.size > 1024 * 1024) {
    throw new Error('Mobile E2E verification artifact is unsafe');
  }
  const verification = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (verification?.isolation?.unchangedScopeDigest !== 'PENDING_RUNNER') {
    throw new Error('Mobile E2E verification scope state is not pending runner finalization');
  }
  verification.isolation.unchangedScopeDigest = 'PASS';
  const descriptor = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_TRUNC | fs.constants.O_NOFOLLOW);
  try {
    const opened = fs.fstatSync(descriptor);
    if (opened.dev !== stat.dev || opened.ino !== stat.ino) throw new Error('Mobile E2E verification artifact changed before finalization');
    fs.writeFileSync(descriptor, `${canonical(verification)}\n`, 'utf8');
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
  return verification;
}

function artifactHashes(directory, receiptName) {
  const entries = fs.readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.name !== receiptName)
    .sort((left, right) => left.name.localeCompare(right.name));
  const releaseNames = new Set([
    'android-release-scan.json', 'neryth-release-boundary.apk', 'neryth-release-boundary.aab',
  ]);
  const debugNames = new Set([
    'android-debug-scan.json', 'index.android.bundle', 'neryth-debug.apk',
  ]);
  const releaseEntries = entries.filter((entry) => releaseNames.has(entry.name));
  const debugEntries = entries.filter((entry) => debugNames.has(entry.name));
  if (entries.length === 0) throw new Error('Receipt artifact inventory is empty');
  if (entries.length > MAX_RECEIPT_ARTIFACTS) throw new Error('Receipt artifact inventory is too large');
  if (entries.some((entry) => !RECEIPT_ARTIFACT_NAMES.has(entry.name))) {
    throw new Error('Receipt artifact name is not registered');
  }
  if (releaseEntries.length !== 0 && releaseEntries.length !== releaseNames.size) {
    throw new Error('Receipt Android release package evidence is incomplete');
  }
  if (debugEntries.length !== 0 && debugEntries.length !== debugNames.size) {
    throw new Error('Receipt Android debug package evidence is incomplete');
  }
  const artifacts = {};
  let releasePackageBytes = 0;
  let debugPackageBytes = 0;
  for (const entry of entries) {
    if (!entry.isFile() || entry.isSymbolicLink() || !/^[a-z0-9][a-z0-9._-]{0,95}$/i.test(entry.name)) {
      throw new Error('Receipt artifact entry is unsafe');
    }
    const file = path.join(directory, entry.name);
    const stat = fs.lstatSync(file);
    const releasePackage = /\.a(?:pk|ab)$/.test(entry.name) && releaseNames.has(entry.name);
    const maximumBytes = entry.name === 'neryth-release-boundary.apk'
      ? MAX_RELEASE_APK_BYTES
      : entry.name === 'neryth-release-boundary.aab'
        ? MAX_RELEASE_AAB_BYTES
        : entry.name === 'neryth-debug.apk'
          ? 192 * 1024 * 1024
          : entry.name === 'index.android.bundle'
            ? 32 * 1024 * 1024
            : entry.name === 'ios-meter-checkpoint.png'
              ? 8 * 1024 * 1024
              : 16 * 1024 * 1024;
    if (stat.size === 0 || stat.size > maximumBytes) throw new Error('Receipt artifact exceeds bounded size');
    if (releasePackage) releasePackageBytes += stat.size;
    if (entry.name === 'neryth-debug.apk') debugPackageBytes += stat.size;
    artifacts[entry.name] = { bytes: stat.size, sha256: fileSha256(file) };
  }
  if (releasePackageBytes > MAX_RELEASE_PACKAGE_BYTES) throw new Error('Receipt Android release packages exceed aggregate size');
  if (debugPackageBytes > 192 * 1024 * 1024) throw new Error('Receipt Android debug package exceeds aggregate size');
  if (releasePackageBytes + debugPackageBytes > 480 * 1024 * 1024) {
    throw new Error('Receipt Android package evidence exceeds aggregate size');
  }
  return artifacts;
}

function assertCleanupStatusSchema(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Receipt cleanup status schema is invalid');
  }
  const keys = Object.keys(value).sort();
  if (keys.length !== CLEANUP_STATUS_KEYS.length
      || keys.some((key, index) => key !== CLEANUP_STATUS_KEYS[index])) {
    throw new Error('Receipt cleanup status schema is invalid');
  }
  if (keys.some((key) => !Number.isInteger(value[key]) || value[key] < 0)) {
    throw new Error('Receipt cleanup status schema is invalid');
  }
}

function assertNativeMetadata(native) {
  if (!native || typeof native !== 'object' || Array.isArray(native)) {
    throw new Error('Receipt native platform schema is invalid');
  }
  assertExactObjectKeys(
    native, ['deviceProfile', 'platform', 'requested', 'status'],
    'Receipt native platform schema is invalid',
  );
  if (native.requested === false) {
    if (native.platform !== null || native.deviceProfile !== null || native.status !== 'NOT_REQUESTED') {
      throw new Error('Receipt native platform schema is invalid');
    }
    return;
  }
  if (native.requested !== true
      || !['IOS_SIMULATOR', 'ANDROID_EMULATOR'].includes(native.platform)
      || !['phone', 'tablet'].includes(native.deviceProfile)
      || !['PASS', 'FAILED'].includes(native.status)) {
    throw new Error('Receipt native platform schema is invalid');
  }
}

function hasExactNativeChangeCoverage(database, expectedCount) {
  const audit = database?.audit;
  const expected = audit?.expectedOperationIds;
  const observed = audit?.observedOperationIds;
  const multiplicities = audit?.multiplicities;
  if (!Number.isSafeInteger(expectedCount) || expectedCount < 1
      || !Array.isArray(expected) || !Array.isArray(observed)
      || expected.length !== expectedCount || observed.length !== expectedCount
      || new Set(expected).size !== expectedCount || new Set(observed).size !== expectedCount
      || expected.some((operationId) => typeof operationId !== 'string' || operationId.length === 0)
      || observed.some((operationId) => typeof operationId !== 'string' || operationId.length === 0)
      || canonical([...expected].sort()) !== canonical(expected)
      || canonical([...observed].sort()) !== canonical(observed)
      || canonical(expected) !== canonical(observed)
      || !multiplicities || typeof multiplicities !== 'object' || Array.isArray(multiplicities)
      || canonical(Object.keys(multiplicities).sort()) !== canonical(expected)
      || Object.values(multiplicities).some((count) => count !== 3)) {
    return false;
  }
  const total = Object.values(multiplicities).reduce((sum, count) => sum + count, 0);
  return audit.applied === expectedCount && audit.distinctChangeOperationIds === expectedCount
    && audit.changeEvents === expectedCount * 3 && audit.changeEvents === total;
}

function requireNativeArtifacts(artifactDirectory, names) {
  for (const name of names) {
    const file = path.join(artifactDirectory, name);
    if (!fs.existsSync(file)) throw new Error(`Required native receipt artifact is unsafe: ${name}`);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size === 0) {
      throw new Error(`Required native receipt artifact is unsafe: ${name}`);
    }
  }
}

export function validateAndroidTemplateProvenance(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size === 0 || stat.size > 16 * 1024 * 1024) {
    throw new Error('Android template provenance artifact is unsafe');
  }
  let value;
  try { value = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {
    throw new Error('Android template provenance artifact is not valid JSON');
  }
  if (canonical(value) !== canonical(ANDROID_TEMPLATE_PROVENANCE)) {
    throw new Error('Android template provenance artifact is not the exact locked CNG result');
  }
  return value;
}

function validateAndroidPackageProvenance(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size === 0 || stat.size > 1024 * 1024) {
    throw new Error('Android package provenance artifact is unsafe');
  }
  let value;
  try { value = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {
    throw new Error('Android package provenance artifact is not valid JSON');
  }
  if (canonical(value) !== canonical(ANDROID_PACKAGE_PROVENANCE)) {
    throw new Error('Android package provenance is not the exact locked and patched result');
  }
  return value;
}

function crashAttestationStatus(sources) {
  const statuses = CRASH_ATTESTATION_SOURCE_NAMES.map((name) => sources[name].status);
  const captured = statuses.filter((status) => status === 'CAPTURED').length;
  if (captured === statuses.length) return 'CAPTURED';
  if (captured > 0) return 'PARTIAL';
  if (statuses.includes('FAILED')) return 'FAILED';
  return statuses.includes('AMBIGUOUS') ? 'AMBIGUOUS' : 'UNAVAILABLE';
}

function validateCrashAttestation(value, artifactDirectory) {
  assertExactObjectKeys(
    value, [
      'applicationPid', 'pidAttribution', 'postFailureApplicationPid', 'redacted',
      'schemaVersion', 'sources', 'status',
    ],
    'Android crash attestation schema is invalid',
  );
  const validPid = (pid) => pid === null
    || (Number.isSafeInteger(pid) && pid >= 1 && pid <= 9999999999);
  if (value.schemaVersion !== 1 || value.redacted !== true
      || !validPid(value.applicationPid) || !validPid(value.postFailureApplicationPid)
      || !CRASH_ATTESTATION_PID_ATTRIBUTIONS.includes(value.pidAttribution)
      || (value.pidAttribution === 'PID_UNAVAILABLE'
        && (value.applicationPid !== null || value.postFailureApplicationPid !== null))
      || (value.pidAttribution === 'PID_BOUND'
        && (value.applicationPid === null
          || value.postFailureApplicationPid === null
          || value.postFailureApplicationPid !== value.applicationPid))
      || (value.pidAttribution === 'PID_POST_UNAVAILABLE'
        && (value.applicationPid === null || value.postFailureApplicationPid !== null))
      || (value.pidAttribution === 'PID_LIFECYCLE_UNBOUND'
        && (value.applicationPid === null && value.postFailureApplicationPid !== null))
      || (value.pidAttribution === 'PID_MISMATCH'
        && (value.applicationPid === null || value.postFailureApplicationPid === null
          || value.postFailureApplicationPid === value.applicationPid))) {
    throw new Error('Android crash attestation schema is invalid');
  }
  assertExactObjectKeys(value.sources, CRASH_ATTESTATION_SOURCE_NAMES, 'Android crash attestation sources are invalid');
  for (const source of CRASH_ATTESTATION_SOURCE_NAMES) {
    const descriptor = value.sources[source];
    assertExactObjectKeys(descriptor, ['artifact', 'status'], 'Android crash attestation source schema is invalid');
    if (!CRASH_ATTESTATION_SOURCE_STATUSES.includes(descriptor.status)
        || descriptor.artifact !== CRASH_ATTESTATION_ARTIFACTS[source]) {
      throw new Error('Android crash attestation source schema is invalid');
    }
    if (descriptor.status === 'CAPTURED'
        && (value.applicationPid === null || value.pidAttribution !== 'PID_BOUND')) {
      throw new Error('Android crash attestation captured evidence lacks exact PID attribution');
    }
    requireNativeArtifacts(artifactDirectory, [descriptor.artifact]);
  }
  if (!['CAPTURED', 'PARTIAL', 'UNAVAILABLE', 'FAILED', 'AMBIGUOUS'].includes(value.status)
      || value.status !== crashAttestationStatus(value.sources)) {
    throw new Error('Android crash attestation status is invalid');
  }
  return value;
}

function receiptCrashAttestation(receipt, artifactDirectory) {
  const stagePath = path.join(artifactDirectory, 'maestro-failure-stage.json');
  const crashArtifacts = Object.values(CRASH_ATTESTATION_ARTIFACTS)
    .filter((name) => fs.existsSync(path.join(artifactDirectory, name)));
  if (!fs.existsSync(stagePath)) {
    if (crashArtifacts.length > 0) throw new Error('Android crash evidence is orphaned without a failed Maestro stage');
    return null;
  }
  const ios = receipt.native?.platform === 'IOS_SIMULATOR';
  if (!ios && receipt.native?.platform !== 'ANDROID_EMULATOR') {
    throw new Error('Android crash attestation is forbidden outside the Android native lane');
  }
  const stat = fs.lstatSync(stagePath);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size === 0 || stat.size > 4096) {
    throw new Error('Maestro failure stage artifact is unsafe');
  }
  let stage;
  try { stage = JSON.parse(fs.readFileSync(stagePath, 'utf8')); } catch {
    throw new Error('Maestro failure stage artifact is not valid JSON');
  }
  if (ios) {
    if (crashArtifacts.length > 0) throw new Error('Android crash evidence is forbidden in an iOS receipt');
    assertExactObjectKeys(stage, ['exitCode', 'schemaVersion', 'stage'], 'iOS Maestro failure stage schema is invalid');
    if (stat.size > 1024 || stage.schemaVersion !== 1
        || !NATIVE_MAESTRO_STAGES.some(([candidate]) => candidate === stage.stage)
        || !Number.isSafeInteger(stage.exitCode) || stage.exitCode < 1 || stage.exitCode > 255
        || receipt.status !== 'FAILED' || receipt.native.requested !== true || receipt.native.status !== 'FAILED') {
      throw new Error('iOS Maestro failure stage requires bounded failure metadata and a FAILED native receipt');
    }
    return null;
  }
  assertExactObjectKeys(stage, ['crashAttestation', 'schemaVersion', 'stage'], 'Android Maestro failure stage schema is invalid');
  if (stage.schemaVersion !== 1 || !NATIVE_MAESTRO_STAGES.some(([candidate]) => candidate === stage.stage)) {
    throw new Error('Android Maestro failure stage schema is invalid');
  }
  const crashAttestation = validateCrashAttestation(stage.crashAttestation, artifactDirectory);
  if (receipt.status === 'PASS' || receipt.native?.status === 'PASS') {
    throw new Error('PASS receipt cannot carry failed Maestro crash attestation');
  }
  return crashAttestation;
}

function androidRuntimeIdentity(runNonce, deviceProfile) {
  if (!/^[0-9a-f]{32,64}$/.test(runNonce ?? '')) throw new Error('Android receipt run nonce is invalid');
  if (!['phone', 'tablet'].includes(deviceProfile)) throw new Error('Android receipt device profile is invalid');
  const port = 5554 + ((Number.parseInt(runNonce.slice(0, 8), 16) % 16) * 2);
  const avdName = `neryth_e2e_${runNonce}_${deviceProfile}`;
  const runRoot = `/private/tmp/neryth-mobile-e2e.${runNonce}`;
  const avdHome = `${runRoot}/android-avd`;
  return {
    port, serial: `emulator-${port}`, avdName, runRoot, avdHome,
    avdPath: `${avdHome}/${avdName}.avd`,
  };
}

function hasExactMaestroEvidence(artifactDirectory) {
  return NATIVE_MAESTRO_STAGES.every(([stage, expectedFlow]) => {
    const xmlPath = path.join(artifactDirectory, `maestro-${stage}.xml`);
    const result = JSON.parse(fs.readFileSync(path.join(artifactDirectory, `maestro-${stage}-summary.json`), 'utf8'));
    return result.schemaVersion === 1 && result.status === 'PASS' && result.expectedFlow === expectedFlow
      && result.tests >= 1 && result.failures === 0 && result.errors === 0 && result.skipped === 0
      && result.junitSha256 === fileSha256(xmlPath);
  });
}

function hasExactNativeSummaryContract(receipt, summary) {
  const expectedStages = NATIVE_MAESTRO_STAGES.map(([stage, flow]) => ({ stage, flow, status: 'PASS' }));
  return summary?.schemaVersion === 2
    && summary.deviceProfile === receipt.deviceProfile
    && canonical(summary.stages) === canonical(expectedStages)
    && summary.accessibility?.fontScale === 2
    && canonical(summary.accessibility?.locales) === canonical(['en', 'tr', 'ar'])
    && summary.accessibility?.rtl === true && summary.accessibility?.lightDark === true
    && summary.boundaries?.physicalDeviceClaimed === false
    && summary.boundaries?.storeReleaseClaimed === false
    && receipt.claims?.physicalDevice === false && receipt.claims?.storeRelease === false
    && receipt.claims?.biometric === false && receipt.claims?.airplaneMode === false;
}

function hasExactNativeDatabaseEvidence(database, scenarioVerification, expectedStatus = 'PASS') {
  const baseline = database?.scenarios?.baseline;
  const conflict = database?.scenarios?.multipartConflict;
  const approval = database?.scenarios?.approval;
  const expected = scenarioVerification?.expected;
  return database.schemaVersion === 2 && database.status === expectedStatus
    && database.fixture?.schemaVersion === 2 && SHA256_PATTERN.test(database.fixture?.manifestSha256)
    && database.fixture.manifestSha256 === scenarioVerification?.sourceManifestSha256
    && database.fixture.manifestSha256 === scenarioVerification?.fixture?.manifestSha256
    && baseline?.schemaVersion === 1 && baseline.status === expectedStatus
    && baseline.operations?.applied === expected?.baseline?.operations
    && baseline.operations?.uniqueMutations === expected?.baseline?.operations
    && baseline.checklist?.revisions === 3
    && hasExactNativeChangeCoverage(baseline, expected?.baseline?.operations)
    && baseline.meter?.reading === 101 && baseline.meter?.appendCount === 1
    && baseline.attachment?.state === 'AVAILABLE' && baseline.attachment?.scannerStatus === 'CLEAN'
    && baseline.attachment?.exifPresent === false && SHA256_PATTERN.test(baseline.attachment?.sha256)
    && conflict?.schemaVersion === 1 && conflict.status === 'PASS' && conflict.scenario === 'multipartConflict'
    && conflict.batches?.completed === expected?.multipartConflict?.batches
    && conflict.operations?.observed === expected?.multipartConflict?.operations
    && conflict.receipts?.recovery === expected?.multipartConflict?.recoveryReceipts
    && conflict.receipts?.review === expected?.multipartConflict?.reviewReceipts
    && approval?.schemaVersion === 1 && approval.status === 'PASS' && approval.scenario === 'approval'
    && approval.batches?.completed === expected?.approval?.batches
    && approval.operations?.observed === expected?.approval?.operations
    && approval.receipts?.recovery === expected?.approval?.recoveryReceipts
    && approval.receipts?.review === expected?.approval?.reviewReceipts;
}

function validateAndroidCameraHashDiagnostic(receipt, artifactDirectory) {
  requireNativeArtifacts(artifactDirectory, [
    'native-summary.json', 'native-db-verification.json', 'postgres-race.json',
    'android-emulator.json', 'android-emulator-cleanup.json', 'generated-android-cleanup.json',
  ]);
  const summary = JSON.parse(fs.readFileSync(path.join(artifactDirectory, 'native-summary.json'), 'utf8'));
  const database = JSON.parse(fs.readFileSync(path.join(artifactDirectory, 'native-db-verification.json'), 'utf8'));
  const postgresRace = JSON.parse(fs.readFileSync(path.join(artifactDirectory, 'postgres-race.json'), 'utf8'));
  const emulatorCleanup = JSON.parse(fs.readFileSync(path.join(artifactDirectory, 'android-emulator-cleanup.json'), 'utf8'));
  const treeCleanup = JSON.parse(fs.readFileSync(path.join(artifactDirectory, 'generated-android-cleanup.json'), 'utf8'));
  const runtimeIdentity = androidRuntimeIdentity(receipt.runNonce, receipt.deviceProfile);
  const cleanupExact = receipt.cleanupPhase === 'complete'
    && Object.values(receipt.cleanupStatuses ?? {}).every((value) => value === 0)
    && emulatorCleanup.status === 'DELETED' && emulatorCleanup.runNonce === receipt.runNonce
    && emulatorCleanup.deviceProfile === receipt.deviceProfile
    && emulatorCleanup.avdName === runtimeIdentity.avdName
    && emulatorCleanup.serial === runtimeIdentity.serial
    && ['PRESERVED', 'STOPPED'].includes(emulatorCleanup.adbServer)
    && treeCleanup.status === 'DELETED' && treeCleanup.runNonce === receipt.runNonce
    && treeCleanup.relativePath === 'mobile/android'
    && JSON.stringify(Object.keys(treeCleanup).sort())
      === JSON.stringify(['relativePath', 'runNonce', 'status']);
  const postgresExact = postgresRace.schemaVersion === 1 && postgresRace.status === 'PASS'
    && postgresRace.passed === 6 && postgresRace.total === 6 && postgresRace.failed === 0
    && receipt.postgresRace?.passed === 6 && receipt.postgresRace?.total === 6
    && receipt.postgresRace?.failed === 0;
  if (receipt.status !== 'FAILED' || receipt.primaryPhase !== 'native-camera-hash-unpinned'
      || receipt.native.requested !== true || receipt.native.platform !== 'ANDROID_EMULATOR'
      || receipt.native.status !== 'FAILED' || receipt.sourceVerified !== true
      || receipt.redactionValidated !== true || !cleanupExact || !postgresExact
      || summary.schemaVersion !== 2
      || summary.status !== 'EXPECTED_HASH_UNPINNED' || summary.platform !== 'ANDROID_EMULATOR'
      || summary.sourceCommit !== receipt.commit || summary.application?.package !== 'com.neryth.cmms'
      || summary.cameraFixture?.expectedSanitizedSha256 !== '0'.repeat(64)
      || summary.cameraFixture?.exifExpected !== false
      || summary.boundaries?.physicalCameraClaimed !== false
      || database.status !== 'EXPECTED_HASH_UNPINNED'
      || !hasExactNativeSummaryContract(receipt, summary)
      || !hasExactNativeDatabaseEvidence(database, receipt.scenarioVerification, 'EXPECTED_HASH_UNPINNED')
      || database.scenarios?.baseline?.attachment?.sha256 === '0'.repeat(64)) {
    throw new Error('Android camera hash diagnostic evidence is not exact or safely bound');
  }
}

function validateIosNativeEvidence(receipt, artifactDirectory, summary, database) {
  requireNativeArtifacts(artifactDirectory, [
    'simulator.json', 'simulator-cleanup.json', 'generated-ios-cleanup.json',
    'xcode-build-settings.redacted.log', 'ios-final.png',
    'ios-autofill-setup.json', 'ios-autofill-before.json', 'ios-autofill-after.json',
    'ios-autofill-after-reopen.json', 'ios-autofill-after-reopen.png',
    ...NATIVE_MAESTRO_STAGES.flatMap(([stage]) => [
      `maestro-${stage}.xml`, `maestro-${stage}-summary.json`,
    ]),
  ]);
  const simulator = JSON.parse(fs.readFileSync(path.join(artifactDirectory, 'simulator.json'), 'utf8'));
  validateAutoFillEvidence(
    JSON.parse(fs.readFileSync(path.join(artifactDirectory, 'ios-autofill-setup.json'), 'utf8')),
    simulator,
    Object.fromEntries([['before', 'before'], ['after', 'after'], ['afterReopen', 'after-reopen']]
      .map(([key, suffix]) => [key, fs.readFileSync(path.join(artifactDirectory, `ios-autofill-${suffix}.json`))])),
  );
  const simulatorCleanup = JSON.parse(fs.readFileSync(path.join(artifactDirectory, 'simulator-cleanup.json'), 'utf8'));
  const nativeTreeCleanup = JSON.parse(fs.readFileSync(path.join(artifactDirectory, 'generated-ios-cleanup.json'), 'utf8'));
  if (!hasExactNativeSummaryContract(receipt, summary)
      || summary.status !== 'PASS' || summary.sourceCommit !== receipt.commit
      || summary.platform !== 'IOS_SIMULATOR' || summary.application?.bundleIdentifier !== 'com.neryth.cmms'
      || summary.application?.configuration !== 'Debug' || summary.application?.embeddedBundle !== true
      || !SHA256_PATTERN.test(summary.application?.binarySha256)
      || !SHA256_PATTERN.test(summary.application?.jsBundleSha256)
      || !SHA256_PATTERN.test(summary.application?.privacyManifestSha256)
      || summary.simulator?.udid !== simulator.udid || summary.simulator?.name !== simulator.name
      || summary.simulator?.deviceProfile !== receipt.deviceProfile
      || simulator.schemaVersion !== 2 || simulator.deviceProfile !== receipt.deviceProfile
      || simulator.runNonce !== receipt.runNonce || simulatorCleanup.runNonce !== receipt.runNonce
      || summary.boundaries?.airplaneModeClaimed !== false
      || summary.boundaries?.biometricAuthenticationClaimed !== false
      || summary.boundaries?.plaintextCameraCacheEmpty !== true
      || summary.boundaries?.transportMarkerCleared !== true
      || !SHA256_PATTERN.test(summary.cameraFixture?.sourceSha256)
      || summary.cameraFixture?.expectedSanitizedSha256 !== database.scenarios?.baseline?.attachment?.sha256
      || summary.cameraFixture?.exifExpected !== false
      || !hasExactNativeDatabaseEvidence(database, receipt.scenarioVerification)
      || simulatorCleanup.status !== 'DELETED' || simulatorCleanup.udid !== simulator.udid
      || nativeTreeCleanup.status !== 'DELETED' || !hasExactMaestroEvidence(artifactDirectory)) {
    throw new Error('Native receipt evidence is not exact or internally bound');
  }
}

function validateAndroidNativeEvidence(receipt, artifactDirectory, summary, database) {
  requireNativeArtifacts(artifactDirectory, [
    'android-emulator.json', 'android-emulator-cleanup.json', 'generated-android-cleanup.json',
    'android-build-template-provenance.json', 'android-sdk-inventory.json',
    'android-package-provenance.json',
    'android-debug-manifest.xml', 'android-debug-scan.json',
    'index.android.bundle',
    'neryth-debug.apk', 'android-release-scan.json',
    'neryth-release-boundary.apk', 'neryth-release-boundary.aab',
    'android-native-libs-sha256.json', 'android-adb-reverse.txt', 'android-avd-config.ini',
    'android-debug-network-security.xml', 'android-debug-ca.crt',
    ...NATIVE_MAESTRO_STAGES.flatMap(([stage]) => [
      `maestro-${stage}.xml`, `maestro-${stage}-summary.json`,
    ]),
    'android-final.png',
  ]);
  const identity = JSON.parse(fs.readFileSync(path.join(artifactDirectory, 'android-emulator.json'), 'utf8'));
  const emulatorCleanup = JSON.parse(fs.readFileSync(path.join(artifactDirectory, 'android-emulator-cleanup.json'), 'utf8'));
  const treeCleanup = JSON.parse(fs.readFileSync(path.join(artifactDirectory, 'generated-android-cleanup.json'), 'utf8'));
  const sdkInventory = JSON.parse(fs.readFileSync(path.join(artifactDirectory, 'android-sdk-inventory.json'), 'utf8'));
  const templateProvenancePath = path.join(artifactDirectory, 'android-build-template-provenance.json');
  validateAndroidTemplateProvenance(templateProvenancePath);
  const packageProvenancePath = path.join(artifactDirectory, 'android-package-provenance.json');
  validateAndroidPackageProvenance(packageProvenancePath);
  const libraryInventory = JSON.parse(fs.readFileSync(path.join(artifactDirectory, 'android-native-libs-sha256.json'), 'utf8'));
  const reverse = fs.readFileSync(path.join(artifactDirectory, 'android-adb-reverse.txt'), 'utf8').trim();
  const config = JSON.parse(fs.readFileSync(path.join(artifactDirectory, 'config.json'), 'utf8'));
  const ca = fs.readFileSync(path.join(artifactDirectory, 'android-debug-ca.crt'));
  const debugScanPath = path.join(artifactDirectory, 'android-debug-scan.json');
  const debugScan = validateAndroidDebugScan({
    apk: path.join(artifactDirectory, 'neryth-debug.apk'),
    ca: path.join(artifactDirectory, 'android-debug-ca.crt'),
    scan: debugScanPath,
    manifest: path.join(artifactDirectory, 'android-debug-manifest.xml'),
    network: path.join(artifactDirectory, 'android-debug-network-security.xml'),
    packagedCa: path.join(artifactDirectory, 'android-debug-ca.crt'),
    bundle: path.join(artifactDirectory, 'index.android.bundle'),
  });
  const releaseScanPath = path.join(artifactDirectory, 'android-release-scan.json');
  const releaseScan = validateAndroidReleaseScan({
    apk: path.join(artifactDirectory, 'neryth-release-boundary.apk'),
    aab: path.join(artifactDirectory, 'neryth-release-boundary.aab'),
    ca: path.join(artifactDirectory, 'android-debug-ca.crt'),
    decoderSource: path.join(SCRIPT_DIRECTORY, 'NerythAabXmlDecoder.java'),
    scan: releaseScanPath,
  });
  const runtimeIdentity = androidRuntimeIdentity(receipt.runNonce, receipt.deviceProfile);
  let caFingerprint = '';
  let caIsCertificateAuthority = false;
  try {
    const certificate = new crypto.X509Certificate(ca);
    caFingerprint = certificate.fingerprint256.replaceAll(':', '').toLowerCase();
    caIsCertificateAuthority = certificate.ca;
  } catch { /* rejected below */ }
  const expectedSdk = new Map([
    ['platforms;android-36', '2'],
    ['build-tools;36.0.0', '36.0.0'],
    ['system-images;android-36;google_apis;arm64-v8a', '7'],
    ['ndk;27.1.12297006', '27.1.12297006'],
    ['cmake;3.30.5', '3.30.5'],
  ]);
  const sdkExact = sdkInventory.schemaVersion === 1
    && sdkInventory.sdkRoot === '/opt/homebrew/share/android-commandlinetools'
    && Array.isArray(sdkInventory.entries) && sdkInventory.entries.length === expectedSdk.size
    && sdkInventory.entries.every((entry) => expectedSdk.get(entry.packageId) === entry.revision
      && SHA256_PATTERN.test(entry.sourcePropertiesSha256));
  const librariesExact = canonical(libraryInventory)
    === canonical(nativeLibraryInventoryEvidence(debugScan));
  const expectedReverse = `tcp:${config.gatewayPort} tcp:${config.gatewayPort}`;
  const reverseExact = reverse.split(/\r?\n/).length === 1 && reverse.endsWith(expectedReverse)
    && (reverse === expectedReverse || reverse.startsWith(`${identity.serial} `));
  if (!hasExactNativeSummaryContract(receipt, summary)
      || summary.status !== 'PASS' || summary.sourceCommit !== receipt.commit
      || summary.platform !== 'ANDROID_EMULATOR' || summary.application?.package !== 'com.neryth.cmms'
      || summary.application?.configuration !== 'Debug' || summary.application?.embeddedBundle !== true
      || canonical(summary.application?.nativeAbis)
        !== canonical(debugScan.semantics.nativeLibraries.abis)
      || summary.application?.apkSha256 !== debugScan.apk.sha256
      || summary.application?.jsBundleSha256 === '0'.repeat(64)
      || summary.application?.jsBundleSha256 !== debugScan.apk.jsBundleSha256
      || summary.application?.jsBundleSha256
        !== fileSha256(path.join(artifactDirectory, 'index.android.bundle'))
      || summary.application?.jsBundleBytes !== debugScan.apk.jsBundleBytes
      || summary.application?.jsBundleBytes
        !== fs.lstatSync(path.join(artifactDirectory, 'index.android.bundle')).size
      || summary.application?.manifestSha256 !== debugScan.apk.manifestSha256
      || summary.application?.networkSecurityConfigSha256 !== debugScan.apk.networkSecurityConfigSha256
      || summary.application?.debugPackageScanSha256 !== fileSha256(debugScanPath)
      || summary.application?.nativeLibrariesInventorySha256 !== fileSha256(path.join(artifactDirectory, 'android-native-libs-sha256.json'))
      || identity.schemaVersion !== 2 || identity.runNonce !== receipt.runNonce
      || identity.deviceProfile !== receipt.deviceProfile
      || identity.runRoot !== runtimeIdentity.runRoot || identity.avdName !== runtimeIdentity.avdName
      || identity.avdHome !== runtimeIdentity.avdHome || identity.avdPath !== runtimeIdentity.avdPath
      || identity.port !== runtimeIdentity.port || identity.serial !== runtimeIdentity.serial
      || identity.sdkRoot !== '/opt/homebrew/share/android-commandlinetools'
      || identity.adbBinary !== '/opt/homebrew/share/android-commandlinetools/platform-tools/adb'
      || identity.emulatorBinary !== '/opt/homebrew/share/android-commandlinetools/emulator/emulator'
      || !Number.isInteger(identity.emulatorPid) || identity.emulatorPid < 1
      || !SHA256_PATTERN.test(identity.emulatorProcessIdentity)
      || typeof identity.adbServerOwned !== 'boolean'
      || summary.emulator?.serial !== runtimeIdentity.serial || summary.emulator?.name !== runtimeIdentity.avdName
      || summary.emulator?.port !== runtimeIdentity.port || summary.emulator?.api !== 36
      || summary.emulator?.abi !== 'arm64-v8a' || summary.emulator?.owned !== true
      || summary.emulator?.deviceProfile !== receipt.deviceProfile
      || summary.emulator?.configSha256 !== fileSha256(path.join(artifactDirectory, 'android-avd-config.ini'))
      || summary.toolchain?.androidSdkRoot !== sdkInventory.sdkRoot
      || summary.toolchain?.androidSdkInventorySha256 !== fileSha256(path.join(artifactDirectory, 'android-sdk-inventory.json'))
      || summary.toolchain?.androidTemplateProvenanceSha256 !== fileSha256(templateProvenancePath)
      || summary.toolchain?.androidAdbTimeoutSeconds !== 30
      || summary.toolchain?.androidBootTimeoutSeconds !== 180
      || summary.toolchain?.maestroTimeoutSeconds !== 900
      || summary.toolchain?.maestro !== '2.8.0' || summary.toolchain?.javaMajor !== 17
      || summary.toolchain?.node !== '22.13.0' || !sdkExact || !librariesExact
      || summary.debugTrust?.cleartext !== false || summary.debugTrust?.userCaTrusted !== false
      || summary.debugTrust?.runCaResourceSha256 !== debugScan.apk.runCaResourceSha256
      || summary.debugTrust?.runCaFingerprintSha256 !== debugScan.apk.runCaFingerprintSha256
      || summary.debugTrust?.runCaFingerprintSha256 !== caFingerprint || !caIsCertificateAuthority
      || summary.releaseBoundary?.nonStoreBoundaryOnly !== true
      || summary.releaseBoundary?.releaseCredentialClaimed !== false
      || summary.releaseBoundary?.cleartext !== false || summary.releaseBoundary?.debugCaPresent !== false
      || summary.releaseBoundary?.releaseScanSha256 !== fileSha256(releaseScanPath)
      || summary.releaseBoundary?.apkSha256 !== releaseScan.apk.sha256
      || summary.releaseBoundary?.aabSha256 !== releaseScan.aab.sha256
      || summary.releaseBoundary?.jsBundleSha256 !== releaseScan.apk.jsBundleSha256
      || summary.releaseBoundary?.manifestSha256 !== releaseScan.apk.manifestSha256
      || summary.releaseBoundary?.networkSecurityConfigSha256 !== releaseScan.apk.networkSecurityConfigSha256
      || summary.releaseBoundary?.aabManifestSha256 !== releaseScan.aab.manifestSha256
      || summary.releaseBoundary?.aabNetworkSecurityConfigSha256 !== releaseScan.aab.networkSecurityConfigSha256
      || summary.connectivity?.gatewayHost !== '127.0.0.1'
      || summary.connectivity?.reverseReceiptSha256 !== fileSha256(path.join(artifactDirectory, 'android-adb-reverse.txt'))
      || summary.cameraFixture?.expectedSanitizedSha256 !== database.scenarios?.baseline?.attachment?.sha256
      || !SHA256_PATTERN.test(summary.cameraFixture?.sourceSha256)
      || summary.cameraFixture?.exifExpected !== false
      || !hasExactNativeDatabaseEvidence(database, receipt.scenarioVerification)
      || summary.boundaries?.airplaneModeClaimed !== false
      || summary.boundaries?.biometricAuthenticationClaimed !== false
      || summary.boundaries?.physicalCameraClaimed !== false
      || summary.boundaries?.plaintextCameraCacheEmpty !== true
      || summary.boundaries?.transportMarkerCleared !== true
      || summary.boundaries?.finalScreenshotSha256 !== fileSha256(path.join(artifactDirectory, 'android-final.png'))
      || emulatorCleanup.status !== 'DELETED' || emulatorCleanup.runNonce !== receipt.runNonce
      || emulatorCleanup.avdName !== runtimeIdentity.avdName || emulatorCleanup.serial !== runtimeIdentity.serial
      || !['PRESERVED', 'STOPPED'].includes(emulatorCleanup.adbServer)
      || treeCleanup.status !== 'DELETED' || treeCleanup.runNonce !== identity.runNonce
      || treeCleanup.relativePath !== 'mobile/android' || !reverseExact
      || debugScan.semantics.manifest.package !== 'com.neryth.cmms'
      || debugScan.semantics.manifest.debuggable !== true
      || debugScan.semantics.manifest.usesCleartextTraffic !== false
      || debugScan.semantics.network.cleartextTrafficPermitted !== false
      || canonical(debugScan.semantics.network.trustAnchors) !== canonical(['system'])
      || canonical(debugScan.semantics.network.debugTrustAnchors)
        !== canonical(['@raw/neryth_e2e_ca'])
      || debugScan.semantics.network.userCaTrusted !== false
      || !hasExactMaestroEvidence(artifactDirectory)) {
    throw new Error('Android native receipt evidence is not exact or internally bound');
  }
}

function validateAndroidCleanupArtifact(receipt, artifactDirectory) {
  const cleanupPath = path.join(artifactDirectory, 'android-emulator-cleanup.json');
  if (!fs.existsSync(cleanupPath)) return;
  const stat = fs.lstatSync(cleanupPath);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096) {
    throw new Error('Android cleanup receipt artifact is unsafe');
  }
  const cleanup = JSON.parse(fs.readFileSync(cleanupPath, 'utf8'));
  const runtimeIdentity = androidRuntimeIdentity(receipt.runNonce, receipt.deviceProfile);
  const exactKeys = JSON.stringify(Object.keys(cleanup).sort())
    === JSON.stringify(['adbServer', 'avdName', 'deviceProfile', 'runNonce', 'serial', 'status']);
  const identityExact = exactKeys && cleanup.runNonce === receipt.runNonce
    && cleanup.deviceProfile === receipt.deviceProfile
    && cleanup.avdName === runtimeIdentity.avdName && cleanup.serial === runtimeIdentity.serial;
  const deleted = identityExact && cleanup.status === 'DELETED'
    && ['PRESERVED', 'STOPPED'].includes(cleanup.adbServer);
  const absent = identityExact && cleanup.status === 'ABSENT' && cleanup.adbServer === 'NOT_STARTED';
  if (!deleted && !absent) throw new Error('Android cleanup receipt artifact is invalid');
  if (absent && (receipt.status === 'PASS' || receipt.native?.status === 'PASS'
      || fs.existsSync(path.join(artifactDirectory, 'android-emulator.json')))) {
    throw new Error('ABSENT Android cleanup evidence is forbidden after native identity or for PASS');
  }
}

function nativeScenarioExpectation(manifest, name) {
  const scenario = manifest?.fixture?.scenarios?.nativeVerification?.[name];
  if (!scenario || !Array.isArray(scenario.operationSet)
      || !Array.isArray(scenario.receiptSet?.recovery)
      || !Array.isArray(scenario.receiptSet?.review)
      || !Number.isSafeInteger(scenario.completedBatchCount) || scenario.completedBatchCount < 0) {
    throw new Error(`Receipt fixture scenario is invalid: ${name}`);
  }
  return {
    operations: scenario.operationSet.length,
    batches: scenario.completedBatchCount,
    recoveryReceipts: scenario.receiptSet.recovery.length,
    reviewReceipts: scenario.receiptSet.review.length,
  };
}

export function validateConflictInjection(inputPath, manifestPath) {
  const value = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const expected = manifest?.fixture?.scenarios?.multipartConflict;
  assertExactObjectKeys(value, CONFLICT_INJECTION_KEYS, 'Conflict injection evidence schema is invalid');
  if (value.schemaVersion !== 1 || value.status !== 'INJECTED'
      || value.scenario !== 'multipartConflict'
      || !expected || value.workOrderId !== expected.workOrderId
      || value.fromVersion !== expected.expectedVersion
      || value.toVersion !== expected.injectedVersion) {
    throw new Error('Conflict injection evidence is not bound to the fixture scenario');
  }
  return value;
}

function receiptScenarioVerification(manifest, artifactDirectory, native) {
  if (!native?.requested) return null;
  const databasePath = path.join(artifactDirectory, 'native-db-verification.json');
  if (!fs.existsSync(databasePath)) {
    if (native.status === 'FAILED') return null;
    throw new Error('Native receipt lacks scenario verification');
  }
  const database = JSON.parse(fs.readFileSync(databasePath, 'utf8'));
  const sourceManifestSha256 = manifest?.redaction?.sourceSha256;
  const expected = {
    baseline: nativeScenarioExpectation(manifest, 'baseline'),
    multipartConflict: nativeScenarioExpectation(manifest, 'multipartConflict'),
    approval: nativeScenarioExpectation(manifest, 'approval'),
  };
  const verification = {
    status: database.status,
    fixture: database.fixture,
    sourceManifestSha256,
    databaseSha256: fileSha256(databasePath),
    expected,
  };
  if (!['PASS', 'EXPECTED_HASH_UNPINNED'].includes(database.status)
      || !SHA256_PATTERN.test(sourceManifestSha256)
      || !hasExactNativeDatabaseEvidence(database, verification, database.status)) {
    throw new Error('Native receipt scenario verification is not exact');
  }
  return verification;
}

function receiptFixtureCleanup(metadata, artifactDirectory) {
  const cleanupPath = path.join(artifactDirectory, 'cleanup.json');
  const exactStatuses = metadata.cleanupStatuses?.fixture === 0
    && metadata.cleanupStatuses?.verifyZero === 0;
  let counts = null;
  if (exactStatuses && fs.existsSync(cleanupPath)) {
    try {
      counts = JSON.parse(fs.readFileSync(cleanupPath, 'utf8'));
    } catch { /* rejected below for PASS */ }
  }
  const zeroExact = counts && typeof counts === 'object' && !Array.isArray(counts)
    && canonical(Object.keys(counts).sort()) === canonical([...FIXTURE_ZERO_COUNT_KEYS].sort())
    && Object.values(counts).every((value) => value === 0);
  return {
    cleanup: metadata.cleanupStatuses?.fixture === 0 ? 'PASS' : 'FAILED',
    verifyZero: metadata.cleanupStatuses?.verifyZero === 0 && zeroExact ? 'PASS' : 'FAILED',
    zeroCountsSha256: zeroExact ? fileSha256(cleanupPath) : null,
  };
}

export function createReceipt(metadataPath, artifactDirectory, outputPath) {
  const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8'));
  assertExactObjectKeys(metadata, RUN_METADATA_KEYS, 'Receipt metadata schema is invalid');
  const requiredHashes = ['commit', 'tree', 'sourceSha256', 'manifestSha256', 'configSha256', 'scopeDigestSha256'];
  if (!COMMIT_PATTERN.test(metadata.commit) || !COMMIT_PATTERN.test(metadata.tree)
      || requiredHashes.slice(2).some((key) => !SHA256_PATTERN.test(metadata[key]))
      || !IMAGE_PATTERN.test(metadata.pgImage) || !IMAGE_PATTERN.test(metadata.redisImage)) {
    throw new Error('Receipt metadata identity is invalid');
  }
  assertCleanupStatusSchema(metadata.cleanupStatuses);
  assertExactObjectKeys(
    metadata.postgresRace, ['failed', 'passed', 'total'],
    'Receipt PostgreSQL metadata schema is invalid',
  );
  assertNativeMetadata(metadata.native);
  if (metadata.native.platform === 'ANDROID_EMULATOR') {
    validateAndroidCleanupArtifact({ ...metadata, deviceProfile: metadata.native.deviceProfile }, artifactDirectory);
  }
  const receiptName = path.basename(outputPath);
  const manifest = JSON.parse(fs.readFileSync(path.join(artifactDirectory, 'manifest.json'), 'utf8'));
  if (manifest.schemaVersion !== 2 || manifest.redaction?.policy !== 'FIXTURE_MANIFEST_V2'
      || !SHA256_PATTERN.test(manifest.redaction?.sourceSha256)) {
    throw new Error('Receipt requires a strict redacted fixture manifest v2');
  }
  const deviceProfile = metadata.native.deviceProfile;
  const scenarioVerification = receiptScenarioVerification(
    manifest, artifactDirectory, metadata.native,
  );
  const fixtureCleanup = receiptFixtureCleanup(metadata, artifactDirectory);
  const body = {
    schemaVersion: 2,
    ...metadata,
    deviceProfile,
    stages: metadata.native.requested
      ? NATIVE_MAESTRO_STAGES.map(([stage, flow]) => ({ stage, flow }))
      : [],
    scenarioVerification,
    fixtureCleanup,
    claims: { physicalDevice: false, storeRelease: false, biometric: false, airplaneMode: false },
    crashAttestation: receiptCrashAttestation({ ...metadata, deviceProfile }, artifactDirectory),
    artifacts: artifactHashes(artifactDirectory, receiptName),
  };
  validateBoundArtifacts(body, artifactDirectory);
  if (body.status === 'PASS') {
    if (body.primaryPhase !== 'complete' || body.cleanupPhase !== 'complete'
        || body.sourceVerified !== true || body.redactionValidated !== true
        || body.postgresRace?.passed !== 6 || body.postgresRace?.total !== 6 || body.postgresRace?.failed !== 0
        || body.fixtureCleanup.cleanup !== 'PASS' || body.fixtureCleanup.verifyZero !== 'PASS'
        || Object.values(body.cleanupStatuses || {}).some((value) => value !== 0)) {
      throw new Error('PASS receipt metadata does not satisfy the authoritative release contract');
    }
  }
  const receipt = { ...body, receiptSha256: sha256(canonical(body)) };
  writePrivateJson(outputPath, receipt);
  return receipt;
}

export function validateReceipt(receiptPath, artifactDirectory, expectedCommit, requirePass = false) {
  const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
  assertExactObjectKeys(receipt, RECEIPT_V2_KEYS, 'Receipt v2 schema is invalid');
  const { receiptSha256, artifacts, ...body } = receipt;
  if (!SHA256_PATTERN.test(receiptSha256) || sha256(canonical({ ...body, artifacts })) !== receiptSha256) {
    throw new Error('Receipt self-hash is invalid');
  }
  assertCleanupStatusSchema(receipt.cleanupStatuses);
  assertExactObjectKeys(
    receipt.postgresRace, ['failed', 'passed', 'total'],
    'Receipt PostgreSQL metadata schema is invalid',
  );
  assertNativeMetadata(receipt.native);
  if (receipt.schemaVersion !== 2 || receipt.deviceProfile !== receipt.native.deviceProfile
      || canonical(receipt.claims) !== canonical({
        physicalDevice: false, storeRelease: false, biometric: false, airplaneMode: false,
      })) {
    throw new Error('Receipt v2 profile or negative-claim contract is invalid');
  }
  if (receipt.commit !== expectedCommit) throw new Error('Receipt commit does not match the required source cut');
  if (requirePass && receipt.status !== 'PASS') throw new Error('Authoritative receipt is not PASS');
  const actualArtifacts = artifactHashes(artifactDirectory, path.basename(receiptPath));
  if (canonical(actualArtifacts) !== canonical(artifacts)) throw new Error('Receipt artifact hashes do not match');
  validateBoundArtifacts(receipt, artifactDirectory);
  if (receipt.status === 'PASS') {
    if (receipt.primaryPhase !== 'complete' || receipt.cleanupPhase !== 'complete'
        || receipt.sourceVerified !== true || receipt.redactionValidated !== true
        || receipt.postgresRace?.passed !== 6 || receipt.postgresRace?.total !== 6 || receipt.postgresRace?.failed !== 0
        || receipt.fixtureCleanup?.cleanup !== 'PASS' || receipt.fixtureCleanup?.verifyZero !== 'PASS'
        || Object.values(receipt.cleanupStatuses || {}).some((value) => value !== 0)) {
      throw new Error('PASS receipt violates the authoritative release contract');
    }
  }
  return receipt;
}

function validateBoundArtifacts(receipt, artifactDirectory) {
  if (fs.existsSync(path.join(artifactDirectory, 'ios-meter-checkpoint.png'))
      && (receipt.native?.requested !== true || receipt.native?.platform !== 'IOS_SIMULATOR')) {
    throw new Error('iOS meter checkpoint is forbidden outside the iOS native lane');
  }
  const required = ['manifest.json', 'config.json', 'source-inventory.json', 'scope-before.json', 'scope-after.json'];
  if (receipt.status === 'PASS') required.push('verification.json', 'postgres-race.json');
  for (const name of required) {
    const file = path.join(artifactDirectory, name);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`Required receipt artifact is unsafe: ${name}`);
  }
  const manifestPath = path.join(artifactDirectory, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const manifestHashBound = fileSha256(manifestPath) === receipt.manifestSha256
    || (manifest?.redaction?.policy === 'FIXTURE_MANIFEST_V2'
      && manifest.redaction.sourceSha256 === receipt.manifestSha256);
  if (!manifestHashBound
      || fileSha256(path.join(artifactDirectory, 'config.json')) !== receipt.configSha256) {
    throw new Error('Receipt manifest or configuration hash is not bound to its artifact');
  }
  const runConfig = JSON.parse(fs.readFileSync(path.join(artifactDirectory, 'config.json'), 'utf8'));
  assertExactObjectKeys(runConfig, RUN_CONFIG_KEYS, 'Receipt run configuration schema is invalid');
  if (runConfig.schemaVersion !== 1 || runConfig.runNonce !== receipt.runNonce
      || runConfig.commit !== receipt.commit || runConfig.tree !== receipt.tree
      || runConfig.uploadHostname !== '[REDACTED_UPLOAD_HOSTNAME]'
      || runConfig.nativePlatform !== receipt.native.platform) {
    throw new Error('Receipt native platform is not bound to its run configuration');
  }
  if (runConfig.deviceProfile !== receipt.deviceProfile
      || canonical(receipt.stages) !== canonical(receipt.native.requested
        ? NATIVE_MAESTRO_STAGES.map(([stage, flow]) => ({ stage, flow }))
        : [])) {
    throw new Error('Receipt native profile or ordered stage set is not bound');
  }
  if (receipt.native?.requested === true
      && (receipt.native.status === 'PASS' || receipt.status === 'PASS')) {
    requireNativeArtifacts(artifactDirectory, ['conflict-injection.json']);
    validateConflictInjection(
      path.join(artifactDirectory, 'conflict-injection.json'),
      path.join(artifactDirectory, 'manifest.json'),
    );
  }
  const expectedScenarioVerification = receiptScenarioVerification(
    manifest, artifactDirectory, receipt.native,
  );
  if (canonical(receipt.scenarioVerification) !== canonical(expectedScenarioVerification)
      || canonical(receipt.fixtureCleanup) !== canonical(receiptFixtureCleanup(receipt, artifactDirectory))) {
    throw new Error('Receipt fixture scenario or cleanup proof is not bound');
  }
  const crashAttestation = receiptCrashAttestation(receipt, artifactDirectory);
  if (canonical(receipt.crashAttestation) !== canonical(crashAttestation)) {
    throw new Error('Receipt Android crash attestation is not bound to its failed stage artifact');
  }
  if (receipt.native.platform === 'ANDROID_EMULATOR') {
    validateAndroidCleanupArtifact(receipt, artifactDirectory);
  }
  const androidPackageArtifacts = [
    'android-debug-scan.json', 'index.android.bundle', 'neryth-debug.apk',
    'android-release-scan.json', 'neryth-release-boundary.apk', 'neryth-release-boundary.aab',
    'android-package-provenance.json',
  ].filter((name) => fs.existsSync(path.join(artifactDirectory, name)));
  if (androidPackageArtifacts.length > 0 && receipt.native.platform !== 'ANDROID_EMULATOR') {
    throw new Error('Android package evidence is forbidden outside the Android native lane');
  }
  if (androidPackageArtifacts.length > 0) {
    const packageProvenancePath = path.join(artifactDirectory, 'android-package-provenance.json');
    if (!fs.existsSync(packageProvenancePath)) {
      throw new Error('Android package evidence requires exact package provenance');
    }
    validateAndroidPackageProvenance(packageProvenancePath);
  }
  const scopeBefore = fs.readFileSync(path.join(artifactDirectory, 'scope-before.json'));
  const scopeAfter = fs.readFileSync(path.join(artifactDirectory, 'scope-after.json'));
  if (!scopeBefore.equals(scopeAfter) || sha256(scopeBefore) !== receipt.scopeDigestSha256) {
    throw new Error('Receipt cross-scope state digest changed during verification');
  }
  const verificationPath = path.join(artifactDirectory, 'verification.json');
  if (fs.existsSync(verificationPath)) {
    const verification = JSON.parse(fs.readFileSync(verificationPath, 'utf8'));
    if (receipt.status === 'PASS' && verification?.isolation?.unchangedScopeDigest !== 'PASS') {
      throw new Error('Receipt cross-scope verification was not finalized after the unchanged-state proof');
    }
  }
  const source = JSON.parse(fs.readFileSync(path.join(artifactDirectory, 'source-inventory.json'), 'utf8'));
  if (source.commit !== receipt.commit || source.tree !== receipt.tree
      || source.sourceSha256 !== receipt.sourceSha256
      || source.pgImage !== receipt.pgImage || source.redisImage !== receipt.redisImage) {
    throw new Error('Receipt source inventory identity is inconsistent');
  }
  const { schemaVersion: sourceSchemaVersion, sourceSha256, ...sourceIdentity } = source;
  if (sourceSchemaVersion !== 1 || sha256(canonical(sourceIdentity)) !== sourceSha256) {
    throw new Error('Receipt source inventory self-hash is invalid');
  }
  const postgresRacePath = path.join(artifactDirectory, 'postgres-race.json');
  if (fs.existsSync(postgresRacePath)) {
    const postgresRace = JSON.parse(fs.readFileSync(postgresRacePath, 'utf8'));
    if (postgresRace.status !== 'PASS' || postgresRace.passed !== 6
        || postgresRace.total !== 6 || postgresRace.failed !== 0
        || receipt.postgresRace?.passed !== 6 || receipt.postgresRace?.total !== 6 || receipt.postgresRace?.failed !== 0) {
      throw new Error('Receipt PostgreSQL proof is not the authoritative exact 6/6 result');
    }
  }
  if (receipt.native?.requested === true && (receipt.native.status === 'PASS' || receipt.status === 'PASS')) {
    requireNativeArtifacts(artifactDirectory, ['native-summary.json', 'native-db-verification.json']);
    const summary = JSON.parse(fs.readFileSync(path.join(artifactDirectory, 'native-summary.json'), 'utf8'));
    const database = JSON.parse(fs.readFileSync(path.join(artifactDirectory, 'native-db-verification.json'), 'utf8'));
    if (receipt.scenarioVerification?.databaseSha256
        !== fileSha256(path.join(artifactDirectory, 'native-db-verification.json'))) {
      throw new Error('Native database scenario digest is not bound');
    }
    if (summary.platform !== receipt.native.platform) throw new Error('Native receipt platform does not match its summary');
    if (receipt.native.platform === 'IOS_SIMULATOR') {
      validateIosNativeEvidence(receipt, artifactDirectory, summary, database);
    } else {
      validateAndroidNativeEvidence(receipt, artifactDirectory, summary, database);
    }
    if (receipt.status === 'PASS' && receipt.native.status !== 'PASS') {
      throw new Error('PASS receipt lacks a PASS native evidence contract');
    }
  } else if (receipt.status === 'PASS' && receipt.native?.status === 'PASS') {
    throw new Error('PASS native status is not marked as requested');
  }
  const diagnosticFilesPresent = fs.existsSync(path.join(artifactDirectory, 'native-summary.json'))
    && fs.existsSync(path.join(artifactDirectory, 'native-db-verification.json'));
  if (receipt.primaryPhase === 'native-camera-hash-unpinned') {
    validateAndroidCameraHashDiagnostic(receipt, artifactDirectory);
  } else if (diagnosticFilesPresent) {
    const summary = JSON.parse(fs.readFileSync(path.join(artifactDirectory, 'native-summary.json'), 'utf8'));
    const database = JSON.parse(fs.readFileSync(path.join(artifactDirectory, 'native-db-verification.json'), 'utf8'));
    if (summary.status === 'EXPECTED_HASH_UNPINNED' || database.status === 'EXPECTED_HASH_UNPINNED') {
      throw new Error('Android camera hash discovery evidence lacks its exact FAILED receipt phase');
    }
  }
}

function option(arguments_, name, required = true) {
  const index = arguments_.indexOf(name);
  const value = index >= 0 ? arguments_[index + 1] : '';
  if (required && !value) throw new Error(`Missing ${name}`);
  return value;
}

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  try {
    const [command, ...arguments_] = process.argv.slice(2);
    if (command === 'capture-source') {
      captureSourceInventory({
        repository: option(arguments_, '--repository'), output: option(arguments_, '--output'),
        commit: option(arguments_, '--commit'), tree: option(arguments_, '--tree'),
        pgImage: option(arguments_, '--pg-image'), redisImage: option(arguments_, '--redis-image'),
      });
    } else if (command === 'verify-source') {
      verifySourceInventory({
        repository: option(arguments_, '--repository'), inventory: option(arguments_, '--inventory'),
        commit: option(arguments_, '--commit'), tree: option(arguments_, '--tree'),
        pgImage: option(arguments_, '--pg-image'), redisImage: option(arguments_, '--redis-image'),
      });
    } else if (command === 'postgres-race') {
      writePostgresRaceSummary(option(arguments_, '--input'), option(arguments_, '--output'));
    } else if (command === 'native-scenarios') {
      writeNativeScenarioSummary({
        manifest: option(arguments_, '--manifest'), baseline: option(arguments_, '--baseline'),
        multipartConflict: option(arguments_, '--multipart-conflict'),
        approval: option(arguments_, '--approval'), output: option(arguments_, '--output'),
      });
    } else if (command === 'conflict-injection') {
      validateConflictInjection(
        option(arguments_, '--input'), option(arguments_, '--manifest'),
      );
    } else if (command === 'maestro-junit') {
      writeMaestroJunitSummary(
        option(arguments_, '--input'), option(arguments_, '--output'), option(arguments_, '--expected-flow'),
      );
    } else if (command === 'maestro-junit-cleanup') {
      writeMaestroJunitCleanupSummary(
        option(arguments_, '--input'), option(arguments_, '--output'), option(arguments_, '--expected-flow'),
      );
    } else if (command === 'android-package-provenance') {
      captureAndroidPackageProvenance({
        repository: option(arguments_, '--repository'), output: option(arguments_, '--output'),
      });
    } else if (command === 'verify-android-package-provenance') {
      verifyAndroidPackageProvenance({
        repository: option(arguments_, '--repository'), provenance: option(arguments_, '--provenance'),
      });
    } else if (command === 'finalize-scope') {
      finalizeScopeVerification(option(arguments_, '--verification'));
    } else if (command === 'create-receipt') {
      createReceipt(option(arguments_, '--metadata'), option(arguments_, '--artifact-dir'), option(arguments_, '--output'));
    } else if (command === 'validate-receipt') {
      validateReceipt(
        option(arguments_, '--receipt'), option(arguments_, '--artifact-dir'), option(arguments_, '--expected-commit'),
        arguments_.includes('--require-pass'),
      );
    } else {
      throw new Error('Unknown evidence receipt command');
    }
  } catch (error) {
    process.stderr.write(`mobile E2E evidence receipt failed: ${error instanceof Error ? error.message : 'unknown error'}\n`);
    process.exitCode = 1;
  }
}
