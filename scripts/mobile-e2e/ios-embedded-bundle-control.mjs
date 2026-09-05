#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { verifyNativeMetroCache } from './native-metro-cache.mjs';

const NONCE = /^[0-9a-f]{32,64}$/;
const override = (temporaryDirectory) => `# Run-owned Debug Simulator bundle override; generated after CocoaPods.
if [[ "$CONFIGURATION" == *Debug* && "$PLATFORM_NAME" == "iphonesimulator" ]]; then
  # RN appends these after --dev true. Pinned Expo uses the last occurrence.
  # Reject inherited arguments rather than allowing a later mode/platform override.
  if [[ -n "\${EXTRA_PACKAGER_ARGS-}" ]]; then
    echo 'IOS_BUNDLE_PACKAGER_ARGS_UNSUPPORTED' >&2
    exit 1
  fi
  export EXTRA_PACKAGER_ARGS='--dev false --minify false'
  unset SKIP_BUNDLING
  export FORCE_BUNDLING=1
  export RCT_NO_LAUNCH_PACKAGER=1
  # Xcode can replace its parent's TMPDIR. Bind Metro at the bundler boundary.
  export TMPDIR='${temporaryDirectory}'
fi
`;

function ownedDirectory(directory, privateDirectory = false) {
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid()
      || (stat.mode & (privateDirectory ? 0o077 : 0o022)) !== 0
      || fs.realpathSync(directory) !== directory) {
    throw new Error('IOS_BUNDLE_DIRECTORY_NOT_OWNED');
  }
}

function readOwnedFile(file) {
  const before = fs.lstatSync(file);
  if (!before.isFile() || before.isSymbolicLink()) throw new Error('IOS_BUNDLE_INPUT_UNSAFE');
  const descriptor = fs.openSync(file,
    fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(descriptor);
    if (!stat.isFile() || stat.dev !== before.dev || stat.ino !== before.ino
        || stat.uid !== process.getuid() || (stat.mode & 0o022) !== 0
        || stat.size > 8192) throw new Error('IOS_BUNDLE_INPUT_UNSAFE');
    return fs.readFileSync(descriptor, 'utf8');
  } finally {
    fs.closeSync(descriptor);
  }
}

export function createIosEmbeddedBundleOverride(repository, runRoot, runNonce) {
  if (!path.isAbsolute(repository) || path.resolve(repository) !== repository
      || !NONCE.test(runNonce ?? '')
      || runRoot !== `/private/tmp/neryth-mobile-e2e.${runNonce}`) {
    throw new Error('IOS_BUNDLE_RUN_NOT_OWNED');
  }
  ownedDirectory(repository);
  ownedDirectory(path.join(repository, 'mobile'));
  ownedDirectory(runRoot, true);
  ownedDirectory(path.join(runRoot, 'native'), true);
  const temporaryDirectory = verifyNativeMetroCache(runRoot, runNonce, 'ios-debug');
  const marker = JSON.parse(readOwnedFile(path.join(runRoot, 'native/generated-ios.json')));
  if (!marker || marker.schemaVersion !== 1 || marker.runNonce !== runNonce
      || marker.relativePath !== 'mobile/ios'
      || Object.keys(marker).sort().join(',') !== 'relativePath,runNonce,schemaVersion') {
    throw new Error('IOS_BUNDLE_MARKER_INVALID');
  }
  const ios = path.join(repository, 'mobile/ios');
  ownedDirectory(ios);
  execFileSync('git', ['-C', repository, 'check-ignore', '-q', '--', 'mobile/ios'], {
    stdio: 'ignore', timeout: 5000,
  });

  // The pinned phase sources this file again after .xcode.env.updates. Accept
  // CocoaPods' NODE_BINARY-only file without permitting it to undo our flags.
  const localEnvironment = path.join(ios, '.xcode.env.local');
  let localStat;
  try { localStat = fs.lstatSync(localEnvironment); } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (localStat) {
    const contents = readOwnedFile(localEnvironment).trim();
    if (contents !== ''
        && !/^export NODE_BINARY=(?:"\/[^"\\$`\r\n]+"|'\/[^'\r\n]+'|\/[A-Za-z0-9_./+-]+)$/.test(contents)) {
      throw new Error('IOS_BUNDLE_LOCAL_ENV_UNSUPPORTED');
    }
  }

  const target = path.join(ios, '.xcode.env.updates');
  const descriptor = fs.openSync(target,
    fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW,
    0o600);
  try {
    fs.writeFileSync(descriptor, override(temporaryDirectory), 'utf8');
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
  return { status: 'CREATED', relativePath: 'mobile/ios/.xcode.env.updates' };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    if (process.argv.length !== 5) throw new Error('IOS_BUNDLE_ARGUMENTS_INVALID');
    const result = createIosEmbeddedBundleOverride(...process.argv.slice(2));
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch {
    process.stderr.write('iOS embedded bundle setup rejected; run ownership and generated environment must be verified\n');
    process.exitCode = 1;
  }
}
