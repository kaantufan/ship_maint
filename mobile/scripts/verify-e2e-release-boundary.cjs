'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { Buffer } = require('node:buffer');

const PROHIBITED_E2E_MARKERS = Object.freeze([
  'PRESENTATION_PREVIEW_ONLY',
  'PreviewIonicons',
  'NERYTH_DISPOSABLE_MOBILE_E2E',
  'NERYTH_DISPOSABLE_SIMULATOR_UNLOCK',
  'NERYTH_DISPOSABLE_ANDROID_EMBEDDED_DEBUG',
  'NERYTH_DISPOSABLE_ANDROID_EMBEDDED_BUNDLE_BUILD',
  'NERYTH_DISPOSABLE_IOS_EMBEDDED_DEBUG',
  'NERYTH_DISPOSABLE_IOS_EMBEDDED_BUNDLE_BUILD',
  'EXPO_PUBLIC_NERYTH_IOS_E2E_EMBEDDED_DEBUG',
  'NERYTH_MOBILE_E2E_IOS_BUNDLE_SENTINEL',
  'NERYTH_DISPOSABLE_ANDROID_PUSH_CONTROL',
  'neryth-disposable-mobile-e2e-capture.jpg',
  'neryth-disposable-evidence-diagnostics-v1.json',
  'neryth-disposable-sync-progress-v1.json',
  'neryth-disposable-fetch-diagnostics-v1.json',
  'neryth-disposable-settings-diagnostics-v1.json',
  'neryth-disposable-mobile-e2e-multipart.pdf',
  'multipart-pdf-v1.json',
  '.neryth-disposable-mobile-e2e-transport-fault',
  '.neryth-disposable-mobile-e2e-pdf-part-two-fault-v1',
  '52ec77ee4c8d390cbf0dc9724ed7b95d33d1b393b856634032d352d60da3789e',
  'FIXTURE_JPEG_BASE64',
  'PDF_FIXTURE_SHA256',
]);

function collectFiles(directory) {
  const files = [];
  const visit = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const target = path.join(current, entry.name);
      if (entry.isDirectory()) visit(target);
      else if (entry.isFile()) files.push(target);
    }
  };
  visit(directory);
  return files;
}

function verifyProductionExportArtifacts(output) {
  const files = collectFiles(output);
  const bundles = files.filter((file) => /\.(?:js|hbc|map)$/u.test(file));
  if (bundles.length === 0) throw new Error('Production export contains no inspectable bundle');
  for (const file of files) {
    const relative = path.relative(output, file);
    const bytes = fs.readFileSync(file);
    for (const marker of PROHIBITED_E2E_MARKERS) {
      if (relative.includes(marker) || bytes.includes(Buffer.from(marker))) {
        throw new Error(`Production export contains disabled E2E marker: ${marker}`);
      }
    }
  }
  return { artifactCount: files.length, bundleCount: bundles.length };
}

function productionExportEnvironment(platform, inherited = process.env) {
  if (!['ios', 'android'].includes(platform)) throw new Error('Production export platform is invalid');
  return {
    ...inherited,
    NODE_ENV: 'production',
    EXPO_NO_DOTENV: '1',
    EXPO_NO_TELEMETRY: '1',
    EXPO_PUBLIC_NERYTH_E2E_SENTINEL: 'NERYTH_DISPOSABLE_MOBILE_E2E',
    EXPO_PUBLIC_NERYTH_E2E_SIMULATOR_UNLOCK: 'NERYTH_DISPOSABLE_SIMULATOR_UNLOCK',
    EXPO_PUBLIC_NERYTH_ANDROID_E2E_EMBEDDED_DEBUG: 'NERYTH_DISPOSABLE_ANDROID_EMBEDDED_DEBUG',
    EXPO_PUBLIC_NERYTH_IOS_E2E_EMBEDDED_DEBUG: 'NERYTH_DISPOSABLE_IOS_EMBEDDED_DEBUG',
    // Poison the opposite platform while overriding any ambient own-platform
    // build permission. Public test controls alone must never ship an adapter.
    NERYTH_MOBILE_E2E_ANDROID_BUNDLE_SENTINEL: platform === 'ios'
      ? 'NERYTH_DISPOSABLE_ANDROID_EMBEDDED_BUNDLE_BUILD'
      : 'NERYTH_PRODUCTION_E2E_MUST_REMAIN_DISABLED',
    NERYTH_MOBILE_E2E_IOS_BUNDLE_SENTINEL: platform === 'android'
      ? 'NERYTH_DISPOSABLE_IOS_EMBEDDED_BUNDLE_BUILD'
      : 'NERYTH_PRODUCTION_E2E_MUST_REMAIN_DISABLED',
  };
}

function exportPlatform(platform, output) {
  const temporary = fs.mkdtempSync(path.join(path.dirname(output), `.metro-${platform}-`));
  fs.chmodSync(temporary, 0o700);
  const result = spawnSync('/bin/bash', [
    path.resolve(__dirname, '../../scripts/lib/run-bounded-command.sh'), '300', process.execPath,
    path.join(__dirname, '..', 'node_modules', 'expo', 'bin', 'cli'),
    'export', '--platform', platform, '--output-dir', output, '--clear',
  ], {
    cwd: path.join(__dirname, '..'),
    encoding: 'utf8',
    env: { ...productionExportEnvironment(platform), TMPDIR: temporary },
    timeout: 310_000,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.status !== 0) {
    process.stderr.write(result.stdout || '');
    process.stderr.write(result.stderr || '');
    throw new Error(`Production ${platform} export failed`);
  }
  return verifyProductionExportArtifacts(output);
}

function run() {
  const outputRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-mobile-release-boundary-'));
  try {
    const summaries = [];
    for (const platform of ['ios', 'android']) {
      const output = path.join(outputRoot, platform);
      summaries.push([platform, exportPlatform(platform, output)]);
    }
    const detail = summaries.map(([platform, summary]) => (
      `${platform}:${summary.bundleCount}/${summary.artifactCount}`
    )).join(', ');
    process.stdout.write(`Production exports exclude disposable E2E controls (${detail}).\n`);
  } finally {
    fs.rmSync(outputRoot, { recursive: true, force: true });
  }
}

module.exports = {
  PROHIBITED_E2E_MARKERS,
  productionExportEnvironment,
  verifyProductionExportArtifacts,
};

if (require.main === module) run();
