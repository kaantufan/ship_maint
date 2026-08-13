#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const NONCE = /^[0-9a-f]{32,64}$/;

try {
  const [command, repository, marker] = process.argv.slice(2);
  if (command !== 'cleanup' || !path.isAbsolute(repository) || !path.isAbsolute(marker)) {
    throw new Error('Usage: generated-ios-control.mjs cleanup <repository> <absolute-marker>');
  }
  const realRepository = fs.realpathSync(repository);
  if (!fs.existsSync(marker)) {
    process.stdout.write('{"status":"ABSENT"}\n');
    process.exit(0);
  }
  const markerStat = fs.lstatSync(marker);
  const value = JSON.parse(fs.readFileSync(marker, 'utf8'));
  if (!markerStat.isFile() || markerStat.isSymbolicLink() || !NONCE.test(value.runNonce)
      || value.schemaVersion !== 1 || value.relativePath !== 'mobile/ios') {
    throw new Error('Generated iOS ownership marker is invalid');
  }
  const target = path.join(realRepository, value.relativePath);
  if (fs.existsSync(target)) {
    const targetStat = fs.lstatSync(target);
    if (!targetStat.isDirectory() || targetStat.isSymbolicLink()) throw new Error('Generated iOS target is unsafe');
    execFileSync('git', ['-C', realRepository, 'check-ignore', '-q', '--', value.relativePath]);
    fs.rmSync(target, { recursive: true, force: false });
  }
  if (fs.existsSync(target) || fs.lstatSync(path.dirname(target)).isSymbolicLink()) {
    throw new Error('Generated iOS target remains after cleanup');
  }
  process.stdout.write(`${JSON.stringify({ status: 'DELETED', runNonce: value.runNonce, relativePath: value.relativePath })}\n`);
} catch (error) {
  process.stderr.write(`mobile E2E generated iOS control failed: ${error instanceof Error ? error.message : 'unknown error'}\n`);
  process.exitCode = 1;
}
