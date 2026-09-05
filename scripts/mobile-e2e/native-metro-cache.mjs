#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

function privateDirectory(directory) {
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid()
      || (stat.mode & 0o077) !== 0 || fs.realpathSync(directory) !== directory) {
    throw new Error('METRO_CACHE_DIRECTORY_NOT_OWNED');
  }
}

export function nativeMetroCachePath(runRoot, nonce, phase) {
  if (!/^[0-9a-f]{32,64}$/.test(nonce ?? '')
      || runRoot !== `/private/tmp/neryth-mobile-e2e.${nonce}`
      || !['android-debug', 'android-release', 'ios-debug'].includes(phase)) {
    throw new Error('METRO_CACHE_RUN_INVALID');
  }
  privateDirectory(runRoot);
  privateDirectory(path.join(runRoot, 'native'));
  return path.join(runRoot, 'native', `metro-${phase}`);
}

export function createNativeMetroCache(runRoot, nonce, phase) {
  const directory = nativeMetroCachePath(runRoot, nonce, phase);
  // Exclusive creation prevents sharing with an earlier invocation, even within
  // one run. Cleanup belongs to the existing exact run-root cleanup boundary.
  fs.mkdirSync(directory, { mode: 0o700 });
  fs.mkdirSync(path.join(directory, 'metro-cache'), { mode: 0o700 });
  return directory;
}

export function verifyNativeMetroCache(runRoot, nonce, phase) {
  const directory = nativeMetroCachePath(runRoot, nonce, phase);
  privateDirectory(directory);
  privateDirectory(path.join(directory, 'metro-cache'));
  return directory;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    if (process.argv.length !== 5) throw new Error('METRO_CACHE_ARGUMENTS_INVALID');
    process.stdout.write(`${createNativeMetroCache(...process.argv.slice(2))}\n`);
  } catch {
    process.stderr.write('Native Metro cache setup rejected; a fresh private run and phase are required\n');
    process.exitCode = 1;
  }
}
