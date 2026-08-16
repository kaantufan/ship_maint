#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const contract = require('./lib/staging-gate-contract.cjs');

const INVENTORY_SCOPE = 'neryth-production-secret-digest-inventory';
const OUTPUT_SCOPE = 'neryth-production-credential-policy-input';
const SOURCE_IDENTITY = 'neryth-production-credential-digest-inventory-v1';
const SSH_PATH = '/usr/bin/ssh';
const SSH_ALIAS = 'neryth';
const SSH_ENDPOINT = 'kaan@86.105.4.3#strict-known-host';
const REMOTE_REPOSITORY_PATH = '/home/kaan/neryth';
const REMOTE_ENVIRONMENT_PATH = '/home/kaan/neryth/.env';
const REMOTE_GIT_PATH = '/usr/bin/git';
const REMOTE_PYTHON_PATH = '/usr/bin/python3';
const REMOTE_STATE_DIRECTORIES = Object.freeze([
  '/home/kaan/.local/state/neryth',
  '/home/nerythdeploy/.local/state/neryth',
]);
const MAX_STDOUT_BYTES = 64 * 1024;
const MAX_STDERR_BYTES = 8 * 1024;
const MAX_CAPTURE_AGE_MS = 5 * 60 * 1000;
const MAX_FUTURE_SKEW_MS = 60 * 1000;
const SHA40 = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

// Order is part of the remote and local canonical contract. URL-encoded aliases
// are decoded before hashing; a Sentry DSN contributes only its reusable public
// ingest key rather than a target-bearing URL.
const SECRET_SPECS = Object.freeze([
  Object.freeze({ name: 'POSTGRES_PASSWORD', decoder: 'literal', minimumBytes: 24, required: true }),
  Object.freeze({ name: 'POSTGRES_PASSWORD_URL', decoder: 'percent', minimumBytes: 24, required: false }),
  Object.freeze({ name: 'APP_DB_PASSWORD', decoder: 'literal', minimumBytes: 24, required: true }),
  Object.freeze({ name: 'APP_DB_PASSWORD_URL', decoder: 'percent', minimumBytes: 24, required: false }),
  Object.freeze({ name: 'JWT_SECRET', decoder: 'literal', minimumBytes: 32, required: true }),
  Object.freeze({ name: 'REDIS_PASSWORD', decoder: 'literal', minimumBytes: 24, required: true }),
  Object.freeze({ name: 'REDIS_PASSWORD_URL', decoder: 'percent', minimumBytes: 24, required: false }),
  Object.freeze({ name: 'OPENAI_API_KEY', decoder: 'literal', minimumBytes: 24, required: true }),
  Object.freeze({ name: 'ADMIN_JWT_SECRET', decoder: 'literal', minimumBytes: 32, required: true }),
  Object.freeze({ name: 'ADMIN_SESSION_HMAC_SECRET', decoder: 'literal', minimumBytes: 32, required: true }),
  Object.freeze({ name: 'SIGNED_URL_SECRET', decoder: 'literal', minimumBytes: 32, required: true }),
  Object.freeze({ name: 'SMTP_PASS', decoder: 'literal', minimumBytes: 24, required: true }),
  Object.freeze({ name: 'EMAIL_DELIVERY_CORRELATION_SECRET', decoder: 'literal', minimumBytes: 32, required: false }),
  Object.freeze({ name: 'EMAIL_DELIVERY_CORRELATION_SECRET_PREVIOUS', decoder: 'literal', minimumBytes: 32, required: false }),
  Object.freeze({ name: 'SENDGRID_INVITATION_SMTP_API_KEY', decoder: 'literal', minimumBytes: 24, required: false }),
  Object.freeze({ name: 'S3_ACCESS_KEY_ID', decoder: 'literal', minimumBytes: 16, required: true }),
  Object.freeze({ name: 'S3_SECRET_ACCESS_KEY', decoder: 'literal', minimumBytes: 24, required: true }),
  Object.freeze({ name: 'WHATSAPP_ACCESS_TOKEN', decoder: 'literal', minimumBytes: 24, required: false }),
  Object.freeze({ name: 'WHATSAPP_VERIFY_TOKEN', decoder: 'literal', minimumBytes: 24, required: false }),
  Object.freeze({ name: 'SENTRY_DSN', decoder: 'sentryPublicKey', minimumBytes: 24, required: false }),
  Object.freeze({ name: 'VITE_SENTRY_DSN', decoder: 'sentryPublicKey', minimumBytes: 24, required: false }),
  Object.freeze({ name: 'TURNSTILE_SECRET_KEY', decoder: 'literal', minimumBytes: 20, required: false }),
  Object.freeze({ name: 'DNS_API_TOKEN', decoder: 'literal', minimumBytes: 24, required: false }),
]);

function invariant(condition, message) {
  if (!condition) throw new contract.GuardError(message);
}

function hasExactKeys(value, keys) {
  return contract.hasExactKeys(value, keys);
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function exactTimestamp(value, label) {
  invariant(typeof value === 'string' && TIMESTAMP.test(value), `${label} is invalid`);
  const milliseconds = Date.parse(value);
  invariant(Number.isFinite(milliseconds)
    && new Date(milliseconds).toISOString().replace('.000Z', 'Z') === value,
  `${label} is invalid`);
  return milliseconds;
}

function productionRemoteConfiguration() {
  return Object.freeze({
    scope: INVENTORY_SCOPE,
    sshAlias: SSH_ALIAS,
    sshEndpoint: SSH_ENDPOINT,
    repositoryPath: REMOTE_REPOSITORY_PATH,
    environmentPath: REMOTE_ENVIRONMENT_PATH,
    stateDirectories: REMOTE_STATE_DIRECTORIES,
    gitPath: REMOTE_GIT_PATH,
    secretSpecs: SECRET_SPECS,
  });
}

function buildRemoteProgram(configuration = productionRemoteConfiguration()) {
  invariant(hasExactKeys(configuration, [
    'scope', 'sshAlias', 'sshEndpoint', 'repositoryPath', 'environmentPath',
    'stateDirectories', 'gitPath', 'secretSpecs',
  ]), 'remote inventory configuration is invalid');
  const encoded = Buffer.from(JSON.stringify(configuration), 'utf8').toString('base64');

  return Buffer.from(String.raw`import base64
import datetime
import hashlib
import json
import math
import os
import re
import stat
import subprocess
import sys
import urllib.parse

CONFIG = json.loads(base64.b64decode('${encoded}').decode('utf-8'))
SHA40 = re.compile(r'^[0-9a-f]{40}$')
KEY = re.compile(r'^[A-Z][A-Z0-9_]{0,127}$')
PLACEHOLDER = re.compile(r'(change.?me|replace.?me|placeholder|example|dummy|your[-_]|password|secret|todo|test)', re.I)
SECRETISH = re.compile(r'(?:^|_)(?:SECRET|PASSWORD|TOKEN|KEY|DSN|CREDENTIAL)(?:$|_)')
PUBLIC = re.compile(r'(?:^|_)(?:PUBLIC_KEY|SITE_KEY)(?:$|_)')
PERCENT_INVALID = re.compile(r'%(?![0-9A-Fa-f]{2})')

def fail():
    raise ValueError('invalid production inventory input')

def decode_quoted_double(text):
    out = []
    index = 0
    escapes = {'n': '\n', 'r': '\r', 't': '\t', '\\': '\\', '"': '"'}
    while index < len(text):
        char = text[index]
        if char != '\\':
            out.append(char)
            index += 1
            continue
        index += 1
        if index >= len(text) or text[index] not in escapes:
            fail()
        out.append(escapes[text[index]])
        index += 1
    return ''.join(out)

def decode_dotenv_value(raw):
    raw = raw.strip()
    if raw == '':
        return ''
    if raw[0] in ('"', "'"):
        quote = raw[0]
        escaped = False
        closing = None
        for index in range(1, len(raw)):
            char = raw[index]
            if quote == '"' and char == '\\' and not escaped:
                escaped = True
                continue
            if char == quote and not escaped:
                closing = index
                break
            escaped = False
        if closing is None:
            fail()
        suffix = raw[closing + 1:].strip()
        if suffix != '' and not suffix.startswith('#'):
            fail()
        inner = raw[1:closing]
        value = decode_quoted_double(inner) if quote == '"' else inner
    else:
        match = re.search(r'\s+#', raw)
        value = raw[:match.start()].rstrip() if match else raw
    if any(ord(char) < 0x20 or ord(char) == 0x7f for char in value):
        fail()
    if chr(96) in value or '$(' in value or ('$' + '{') in value:
        fail()
    return value

def same_file(left, right):
    fields = ('st_dev', 'st_ino', 'st_mode', 'st_uid', 'st_gid', 'st_nlink', 'st_size',
              'st_mtime_ns', 'st_ctime_ns')
    return all(getattr(left, field) == getattr(right, field) for field in fields)

def read_bound(path, maximum, exact_mode):
    if os.path.realpath(path) != path:
        fail()
    before = os.lstat(path)
    if (not stat.S_ISREG(before.st_mode) or stat.S_ISLNK(before.st_mode)
            or before.st_uid != os.getuid() or before.st_nlink != 1
            or stat.S_IMODE(before.st_mode) != exact_mode
            or before.st_size <= 0 or before.st_size > maximum):
        fail()
    flags = os.O_RDONLY
    if not hasattr(os, 'O_NOFOLLOW'):
        fail()
    flags |= os.O_NOFOLLOW
    descriptor = None
    try:
        descriptor = os.open(path, flags)
        opened = os.fstat(descriptor)
        if not same_file(before, opened):
            fail()
        chunks = []
        remaining = before.st_size + 1
        while remaining > 0:
            chunk = os.read(descriptor, min(remaining, 65536))
            if not chunk:
                break
            chunks.append(chunk)
            remaining -= len(chunk)
        after_read = os.fstat(descriptor)
    finally:
        if descriptor is not None:
            os.close(descriptor)
    after_path = os.lstat(path)
    raw = b''.join(chunks)
    if (len(raw) != before.st_size or not same_file(opened, after_read)
            or not same_file(after_read, after_path) or os.path.realpath(path) != path):
        fail()
    return raw

def parse_dotenv(path):
    raw = read_bound(path, 262144, 0o600)
    if b'\x00' in raw:
        fail()
    try:
        text = raw.decode('utf-8')
    except UnicodeDecodeError:
        fail()
    values = {}
    for line in text.splitlines():
        stripped = line.strip()
        if stripped == '' or stripped.startswith('#'):
            continue
        if stripped.startswith('export '):
            fail()
        if '=' not in line:
            fail()
        name, raw_value = line.split('=', 1)
        name = name.strip()
        if not KEY.fullmatch(name) or name in values:
            fail()
        values[name] = decode_dotenv_value(raw_value)
    return values

def decode_material(value, decoder):
    if decoder == 'literal':
        return value
    if decoder == 'percent':
        if PERCENT_INVALID.search(value):
            fail()
        return urllib.parse.unquote(value, encoding='utf-8', errors='strict')
    if decoder == 'sentryPublicKey':
        try:
            parsed = urllib.parse.urlsplit(value)
        except ValueError:
            fail()
        if parsed.scheme != 'https' or not parsed.hostname or not parsed.username or parsed.password:
            fail()
        return urllib.parse.unquote(parsed.username, encoding='utf-8', errors='strict')
    fail()

def strong_material(value, minimum):
    try:
        raw = value.encode('utf-8')
    except UnicodeEncodeError:
        fail()
    if len(raw) < minimum or len(raw) > 4096 or any(byte < 0x21 or byte > 0x7e for byte in raw):
        fail()
    if PLACEHOLDER.search(value) or len(set(raw)) < 8:
        fail()
    counts = {}
    for byte in raw:
        counts[byte] = counts.get(byte, 0) + 1
    entropy = -sum((count / len(raw)) * math.log2(count / len(raw)) for count in counts.values())
    if entropy < 3.0:
        fail()
    return raw

def exact_sha(command):
    result = subprocess.run(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, env={'LANG': 'C', 'LC_ALL': 'C',
                            'PATH': '/usr/bin:/bin', 'TZ': 'UTC'}, timeout=10, check=False)
    if result.returncode != 0:
        fail()
    try:
        value = result.stdout.decode('ascii').strip()
    except UnicodeDecodeError:
        fail()
    if not SHA40.fullmatch(value):
        fail()
    return value

def read_marker(values):
    selected = values.get('NERYTH_STATE_DIR', CONFIG['stateDirectories'][0])
    if selected not in CONFIG['stateDirectories']:
        fail()
    marker = selected + '/deployed-sha'
    raw = read_bound(marker, 128, 0o600)
    try:
        value = raw.decode('ascii').strip()
    except UnicodeDecodeError:
        fail()
    if not SHA40.fullmatch(value):
        fail()
    return marker, value

def main():
    values = parse_dotenv(CONFIG['environmentPath'])
    allowed = {item['name'] for item in CONFIG['secretSpecs']}
    for name, value in values.items():
        if value and SECRETISH.search(name) and not PUBLIC.search(name) and name not in allowed:
            fail()
    inventory = []
    for item in CONFIG['secretSpecs']:
        configured = values.get(item['name'], '')
        if configured == '':
            if item['required']:
                fail()
            continue
        material = decode_material(configured, item['decoder'])
        raw = strong_material(material, item['minimumBytes'])
        inventory.append({'name': item['name'], 'sha256': hashlib.sha256(raw).hexdigest()})
    if not inventory:
        fail()
    marker_path, deployed_marker = read_marker(values)
    server_head = exact_sha([CONFIG['gitPath'], '-C', CONFIG['repositoryPath'],
                             'rev-parse', '--verify', 'HEAD^{commit}'])
    captured_at = datetime.datetime.now(datetime.timezone.utc).replace(
        microsecond=0).isoformat().replace('+00:00', 'Z')
    output = {
        'schemaVersion': 1,
        'scope': CONFIG['scope'],
        'source': {
            'sshAlias': CONFIG['sshAlias'],
            'hostIdentity': CONFIG['sshEndpoint'],
            'repositoryPath': CONFIG['repositoryPath'],
            'environmentPath': CONFIG['environmentPath'],
            'deployedMarkerPath': marker_path,
        },
        'release': {'serverHead': server_head, 'deployedMarker': deployed_marker},
        'capturedAt': captured_at,
        'inventory': inventory,
    }
    sys.stdout.buffer.write((json.dumps(output, separators=(',', ':'), ensure_ascii=True) + '\n').encode('ascii'))

try:
    main()
except BaseException:
    sys.stderr.write('PRODUCTION_SECRET_INVENTORY_REMOTE_INVALID\n')
    sys.exit(1)
`, 'utf8');
}

function sshArguments() {
  return Object.freeze([
    '-T',
    '-o', 'BatchMode=yes',
    '-o', 'CheckHostIP=yes',
    '-o', 'ClearAllForwardings=yes',
    '-o', 'ConnectionAttempts=1',
    '-o', 'ConnectTimeout=15',
    '-o', 'ControlMaster=no',
    '-o', 'ControlPath=none',
    '-o', 'ExitOnForwardFailure=yes',
    '-o', 'HostName=86.105.4.3',
    '-o', 'IdentitiesOnly=yes',
    '-o', 'KbdInteractiveAuthentication=no',
    '-o', 'LogLevel=ERROR',
    '-o', 'NumberOfPasswordPrompts=0',
    '-o', 'PasswordAuthentication=no',
    '-o', 'PermitLocalCommand=no',
    '-o', 'RequestTTY=no',
    '-o', 'StrictHostKeyChecking=yes',
    '-o', 'UpdateHostKeys=no',
    '-o', 'User=kaan',
    SSH_ALIAS,
    `/usr/bin/env -i LANG=C LC_ALL=C PATH=/usr/bin:/bin TZ=UTC ${REMOTE_PYTHON_PATH} -`,
  ]);
}

function defaultAttestSshBinary(sshPath) {
  invariant(sshPath === SSH_PATH, 'production inventory SSH executable is not reviewed');
  return contract.readBoundFile(sshPath, {
    label: 'production inventory SSH executable', maxBytes: 8 * 1024 * 1024,
    mode: null, executable: true, ownerUid: 0, ancestorOwnerUid: 0,
  });
}

function runRemoteInventory(dependencies = {}) {
  const sshPath = dependencies.sshPath || SSH_PATH;
  const attest = dependencies.attestSshBinary || defaultAttestSshBinary;
  const reattest = dependencies.reattestBoundFile || contract.reattestBoundFile;
  const runner = dependencies.runSsh || spawnSync;
  const binding = attest(sshPath);
  invariant(binding && binding.path === sshPath, 'production inventory SSH attestation is invalid');
  reattest(binding);
  let result;
  try {
    result = runner(binding.path, sshArguments(), {
      input: buildRemoteProgram(),
      encoding: null,
      env: { LANG: 'C', LC_ALL: 'C', PATH: '/usr/bin:/bin', TZ: 'UTC' },
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
      timeout: 30_000,
      maxBuffer: MAX_STDOUT_BYTES + MAX_STDERR_BYTES,
      windowsHide: true,
    });
  } catch {
    throw new contract.GuardError('production secret inventory SSH command failed closed');
  }
  reattest(binding);
  invariant(result && !result.error && result.status === 0 && result.signal === null,
    'production secret inventory SSH command failed closed');
  invariant(Buffer.isBuffer(result.stdout) && result.stdout.length > 0
    && result.stdout.length <= MAX_STDOUT_BYTES,
  'production secret inventory SSH stdout is invalid');
  invariant(Buffer.isBuffer(result.stderr) && result.stderr.length === 0
    && result.stderr.length <= MAX_STDERR_BYTES,
  'production secret inventory SSH emitted unexpected diagnostics');
  let transported;
  try { transported = JSON.parse(result.stdout.toString('utf8')); }
  catch { throw new contract.GuardError('production secret inventory SSH stdout is invalid'); }
  invariant(result.stdout.equals(contract.canonicalBytes(transported))
    && hasExactKeys(transported, [
      'schemaVersion', 'scope', 'source', 'release', 'capturedAt', 'inventory',
    ]), 'production secret inventory SSH stdout is invalid');
  return Buffer.from(result.stdout);
}

function validateRemoteInventory(bytes, expectedSourceSha, nowMs = Date.now()) {
  invariant(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= MAX_STDOUT_BYTES,
    'production secret inventory bytes are outside the safe bound');
  invariant(SHA40.test(expectedSourceSha), 'expected production source SHA is invalid');
  let value;
  try { value = JSON.parse(bytes.toString('utf8')); }
  catch { throw new contract.GuardError('production secret inventory JSON is invalid'); }
  invariant(bytes.equals(contract.canonicalBytes(value)),
    'production secret inventory output is not canonical');
  invariant(hasExactKeys(value, [
    'schemaVersion', 'scope', 'source', 'release', 'capturedAt', 'inventory',
  ]) && value.schemaVersion === 1 && value.scope === INVENTORY_SCOPE,
  'production secret inventory schema is invalid');
  invariant(hasExactKeys(value.source, [
    'sshAlias', 'hostIdentity', 'repositoryPath', 'environmentPath', 'deployedMarkerPath',
  ]) && value.source.sshAlias === SSH_ALIAS
    && value.source.hostIdentity === SSH_ENDPOINT
    && value.source.repositoryPath === REMOTE_REPOSITORY_PATH
    && value.source.environmentPath === REMOTE_ENVIRONMENT_PATH
    && REMOTE_STATE_DIRECTORIES.some((directory) => value.source.deployedMarkerPath === `${directory}/deployed-sha`),
  'production secret inventory source identity is invalid');
  invariant(hasExactKeys(value.release, ['serverHead', 'deployedMarker'])
    && value.release.serverHead === expectedSourceSha
    && value.release.deployedMarker === expectedSourceSha,
  'production source HEAD and deployed marker do not match the immutable expected SHA');
  const capturedAtMs = exactTimestamp(value.capturedAt, 'production inventory capturedAt');
  invariant(Number.isFinite(nowMs)
    && capturedAtMs <= nowMs + MAX_FUTURE_SKEW_MS
    && nowMs - capturedAtMs <= MAX_CAPTURE_AGE_MS,
  'production secret inventory capture is stale or future-dated');
  invariant(Array.isArray(value.inventory) && value.inventory.length > 0
    && value.inventory.length <= SECRET_SPECS.length,
  'production secret inventory entries are invalid');
  const indexByName = new Map(SECRET_SPECS.map((item, index) => [item.name, index]));
  let previousIndex = -1;
  const names = new Set();
  for (const entry of value.inventory) {
    invariant(hasExactKeys(entry, ['name', 'sha256'])
      && indexByName.has(entry.name) && SHA256.test(entry.sha256),
    'production secret inventory entry is invalid');
    const index = indexByName.get(entry.name);
    invariant(index > previousIndex && !names.has(entry.name),
      'production secret inventory order or uniqueness is invalid');
    previousIndex = index;
    names.add(entry.name);
  }
  return Object.freeze(value);
}

function policyFromInventory(inventory) {
  const globalDigests = [...new Set(inventory.inventory.map((entry) => entry.sha256))].sort();
  invariant(globalDigests.length > 0, 'production forbidden credential digest set is empty');
  const roles = {};
  for (const role of contract.CREDENTIAL_ROLE_KEYS) {
    roles[role] = { active: [...globalDigests], previous: [], overlap: [] };
  }
  const policy = {
    schemaVersion: 4,
    scope: contract.CREDENTIAL_POLICY_SCOPE,
    roles,
  };
  contract.validateCredentialPolicy(policy);
  return Object.freeze({ value: policy, bytes: contract.canonicalBytes(policy), globalDigests });
}

function snapshotIdFor(inventoryBytes, capturedAt) {
  const compact = capturedAt.replace(/[-:]/g, '');
  return `production-${compact}-${sha256(inventoryBytes).slice(0, 16)}`;
}

function collectProductionSecretInventory({ expectedSourceSha }, dependencies = {}) {
  invariant(hasExactKeys({ expectedSourceSha }, ['expectedSourceSha']) && SHA40.test(expectedSourceSha),
    'expected production source SHA is invalid');
  const nowMs = Object.prototype.hasOwnProperty.call(dependencies, 'nowMs')
    ? dependencies.nowMs : Date.now();
  const remoteBytes = dependencies.remoteBytes
    ? Buffer.from(dependencies.remoteBytes)
    : runRemoteInventory(dependencies);
  const inventory = validateRemoteInventory(remoteBytes, expectedSourceSha, nowMs);
  const policy = policyFromInventory(inventory);
  const inventorySha256 = sha256(remoteBytes);
  const snapshotId = snapshotIdFor(remoteBytes, inventory.capturedAt);
  return Object.freeze({
    sourceIdentity: SOURCE_IDENTITY,
    snapshotId,
    capturedAt: inventory.capturedAt,
    inventory,
    inventoryBytes: Buffer.from(remoteBytes),
    inventorySha256,
    policy: policy.value,
    policyBytes: policy.bytes,
    policySha256: sha256(policy.bytes),
  });
}

function cliValue(result) {
  return {
    schemaVersion: 1,
    scope: OUTPUT_SCOPE,
    sourceIdentity: result.sourceIdentity,
    snapshotId: result.snapshotId,
    capturedAt: result.capturedAt,
    inventorySha256: result.inventorySha256,
    policySha256: result.policySha256,
    inventory: result.inventory,
    policy: result.policy,
  };
}

function runCli(argv = process.argv.slice(2), dependencies = {}) {
  invariant(Array.isArray(argv) && argv.length === 2 && argv[0] === 'collect'
    && SHA40.test(argv[1]),
  'usage: staging-production-secret-inventory.cjs collect <exact-40-character-source-sha>');
  const result = collectProductionSecretInventory({ expectedSourceSha: argv[1] }, dependencies);
  const output = contract.canonicalBytes(cliValue(result));
  const write = dependencies.writeStdout || ((bytes) => process.stdout.write(bytes));
  write(output);
  return result;
}

if (require.main === module) {
  try { runCli(); }
  catch (error) {
    process.stderr.write(`PRODUCTION_SECRET_INVENTORY_INVALID: ${error instanceof Error ? error.message : 'unknown failure'}\n`);
    process.exit(error?.exitCode || 1);
  }
}

module.exports = {
  INVENTORY_SCOPE,
  MAX_CAPTURE_AGE_MS,
  MAX_FUTURE_SKEW_MS,
  OUTPUT_SCOPE,
  REMOTE_ENVIRONMENT_PATH,
  REMOTE_REPOSITORY_PATH,
  REMOTE_STATE_DIRECTORIES,
  SECRET_SPECS,
  SOURCE_IDENTITY,
  SSH_ALIAS,
  SSH_ENDPOINT,
  SSH_PATH,
  buildRemoteProgram,
  cliValue,
  collectProductionSecretInventory,
  policyFromInventory,
  productionRemoteConfiguration,
  runCli,
  runRemoteInventory,
  snapshotIdFor,
  sshArguments,
  validateRemoteInventory,
};
