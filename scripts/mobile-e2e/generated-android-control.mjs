#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const NONCE = /^[0-9a-f]{32,64}$/;

export function cleanupGeneratedAndroid(repository, marker) {
  if (!path.isAbsolute(repository) || !path.isAbsolute(marker)) {
    throw new Error('Repository and ownership marker must be absolute paths');
  }
  const realRepository = fs.realpathSync(repository);
  if (!fs.existsSync(marker)) {
    const match = /^\/private\/tmp\/neryth-mobile-e2e\.([0-9a-f]{32,64})\/native\/generated-android\.json$/.exec(marker);
    if (!match) throw new Error('Absent Generated Android marker path is not run-owned');
    const runRoot = `/private/tmp/neryth-mobile-e2e.${match[1]}`;
    const nativeDirectory = path.join(runRoot, 'native');
    for (const [directory, label] of [[runRoot, 'run root'], [nativeDirectory, 'native directory']]) {
      const stat = fs.lstatSync(directory);
      if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o777) !== 0o700
          || fs.realpathSync(directory) !== directory
          || (typeof process.getuid === 'function' && stat.uid !== process.getuid())) {
        throw new Error(`Absent Generated Android ${label} is unsafe`);
      }
    }
    const target = path.join(realRepository, 'mobile/android');
    try {
      fs.lstatSync(target);
      throw new Error('Generated Android target exists without an ownership marker');
    } catch (error) {
      if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) throw error;
    }
    if (fs.lstatSync(path.dirname(target)).isSymbolicLink()) {
      throw new Error('Generated Android target parent is unsafe');
    }
    return { status: 'ABSENT', runNonce: match[1], relativePath: 'mobile/android' };
  }
  const markerStat = fs.lstatSync(marker);
  if (!markerStat.isFile() || markerStat.isSymbolicLink() || markerStat.size > 4096) {
    throw new Error('Generated Android ownership marker is unsafe');
  }
  if ((markerStat.mode & 0o777) !== 0o600
      || (typeof process.getuid === 'function' && markerStat.uid !== process.getuid())) {
    throw new Error('Generated Android ownership marker has unsafe permissions or ownership');
  }
  const value = JSON.parse(fs.readFileSync(marker, 'utf8'));
  if (value.schemaVersion !== 1 || !NONCE.test(value.runNonce)
      || value.relativePath !== 'mobile/android') {
    throw new Error('Generated Android ownership marker is invalid');
  }
  const target = path.join(realRepository, value.relativePath);
  if (fs.existsSync(target)) {
    const targetStat = fs.lstatSync(target);
    if (!targetStat.isDirectory() || targetStat.isSymbolicLink()) {
      throw new Error('Generated Android target is unsafe');
    }
    execFileSync('git', ['-C', realRepository, 'check-ignore', '-q', '--', value.relativePath]);
    fs.rmSync(target, { recursive: true, force: false });
  }
  if (fs.existsSync(target) || fs.lstatSync(path.dirname(target)).isSymbolicLink()) {
    throw new Error('Generated Android target remains after cleanup');
  }
  return { status: 'DELETED', runNonce: value.runNonce, relativePath: value.relativePath };
}

try {
  if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const [command, repository, marker] = process.argv.slice(2);
    if (command !== 'cleanup') {
      throw new Error('Usage: generated-android-control.mjs cleanup <repository> <absolute-marker>');
    }
    process.stdout.write(`${JSON.stringify(cleanupGeneratedAndroid(repository, marker))}\n`);
  }
} catch (error) {
  process.stderr.write(`mobile E2E generated Android control failed: ${error instanceof Error ? error.message : 'unknown error'}\n`);
  process.exitCode = 1;
}
