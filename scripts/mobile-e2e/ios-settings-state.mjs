#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { verifyAutoFillIdentity } from './ios-autofill-setup.mjs';

const FILE = 'neryth-disposable-settings-diagnostics-v1.json';
const MAX_BYTES = 8 * 1024;
const MAX_IDENTITY_BYTES = 4 * 1024;
const MAX_INVENTORY_BYTES = 1024 * 1024;
const EVENTS = new Set(['MOUNT', 'LOCALE_PRESS', 'LOCALE_IGNORED_BUSY', 'LOCALE_START', 'LOCALE_APPLIED', 'LOCALE_FAILED', 'THEME_PRESS', 'THEME_APPLIED', 'THEME_FAILED', 'LOGOUT_PRESS_IN', 'LOGOUT_PRESS', 'LOGOUT_INVOKED', 'LOGOUT_RESOLVED', 'LOGOUT_REJECTED']);
const unavailable = () => ({ schemaVersion: 1, event: 'ios_settings_state', status: 'UNAVAILABLE', events: [] });
const currentUid = () => typeof process.getuid === 'function' ? process.getuid() : null;

export function projectSettingsJournal(bytes) {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > MAX_BYTES) throw new Error('invalid');
  const journal = JSON.parse(bytes.toString('utf8'));
  if (!journal || typeof journal !== 'object' || Array.isArray(journal)
      || Object.keys(journal).length !== 2 || !Object.hasOwn(journal, 'version')
      || !Object.hasOwn(journal, 'events') || journal.version !== 1
      || !Array.isArray(journal.events) || journal.events.length > 32) throw new Error('invalid');
  return journal.events.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || Object.keys(entry).length !== 1
        || typeof entry.event !== 'string' || !EVENTS.has(entry.event)) throw new Error('invalid');
    return entry.event;
  });
}

function sameIdentity(left, right) {
  return left.dev === right.dev && left.ino === right.ino && left.nlink === right.nlink
    && left.uid === right.uid && left.mode === right.mode && left.size === right.size;
}

function validateOwnedDirectory(io, directory, expectedMode = 0o700) {
  const stat = io.lstatSync(directory);
  if (stat.isSymbolicLink() || !stat.isDirectory()
      || (currentUid() !== null && stat.uid !== currentUid())
      || (stat.mode & 0o777) !== expectedMode || io.realpathSync(directory) !== directory) throw new Error('unsafe');
  return stat;
}

function validatePhysicalDirectories(io, target) {
  if (!path.isAbsolute(target) || path.resolve(target) !== target) throw new Error('path');
  let cursor = path.parse(target).root;
  for (const segment of target.slice(cursor.length).split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, segment);
    const stat = io.lstatSync(cursor);
    if (stat.isSymbolicLink() || !stat.isDirectory() || io.realpathSync(cursor) !== cursor) throw new Error('unsafe');
  }
}

function validateOwnedCache(io, cache) {
  const stat = io.lstatSync(cache);
  const uid = currentUid();
  if (stat.isSymbolicLink() || !stat.isDirectory() || (uid !== null && stat.uid !== uid)
      || (stat.mode & 0o022) !== 0 || io.realpathSync(cache) !== cache) throw new Error('unsafe');
}

function secureRead(file, { io, maxBytes, expectedMode, exactMode = true }) {
  const before = io.lstatSync(file);
  const uid = currentUid();
  if (before.isSymbolicLink() || !before.isFile() || before.nlink !== 1
      || (uid !== null && before.uid !== uid) || before.size <= 0 || before.size > maxBytes
      || (exactMode ? (before.mode & 0o777) !== expectedMode : (before.mode & 0o022) !== 0)
      || io.realpathSync(file) !== file) throw new Error('unsafe');

  let descriptor;
  try {
    descriptor = io.openSync(file, io.constants.O_RDONLY | io.constants.O_NOFOLLOW | io.constants.O_NONBLOCK);
    const opened = io.fstatSync(descriptor);
    if (!opened.isFile() || !sameIdentity(before, opened)) throw new Error('unsafe');
    const pathAfterOpen = io.lstatSync(file);
    if (!pathAfterOpen.isFile() || !sameIdentity(opened, pathAfterOpen)) throw new Error('unsafe');

    const buffer = Buffer.alloc(maxBytes + 1);
    let total = 0;
    while (total < buffer.length) {
      const count = io.readSync(descriptor, buffer, total, buffer.length - total, total);
      if (!Number.isInteger(count) || count < 0) throw new Error('read');
      if (count === 0) break;
      total += count;
    }
    if (total === 0 || total > maxBytes) throw new Error('size');
    const openedAfterRead = io.fstatSync(descriptor);
    const pathAfterRead = io.lstatSync(file);
    if (!sameIdentity(opened, openedAfterRead) || !sameIdentity(opened, pathAfterRead) || total !== opened.size) throw new Error('race');
    return buffer.subarray(0, total);
  } finally {
    if (descriptor !== undefined) io.closeSync(descriptor);
  }
}

export function readSettingsJournal(file, { io = fs } = {}) {
  return projectSettingsJournal(secureRead(file, { io, maxBytes: MAX_BYTES, exactMode: false }));
}

function run(command, args, { spawn, maxBuffer }) {
  const result = spawn(command, args, {
    encoding: null, timeout: 15000, maxBuffer, stdio: ['ignore', 'pipe', 'ignore'],
  });
  if (result?.status !== 0 || result.signal || result.error || !Buffer.isBuffer(result.stdout)
      || !result.stdout.length || result.stdout.length > maxBuffer) throw new Error('command');
  return result.stdout;
}

function exactOwnedContainer(value, ownedUdid) {
  if (!path.isAbsolute(value) || path.resolve(value) !== value) return false;
  const pieces = value.split(path.sep).filter(Boolean);
  const devicesIndex = pieces.lastIndexOf('Devices');
  if (devicesIndex < 0 || pieces[devicesIndex + 1] !== ownedUdid) return false;
  const suffix = pieces.slice(devicesIndex + 2);
  return suffix.length === 5 && suffix[0] === 'data' && suffix[1] === 'Containers'
    && suffix[2] === 'Data' && suffix[3] === 'Application'
    && /^[0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12}$/iu.test(suffix[4]);
}

export function captureIosSettingsState(runRoot, nonce, { io = fs, spawn = spawnSync } = {}) {
  try {
    if (!/^[0-9a-f]{32,64}$/.test(nonce ?? '') || runRoot !== `/private/tmp/neryth-mobile-e2e.${nonce}`) throw new Error('ownership');
    const native = path.join(runRoot, 'native');
    const identityPath = path.join(native, 'simulator.json');
    validateOwnedDirectory(io, runRoot);
    validateOwnedDirectory(io, native);
    const identityBytes = secureRead(identityPath, { io, maxBytes: MAX_IDENTITY_BYTES, expectedMode: 0o600 });
    const identity = JSON.parse(identityBytes.toString('utf8'));
    verifyAutoFillIdentity(runRoot, nonce, identity);

    const inventoryBytes = run('xcrun', ['simctl', 'list', 'devices', '-j'], { spawn, maxBuffer: MAX_INVENTORY_BYTES });
    const inventory = JSON.parse(inventoryBytes.toString('utf8'));
    verifyAutoFillIdentity(runRoot, nonce, identity, inventory);

    const containerBytes = run('xcrun', ['simctl', 'get_app_container', identity.udid, 'com.neryth.cmms', 'data'], { spawn, maxBuffer: 4096 });
    const container = containerBytes.toString('utf8').replace(/\n$/u, '');
    if (container.includes('\n') || container.includes('\r') || !exactOwnedContainer(container, identity.udid)) throw new Error('container');
    validatePhysicalDirectories(io, container);
    const cache = path.join(container, 'Library', 'Caches');
    validatePhysicalDirectories(io, cache);
    validateOwnedCache(io, cache);
    const events = readSettingsJournal(path.join(cache, FILE), { io });
    return { schemaVersion: 1, event: 'ios_settings_state', status: 'CAPTURED', events };
  } catch { return unavailable(); }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const output = process.argv.length === 4 ? captureIosSettingsState(process.argv[2], process.argv[3]) : unavailable();
  process.stdout.write(`${JSON.stringify(output)}\n`);
}
