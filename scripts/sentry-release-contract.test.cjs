'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
  createFixture,
  runDeploy,
} = require('./deploy-email-quiesce.test.cjs');

const root = path.resolve(__dirname, '..');
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), 'utf8');

test('production build and runtime bind Sentry to the deploy-approved exact SHA', () => {
  const dockerfile = read('Dockerfile.frontend');
  const compose = read('docker-compose.prod.yml');
  const deploy = read('scripts/deploy.sh');

  assert.match(dockerfile, /ARG NERYTH_RELEASE_SHA=""/);
  assert.match(dockerfile, /VITE_NERYTH_RELEASE_SHA=\$NERYTH_RELEASE_SHA/);
  assert.match(
    dockerfile,
    /LABEL org\.opencontainers\.image\.revision=\$NERYTH_RELEASE_SHA/,
  );

  assert.equal(
    (compose.match(/NERYTH_RELEASE_SHA: \$\{NERYTH_RELEASE_SHA:-\}/g) || []).length,
    3,
    'backend, worker, and frontend build must receive the same release SHA',
  );

  assert.match(deploy, /EXPECTED_SHA\|NERYTH_RELEASE_SHA\|PREVIOUS_RELEASE_SHA/);
  assert.match(deploy, /export NERYTH_RELEASE_SHA="\$EXPECTED_SHA"/);
  assert.match(deploy, /verify_frontend_image_release_identity "\$NEW_FRONTEND_IMAGE_ID"/);
  assert.match(deploy, /verify_frontend_image_release_identity "\$PREPARED_FRONTEND_IMAGE_ID"/);
  assert.match(
    deploy,
    /index \.Config\.Labels "org\.opencontainers\.image\.revision"/,
  );
  assert.ok(
    deploy.indexOf('export NERYTH_RELEASE_SHA="$EXPECTED_SHA"')
      < deploy.indexOf('docker compose -f "$COMPOSE_FILE" build --no-cache'),
    'release SHA must be exported before image construction',
  );
});

test('frontend release binding does not enable publicly served source maps', () => {
  const viteConfig = read('frontend/vite.config.ts');
  const dockerfile = read('Dockerfile.frontend');

  assert.doesNotMatch(viteConfig, /sourcemap\s*:\s*true/);
  assert.doesNotMatch(dockerfile, /\.map\b|sourcemap/i);
});

test('deploy environment cannot override the exact release identity', (t) => {
  const fixture = createFixture(t);
  fs.appendFileSync(
    path.join(fixture.dir, '.env'),
    `NERYTH_RELEASE_SHA=${'f'.repeat(40)}\n`,
  );

  const result = runDeploy(fixture);

  assert.notEqual(result.status, 0);
  assert.match(
    `${result.stdout}\n${result.stderr}`,
    /\.env may not override deploy control variable NERYTH_RELEASE_SHA/,
  );
  const commands = fs.existsSync(fixture.logFile)
    ? fs.readFileSync(fixture.logFile, 'utf8')
    : '';
  assert.doesNotMatch(commands, /"build"|"up"|"run"/);
});

test('dedicated worker initializes and flushes exact-release telemetry', () => {
  const worker = read('backend/src/workers/index.ts');

  assert.match(worker, /initializeTelemetry: initSentry/);
  assert.match(worker, /dependencies\.initializeTelemetry\(\)/);
  assert.match(worker, /await flushSentry\(\)/);
  assert.match(worker, /flushTelemetry: flushSentry/);
  assert.match(worker, /captureTelemetryException\(error, \{ component: 'worker-bootstrap' \}\)/);
});

test('prepared-image label readback rejects a mismatched embedded release', (t) => {
  const deploy = read('scripts/deploy.sh');
  const functionMatch = deploy.match(
    /verify_frontend_image_release_identity\(\) \{[\s\S]*?^\}/m,
  );
  assert.ok(functionMatch, 'frontend image release verifier must be present');

  const fixture = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'neryth-sentry-label-'));
  t.after(() => fs.rmSync(fixture, { recursive: true, force: true }));
  const fakeDocker = path.join(fixture, 'docker');
  fs.writeFileSync(
    fakeDocker,
    '#!/bin/sh\nprintf "%s\\n" "$HARNESS_LABEL"\n',
    { mode: 0o755 },
  );
  const expectedSha = 'c'.repeat(40);
  const run = (label) => spawnSync(
    'bash',
    ['-c', `set -eu\n${functionMatch[0]}\nverify_frontend_image_release_identity sha256:fixture`],
    {
      cwd: fixture,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${fixture}:${process.env.PATH}`,
        EXPECTED_SHA: expectedSha,
        HARNESS_LABEL: label,
      },
    },
  );

  const accepted = run(expectedSha);
  assert.equal(accepted.status, 0, accepted.stderr);

  const rejected = run('d'.repeat(40));
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /release identity does not match/i);
});
