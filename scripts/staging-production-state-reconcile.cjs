#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const contract = require('./lib/staging-gate-contract.cjs');

const AUDIT_SCOPE = 'neryth-production-state-reconciliation-audit';
const PLAN_SCOPE = 'neryth-production-state-reconciliation-plan';
const ACTION_TOKEN_SCOPE = 'neryth-production-state-reconciliation-action-token';
const APPLY_SCOPE = 'neryth-production-state-reconciliation-apply';
const RECEIPT_SCOPE = 'neryth-production-state-reconciliation-receipt';
const ACTION = 'repair-deployed-marker-only';
const SSH_PATH = '/usr/bin/ssh';
const SSH_ALIAS = 'neryth';
const SSH_ENDPOINT = 'kaan@86.105.4.3#strict-known-host';
const REMOTE_REPOSITORY_PATH = '/home/kaan/neryth';
const REMOTE_COMPOSE_PATH = '/home/kaan/neryth/docker-compose.prod.yml';
const REMOTE_STATE_DIRECTORY = '/home/kaan/.local/state/neryth';
const REMOTE_MARKER_PATH = `${REMOTE_STATE_DIRECTORY}/deployed-sha`;
const REMOTE_RELEASE_MANIFEST_PATH = `${REMOTE_STATE_DIRECTORY}/release-image-digests.json`;
const REMOTE_GIT_PATH = '/usr/bin/git';
const REMOTE_DOCKER_PATH = '/usr/bin/docker';
const REMOTE_PYTHON_PATH = '/usr/bin/python3';
const REMOTE_DEPLOY_LOCK_PATH = '/tmp/neryth-deploy.lock';
const SHA40 = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const IMAGE_ID = /^sha256:[0-9a-f]{64}$/;
const CONTAINER_ID = /^[0-9a-f]{64}$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const MAX_AUDIT_BYTES = 128 * 1024;
const MAX_APPLY_BYTES = 16 * 1024;
const MAX_PLAN_BYTES = 256 * 1024;
const MAX_TOKEN_BYTES = 8 * 1024;
const MAX_AUDIT_AGE_MS = 5 * 60 * 1000;
const MAX_PLAN_AGE_MS = 15 * 60 * 1000;
const MAX_TOKEN_AGE_MS = 5 * 60 * 1000;
const MAX_FUTURE_SKEW_MS = 60 * 1000;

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

function nowTimestamp(nowMs) {
  invariant(Number.isFinite(nowMs), 'reconciliation clock is invalid');
  return new Date(Math.floor(nowMs / 1000) * 1000).toISOString().replace('.000Z', 'Z');
}

function productionRemoteConfiguration(expectedSourceSha) {
  invariant(SHA40.test(expectedSourceSha), 'expected production source SHA is invalid');
  return Object.freeze({
    auditScope: AUDIT_SCOPE,
    applyScope: APPLY_SCOPE,
    action: ACTION,
    expectedSourceSha,
    sshAlias: SSH_ALIAS,
    hostIdentity: SSH_ENDPOINT,
    repositoryPath: REMOTE_REPOSITORY_PATH,
    composePath: REMOTE_COMPOSE_PATH,
    stateDirectory: REMOTE_STATE_DIRECTORY,
    markerPath: REMOTE_MARKER_PATH,
    releaseManifestPath: REMOTE_RELEASE_MANIFEST_PATH,
    deployLockPath: REMOTE_DEPLOY_LOCK_PATH,
    gitPath: REMOTE_GIT_PATH,
    dockerPath: REMOTE_DOCKER_PATH,
  });
}

function remoteCommonSource(configuration) {
  const encoded = Buffer.from(JSON.stringify(configuration), 'utf8').toString('base64');
  return String.raw`import base64
import ctypes
import datetime
import fcntl
import hashlib
import json
import os
import re
import stat
import subprocess
import sys

CONFIG = json.loads(base64.b64decode('${encoded}').decode('utf-8'))
SHA40 = re.compile(r'^[0-9a-f]{40}$')
IMAGE_ID = re.compile(r'^sha256:[0-9a-f]{64}$')
CONTAINER_ID = re.compile(r'^[0-9a-f]{64}$')
SAFE_IMAGE_REF = re.compile(r'^[A-Za-z0-9][A-Za-z0-9._/@:+-]{0,254}$')
ENV = {'LANG': 'C', 'LC_ALL': 'C', 'PATH': '/usr/bin:/bin', 'TZ': 'UTC'}
SERVICES = ('backend', 'worker', 'frontend')

def fail():
    raise ValueError('invalid production reconciliation state')

def canonical(value):
    return (json.dumps(value, separators=(',', ':'),
                       ensure_ascii=True) + '\n').encode('ascii')

def same_file(left, right):
    fields = ('st_dev', 'st_ino', 'st_mode', 'st_uid', 'st_gid', 'st_nlink',
              'st_size', 'st_mtime_ns', 'st_ctime_ns')
    return all(getattr(left, field) == getattr(right, field) for field in fields)

def require_directory(path, exact_mode):
    if os.path.realpath(path) != path:
        fail()
    before = os.lstat(path)
    if (not stat.S_ISDIR(before.st_mode) or stat.S_ISLNK(before.st_mode)
            or before.st_uid != os.getuid()
            or stat.S_IMODE(before.st_mode) != exact_mode):
        fail()
    descriptor = os.open(path, os.O_RDONLY | getattr(os, 'O_DIRECTORY', 0)
                         | getattr(os, 'O_NOFOLLOW', 0))
    try:
        opened = os.fstat(descriptor)
        if not same_file(before, opened):
            fail()
    finally:
        os.close(descriptor)

def read_bound(path, maximum, exact_mode, owner_uid):
    if os.path.realpath(path) != path or not hasattr(os, 'O_NOFOLLOW'):
        fail()
    before = os.lstat(path)
    if (not stat.S_ISREG(before.st_mode) or stat.S_ISLNK(before.st_mode)
            or before.st_uid != owner_uid or before.st_nlink != 1
            or stat.S_IMODE(before.st_mode) != exact_mode
            or before.st_size <= 0 or before.st_size > maximum):
        fail()
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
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
        os.close(descriptor)
    after_path = os.lstat(path)
    raw = b''.join(chunks)
    if (len(raw) != before.st_size or not same_file(opened, after_read)
            or not same_file(after_read, after_path) or os.path.realpath(path) != path):
        fail()
    return raw

def run(command, maximum=2097152):
    result = subprocess.run(command, stdin=subprocess.DEVNULL,
                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                            env=ENV, timeout=20, check=False)
    if result.returncode != 0 or len(result.stdout) == 0 or len(result.stdout) > maximum:
        fail()
    return result.stdout

def exact_head():
    try:
        value = run([CONFIG['gitPath'], '-C', CONFIG['repositoryPath'],
                     'rev-parse', '--verify', 'HEAD^{commit}'], 128).decode('ascii').strip()
    except (UnicodeDecodeError, ValueError):
        fail()
    if not SHA40.fullmatch(value) or value != CONFIG['expectedSourceSha']:
        fail()
    return value

def marker_state():
    marker = CONFIG['markerPath']
    try:
        os.lstat(marker)
    except FileNotFoundError:
        if os.path.lexists(marker):
            fail()
        return {'status': 'absent', 'sha': None}
    raw = read_bound(marker, 128, 0o600, os.getuid())
    try:
        value = raw.decode('ascii').strip()
    except UnicodeDecodeError:
        fail()
    if not SHA40.fullmatch(value) or value != CONFIG['expectedSourceSha']:
        fail()
    return {'status': 'exact', 'sha': value}

def release_manifest():
    raw = read_bound(CONFIG['releaseManifestPath'], 16384, 0o600, os.getuid())
    try:
        value = json.loads(raw.decode('utf-8'))
    except (UnicodeDecodeError, json.JSONDecodeError):
        fail()
    if (not isinstance(value, dict) or set(value) != {'version', 'sha', 'images'}
            or value.get('version') != 1 or value.get('sha') != CONFIG['expectedSourceSha']
            or not isinstance(value.get('images'), dict)
            or set(value['images']) != set(SERVICES)):
        fail()
    for service in SERVICES:
        if not isinstance(value['images'][service], str) or not IMAGE_ID.fullmatch(value['images'][service]):
            fail()
    if value['images']['backend'] != value['images']['worker']:
        fail()
    return raw, value

def resolved_compose_images():
    raw = run([CONFIG['dockerPath'], 'compose', '--project-directory',
               CONFIG['repositoryPath'], '-f', CONFIG['composePath'],
               'config', '--format', 'json'])
    try:
        value = json.loads(raw.decode('utf-8'))
    except (UnicodeDecodeError, json.JSONDecodeError):
        fail()
    if not isinstance(value, dict) or not isinstance(value.get('services'), dict):
        fail()
    output = {}
    for service in SERVICES:
        entry = value['services'].get(service)
        image = entry.get('image') if isinstance(entry, dict) else None
        if not isinstance(image, str) or not SAFE_IMAGE_REF.fullmatch(image):
            fail()
        output[service] = image
    return hashlib.sha256(raw).hexdigest(), output

def one_environment_value(entries, name):
    prefix = name + '='
    values = [item[len(prefix):] for item in entries
              if isinstance(item, str) and item.startswith(prefix)]
    if len(values) != 1:
        fail()
    return values[0]

def inspect_runtime(service, image_ref, expected_image):
    container_id = run([CONFIG['dockerPath'], 'compose', '--project-directory',
                        CONFIG['repositoryPath'], '-f', CONFIG['composePath'],
                        'ps', '--all', '-q', service], 256).decode('ascii').strip()
    if not CONTAINER_ID.fullmatch(container_id):
        fail()
    try:
        containers = json.loads(run([CONFIG['dockerPath'], 'container', 'inspect', container_id]).decode('utf-8'))
        images = json.loads(run([CONFIG['dockerPath'], 'image', 'inspect', expected_image]).decode('utf-8'))
        resolved = json.loads(run([CONFIG['dockerPath'], 'image', 'inspect', image_ref]).decode('utf-8'))
    except (UnicodeDecodeError, json.JSONDecodeError):
        fail()
    if len(containers) != 1 or len(images) != 1 or len(resolved) != 1:
        fail()
    container = containers[0]
    image = images[0]
    resolved_image = resolved[0]
    actual_image = container.get('Image')
    if actual_image != expected_image or resolved_image.get('Id') != expected_image or image.get('Id') != expected_image:
        fail()
    labels = image.get('Config', {}).get('Labels') or {}
    if labels.get('org.opencontainers.image.revision') != CONFIG['expectedSourceSha']:
        fail()
    container_labels = container.get('Config', {}).get('Labels') or {}
    if container_labels.get('com.docker.compose.service') != service:
        fail()
    platform = {'os': image.get('Os'), 'architecture': image.get('Architecture'),
                'variant': image.get('Variant') or ''}
    if platform != {'os': 'linux', 'architecture': 'amd64', 'variant': ''}:
        fail()
    state = container.get('State') or {}
    state_status = state.get('Status')
    exit_code = state.get('ExitCode')
    health_value = state.get('Health')
    health = health_value.get('Status') if isinstance(health_value, dict) else None
    restart_policy = container.get('HostConfig', {}).get('RestartPolicy', {}).get('Name')
    if restart_policy != 'always':
        fail()
    if service == 'backend':
        if state_status != 'running' or health != 'healthy' or exit_code != 0:
            fail()
    elif service == 'frontend':
        if state_status != 'running' or health is not None or exit_code != 0:
            fail()
    elif not ((state_status == 'exited' and exit_code == 0)
              or (state_status == 'running' and health == 'healthy' and exit_code == 0)):
        fail()
    environment = container.get('Config', {}).get('Env') or []
    cutover = None
    if service in ('backend', 'worker'):
        write_mode = one_environment_value(environment, 'CUTOVER_WRITE_MODE')
        commissioning = one_environment_value(environment, 'CUTOVER_CONTROL_PLANE_COMMISSIONING')
        if write_mode != 'blocked' or commissioning != 'false':
            fail()
        cutover = {'writeMode': write_mode,
                   'controlPlaneCommissioning': commissioning,
                   'quiesced': True}
    return {
        'containerId': container_id,
        'composeImage': image_ref,
        'imageId': actual_image,
        'platform': platform,
        'sourceRevision': labels['org.opencontainers.image.revision'],
        'state': {'status': state_status, 'health': health, 'exitCode': exit_code,
                  'restartPolicy': restart_policy},
        'cutover': cutover,
    }

def collect_identity():
    require_directory(CONFIG['repositoryPath'], 0o755)
    require_directory(CONFIG['stateDirectory'], 0o700)
    compose_raw = read_bound(CONFIG['composePath'], 1048576, 0o644, os.getuid())
    head = exact_head()
    marker = marker_state()
    manifest_raw, manifest = release_manifest()
    resolved_sha256, resolved = resolved_compose_images()
    runtime = {}
    for service in SERVICES:
        runtime[service] = inspect_runtime(service, resolved[service], manifest['images'][service])
    return {
        'source': {
            'sshAlias': CONFIG['sshAlias'],
            'hostIdentity': CONFIG['hostIdentity'],
            'repositoryPath': CONFIG['repositoryPath'],
            'composePath': CONFIG['composePath'],
            'stateDirectory': CONFIG['stateDirectory'],
            'markerPath': CONFIG['markerPath'],
            'releaseManifestPath': CONFIG['releaseManifestPath'],
        },
        'release': {
            'repositoryHead': head,
            'marker': marker,
            'composeSha256': hashlib.sha256(compose_raw).hexdigest(),
            'resolvedComposeSha256': resolved_sha256,
            'releaseManifestSha256': hashlib.sha256(manifest_raw).hexdigest(),
            'releaseManifest': manifest,
        },
        'runtime': runtime,
    }

def captured_at():
    return datetime.datetime.now(datetime.timezone.utc).replace(
        microsecond=0).isoformat().replace('+00:00', 'Z')
`;
}

function buildAuditRemoteProgram(configuration) {
  return Buffer.from(`${remoteCommonSource(configuration)}
def main():
    identity = collect_identity()
    output = {'schemaVersion': 1, 'scope': CONFIG['auditScope'],
              'capturedAt': captured_at(), 'identity': identity}
    sys.stdout.buffer.write(canonical(output))

try:
    main()
except BaseException:
    sys.stderr.write('PRODUCTION_STATE_RECONCILIATION_REMOTE_INVALID\\n')
    sys.exit(1)
`, 'utf8');
}

function buildApplyRemoteProgram(configuration, expectedIdentity) {
  const expectedEncoded = Buffer.from(JSON.stringify(expectedIdentity), 'utf8').toString('base64');
  return Buffer.from(`${remoteCommonSource(configuration)}
EXPECTED_IDENTITY = json.loads(base64.b64decode('${expectedEncoded}').decode('utf-8'))

def write_marker_no_replace():
    if not hasattr(os, 'O_NOFOLLOW'):
        fail()
    state_fd = os.open(CONFIG['stateDirectory'], os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    temporary_name = '.deployed-sha.reconcile.' + os.urandom(16).hex()
    descriptor = None
    created = False
    try:
        descriptor = os.open(temporary_name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                             0o600, dir_fd=state_fd)
        created = True
        raw = (CONFIG['expectedSourceSha'] + '\\n').encode('ascii')
        written = 0
        while written < len(raw):
            count = os.write(descriptor, raw[written:])
            if count <= 0:
                fail()
            written += count
        os.fchmod(descriptor, 0o600)
        os.fsync(descriptor)
        opened = os.fstat(descriptor)
        if (not stat.S_ISREG(opened.st_mode) or opened.st_uid != os.getuid()
                or opened.st_nlink != 1 or stat.S_IMODE(opened.st_mode) != 0o600
                or opened.st_size != len(raw)):
            fail()
        os.close(descriptor)
        descriptor = None
        libc = ctypes.CDLL(None, use_errno=True)
        renameat2 = getattr(libc, 'renameat2', None)
        if renameat2 is not None:
            renameat2.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int,
                                  ctypes.c_char_p, ctypes.c_uint]
            renameat2.restype = ctypes.c_int
            result = renameat2(state_fd, temporary_name.encode('ascii'), state_fd,
                               b'deployed-sha', 1)
        else:
            # Darwin test hosts expose the same atomic no-replace property as
            # renameatx_np(RENAME_EXCL). Production Linux must use renameat2.
            if sys.platform != 'darwin':
                fail()
            renameatx_np = getattr(libc, 'renameatx_np', None)
            if renameatx_np is None:
                fail()
            renameatx_np.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int,
                                     ctypes.c_char_p, ctypes.c_uint]
            renameatx_np.restype = ctypes.c_int
            result = renameatx_np(state_fd, temporary_name.encode('ascii'), state_fd,
                                  b'deployed-sha', 4)
        if result != 0:
            fail()
        created = False
        os.fsync(state_fd)
    finally:
        if descriptor is not None:
            os.close(descriptor)
        if created:
            try:
                os.unlink(temporary_name, dir_fd=state_fd)
                os.fsync(state_fd)
            except OSError:
                pass
        os.close(state_fd)

def main():
    # The lock must already have been established by the reviewed deploy
    # system. Reconciliation is not allowed to create any remote object other
    # than its same-directory marker staging inode and final marker.
    lock = os.open(CONFIG['deployLockPath'], os.O_RDWR | os.O_NOFOLLOW)
    try:
        lock_stat = os.fstat(lock)
        if (not stat.S_ISREG(lock_stat.st_mode) or lock_stat.st_uid != os.getuid()
                or lock_stat.st_nlink != 1 or stat.S_IMODE(lock_stat.st_mode) != 0o600):
            fail()
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        lock_path_stat = os.lstat(CONFIG['deployLockPath'])
        if (not same_file(lock_stat, lock_path_stat)
                or os.path.realpath(CONFIG['deployLockPath']) != CONFIG['deployLockPath']):
            fail()
        identity = collect_identity()
        if canonical(identity) != canonical(EXPECTED_IDENTITY):
            fail()
        # A trusted deploy holds the same inode lock. Re-read every release and
        # runtime binding once more immediately before the only mutation so an
        # autonomous container restart or same-UID path swap cannot hide in the
        # audit/apply gap.
        immediate_identity = collect_identity()
        immediate_lock_stat = os.lstat(CONFIG['deployLockPath'])
        if (canonical(immediate_identity) != canonical(identity)
                or not same_file(lock_stat, immediate_lock_stat)):
            fail()
        marker = identity['release']['marker']
        if marker != {'status': 'absent', 'sha': None}:
            if marker == {'status': 'exact', 'sha': CONFIG['expectedSourceSha']}:
                action = 'already-exact'
            else:
                fail()
        else:
            write_marker_no_replace()
            if marker_state() != {'status': 'exact', 'sha': CONFIG['expectedSourceSha']}:
                fail()
            action = 'created'
        output = {'schemaVersion': 1, 'scope': CONFIG['applyScope'],
                  'action': CONFIG['action'], 'sourceSha': CONFIG['expectedSourceSha'],
                  'preIdentitySha256': hashlib.sha256(canonical(identity)).hexdigest(),
                  'markerAction': action, 'appliedAt': captured_at()}
        sys.stdout.buffer.write(canonical(output))
    finally:
        os.close(lock)

try:
    main()
except BaseException:
    sys.stderr.write('PRODUCTION_STATE_RECONCILIATION_REMOTE_APPLY_INVALID\\n')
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
  invariant(sshPath === SSH_PATH, 'production reconciliation SSH executable is not reviewed');
  return contract.readBoundFile(sshPath, {
    label: 'production reconciliation SSH executable', maxBytes: 8 * 1024 * 1024,
    mode: null, executable: true, ownerUid: 0, ancestorOwnerUid: 0,
  });
}

function runRemoteProgram(program, maximum, label, dependencies = {}) {
  invariant(Buffer.isBuffer(program) && program.length > 0 && program.length <= 512 * 1024,
    `${label} remote program is invalid`);
  const sshPath = dependencies.sshPath || SSH_PATH;
  const attest = dependencies.attestSshBinary || defaultAttestSshBinary;
  const reattest = dependencies.reattestBoundFile || contract.reattestBoundFile;
  const runner = dependencies.runSsh || spawnSync;
  const binding = attest(sshPath);
  invariant(binding && binding.path === sshPath, `${label} SSH attestation is invalid`);
  reattest(binding);
  let result;
  try {
    result = runner(binding.path, sshArguments(), {
      input: program,
      encoding: null,
      env: { LANG: 'C', LC_ALL: 'C', PATH: '/usr/bin:/bin', TZ: 'UTC' },
      stdio: ['pipe', 'pipe', 'pipe'], shell: false, timeout: 60_000,
      maxBuffer: maximum + 8 * 1024, windowsHide: true,
    });
  } catch {
    throw new contract.GuardError(`${label} SSH command failed closed`);
  }
  reattest(binding);
  invariant(result && !result.error && result.status === 0 && result.signal === null,
    `${label} SSH command failed closed`);
  invariant(Buffer.isBuffer(result.stdout) && result.stdout.length > 0
    && result.stdout.length <= maximum, `${label} SSH stdout is invalid`);
  invariant(Buffer.isBuffer(result.stderr) && result.stderr.length === 0,
    `${label} SSH emitted unexpected diagnostics`);
  return Buffer.from(result.stdout);
}

function runRemoteAudit(expectedSourceSha, dependencies = {}) {
  return runRemoteProgram(
    buildAuditRemoteProgram(productionRemoteConfiguration(expectedSourceSha)),
    MAX_AUDIT_BYTES, 'production reconciliation audit', dependencies,
  );
}

function runRemoteApply(expectedSourceSha, expectedIdentity, dependencies = {}) {
  return runRemoteProgram(
    buildApplyRemoteProgram(productionRemoteConfiguration(expectedSourceSha), expectedIdentity),
    MAX_APPLY_BYTES, 'production reconciliation apply', dependencies,
  );
}

function validateRuntimeEntry(entry, service, expectedSha, expectedImage) {
  invariant(hasExactKeys(entry, [
    'containerId', 'composeImage', 'imageId', 'platform', 'sourceRevision', 'state', 'cutover',
  ]), `production ${service} runtime schema is invalid`);
  invariant(CONTAINER_ID.test(entry.containerId)
    && typeof entry.composeImage === 'string' && entry.composeImage.length > 0
    && entry.composeImage.length <= 255
    && entry.imageId === expectedImage && IMAGE_ID.test(entry.imageId)
    && entry.sourceRevision === expectedSha,
  `production ${service} runtime identity is invalid`);
  invariant(hasExactKeys(entry.platform, ['os', 'architecture', 'variant'])
    && entry.platform.os === 'linux' && entry.platform.architecture === 'amd64'
    && entry.platform.variant === '', `production ${service} platform is invalid`);
  invariant(hasExactKeys(entry.state, ['status', 'health', 'exitCode', 'restartPolicy'])
    && Number.isInteger(entry.state.exitCode) && entry.state.exitCode === 0
    && entry.state.restartPolicy === 'always', `production ${service} health readback is invalid`);
  if (service === 'backend') {
    invariant(entry.state.status === 'running' && entry.state.health === 'healthy',
      'production backend is not healthy');
  } else if (service === 'frontend') {
    invariant(entry.state.status === 'running' && entry.state.health === null,
      'production frontend is not running');
  } else {
    invariant((entry.state.status === 'exited' && entry.state.health === null)
      || (entry.state.status === 'running' && entry.state.health === 'healthy'),
    'production worker is neither healthy nor safely quiesced');
  }
  if (service === 'frontend') {
    invariant(entry.cutover === null, 'production frontend cutover schema is invalid');
  } else {
    invariant(hasExactKeys(entry.cutover, [
      'writeMode', 'controlPlaneCommissioning', 'quiesced',
    ]) && entry.cutover.writeMode === 'blocked'
      && entry.cutover.controlPlaneCommissioning === 'false'
      && entry.cutover.quiesced === true,
    `production ${service} is not fail-closed for reconciliation`);
  }
}

function validateIdentity(identity, expectedSourceSha) {
  invariant(hasExactKeys(identity, ['source', 'release', 'runtime']),
    'production reconciliation identity schema is invalid');
  invariant(hasExactKeys(identity.source, [
    'sshAlias', 'hostIdentity', 'repositoryPath', 'composePath', 'stateDirectory',
    'markerPath', 'releaseManifestPath',
  ]) && identity.source.sshAlias === SSH_ALIAS
    && identity.source.hostIdentity === SSH_ENDPOINT
    && identity.source.repositoryPath === REMOTE_REPOSITORY_PATH
    && identity.source.composePath === REMOTE_COMPOSE_PATH
    && identity.source.stateDirectory === REMOTE_STATE_DIRECTORY
    && identity.source.markerPath === REMOTE_MARKER_PATH
    && identity.source.releaseManifestPath === REMOTE_RELEASE_MANIFEST_PATH,
  'production reconciliation source identity is invalid');
  invariant(hasExactKeys(identity.release, [
    'repositoryHead', 'marker', 'composeSha256', 'resolvedComposeSha256',
    'releaseManifestSha256', 'releaseManifest',
  ]) && identity.release.repositoryHead === expectedSourceSha
    && SHA256.test(identity.release.composeSha256)
    && SHA256.test(identity.release.resolvedComposeSha256)
    && SHA256.test(identity.release.releaseManifestSha256),
  'production reconciliation release identity is invalid');
  invariant(hasExactKeys(identity.release.marker, ['status', 'sha'])
    && ((identity.release.marker.status === 'absent' && identity.release.marker.sha === null)
      || (identity.release.marker.status === 'exact'
        && identity.release.marker.sha === expectedSourceSha)),
  'production deployed marker is unsafe or mismatched');
  const manifest = identity.release.releaseManifest;
  invariant(hasExactKeys(manifest, ['version', 'sha', 'images'])
    && manifest.version === 1 && manifest.sha === expectedSourceSha
    && hasExactKeys(manifest.images, ['backend', 'worker', 'frontend'])
    && Object.values(manifest.images).every((value) => IMAGE_ID.test(value))
    && manifest.images.backend === manifest.images.worker,
  'production release image manifest is invalid');
  invariant(hasExactKeys(identity.runtime, ['backend', 'worker', 'frontend']),
    'production runtime set is invalid');
  for (const service of ['backend', 'worker', 'frontend']) {
    validateRuntimeEntry(identity.runtime[service], service, expectedSourceSha, manifest.images[service]);
  }
  return identity;
}

function validateAuditBytes(bytes, expectedSourceSha, nowMs = Date.now()) {
  invariant(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= MAX_AUDIT_BYTES,
    'production reconciliation audit bytes are outside the safe bound');
  invariant(SHA40.test(expectedSourceSha), 'expected production source SHA is invalid');
  let value;
  try { value = JSON.parse(bytes.toString('utf8')); }
  catch { throw new contract.GuardError('production reconciliation audit JSON is invalid'); }
  invariant(bytes.equals(contract.canonicalBytes(value)),
    'production reconciliation audit output is not canonical');
  invariant(hasExactKeys(value, ['schemaVersion', 'scope', 'capturedAt', 'identity'])
    && value.schemaVersion === 1 && value.scope === AUDIT_SCOPE,
  'production reconciliation audit schema is invalid');
  const capturedAtMs = exactTimestamp(value.capturedAt, 'production reconciliation capturedAt');
  invariant(capturedAtMs <= nowMs + MAX_FUTURE_SKEW_MS
    && nowMs - capturedAtMs <= MAX_AUDIT_AGE_MS,
  'production reconciliation audit is stale or future-dated');
  validateIdentity(value.identity, expectedSourceSha);
  return Object.freeze(value);
}

function buildPlan(audit, expectedSourceSha, nowMs = Date.now()) {
  validateIdentity(audit.identity, expectedSourceSha);
  const createdAt = nowTimestamp(nowMs);
  const expiresAt = nowTimestamp(nowMs + MAX_PLAN_AGE_MS);
  const identityBytes = contract.canonicalBytes(audit.identity);
  return Object.freeze({
    schemaVersion: 1,
    scope: PLAN_SCOPE,
    action: ACTION,
    expectedSourceSha,
    createdAt,
    expiresAt,
    remoteAuditSha256: sha256(contract.canonicalBytes(audit)),
    remoteIdentitySha256: sha256(identityBytes),
    remoteAudit: audit,
  });
}

function validatePlan(value, nowMs = Date.now()) {
  invariant(hasExactKeys(value, [
    'schemaVersion', 'scope', 'action', 'expectedSourceSha', 'createdAt', 'expiresAt',
    'remoteAuditSha256', 'remoteIdentitySha256', 'remoteAudit',
  ]) && value.schemaVersion === 1 && value.scope === PLAN_SCOPE && value.action === ACTION
    && SHA40.test(value.expectedSourceSha) && SHA256.test(value.remoteAuditSha256)
    && SHA256.test(value.remoteIdentitySha256),
  'production reconciliation plan schema is invalid');
  const createdAtMs = exactTimestamp(value.createdAt, 'production reconciliation plan createdAt');
  const expiresAtMs = exactTimestamp(value.expiresAt, 'production reconciliation plan expiresAt');
  invariant(expiresAtMs === createdAtMs + MAX_PLAN_AGE_MS
    && createdAtMs <= nowMs + MAX_FUTURE_SKEW_MS && nowMs <= expiresAtMs,
  'production reconciliation plan is stale or future-dated');
  const audit = validateAuditBytes(contract.canonicalBytes(value.remoteAudit),
    value.expectedSourceSha, createdAtMs);
  invariant(sha256(contract.canonicalBytes(audit)) === value.remoteAuditSha256
    && sha256(contract.canonicalBytes(audit.identity)) === value.remoteIdentitySha256,
  'production reconciliation plan bindings are invalid');
  return value;
}

function defaultOutputDirectory() {
  const home = os.userInfo().homedir;
  invariant(typeof home === 'string' && path.isAbsolute(home), 'local account home is invalid');
  return path.join(home, '.local', 'share', 'neryth-staging');
}

function planPathFor(expectedSourceSha, outputDirectory = defaultOutputDirectory()) {
  invariant(path.isAbsolute(outputDirectory) && path.normalize(outputDirectory) === outputDirectory,
    'production reconciliation output directory is invalid');
  return path.join(outputDirectory, `production-state-reconcile-${expectedSourceSha}.plan.json`);
}

function actionTokenPathFor(planPath) {
  return `${planPath}.action-token.json`;
}

function receiptPathFor(planPath) {
  return `${planPath}.receipt.json`;
}

function auditProductionState(expectedSourceSha, dependencies = {}) {
  invariant(SHA40.test(expectedSourceSha), 'expected production source SHA is invalid');
  const nowMs = dependencies.nowMs ?? Date.now();
  const bytes = dependencies.remoteAuditBytes
    || runRemoteAudit(expectedSourceSha, dependencies);
  const audit = validateAuditBytes(bytes, expectedSourceSha, nowMs);
  const plan = buildPlan(audit, expectedSourceSha, nowMs);
  const outputPath = dependencies.outputPath
    || planPathFor(expectedSourceSha, dependencies.outputDirectory || defaultOutputDirectory());
  const binding = (dependencies.writeExclusivePrivateFile || contract.writeExclusivePrivateFile)(
    outputPath, contract.canonicalBytes(plan), 'production reconciliation plan',
  );
  return Object.freeze({ path: outputPath, sha256: binding.sha256, plan });
}

function readCanonicalPrivateJson(file, label, maximum) {
  const binding = contract.readBoundFile(file, { label, maxBytes: maximum, mode: 0o600 });
  let value;
  try { value = JSON.parse(binding.bytes.toString('utf8')); }
  catch { throw new contract.GuardError(`${label} JSON is invalid`); }
  invariant(binding.bytes.equals(contract.canonicalBytes(value)), `${label} is not canonical`);
  return Object.freeze({ ...binding, value });
}

function reservePrivateOutput(file, label) {
  contract.assertPathAbsent(file, label);
  contract.assertPrivateDirectory(path.dirname(file), `${label} parent`);
  invariant(Boolean(fs.constants.O_NOFOLLOW), `${label} cannot be reserved safely`);
  let descriptor;
  try {
    descriptor = fs.openSync(file,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW,
      0o600);
    const metadata = fs.fstatSync(descriptor, { bigint: true });
    invariant(metadata.isFile() && metadata.nlink === 1n
      && (metadata.mode & 0o777n) === 0o600n && metadata.size === 0n,
    `${label} reservation identity is unsafe`);
    contract.fsyncPrivateDirectory(path.dirname(file), `${label} parent`);
    return { file, label, descriptor, metadata, published: false };
  } catch (error) {
    if (descriptor !== undefined) {
      try { fs.closeSync(descriptor); } catch { /* closed during failure */ }
    }
    throw error;
  }
}

function publishReservedOutput(reservation, bytes) {
  invariant(reservation && Number.isInteger(reservation.descriptor)
    && Buffer.isBuffer(bytes) && bytes.length > 0,
  'production reconciliation receipt reservation is invalid');
  const beforePath = fs.lstatSync(reservation.file, { bigint: true });
  invariant(beforePath.dev === reservation.metadata.dev
    && beforePath.ino === reservation.metadata.ino
    && beforePath.nlink === 1n && beforePath.size === 0n,
  `${reservation.label} reservation changed before publication`);
  fs.writeFileSync(reservation.descriptor, bytes);
  fs.fsyncSync(reservation.descriptor);
  const written = fs.fstatSync(reservation.descriptor, { bigint: true });
  invariant(written.dev === reservation.metadata.dev && written.ino === reservation.metadata.ino
    && written.nlink === 1n && written.size === BigInt(bytes.length),
  `${reservation.label} reservation changed during publication`);
  fs.closeSync(reservation.descriptor);
  reservation.descriptor = undefined;
  const afterPath = fs.lstatSync(reservation.file, { bigint: true });
  invariant(afterPath.dev === written.dev && afterPath.ino === written.ino
    && afterPath.nlink === 1n && afterPath.size === written.size,
  `${reservation.label} changed while publishing`);
  contract.fsyncPrivateDirectory(path.dirname(reservation.file), `${reservation.label} parent`);
  reservation.published = true;
  return contract.readBoundFile(reservation.file, {
    label: reservation.label, maxBytes: bytes.length, mode: 0o600,
  });
}

function abandonReservedOutput(reservation) {
  if (!reservation || reservation.published) return;
  if (reservation.descriptor !== undefined) {
    try { fs.closeSync(reservation.descriptor); } catch { /* already closed */ }
    reservation.descriptor = undefined;
  }
  try {
    const current = fs.lstatSync(reservation.file, { bigint: true });
    if (current.dev === reservation.metadata.dev && current.ino === reservation.metadata.ino
      && current.size === 0n) {
      fs.unlinkSync(reservation.file);
      contract.fsyncPrivateDirectory(path.dirname(reservation.file),
        `${reservation.label} rollback parent`);
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
}

function validateActionToken(binding, planBinding, plan, nowMs = Date.now()) {
  const value = binding.value;
  invariant(hasExactKeys(value, [
    'schemaVersion', 'scope', 'action', 'planSha256', 'expectedSourceSha',
    'issuedAt', 'expiresAt', 'nonce',
  ]) && value.schemaVersion === 1 && value.scope === ACTION_TOKEN_SCOPE
    && value.action === ACTION && value.planSha256 === planBinding.sha256
    && value.expectedSourceSha === plan.expectedSourceSha
    && typeof value.nonce === 'string' && SHA256.test(value.nonce),
  'production reconciliation action token does not match the exact plan');
  const issuedAtMs = exactTimestamp(value.issuedAt, 'production reconciliation action token issuedAt');
  const expiresAtMs = exactTimestamp(value.expiresAt, 'production reconciliation action token expiresAt');
  invariant(expiresAtMs === issuedAtMs + MAX_TOKEN_AGE_MS
    && issuedAtMs <= nowMs + MAX_FUTURE_SKEW_MS && nowMs <= expiresAtMs,
  'production reconciliation action token is stale or future-dated');
  return value;
}

function validateApplyBytes(bytes, plan, expectedIdentitySha256, nowMs = Date.now()) {
  invariant(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= MAX_APPLY_BYTES,
    'production reconciliation apply bytes are outside the safe bound');
  let value;
  try { value = JSON.parse(bytes.toString('utf8')); }
  catch { throw new contract.GuardError('production reconciliation apply JSON is invalid'); }
  invariant(bytes.equals(contract.canonicalBytes(value))
    && hasExactKeys(value, [
      'schemaVersion', 'scope', 'action', 'sourceSha', 'preIdentitySha256',
      'markerAction', 'appliedAt',
    ]) && value.schemaVersion === 1 && value.scope === APPLY_SCOPE && value.action === ACTION
    && value.sourceSha === plan.expectedSourceSha
    && value.preIdentitySha256 === expectedIdentitySha256
    && ['created', 'already-exact'].includes(value.markerAction),
  'production reconciliation apply result is invalid');
  const appliedAtMs = exactTimestamp(value.appliedAt, 'production reconciliation appliedAt');
  invariant(appliedAtMs <= nowMs + MAX_FUTURE_SKEW_MS
    && nowMs - appliedAtMs <= MAX_AUDIT_AGE_MS,
  'production reconciliation apply result is stale or future-dated');
  return value;
}

function expectedPostIdentity(preIdentity, expectedSourceSha) {
  const copy = JSON.parse(JSON.stringify(preIdentity));
  copy.release.marker = { status: 'exact', sha: expectedSourceSha };
  return copy;
}

function applyProductionState(planPath, dependencies = {}) {
  const nowMs = dependencies.nowMs ?? Date.now();
  const planBinding = readCanonicalPrivateJson(planPath, 'production reconciliation plan', MAX_PLAN_BYTES);
  const plan = validatePlan(planBinding.value, nowMs);
  const tokenPath = dependencies.actionTokenPath || actionTokenPathFor(planPath);
  const tokenBinding = readCanonicalPrivateJson(tokenPath,
    'production reconciliation action token', MAX_TOKEN_BYTES);
  const token = validateActionToken(tokenBinding, planBinding, plan, nowMs);
  const outputPath = dependencies.receiptPath || receiptPathFor(planPath);
  const reservation = reservePrivateOutput(outputPath, 'production reconciliation receipt');
  let mutationStarted = false;

  try {
    const auditRunner = dependencies.runAudit || ((sha) => runRemoteAudit(sha, dependencies));
    const applyRunner = dependencies.runApply
      || ((sha, identity) => runRemoteApply(sha, identity, dependencies));
    const freshAudit = validateAuditBytes(auditRunner(plan.expectedSourceSha, 'pre-apply'),
      plan.expectedSourceSha, nowMs);
    const freshIdentitySha256 = sha256(contract.canonicalBytes(freshAudit.identity));
    invariant(freshIdentitySha256 === plan.remoteIdentitySha256,
      'production state changed after reconciliation audit');

    mutationStarted = true;
    const applyValue = validateApplyBytes(
      applyRunner(plan.expectedSourceSha, freshAudit.identity), plan,
      freshIdentitySha256, dependencies.applyNowMs ?? nowMs,
    );

    const verifyNowMs = dependencies.verifyNowMs ?? nowMs;
    const verifiedAudit = validateAuditBytes(auditRunner(plan.expectedSourceSha, 'post-apply'),
      plan.expectedSourceSha, verifyNowMs);
    const expectedPost = expectedPostIdentity(freshAudit.identity, plan.expectedSourceSha);
    invariant(contract.canonicalBytes(verifiedAudit.identity).equals(contract.canonicalBytes(expectedPost)),
      'production reconciliation post-apply verification failed');

    const receipt = Object.freeze({
      schemaVersion: 1,
      scope: RECEIPT_SCOPE,
      action: ACTION,
      sourceSha: plan.expectedSourceSha,
      planSha256: planBinding.sha256,
      actionTokenSha256: tokenBinding.sha256,
      preIdentitySha256: freshIdentitySha256,
      postIdentitySha256: sha256(contract.canonicalBytes(verifiedAudit.identity)),
      markerAction: applyValue.markerAction,
      appliedAt: applyValue.appliedAt,
      verifiedAt: verifiedAudit.capturedAt,
      actionTokenNonceSha256: sha256(Buffer.from(token.nonce, 'ascii')),
    });
    const receiptBinding = publishReservedOutput(reservation, contract.canonicalBytes(receipt));
    return Object.freeze({ path: outputPath, sha256: receiptBinding.sha256, receipt });
  } catch (error) {
    if (!mutationStarted) abandonReservedOutput(reservation);
    else if (reservation.descriptor !== undefined) {
      try { fs.closeSync(reservation.descriptor); } catch { /* retain zero-byte incident marker */ }
      reservation.descriptor = undefined;
    }
    throw error;
  }
}

function usage() {
  return 'Usage: staging-production-state-reconcile.cjs audit <expected-prod-sha> | apply <absolute-plan-path>';
}

function runCli(argv = process.argv.slice(2), dependencies = {}) {
  invariant(Array.isArray(argv) && argv.length === 2, usage());
  if (argv[0] === 'audit') {
    const result = auditProductionState(argv[1], dependencies);
    process.stdout.write(`PRODUCTION_STATE_RECONCILIATION_AUDIT_OK ${result.path} ${result.sha256}\n`);
    return result;
  }
  if (argv[0] === 'apply') {
    invariant(path.isAbsolute(argv[1]) && path.normalize(argv[1]) === argv[1],
      'production reconciliation plan path must be absolute and normalized');
    const result = applyProductionState(argv[1], dependencies);
    process.stdout.write(`PRODUCTION_STATE_RECONCILIATION_APPLY_OK ${result.path} ${result.sha256}\n`);
    return result;
  }
  throw new contract.GuardError(usage());
}

function cliValue() {
  try {
    runCli();
  } catch (error) {
    const message = error instanceof contract.GuardError ? error.message : 'unexpected failure';
    process.stderr.write(`PRODUCTION_STATE_RECONCILIATION_FAILED: ${message}\n`);
    process.exitCode = 1;
  }
}

if (require.main === module) cliValue();

module.exports = {
  ACTION,
  ACTION_TOKEN_SCOPE,
  APPLY_SCOPE,
  AUDIT_SCOPE,
  MAX_AUDIT_AGE_MS,
  MAX_FUTURE_SKEW_MS,
  MAX_PLAN_AGE_MS,
  MAX_TOKEN_AGE_MS,
  PLAN_SCOPE,
  RECEIPT_SCOPE,
  REMOTE_COMPOSE_PATH,
  REMOTE_DEPLOY_LOCK_PATH,
  REMOTE_MARKER_PATH,
  REMOTE_RELEASE_MANIFEST_PATH,
  REMOTE_REPOSITORY_PATH,
  REMOTE_STATE_DIRECTORY,
  SSH_ALIAS,
  SSH_ENDPOINT,
  SSH_PATH,
  actionTokenPathFor,
  applyProductionState,
  auditProductionState,
  buildApplyRemoteProgram,
  buildAuditRemoteProgram,
  buildPlan,
  defaultOutputDirectory,
  expectedPostIdentity,
  planPathFor,
  productionRemoteConfiguration,
  receiptPathFor,
  reservePrivateOutput,
  runCli,
  runRemoteApply,
  runRemoteAudit,
  runRemoteProgram,
  sha256,
  sshArguments,
  validateActionToken,
  validateApplyBytes,
  validateAuditBytes,
  validateIdentity,
  validatePlan,
};
