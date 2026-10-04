const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const library = path.join(root, 'scripts', 'lib', 'load-env-file-without-eval.sh');

function fixture(t, lines) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-env-parser-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const envFile = path.join(dir, '.env');
  fs.writeFileSync(envFile, `${lines.join('\n')}\n`, { mode: 0o600 });
  return { dir, envFile };
}

function load(envFile, protectedNames = '') {
  return spawnSync('bash', ['-c', [
    'set -euo pipefail',
    'source "$1"',
    'load_env_file_without_eval "$2" "$3"',
    'printf "%s\\n" "${SAFE_VALUE:-}"',
  ].join('; '), 'env-parser-test', library, envFile, protectedNames], {
    cwd: root,
    encoding: 'utf8',
  });
}

test('loads quoted and unquoted values without evaluating shell syntax', (t) => {
  const marker = path.join(os.tmpdir(), `neryth-env-marker-${process.pid}`);
  t.after(() => fs.rmSync(marker, { force: true }));
  const { envFile } = fixture(t, [
    `SAFE_VALUE="$(printf compromised > ${marker})"`,
  ]);
  const result = load(envFile);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), `$(printf compromised > ${marker})`);
  assert.equal(fs.existsSync(marker), false);
});

test('rejects duplicate, shell-runtime, Docker-routing and caller-protected keys', (t) => {
  for (const lines of [
    ['SAFE_VALUE=one', 'SAFE_VALUE=two'],
    ['PATH=/attacker'],
    ['DOCKER_HOST=tcp://attacker:2375'],
    ['STATE_DIR=/attacker'],
  ]) {
    const { envFile } = fixture(t, lines);
    const result = load(envFile, 'STATE_DIR');
    assert.notEqual(result.status, 0, lines.join(','));
  }
});

test('rejects symlinked and non-private configuration files', (t) => {
  const { dir, envFile } = fixture(t, ['SAFE_VALUE=ok']);
  fs.chmodSync(envFile, 0o644);
  assert.notEqual(load(envFile).status, 0);
  fs.chmodSync(envFile, 0o600);
  const link = path.join(dir, 'linked.env');
  fs.symlinkSync(envFile, link);
  assert.notEqual(load(link).status, 0);
});

test('monitor and server-switch use the non-evaluating loader', () => {
  const monitor = fs.readFileSync(path.join(root, 'scripts', 'monitor.sh'), 'utf8');
  const transfer = fs.readFileSync(path.join(root, 'scripts', 'server-switch-db-transfer.sh'), 'utf8');
  for (const source of [monitor, transfer]) {
    assert.match(source, /load-env-file-without-eval\.sh/);
    assert.match(source, /load_env_file_without_eval/);
    assert.doesNotMatch(source, /source "\$\{PROJECT_DIR\}\/\.env"/);
  }
  const transferProtected = transfer.match(
    /load_env_file_without_eval "\$\{PROJECT_DIR\}\/\.env" \\\n\s*'([^']+)'/,
  );
  assert.ok(transferProtected, 'server-switch protected-variable contract is missing');
  for (const authorityName of [
    'DOCKER_AUTHORITY_PREFLIGHT',
    'DOCKER_AUTHORITY_ENV_BOUND',
    'NERYTH_DOCKER_HOST',
    'approved_preflight_digest',
    'PREFLIGHT_INPUT_DIGEST',
    'PROTECTED_MEDIA_PREFLIGHT_SHA256',
    'required_approval',
    'set_id',
  ]) {
    assert.match(
      transferProtected[1],
      new RegExp(`(?:^| )${authorityName}(?: |$)`),
      `${authorityName} must be protected from .env authority substitution`,
    );
  }
});
