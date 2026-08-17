#!/usr/bin/env node

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const script = path.join(root, 'scripts/set-cutover-write-mode.sh');
const expectedSha = '0123456789abcdef0123456789abcdef01234567';
const backendImage = `sha256:${'5'.repeat(64)}`;
const workerImage = `sha256:${'6'.repeat(64)}`;
const frontendImage = `sha256:${'7'.repeat(64)}`;

function runtimeHarness(t, failFirstRestart = false, composeServices = ['clamav', 'db', 'redis', 'worker', 'backend', 'frontend']) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-cutover-mode-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const project = path.join(dir, 'project');
  const scripts = path.join(project, 'scripts');
  const state = path.join(dir, 'state');
  const fakeBin = path.join(dir, 'bin');
  fs.mkdirSync(scripts, { recursive: true });
  fs.mkdirSync(state);
  fs.mkdirSync(fakeBin);
  fs.copyFileSync(script, path.join(scripts, 'set-cutover-write-mode.sh'));
  fs.writeFileSync(path.join(project, 'docker-compose.prod.yml'), 'services: {}\n');
  fs.writeFileSync(path.join(project, '.env'), 'CUTOVER_WRITE_MODE=blocked\nSECRET_VALUE=never-print-this\n', { mode: 0o600 });
  fs.writeFileSync(path.join(state, 'deployed-sha'), `${expectedSha}\n`, { mode: 0o600 });
  fs.writeFileSync(path.join(state, 'release-image-digests.json'), `${JSON.stringify({
    version: 1,
    sha: expectedSha,
    images: { backend: backendImage, worker: workerImage, frontend: frontendImage },
  })}\n`, { mode: 0o600 });

  const executable = (name, source) => {
    const file = path.join(fakeBin, name);
    fs.writeFileSync(file, source, { mode: 0o755 });
  };
  executable('flock', '#!/bin/sh\nexit 0\n');
  executable('sleep', '#!/bin/sh\nexit 0\n');
  executable('sha256sum', '#!/bin/sh\nexec /usr/bin/shasum -a 256 "$1"\n');
  executable('stat', `#!/bin/sh\nif [ "$2" = "%u" ]; then id -u; else printf '600\\n'; fi\n`);
  executable('git', `#!/bin/sh\nif [ "$1" = "rev-parse" ]; then printf '${expectedSha}\\n'; fi\nexit 0\n`);
  executable('docker', `#!/bin/sh
set -eu
log=${JSON.stringify(path.join(dir, 'docker.log'))}
count_file=${JSON.stringify(path.join(dir, 'restart-count'))}
printf '%s\\n' "$*" >> "$log"
if [ "$1" = compose ]; then
  case "$*" in
    *"config --services"*) printf '${composeServices.join('\\n')}\n' ;;
    *"ps -q backend"*) printf 'backend-id\\n' ;;
    *"ps -q worker"*) printf 'worker-id\\n' ;;
    *"ps -q frontend"*) printf 'frontend-id\\n' ;;
    *"exec -T backend"*) [ "\${NERYTH_RELEASE_SHA:-}" = '${expectedSha}' ] || exit 91 ;;
    *"exec -T worker"*) [ "\${NERYTH_RELEASE_SHA:-}" = '${expectedSha}' ] || exit 91 ;;
    *"up -d"*)
      count=0; [ ! -f "$count_file" ] || count=$(cat "$count_file")
      count=$((count + 1)); printf '%s\\n' "$count" > "$count_file"
      if [ "${failFirstRestart ? '1' : '0'}" = 1 ] && [ "$count" -eq 1 ]; then exit 1; fi
      ;;
  esac
elif [ "$1" = inspect ]; then
  case "$*" in
    *".Image"*backend-id*) printf '${backendImage}\\n' ;;
    *".Image"*worker-id*) printf '${workerImage}\\n' ;;
    *".Image"*frontend-id*) printf '${frontendImage}\\n' ;;
    *) printf 'healthy\\n' ;;
  esac
fi
`);
  return { dir, project, state, fakeBin };
}

function runCutover(harness, args, extraEnv = {}) {
  return spawnSync('bash', [path.join(harness.project, 'scripts/set-cutover-write-mode.sh'), ...args], {
    cwd: harness.project,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${harness.fakeBin}:/usr/bin:/bin`,
      NERYTH_STATE_DIR: harness.state,
      ...extraEnv,
    },
  });
}

function prepareApproval(harness, mode = 'enabled') {
  const result = runCutover(harness, ['--dry-run', '--mode', mode, '--expected-sha', expectedSha]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const token = result.stdout.match(/^APPROVAL_TOKEN=([0-9a-f]{64})$/m)?.[1];
  assert.ok(token, result.stdout);
  return token;
}

test('cutover switch is flocked, exact-SHA-bound, atomic and signal-safe', () => {
  const source = fs.readFileSync(script, 'utf8');
  assert.match(source, /flock -n/);
  assert.match(source, /EXPECTED_SHA/);
  assert.match(source, /--dry-run/);
  assert.match(source, /--apply/);
  assert.match(source, /APPROVAL_TOKEN/);
  assert.match(source, /APPROVAL_TTL_SECONDS=900/);
  assert.match(source, /git rev-parse HEAD/);
  assert.match(source, /DEPLOYED_SHA_FILE/);
  assert.match(source, /RELEASE_IMAGE_DIGESTS_FILE/);
  assert.match(source, /release image manifest/);
  assert.match(source, /service_cutover_mode_matches backend/);
  assert.match(source, /service_cutover_mode_matches worker/);
  assert.match(source, /export NERYTH_RELEASE_SHA="\$EXPECTED_SHA"/);
  assert.match(source, /service_release_sha_matches backend/);
  assert.match(source, /service_release_sha_matches worker/);
  assert.match(source, /mktemp/);
  assert.match(source, /mv --/);
  assert.match(source, /trap .* EXIT/);
  assert.match(source, /trap .* INT/);
  assert.match(source, /trap .* TERM/);
  assert.match(source, /trap .* HUP/);
  assert.match(source, /rollback_env/);
  assert.match(source, /docker compose.*backend worker/s);
  assert.match(source, /\/tmp\/neryth-deploy\.lock/);
  assert.match(source, /CUTOVER_OVERRIDE_FILE/);
  assert.match(source, /image: \$BACKEND_IMAGE_BEFORE/);
  assert.match(source, /image: \$WORKER_IMAGE_BEFORE/);
  assert.match(source, /PUBLIC_EDGE_SERVICE=frontend/);
  assert.match(source, /config --services/);
  assert.match(source, /IRREVERSIBLE_ACTIVATION_STARTED=true/);
  assert.match(source, /do not roll back automatically/);
  assert.doesNotMatch(source, /source ["']?\.env/);
});

test('only blocked or enabled are accepted and the env key cannot be duplicated', () => {
  const source = fs.readFileSync(script, 'utf8');
  assert.match(source, /blocked\|enabled/);
  assert.match(source, /CUTOVER_WRITE_MODE/);
  assert.match(source, /duplicate|exactly one/i);
  assert.match(source, /chmod 600/);
});

test('missing canonical frontend edge service fails before any cutover mutation', (t) => {
  const harness = runtimeHarness(t, false, ['db', 'redis', 'worker', 'backend']);
  const result = runCutover(harness, ['--dry-run', '--mode', 'enabled', '--expected-sha', expectedSha]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /canonical public edge service is missing/);
  const dockerLog = fs.readFileSync(path.join(harness.dir, 'docker.log'), 'utf8');
  assert.doesNotMatch(dockerLog, /stop |start |up -d/);
});

test('inherited environment cannot redirect cutover mutations to another Compose project or daemon', (t) => {
  const harness = runtimeHarness(t);
  const result = runCutover(
    harness,
    ['--dry-run', '--mode', 'enabled', '--expected-sha', expectedSha],
    { COMPOSE_PROJECT_NAME: 'shadow-project', DOCKER_HOST: 'ssh://other-host' },
  );
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /refusing inherited Docker\/Compose routing variable/);
  assert.equal(fs.existsSync(path.join(harness.dir, 'docker.log')), false);
});

test('runtime switch changes only the mode, keeps a 0600 backup, and never prints secrets', (t) => {
  const harness = runtimeHarness(t);
  const token = prepareApproval(harness);
  const result = runCutover(harness, ['--apply', '--mode', 'enabled', '--expected-sha', expectedSha, '--approval-token', token]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(fs.readFileSync(path.join(harness.project, '.env'), 'utf8'), 'CUTOVER_WRITE_MODE=enabled\nSECRET_VALUE=never-print-this\n');
  assert.doesNotMatch(result.stdout + result.stderr, /never-print-this/);
  const backups = fs.readdirSync(harness.state).filter((name) => name.startsWith('env-before-cutover-'));
  assert.equal(backups.length, 1);
  assert.equal(fs.readFileSync(path.join(harness.state, backups[0]), 'utf8'), 'CUTOVER_WRITE_MODE=blocked\nSECRET_VALUE=never-print-this\n');
  assert.equal(fs.statSync(path.join(harness.state, backups[0])).mode & 0o777, 0o600);
  const dockerLog = fs.readFileSync(path.join(harness.dir, 'docker.log'), 'utf8');
  const edgeStop = dockerLog.indexOf('stop frontend');
  const backendStart = dockerLog.indexOf('up -d --no-deps --force-recreate backend');
  const workerStart = dockerLog.indexOf('up -d --no-deps --force-recreate worker');
  const edgeStart = dockerLog.lastIndexOf('start frontend');
  assert.ok(edgeStop >= 0 && edgeStop < backendStart);
  assert.ok(backendStart < workerStart && workerStart < edgeStart);
  assert.match(dockerLog, /\.cutover-images\.[^ ]+\.yml up -d --no-deps --force-recreate backend/);
});

test('failed restart restores the exact environment and recreates the prior mode', (t) => {
  const harness = runtimeHarness(t, true);
  const token = prepareApproval(harness);
  const result = runCutover(harness, ['--apply', '--mode', 'enabled', '--expected-sha', expectedSha, '--approval-token', token]);
  assert.notEqual(result.status, 0);
  assert.equal(fs.readFileSync(path.join(harness.project, '.env'), 'utf8'), 'CUTOVER_WRITE_MODE=blocked\nSECRET_VALUE=never-print-this\n');
  assert.equal(fs.readFileSync(path.join(harness.dir, 'restart-count'), 'utf8').trim(), '2');
  assert.match(result.stderr, /rolled back successfully/);
  assert.doesNotMatch(result.stdout + result.stderr, /never-print-this/);
});

test('runtime image drift from the exact release manifest fails before any restart', (t) => {
  const harness = runtimeHarness(t);
  fs.writeFileSync(path.join(harness.state, 'release-image-digests.json'), `${JSON.stringify({
    version: 1,
    sha: expectedSha,
    images: { backend: `sha256:${'8'.repeat(64)}`, worker: workerImage, frontend: frontendImage },
  })}\n`, { mode: 0o600 });
  const result = runCutover(harness, ['--apply', '--mode', 'enabled', '--expected-sha', expectedSha]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /backend runtime image does not match/);
  assert.equal(fs.readFileSync(path.join(harness.project, '.env'), 'utf8'), 'CUTOVER_WRITE_MODE=blocked\nSECRET_VALUE=never-print-this\n');
  assert.equal(fs.existsSync(path.join(harness.dir, 'restart-count')), false);
});

test('dry-run creates a fresh exact-state approval without changing env or restarting services', (t) => {
  const harness = runtimeHarness(t);
  const result = runCutover(harness, ['--dry-run', '--mode', 'enabled', '--expected-sha', expectedSha]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /DRY_RUN_OK/);
  assert.match(result.stdout, /^APPROVAL_TOKEN=[0-9a-f]{64}$/m);
  assert.equal(fs.readFileSync(path.join(harness.project, '.env'), 'utf8'), 'CUTOVER_WRITE_MODE=blocked\nSECRET_VALUE=never-print-this\n');
  assert.equal(fs.existsSync(path.join(harness.dir, 'restart-count')), false);
  const approval = JSON.parse(fs.readFileSync(path.join(harness.state, 'cutover-write-mode-approval.json'), 'utf8'));
  assert.equal(approval.sha, expectedSha);
  assert.equal(approval.requestedMode, 'enabled');
  assert.equal(approval.currentMode, 'blocked');
  assert.equal(approval.expiresAtEpoch - approval.issuedAtEpoch, 900);
  assert.equal(fs.statSync(path.join(harness.state, 'cutover-write-mode-approval.json')).mode & 0o777, 0o600);
});

test('apply without a matching fresh approval token fails before mutation', (t) => {
  const harness = runtimeHarness(t);
  const result = runCutover(harness, ['--apply', '--mode', 'enabled', '--expected-sha', expectedSha]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /fresh --dry-run/);
  assert.equal(fs.readFileSync(path.join(harness.project, '.env'), 'utf8'), 'CUTOVER_WRITE_MODE=blocked\nSECRET_VALUE=never-print-this\n');
  assert.equal(fs.existsSync(path.join(harness.dir, 'restart-count')), false);
});

test('stale approval is rejected before mutation', (t) => {
  const harness = runtimeHarness(t);
  const token = prepareApproval(harness);
  const approvalPath = path.join(harness.state, 'cutover-write-mode-approval.json');
  const approval = JSON.parse(fs.readFileSync(approvalPath, 'utf8'));
  approval.issuedAtEpoch = 1;
  approval.expiresAtEpoch = 901;
  fs.writeFileSync(approvalPath, `${JSON.stringify(approval)}\n`, { mode: 0o600 });
  const result = runCutover(harness, ['--apply', '--mode', 'enabled', '--expected-sha', expectedSha, '--approval-token', token]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /stale or from the future/);
  assert.equal(fs.readFileSync(path.join(harness.project, '.env'), 'utf8'), 'CUTOVER_WRITE_MODE=blocked\nSECRET_VALUE=never-print-this\n');
  assert.equal(fs.existsSync(path.join(harness.dir, 'restart-count')), false);
});

test('approval bound to a different env state is rejected before mutation', (t) => {
  const harness = runtimeHarness(t);
  const token = prepareApproval(harness);
  fs.appendFileSync(path.join(harness.project, '.env'), 'UNAPPROVED_CHANGE=1\n');
  const result = runCutover(harness, ['--apply', '--mode', 'enabled', '--expected-sha', expectedSha, '--approval-token', token]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /does not match the exact dry-run state/);
  assert.match(fs.readFileSync(path.join(harness.project, '.env'), 'utf8'), /CUTOVER_WRITE_MODE=blocked/);
  assert.equal(fs.existsSync(path.join(harness.dir, 'restart-count')), false);
});
