#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { verifyAutoFillIdentity } from './ios-autofill-setup.mjs';

const MAX_BYTES = 1024 * 1024;
const MAX_NODES = 10000;
const MAX_DEPTH = 64;
const IDS = new Set(['production-sign-in', 'sign-in-workspace', 'secure-unlock-gate',
  'secure-unlock-action', 'secure-unlock-evidence-retry', 'secure-unlock-password-fallback',
  'facility-selection-confirm', 'account-access-panel', 'read-only-access-banner',
  'tab-label-more', 'privacy-exit-action', 'meter-input', 'dismiss-keyboard']);
const empty = () => ({ schemaVersion: 1, event: 'ios_ui_state', status: 'UNAVAILABLE', states: [] });

function privatePath(file, directory, io = fs) {
  const stat = io.lstatSync(file);
  if (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isFile())
      || (typeof process.getuid === 'function' && stat.uid !== process.getuid())
      || (stat.mode & 0o777) !== (directory ? 0o700 : 0o600) || io.realpathSync(file) !== file
      || (!directory && (stat.size <= 0 || stat.size > MAX_BYTES))) throw new Error('unsafe');
}

export function projectHierarchy(bytes) {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > MAX_BYTES) throw new Error('invalid');
  let root;
  try { root = JSON.parse(bytes.toString('utf8')); } catch { throw new Error('invalid'); }
  const pending = [{ node: root, depth: 0 }];
  const states = new Set(); let count = 0;
  while (pending.length) {
    const { node, depth } = pending.pop();
    if (++count > MAX_NODES || depth > MAX_DEPTH || !node || typeof node !== 'object'
        || Array.isArray(node) || !Array.isArray(node.children)) throw new Error('invalid');
    const attributes = node.attributes;
    if (attributes !== undefined && (!attributes || typeof attributes !== 'object' || Array.isArray(attributes))) throw new Error('invalid');
    const id = attributes?.['resource-id'];
    if (id !== undefined) {
      if (typeof id !== 'string') throw new Error('invalid');
      if (IDS.has(id)) states.add(id);
    }
    for (const child of node.children) pending.push({ node: child, depth: depth + 1 });
  }
  return [...states].sort();
}

export function captureIosUiState(runRoot, nonce, { io = fs, spawn = spawnSync } = {}) {
  try {
    if (!/^[0-9a-f]{32,64}$/.test(nonce ?? '') || runRoot !== `/private/tmp/neryth-mobile-e2e.${nonce}`) throw new Error('ownership');
    const native = path.join(runRoot, 'native');
    const identityPath = path.join(native, 'simulator.json');
    privatePath(runRoot, true, io); privatePath(native, true, io); privatePath(identityPath, false, io);
    const identity = JSON.parse(io.readFileSync(identityPath, 'utf8'));
    verifyAutoFillIdentity(runRoot, nonce, identity);
    const execute = (command, args, timeout) => {
      const result = spawn(command, args, { encoding: null, timeout, maxBuffer: MAX_BYTES,
        stdio: ['ignore', 'pipe', 'ignore'] });
      if (result?.status !== 0 || result.signal || result.error || !Buffer.isBuffer(result.stdout)
          || !result.stdout.length || result.stdout.length > MAX_BYTES) throw new Error('command');
      return result.stdout;
    };
    const inventory = JSON.parse(execute('xcrun', ['simctl', 'list', 'devices', '-j'], 15000).toString('utf8'));
    verifyAutoFillIdentity(runRoot, nonce, identity, inventory);
    const hierarchy = execute('maestro', ['--device', identity.udid, 'hierarchy', '--no-reinstall-driver'], 90000);
    return { schemaVersion: 1, event: 'ios_ui_state', status: 'CAPTURED', states: projectHierarchy(hierarchy) };
  } catch { return empty(); }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const result = process.argv.length === 4
    ? captureIosUiState(process.argv[2], process.argv[3]) : empty();
  process.stdout.write(`${JSON.stringify(result)}\n`);
}
