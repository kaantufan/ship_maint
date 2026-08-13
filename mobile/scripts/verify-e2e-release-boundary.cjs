'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { Buffer } = require('node:buffer');

const output = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-mobile-release-boundary-'));
try {
  const result = spawnSync(process.execPath, [
    path.join(__dirname, '..', 'node_modules', 'expo', 'bin', 'cli'),
    'export', '--platform', 'ios', '--output-dir', output, '--clear',
  ], {
    cwd: path.join(__dirname, '..'),
    encoding: 'utf8',
    env: {
      ...process.env,
      NODE_ENV: 'production',
      EXPO_PUBLIC_NERYTH_E2E_SENTINEL: 'NERYTH_DISPOSABLE_MOBILE_E2E',
      EXPO_PUBLIC_NERYTH_E2E_SIMULATOR_UNLOCK: 'NERYTH_DISPOSABLE_SIMULATOR_UNLOCK',
      EXPO_PUBLIC_NERYTH_ANDROID_E2E_EMBEDDED_DEBUG: 'NERYTH_DISPOSABLE_ANDROID_EMBEDDED_DEBUG',
      NERYTH_MOBILE_E2E_ANDROID_BUNDLE_SENTINEL: 'NERYTH_DISPOSABLE_ANDROID_EMBEDDED_BUNDLE_BUILD',
    },
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.status !== 0) {
    process.stderr.write(result.stdout || '');
    process.stderr.write(result.stderr || '');
    throw new Error('Production export failed');
  }
  const files = [];
  const visit = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const target = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(target);
      else if (entry.isFile() && /\.(?:js|hbc|map)$/.test(entry.name)) files.push(target);
    }
  };
  visit(output);
  if (files.length === 0) throw new Error('Production export contains no inspectable bundle');
  const prohibited = [
    'NERYTH_DISPOSABLE_MOBILE_E2E',
    'NERYTH_DISPOSABLE_SIMULATOR_UNLOCK',
    'NERYTH_DISPOSABLE_ANDROID_EMBEDDED_DEBUG',
    'NERYTH_DISPOSABLE_ANDROID_EMBEDDED_BUNDLE_BUILD',
    'neryth-disposable-mobile-e2e-capture.jpg',
    '.neryth-disposable-mobile-e2e-transport-fault',
    'FIXTURE_JPEG_BASE64',
  ];
  for (const file of files) {
    const bytes = fs.readFileSync(file);
    for (const marker of prohibited) {
      if (bytes.includes(Buffer.from(marker))) throw new Error(`Production bundle contains disabled E2E marker: ${marker}`);
    }
  }
  process.stdout.write(`Production export excludes disposable E2E controls across ${files.length} bundle artifact(s).\n`);
} finally {
  fs.rmSync(output, { recursive: true, force: true });
}
