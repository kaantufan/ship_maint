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
  const stagingStateDir = path.join(external, 'neryth-staging-state');
  const bin = path.join(root, 'bin');
  const toolLog = path.join(root, 'network-tool.log');
  fs.mkdirSync(scripts, { recursive: true, mode: 0o700 });
  fs.mkdirSync(evidenceDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(stagingStateDir, { mode: 0o700 });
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
  execFileSync('git', ['init', '-q'], { cwd: repo });
  execFileSync('git', ['config', 'user.name', 'Task 8 Test'], { cwd: repo });
  execFileSync('git', ['config', 'user.email', 'task8@example.invalid'], { cwd: repo });
  fs.writeFileSync(path.join(repo, 'README.md'), 'fixture\n');
  execFileSync('git', ['add', '.'], { cwd: repo });
  execFileSync('git', ['commit', '-qm', 'fixture'], { cwd: repo });
  const expectedSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
  const digest = `sha256:${'a'.repeat(64)}`;
  const manifestBytes = `${JSON.stringify({
    version: 1,
    sha: expectedSha,
    images: { backend: digest, frontend: digest, worker: digest },
  })}\n`;
  const manifestHash = require('node:crypto').createHash('sha256').update(manifestBytes).digest('hex');
  fs.writeFileSync(imageManifest, manifestBytes, { mode: 0o600 });
  fs.writeFileSync(approval, `${JSON.stringify({
    schemaVersion: 1,
    decision: 'STAGING_REHEARSAL_APPROVED',
    scope: 'neryth-production-like-staging',
    target: 'staging',
    sourceSha: expectedSha,
    runId: '20260813T120000Z-test',
    imageManifestSha256: manifestHash,
    gates: canonicalGates.split(','),
  })}\n`, { mode: 0o600 });
  fs.chmodSync(approval, 0o600);
  fs.chmodSync(imageManifest, 0o600);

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
  return { args, approval, bin, env, evidenceDir, expectedSha, imageManifest, repo, runner, stagingStateDir: fs.realpathSync(stagingStateDir), toolLog };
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

function validContext(item) {
  return {
    NERYTH_STAGING_HOSTNAME: 'api.staging.example.invalid',
    NERYTH_STAGING_TARGET_IP: '192.0.2.44',
    NERYTH_STAGING_STATE_DIR: item.stagingStateDir,
    NERYTH_STAGING_COMPOSE_PROJECT: 'neryth-staging-test',
    NERYTH_STAGING_CLOUDFLARE_ZONE: 'staging-zone-test',
  };
}

test('hostile context and option-looking values fail closed in every mode', (t) => {
  const hostileCases = [
    { env: { NERYTH_STAGING_HOSTNAME: 'API.Staging.example.invalid' }, expected: /hostname/i },
    { env: { NERYTH_STAGING_HOSTNAME: 'api.staging_example.invalid' }, expected: /hostname/i },
    { env: { NERYTH_STAGING_TARGET_IP: '999.999.999.999' }, expected: /IP/i },
    { env: { NERYTH_STAGING_TARGET_IP: '192.0.2.044' }, expected: /IP/i },
    { env: { NERYTH_STAGING_TARGET_IP: '::ffff:86.105.4.3' }, expected: /production.*IP|IP.*production/i },
    { env: { NERYTH_STAGING_STATE_DIR: '/srv/staging/../production/state' }, expected: /state/i },
  ];
  for (const mode of ['--dry-run', '--execute']) {
    for (const hostile of hostileCases) {
      const item = fixture(t);
      const result = run(item, { env: { ...validContext(item), ...hostile.env }, mode });
      assert.notEqual(result.status, 0, `${mode} ${JSON.stringify(hostile.env)}`);
      assert.match(`${result.stdout}${result.stderr}`, hostile.expected);
      assertNoExternalToolCall(item);
    }
  }

  const optionValue = fixture(t);
  const args = [...optionValue.args];
  args[args.indexOf('--run-id') + 1] = '--execute';
  const result = run(optionValue, { args });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /requires a value|option/i);
  assertNoExternalToolCall(optionValue);
});

test('staging target context is all-or-none in dry-run and execute modes', (t) => {
  for (const mode of ['--dry-run', '--execute']) {
    const item = fixture(t);
    const result = run(item, {
      mode,
      env: { NERYTH_STAGING_HOSTNAME: 'api.staging.example.invalid' },
    });
    assert.notEqual(result.status, 0, mode);
    assert.match(`${result.stdout}${result.stderr}`, /incomplete_staging_target_context/i);
    assertNoExternalToolCall(item);
  }
});

test('state directory identity is canonical and symlink-safe', (t) => {
  const item = fixture(t);
  const productionState = path.join(path.dirname(item.evidenceDir), 'production-state');
  const deceptiveLink = path.join(path.dirname(item.evidenceDir), 'staging-state');
  fs.mkdirSync(productionState, { mode: 0o700 });
  fs.symlinkSync(productionState, deceptiveLink);
  const result = run(item, {
    env: { ...validContext(item), NERYTH_STAGING_STATE_DIR: deceptiveLink },
    mode: '--dry-run',
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /state.*canonical|state.*symlink|state.*production/i);
  assertNoExternalToolCall(item);
});

test('state directory rejects the production root and component-boundary ancestors or descendants', (t) => {
  const productionRoot = '/home/nerythdeploy/.local/state/neryth';
  const unsafeStates = [
    productionRoot,
    `${productionRoot}/staging-run-not-created`,
    path.dirname(productionRoot),
  ];
  for (const stateDir of unsafeStates) {
    const item = fixture(t);
    const result = run(item, {
      env: { ...validContext(item), NERYTH_STAGING_STATE_DIR: stateDir },
      mode: '--dry-run',
    });
    assert.notEqual(result.status, 0, stateDir);
    assert.match(result.stderr, /state.*production|production.*state/i);
    assertNoExternalToolCall(item);
  }
});

test('nonexistent staging descendants under a canonical staging parent are valid in dry-run', (t) => {
  const item = fixture(t);
  const prospectiveState = path.join(item.stagingStateDir, 'future', 'run-state');
  assert.equal(fs.existsSync(prospectiveState), false);
  const result = run(item, {
    env: { ...validContext(item), NERYTH_STAGING_STATE_DIR: prospectiveState },
    mode: '--dry-run',
  });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  assert.match(result.stdout, /result=READY/);
  assertNoExternalToolCall(item);
});

test('approval binds the exact canonical gate list without omission, reorder, or extras', (t) => {
  const mutations = [
    (gates) => gates.slice(0, -1),
    (gates) => [...gates].reverse(),
    (gates) => [...gates, 'extra-gate'],
    (gates) => [...gates, gates[0]],
  ];
  for (const mutate of mutations) {
    const item = fixture(t);
    const approval = JSON.parse(fs.readFileSync(item.approval, 'utf8'));
    approval.gates = mutate(approval.gates);
    fs.writeFileSync(item.approval, `${JSON.stringify(approval)}\n`, { mode: 0o600 });
    const result = run(item);
    assert.notEqual(result.status, 0, JSON.stringify(approval.gates));
    assert.match(result.stderr, /approval.*gate|gate.*approval|immutable run binding/i);
    assertNoExternalToolCall(item);
  }
});

test('approval and image manifest require exact bound schemas and bounded bytes', (t) => {
  const invalidCases = [
    { key: 'approval', content: '{}\n' },
    { key: 'approval', content: '{"decision":"STAGING_REHEARSAL_APPROVED","sourceSha":"f"}\n' },
    { key: 'approval', content: '{"decision":"STAGING_REHEARSAL_APPROVED","extra":true}\n' },
    { key: 'approval', content: ' {"decision":"STAGING_REHEARSAL_APPROVED"}\n' },
    { key: 'imageManifest', content: '{}\n' },
    { key: 'imageManifest', content: '{"schemaVersion":1,"images":{"backend":"latest"}}\n' },
    { key: 'imageManifest', content: '{"schemaVersion":1,"images":{"backend":"sha256:fixture"},"extra":true}\n' },
    { key: 'approval', content: `${' '.repeat(65536)}\n` },
    { key: 'imageManifest', content: `${' '.repeat(262144)}\n` },
  ];
  for (const invalid of invalidCases) {
    const item = fixture(t);
    fs.writeFileSync(item[invalid.key], invalid.content, { mode: 0o600 });
    const result = run(item);
    assert.notEqual(result.status, 0, `${invalid.key}: ${invalid.content.slice(0, 80)}`);
    assert.match(result.stderr, /approval|image manifest|schema|size|JSON/i);
    assertNoExternalToolCall(item);
  }
});

test('approval and image manifest reject hard links before parsing', (t) => {
  for (const key of ['approval', 'imageManifest']) {
    const item = fixture(t);
    fs.linkSync(item[key], `${item[key]}.second-link`);
    const result = run(item);
    assert.notEqual(result.status, 0, key);
    assert.match(result.stderr, /one link|approval|image manifest/i);
    assertNoExternalToolCall(item);
  }
});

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
    env: validContext(item),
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
      env: { ...validContext(item), ...itemCase.env },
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
