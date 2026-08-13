'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { test } = require('node:test');

const sourceRunner = path.join(__dirname, 'staging-gate-orchestrator.sh');
const canonicalGates = [
  'backup-restore',
  'failed-deploy',
  'forward-fix',
  'redis-outage',
  'provider-outage',
  'secret-rotation',
  'sentry',
  'cloudflare-waf',
].join(',');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-staging-orchestrator-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, 'repo');
  const scripts = path.join(repo, 'scripts');
  const external = path.join(root, 'owner-only', 'staging');
  const evidenceDir = path.join(external, 'evidence', '20260813T120000Z-test');
  const bin = path.join(root, 'bin');
  const toolLog = path.join(root, 'network-tool.log');
  fs.mkdirSync(scripts, { recursive: true, mode: 0o700 });
  fs.mkdirSync(evidenceDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(bin, { mode: 0o700 });
  fs.chmodSync(external, 0o700);
  fs.chmodSync(path.dirname(evidenceDir), 0o700);
  fs.chmodSync(evidenceDir, 0o700);

  const runner = path.join(scripts, 'staging-gate-orchestrator.sh');
  if (fs.existsSync(sourceRunner)) {
    fs.copyFileSync(sourceRunner, runner);
    fs.chmodSync(runner, 0o755);
  }
  for (const command of ['curl', 'docker', 'k6', 'kubectl', 'psql', 'redis-cli', 'ssh']) {
    fs.writeFileSync(
      path.join(bin, command),
      `#!/bin/sh\nprintf '%s\\n' '${command}' >> \"$NERYTH_TEST_TOOL_LOG\"\nexit 97\n`,
      { mode: 0o700 },
    );
  }

  const approval = path.join(external, 'APPROVAL.json');
  const imageManifest = path.join(external, 'images.json');
  fs.writeFileSync(approval, '{"decision":"STAGING_REHEARSAL_APPROVED"}\n', { mode: 0o600 });
  fs.writeFileSync(imageManifest, '{"schemaVersion":1,"images":{"backend":"sha256:fixture"}}\n', { mode: 0o600 });
  fs.chmodSync(approval, 0o600);
  fs.chmodSync(imageManifest, 0o600);

  execFileSync('git', ['init', '-q'], { cwd: repo });
  execFileSync('git', ['config', 'user.name', 'Task 8 Test'], { cwd: repo });
  execFileSync('git', ['config', 'user.email', 'task8@example.invalid'], { cwd: repo });
  fs.writeFileSync(path.join(repo, 'README.md'), 'fixture\n');
  execFileSync('git', ['add', '.'], { cwd: repo });
  execFileSync('git', ['commit', '-qm', 'fixture'], { cwd: repo });
  const expectedSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();

  const args = [
    '--target', 'staging',
    '--expected-sha', expectedSha,
    '--run-id', '20260813T120000Z-test',
    '--approval', approval,
    '--evidence-dir', evidenceDir,
    '--image-manifest', imageManifest,
    '--gates', canonicalGates,
  ];
  const env = {
    HOME: root,
    LANG: 'C',
    LC_ALL: 'C',
    NERYTH_TEST_TOOL_LOG: toolLog,
    PATH: `${bin}:${process.env.PATH}`,
    TMPDIR: root,
  };
  return { args, approval, bin, env, evidenceDir, expectedSha, imageManifest, repo, runner, toolLog };
}

function run(item, { args = item.args, env = {}, mode } = {}) {
  const effectiveArgs = [...args];
  if (mode) effectiveArgs.push(mode);
  return spawnSync('bash', [item.runner, ...effectiveArgs], {
    cwd: item.repo,
    encoding: 'utf8',
    env: { ...item.env, ...env },
  });
}

function assertNoExternalToolCall(item) {
  assert.equal(fs.existsSync(item.toolLog), false, 'external tool fake must not be invoked');
}

test('no mode defaults to a read-only dry-run preflight', (t) => {
  const item = fixture(t);
  const result = run(item);
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  assert.match(result.stdout, /STAGING_GATE_PREFLIGHT.*mode=dry-run.*result=READY/i);
  assert.deepEqual(fs.readdirSync(item.evidenceDir), []);
  assertNoExternalToolCall(item);
});

test('explicit dry-run stays read-only and never requires --execute', (t) => {
  const item = fixture(t);
  const result = run(item, { mode: '--dry-run' });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  assert.match(result.stdout, /mode=dry-run/i);
  assert.deepEqual(fs.readdirSync(item.evidenceDir), []);
  assertNoExternalToolCall(item);
});

test('execute without configured adapters is nonzero BLOCKED_EXTERNAL_INPUT and emits no receipt', (t) => {
  const item = fixture(t);
  const result = run(item, {
    mode: '--execute',
    env: {
      NERYTH_STAGING_HOSTNAME: 'api.staging.example.invalid',
      NERYTH_STAGING_TARGET_IP: '192.0.2.44',
      NERYTH_STAGING_STATE_DIR: '/srv/neryth-staging/state',
      NERYTH_STAGING_COMPOSE_PROJECT: 'neryth-staging-test',
      NERYTH_STAGING_CLOUDFLARE_ZONE: 'staging-zone-test',
    },
  });
  assert.notEqual(result.status, 0);
  assert.match(`${result.stdout}${result.stderr}`, /BLOCKED_EXTERNAL_INPUT/);
  assert.deepEqual(fs.readdirSync(item.evidenceDir), []);
  assertNoExternalToolCall(item);
});

test('production target and production ambient context fail before any external tool call', (t) => {
  const cases = [
    { label: 'target', args(item) { const args = [...item.args]; args[1] = 'production'; return args; }, env: {}, expected: /target.*staging/i },
    { label: 'hostname', env: { NERYTH_STAGING_HOSTNAME: 'app.neryth.com' }, expected: /hostname.*production|staging hostname/i },
    { label: 'IP', env: { NERYTH_STAGING_TARGET_IP: '86.105.4.3' }, expected: /IP.*production|staging IP/i },
    { label: 'state directory', env: { NERYTH_STAGING_STATE_DIR: '/home/nerythdeploy/.local/state/neryth' }, expected: /state.*production|staging state/i },
    { label: 'Compose project', env: { NERYTH_STAGING_COMPOSE_PROJECT: 'neryth-production' }, expected: /compose.*production|staging.*compose/i },
    { label: 'Cloudflare zone', env: { NERYTH_STAGING_CLOUDFLARE_ZONE: 'production-zone' }, expected: /zone.*production|staging.*zone/i },
  ];
  for (const itemCase of cases) {
    const item = fixture(t);
    const result = run(item, {
      args: itemCase.args ? itemCase.args(item) : item.args,
      env: itemCase.env,
    });
    assert.notEqual(result.status, 0, itemCase.label);
    assert.match(`${result.stdout}${result.stderr}`, itemCase.expected, itemCase.label);
    assertNoExternalToolCall(item);
  }
});

test('exact SHA and a clean tracked plus untracked tree are mandatory', (t) => {
  const wrongSha = fixture(t);
  const wrongArgs = [...wrongSha.args];
  wrongArgs[3] = 'f'.repeat(40);
  const wrongResult = run(wrongSha, { args: wrongArgs });
  assert.notEqual(wrongResult.status, 0);
  assert.match(wrongResult.stderr, /exact.*SHA|HEAD.*SHA/i);
  assertNoExternalToolCall(wrongSha);

  const dirty = fixture(t);
  fs.writeFileSync(path.join(dirty.repo, 'untracked.txt'), 'dirty\n');
  const dirtyResult = run(dirty);
  assert.notEqual(dirtyResult.status, 0);
  assert.match(dirtyResult.stderr, /clean.*worktree|dirty/i);
  assertNoExternalToolCall(dirty);
});

test('approval and image manifest must be owner-only 0600 non-symlink files', (t) => {
  for (const key of ['approval', 'imageManifest']) {
    const permissive = fixture(t);
    fs.chmodSync(permissive[key], 0o640);
    const modeResult = run(permissive);
    assert.notEqual(modeResult.status, 0, `${key} mode`);
    assert.match(modeResult.stderr, /0600|owner-only/i);
    assertNoExternalToolCall(permissive);

    const linked = fixture(t);
    const link = `${linked[key]}.link`;
    fs.symlinkSync(linked[key], link);
    const linkedArgs = [...linked.args];
    linkedArgs[linkedArgs.indexOf(key === 'approval' ? '--approval' : '--image-manifest') + 1] = link;
    const linkResult = run(linked, { args: linkedArgs });
    assert.notEqual(linkResult.status, 0, `${key} symlink`);
    assert.match(linkResult.stderr, /symlink|regular.*file/i);
    assertNoExternalToolCall(linked);
  }
});

test('existing receipt or signature output fails closed without overwrite', (t) => {
  for (const name of ['staging-gate.json', 'staging-gate.json.sig']) {
    const item = fixture(t);
    fs.writeFileSync(path.join(item.evidenceDir, name), 'existing\n', { mode: 0o600 });
    const result = run(item);
    assert.notEqual(result.status, 0, name);
    assert.match(result.stderr, /already exists|overwrite|output/i);
    assertNoExternalToolCall(item);
  }
});

test('partial or reordered gate configuration fails closed', (t) => {
  const item = fixture(t);
  const args = [...item.args];
  const gatesIndex = args.indexOf('--gates') + 1;
  args[gatesIndex] = canonicalGates.split(',').slice(0, -1).join(',');
  const result = run(item, { args });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /gate.*exact|every.*gate|cloudflare-waf/i);
  assertNoExternalToolCall(item);

  const reordered = fixture(t);
  const reorderedArgs = [...reordered.args];
  const reorderedIndex = reorderedArgs.indexOf('--gates') + 1;
  reorderedArgs[reorderedIndex] = canonicalGates.split(',').reverse().join(',');
  const reorderedResult = run(reordered, { args: reorderedArgs });
  assert.notEqual(reorderedResult.status, 0);
  assert.match(reorderedResult.stderr, /gate.*exact|canonical.*order/i);
  assertNoExternalToolCall(reordered);
});
