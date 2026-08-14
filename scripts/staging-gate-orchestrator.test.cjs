'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const { test } = require('node:test');

const sourceRoot = path.resolve(__dirname, '..');
const contract = require('./lib/staging-gate-contract.cjs');
const git = contract.findGitExecutable();
const canonicalGates = contract.GATE_DEFINITIONS.map((gate) => gate.slug).join(',');

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function writeCanonical(file, value, mode = 0o600) {
  const bytes = Buffer.from(`${JSON.stringify(value)}\n`);
  fs.writeFileSync(file, bytes, { mode });
  fs.chmodSync(file, mode);
  return { bytes, sha256: sha256(bytes) };
}

function adapterSourceTemplate({
  definition,
  callLog,
  behavior = 'pass',
  mutationPath = null,
  processRecordPath = null,
}) {
  const assertions = JSON.stringify(Object.fromEntries(definition.assertions.map((name) => [name, true])));
  const inputKeys = JSON.stringify(definition.inputKeys);
  return `#!${process.execPath}\n'use strict';\nconst crypto=require('node:crypto');\nconst fs=require('node:fs');\nconst {spawn}=require('node:child_process');\nconst argv=process.argv.slice(2);\nconst hash=(bytes)=>crypto.createHash('sha256').update(bytes).digest('hex');\nconst canonical=(value)=>Buffer.from(JSON.stringify(value)+'\\n');\nif(argv.length!==24||argv[0]!=='--phase'||!['preflight','execute'].includes(argv[1])||argv[2]!=='--gate'||argv[3]!==${JSON.stringify(definition.slug)}||argv[4]!=='--run-id'||argv[6]!=='--source-sha'||argv[8]!=='--rehearsal-manifest-sha256'||argv[10]!=='--image-manifest-sha256'||argv[12]!=='--adapter-executable-sha256'||argv[14]!=='--adapter-config-sha256'||argv[16]!=='--target-sha256'||argv[18]!=='--rehearsal-manifest'||argv[20]!=='--config'||argv[22]!=='--output')process.exit(65);\nconst manifestBytes=fs.readFileSync(argv[19]);\nconst configBytes=fs.readFileSync(argv[21]);\nconst manifest=JSON.parse(manifestBytes);\nconst config=JSON.parse(configBytes);\nconst configKeys=['schemaVersion','scope','gate','target','inputs'];\nconst credentialKeys=['schemaVersion','scope','gate','input','targetSha256','credentialClass','secretMaterialBase64'];\nconst inputKeys=${inputKeys};\nconst inputBindingsValid=config.inputs&&Object.keys(config.inputs).join('\\0')===inputKeys.join('\\0')&&inputKeys.every((key)=>{const item=config.inputs[key];if(!item||Object.keys(item).join('\\0')!=='path\\0sha256')return false;const bytes=fs.readFileSync(item.path);let credential;try{credential=JSON.parse(bytes);}catch{return false;}if(hash(bytes)!==item.sha256||!bytes.equals(canonical(credential))||Object.keys(credential).join('\\0')!==credentialKeys.join('\\0')||credential.schemaVersion!==1||credential.scope!=='neryth-production-like-staging-credential-secret'||credential.gate!==argv[3]||credential.input!==key||credential.targetSha256!==argv[17]||credential.credentialClass!=='staging-only-opaque-token'||typeof credential.secretMaterialBase64!=='string')return false;const token=Buffer.from(credential.secretMaterialBase64,'base64');return token.length>=32&&token.length<=128&&token.toString('base64')===credential.secretMaterialBase64&&/^[A-Za-z0-9._~-]+$/.test(token.toString('ascii'));});\nif(!manifestBytes.equals(canonical(manifest))||!configBytes.equals(canonical(config))||hash(manifestBytes)!==argv[9]||hash(configBytes)!==argv[15]||config.schemaVersion!==1||config.scope!=='neryth-production-like-staging-adapter-config'||config.gate!==argv[3]||Object.keys(config).join('\\0')!==configKeys.join('\\0')||!inputBindingsValid||canonical(config.target).compare(canonical(manifest.target))!==0||hash(canonical(manifest.target))!==argv[17])process.exit(66);\nfs.appendFileSync(${JSON.stringify(callLog)}, argv[3]+':'+argv[1]+'\\n');\nconst bindings={gate:argv[3],runId:argv[5],sourceSha:argv[7],rehearsalManifestSha256:argv[9],imageManifestSha256:argv[11],adapterExecutableSha256:argv[13],adapterConfigSha256:argv[15],targetSha256:argv[17],targetDescriptorVerified:true};\nif(argv[1]==='preflight'){if(${JSON.stringify(behavior)}==='blocked')process.exit(78);const ready={schemaVersion:1,scope:'neryth-production-like-staging-adapter-preflight',...bindings,status:'READY',mutationPerformed:false};process.stdout.write(JSON.stringify(ready)+'\\n');process.exit(0);}\nif(${JSON.stringify(behavior)}==='hang'){for(const signal of ['SIGINT','SIGTERM','SIGHUP'])process.on(signal,()=>{});const descendant=spawn('/bin/sh',['-c','trap "" TERM INT HUP; while :; do /bin/sleep 1; done'],{stdio:'ignore'});fs.writeFileSync(${JSON.stringify(processRecordPath)},JSON.stringify({leader:process.pid,descendant:descendant.pid})+'\\n',{flag:'wx',mode:0o600});setInterval(()=>{},1000);}\nconst output=argv[23];\nif(${JSON.stringify(behavior)}==='malformed'){fs.writeFileSync(output,'{"status":"PASS"}\\n',{flag:'wx',mode:0o600});process.exit(0);}\nif(${JSON.stringify(behavior)}==='mutate')fs.appendFileSync(${JSON.stringify(mutationPath)},'mutation\\n');\nconst evidence={schemaVersion:1,scope:'neryth-production-like-staging-adapter-evidence',...bindings,status:'PASS',assertions:${assertions},cleanupVerified:true};\nfs.writeFileSync(output,JSON.stringify(evidence)+'\\n',{flag:'wx',mode:0o600});\nfs.chmodSync(output,0o600);\n`;
}

function adapterSource(options) {
  return adapterSourceTemplate(options)
    .replace('config.schemaVersion!==1', 'config.schemaVersion!==3')
    .replace(
      "return token.length>=32&&token.length<=128&&token.toString('base64')===credential.secretMaterialBase64&&/^[A-Za-z0-9._~-]+$/.test(token.toString('ascii'));",
      "const value=token.toString('ascii');const charset=key==='storageSecretCredential'?/^[A-Za-z0-9._~+\\/-]+={0,2}$/:/^[A-Za-z0-9._~-]+$/;return token.length>=32&&token.length<=512&&token.toString('base64')===credential.secretMaterialBase64&&Buffer.from(value,'ascii').equals(token)&&charset.test(value);",
    );
}

function fixture(t, options = {}) {
  const temporaryRoot = fs.realpathSync.native(os.tmpdir());
  const root = fs.mkdtempSync(path.join(temporaryRoot, 'neryth-staging-orchestrator-'));
  fs.chmodSync(root, 0o700);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, 'repo');
  const scripts = path.join(repo, 'scripts');
  const lib = path.join(scripts, 'lib');
  const testBin = path.join(repo, 'test-bin');
  fs.mkdirSync(lib, { recursive: true, mode: 0o700 });
  fs.mkdirSync(testBin, { mode: 0o700 });
  const nodeCandidate = path.join(testBin, 'node-22.13.0');
  const nodeDigestFile = `${nodeCandidate}.sha256`;
  fs.writeFileSync(
    nodeCandidate,
    `#!/bin/sh\n[ "$(${JSON.stringify(process.execPath)} -p 'process.versions.node')" = '22.13.0' ] || exit 78\nexec ${JSON.stringify(process.execPath)} "$@"\n`,
    { mode: 0o700 },
  );
  fs.chmodSync(nodeCandidate, 0o700);
  fs.writeFileSync(nodeDigestFile, `${sha256(fs.readFileSync(nodeCandidate))}\n`, { mode: 0o600 });
  fs.chmodSync(nodeDigestFile, 0o600);
  for (const relative of [
    'scripts/staging-gate-orchestrator.sh',
    'scripts/lib/staging-gate-contract.cjs',
    'scripts/lib/staging-adapter-runtime.cjs',
    'scripts/lib/verify-staging-receipt.cjs',
  ]) {
    const destination = path.join(repo, relative);
    let bytes = fs.readFileSync(path.join(sourceRoot, relative));
    if (relative === 'scripts/staging-gate-orchestrator.sh') {
      bytes = Buffer.from(bytes.toString('utf8')
        .replace("NODE_BIN='/opt/neryth/bin/node-22.13.0'", `NODE_BIN='${nodeCandidate}'`)
        .replace("NODE_DIGEST_FILE='/opt/neryth/bin/node-22.13.0.sha256'", `NODE_DIGEST_FILE='${nodeDigestFile}'`)
        .replace('NODE_OWNER_UID=0', `NODE_OWNER_UID=${process.getuid()}`));
    }
    fs.writeFileSync(destination, bytes);
    fs.chmodSync(destination, relative.endsWith('.sh') ? 0o755 : 0o644);
  }
  fs.writeFileSync(path.join(repo, 'README.md'), 'fixture\n');
  execFileSync(git, ['init', '-q'], { cwd: repo });
  execFileSync(git, ['config', 'user.name', 'Task 40 Test'], { cwd: repo });
  execFileSync(git, ['config', 'user.email', 'task40@example.invalid'], { cwd: repo });
  execFileSync(git, ['add', '.'], { cwd: repo });
  execFileSync(git, ['commit', '-qm', 'fixture'], { cwd: repo });
  const expectedSha = execFileSync(git, ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();

  const external = path.join(root, 'external');
  const evidenceDir = path.join(external, 'evidence');
  const stateDirectory = path.join(external, 'neryth-staging-state');
  const adaptersDirectory = path.join(external, 'adapters');
  fs.mkdirSync(evidenceDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(stateDirectory, { mode: 0o700 });
  fs.mkdirSync(adaptersDirectory, { mode: 0o700 });
  for (const directory of [external, evidenceDir, stateDirectory, adaptersDirectory]) fs.chmodSync(directory, 0o700);

  const imageManifestPath = path.join(external, 'images.json');
  const digest = `sha256:${'a'.repeat(64)}`;
  const image = writeCanonical(imageManifestPath, {
    version: 1,
    sha: expectedSha,
    images: { backend: digest, frontend: digest, worker: digest },
  });
  const callLog = path.join(external, 'adapter-calls.log');
  const processRecordPath = path.join(external, 'adapter-processes.json');
  const target = {
    environment: 'staging',
    hostname: 'api.staging.example.invalid',
    targetIp: '127.0.0.1',
    stateDirectory,
    composeProject: 'neryth-staging-test',
    cloudflareParentZone: 'example.invalid',
    cloudflareAccountId: '1'.repeat(32),
    sentryOrganization: 'neryth',
    sentryProject: 'neryth-staging',
    sentryProjectId: '4501234567890123',
    externalProviders: {
      mail: {
        provider: 'cloudflare-email',
        accountId: '1'.repeat(32),
        senderAddress: 'gate@staging.example.invalid',
        testRecipientAddress: 'receipt@staging.example.invalid',
      },
      ai: {
        provider: 'openai',
        projectId: `proj_${'a'.repeat(24)}`,
        projectName: 'neryth-staging',
        chatModel: 'gpt-4o-mini',
        embeddingModel: 'text-embedding-3-small',
      },
      storage: {
        provider: 'cloudflare-r2',
        accountId: '1'.repeat(32),
        accessKeyId: '2'.repeat(32),
        bucket: 'neryth-staging-gate',
        region: 'auto',
      },
      scanner: {
        provider: 'clamav',
        imageDigest: 'sha256:c730bead5fe766dc0edbac5e389b71fc1403a5d3a35c6af9397ad79a52fdc27a',
        definitionsDigest: 'sha256:2be7c3812c81f4f0f9577f718d3bb644e0fd6e021d74b3289fe203bcbdc2ece1',
        writerContract: 'document-malware-scan-v1',
      },
    },
  };
  const targetSha256 = sha256(Buffer.from(`${JSON.stringify(target)}\n`));
  const adapters = {};
  for (const definition of contract.GATE_DEFINITIONS) {
    const executablePath = path.join(adaptersDirectory, `${definition.slug}.cjs`);
    const behavior = options.behaviorGate === definition.slug ? options.behavior : 'pass';
    const bytes = Buffer.from(adapterSource({
      definition,
      callLog,
      behavior,
      mutationPath: path.join(repo, 'README.md'),
      processRecordPath,
    }));
    fs.writeFileSync(executablePath, bytes, { mode: 0o700 });
    fs.chmodSync(executablePath, 0o700);
    const configPath = path.join(adaptersDirectory, `${definition.slug}.config.json`);
    const inputs = {};
    for (const inputKey of definition.inputKeys) {
      const inputPath = path.join(adaptersDirectory, `${definition.slug}-${inputKey}-staging.input`);
      const input = writeCanonical(inputPath, {
        schemaVersion: 1,
        scope: contract.CREDENTIAL_SCOPE,
        gate: definition.slug,
        input: inputKey,
        targetSha256,
        credentialClass: 'staging-only-opaque-token',
        secretMaterialBase64: Buffer.from(
          `fixture-secret-token-${sha256(Buffer.from(`${definition.slug}:${inputKey}`)).slice(0, 32)}`,
          'ascii',
        ).toString('base64'),
      });
      inputs[inputKey] = { path: inputPath, sha256: input.sha256 };
    }
    const config = writeCanonical(configPath, {
      schemaVersion: 3,
      scope: contract.ADAPTER_CONFIG_SCOPE,
      gate: definition.slug,
      target,
      inputs,
    });
    adapters[definition.key] = {
      executablePath,
      executableSha256: sha256(bytes),
      configPath,
      configSha256: config.sha256,
    };
  }

  const signingKeyPath = path.join(external, 'staging-signing-key');
  execFileSync('/usr/bin/ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', signingKeyPath]);
  fs.chmodSync(signingKeyPath, 0o600);
  const signingBytes = fs.readFileSync(signingKeyPath);
  const credentialRoles = contract.GATE_DEFINITIONS.flatMap((gate) => gate.inputKeys);
  const forbiddenSecretDigestsPath = path.join(external, 'staging-forbidden-secret-digests.json');
  const forbiddenSecretDigests = writeCanonical(
    forbiddenSecretDigestsPath,
    Object.fromEntries(credentialRoles.map((role, index) => [role, sha256(Buffer.from(`production-secret-${index}`))])),
  );
  const runId = '20260814T010203Z-test';
  const rehearsalManifestPath = path.join(external, 'rehearsal.json');
  const rehearsal = writeCanonical(rehearsalManifestPath, {
    schemaVersion: 3,
    scope: 'neryth-production-like-staging-rehearsal',
    run: { id: runId },
    source: { sha: expectedSha },
    image: { manifestPath: imageManifestPath, manifestSha256: image.sha256 },
    target,
    adapters,
    credentialPolicy: {
      forbiddenSecretDigestsPath,
      forbiddenSecretDigestsSha256: forbiddenSecretDigests.sha256,
    },
    signing: { privateKeyPath: signingKeyPath, privateKeySha256: sha256(signingBytes) },
  });
  const approvalPath = path.join(external, 'approval.json');
  writeCanonical(approvalPath, {
    schemaVersion: 2,
    decision: 'STAGING_REHEARSAL_APPROVED',
    scope: 'neryth-production-like-staging',
    target: 'staging',
    sourceSha: expectedSha,
    runId,
    rehearsalManifestSha256: rehearsal.sha256,
    gates: contract.GATE_DEFINITIONS.map((gate) => gate.slug),
  });
  const args = [
    '--target', 'staging',
    '--expected-sha', expectedSha,
    '--run-id', runId,
    '--approval', approvalPath,
    '--rehearsal-manifest', rehearsalManifestPath,
    '--evidence-dir', evidenceDir,
    '--gates', canonicalGates,
  ];
  const env = {
    HOME: root,
    LANG: 'C',
    LC_ALL: 'C',
    PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`,
    TMPDIR: temporaryRoot,
  };
  return {
    adapters,
    approvalPath,
    args,
    callLog,
    env,
    evidenceDir,
    expectedSha,
    imageManifestPath,
    rehearsalManifestPath,
    repo,
    root,
    runId,
    runner: path.join(scripts, 'staging-gate-orchestrator.sh'),
    signingKeyPath,
    processRecordPath,
    nodeCandidate,
    nodeDigestFile,
  };
}

function run(item, { args = item.args, env = {}, mode } = {}) {
  const effectiveArgs = [...args];
  if (mode) effectiveArgs.push(mode);
  return spawnSync('/bin/bash', ['-p', item.runner, ...effectiveArgs], {
    cwd: item.repo,
    encoding: 'utf8',
    env: { ...item.env, ...env },
    timeout: 30_000,
  });
}

function assertNoAdapterCall(item) {
  assert.equal(fs.existsSync(item.callLog), false, 'no adapter may run before complete preflight');
}

async function waitUntil(predicate, timeoutMs, message) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(message);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

function groupExists(pgid) {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (error) {
    if (error?.code === 'ESRCH') return false;
    throw error;
  }
}

test('default and explicit dry-run fully preflight manifest bindings without mutation', (t) => {
  for (const mode of [undefined, '--dry-run']) {
    const item = fixture(t);
    const before = fs.readdirSync(item.evidenceDir);
    const result = run(item, { mode });
    assert.equal(result.status, 0, result.stderr || result.error?.message);
    assert.match(result.stdout, /STAGING_GATE_PREFLIGHT.*mode=dry-run.*result=READY/);
    assert.deepEqual(fs.readdirSync(item.evidenceDir), before);
    assertNoAdapterCall(item);
  }
});

test('target comes only from the canonical manifest and ambient staging/provider configuration is rejected', (t) => {
  for (const name of ['NERYTH_STAGING_HOSTNAME', 'DOCKER_HOST', 'COMPOSE_PROJECT_NAME', 'DATABASE_URL', 'PAYMENT_PROVIDER_KEY', 'AWS_CREDENTIAL_FILE']) {
    const item = fixture(t);
    const result = run(item, { env: { [name]: 'ambient' }, mode: '--execute' });
    assert.notEqual(result.status, 0, name);
    assert.match(result.stderr, new RegExp(name, 'i'));
    assertNoAdapterCall(item);
    assert.deepEqual(fs.readdirSync(item.evidenceDir), []);
  }
});

test('Git attestation ignores caller repository redirection variables', (t) => {
  const item = fixture(t);
  const result = run(item, {
    env: {
      GIT_DIR: path.join(item.root, 'attacker.git'),
      GIT_WORK_TREE: path.join(item.root, 'attacker-worktree'),
      GIT_CONFIG_GLOBAL: path.join(item.root, 'attacker.gitconfig'),
    },
    mode: '--dry-run',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /STAGING_GATE_PREFLIGHT.*result=READY/);
  assertNoAdapterCall(item);
});

test('caller PATH and Node preload variables cannot replace the reviewed Node runtime', (t) => {
  const item = fixture(t);
  const attackerDirectory = path.join(item.root, 'attacker-bin');
  const marker = path.join(item.root, 'caller-node-ran');
  fs.mkdirSync(attackerDirectory, { mode: 0o700 });
  fs.writeFileSync(
    path.join(attackerDirectory, 'node'),
    `#!/bin/sh\nprintf owned > ${JSON.stringify(marker)}\nprintf 'STAGING_GATE_EXECUTION_COMPLETE fake\\n'\nexit 0\n`,
    { mode: 0o700 },
  );
  const preload = path.join(item.root, 'preload.cjs');
  fs.writeFileSync(preload, `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'preloaded');\n`);
  const bashPreload = path.join(item.root, 'bash-preload.sh');
  fs.writeFileSync(bashPreload, `printf bash-preloaded > ${JSON.stringify(marker)}\nexit 0\n`, { mode: 0o600 });
  const result = run(item, {
    env: {
      BASH_ENV: bashPreload,
      NODE_OPTIONS: `--require=${preload}`,
      PATH: `${attackerDirectory}:${item.env.PATH}`,
    },
    mode: '--dry-run',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /STAGING_GATE_PREFLIGHT.*result=READY/);
  assert.equal(fs.existsSync(marker), false);
});

test('pinned Node runtime digest and single-link identity are verified before runtime execution', (t) => {
  for (const mutation of ['digest-drift', 'hardlink']) {
    const item = fixture(t);
    if (mutation === 'digest-drift') fs.appendFileSync(item.nodeCandidate, '\n# changed\n');
    else fs.linkSync(item.nodeCandidate, `${item.nodeCandidate}.alias`);
    const result = run(item, { mode: '--dry-run' });
    assert.equal(result.status, 78, `${mutation}: ${result.stderr}`);
    assert.match(result.stderr, /pinned root-owned Node\.js 22\.13\.0.*changed|BLOCKED_EXTERNAL_INPUT/i);
    assertNoAdapterCall(item);
  }
});

test('missing adapter config, credential input, credential policy or trusted signing key blocks with exit 78 before any adapter or receipt', (t) => {
  for (const missing of ['config', 'credential', 'credential-policy', 'signing']) {
    const item = fixture(t);
    if (missing === 'config') fs.rmSync(item.adapters.forwardFix.configPath);
    else if (missing === 'credential') {
      const config = JSON.parse(fs.readFileSync(item.adapters.forwardFix.configPath, 'utf8'));
      fs.rmSync(config.inputs.migrationCredential.path);
    }
    else if (missing === 'credential-policy') {
      const manifest = JSON.parse(fs.readFileSync(item.rehearsalManifestPath, 'utf8'));
      fs.rmSync(manifest.credentialPolicy.forbiddenSecretDigestsPath);
    } else fs.rmSync(item.signingKeyPath);
    const result = run(item, { mode: '--execute' });
    assert.equal(result.status, 78, `${missing}: ${result.stderr}`);
    assert.match(result.stderr, /BLOCKED_EXTERNAL_INPUT/i);
    assertNoAdapterCall(item);
    assert.deepEqual(fs.readdirSync(item.evidenceDir), []);
  }
});

test('an adapter exit 78 or exit-zero malformed evidence never produces a receipt', (t) => {
  for (const [behavior, expectedStatus] of [['blocked', 78], ['malformed', 1]]) {
    const item = fixture(t, { behaviorGate: 'backup-restore', behavior });
    const result = run(item, { mode: '--execute' });
    assert.equal(result.status, expectedStatus, `${behavior}: ${result.stderr}`);
    assert.equal(fs.existsSync(path.join(item.evidenceDir, 'staging-gate.json')), false);
    assert.equal(fs.existsSync(path.join(item.evidenceDir, 'staging-gate.json.sig')), false);
  }
});

test('post-run source mutation fails reattestation after semantic adapters and emits no receipt', (t) => {
  const item = fixture(t, { behaviorGate: 'cloudflare-waf', behavior: 'mutate' });
  const result = run(item, { mode: '--execute' });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /Git worktree|clean.*worktree|attestation/i);
  assert.equal(fs.existsSync(path.join(item.evidenceDir, 'staging-gate.json')), false);
  assert.equal(fs.existsSync(path.join(item.evidenceDir, 'staging-gate.json.sig')), false);
});

for (const interruptSignal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  test(`${interruptSignal} of the orchestrator drains the exact adapter-owned process group before failure`, { timeout: 15_000 }, async (t) => {
    const item = fixture(t, { behaviorGate: 'backup-restore', behavior: 'hang' });
    const child = spawn('/bin/bash', ['-p', item.runner, ...item.args, '--execute'], {
      cwd: item.repo,
      env: item.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    let adapterPgid;
    t.after(() => {
      try { child.kill('SIGKILL'); } catch { /* already exited */ }
      if (adapterPgid) {
        try { process.kill(-adapterPgid, 'SIGKILL'); } catch { /* verified absent or test cleanup */ }
      }
    });
    await waitUntil(
      () => fs.existsSync(item.processRecordPath),
      5_000,
      'adapter process record was not created',
    );
    const record = JSON.parse(fs.readFileSync(item.processRecordPath, 'utf8'));
    adapterPgid = record.leader;
    assert.equal(groupExists(adapterPgid), true, 'adapter-owned process group must be live before interruption');
    assert.equal(child.kill(interruptSignal), true);
    const result = await Promise.race([
      new Promise((resolve) => child.once('close', (status, signal) => resolve({ status, signal }))),
      new Promise((_, reject) => setTimeout(() => reject(new Error(`orchestrator did not terminate after ${interruptSignal}`)), 7_000)),
    ]);
    assert.notEqual(result.status, 0, `${stdout}\n${stderr}`);
    assert.match(stderr, new RegExp(`interrupted by ${interruptSignal}|STAGING_GATE_FAILED`, 'i'));
    await waitUntil(() => !groupExists(adapterPgid), 3_000, 'adapter process group survived orchestrator failure');
    assert.equal(fs.existsSync(path.join(item.evidenceDir, 'staging-gate.json')), false);
    assert.equal(fs.existsSync(path.join(item.evidenceDir, 'staging-gate.json.sig')), false);
    adapterPgid = undefined;
  });
}

test('eight real bound disposable adapters can produce only a signed fixture receipt after semantic PASS and cleanup', (t) => {
  const item = fixture(t);
  const result = run(item, { mode: '--execute' });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  assert.match(result.stdout, /STAGING_GATE_EXECUTION_COMPLETE/);
  const receiptPath = path.join(item.evidenceDir, 'staging-gate.json');
  const signaturePath = `${receiptPath}.sig`;
  assert.equal(fs.statSync(receiptPath).mode & 0o777, 0o600);
  assert.equal(fs.statSync(signaturePath).mode & 0o777, 0o600);
  const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
  assert.equal(receipt.overall, 'PASS');
  assert.deepEqual(Object.keys(receipt.gates), contract.GATE_DEFINITIONS.map((gate) => gate.key));
  assert.ok(Object.values(receipt.gates).every((gate) => gate.status === 'PASS'));
  assert.deepEqual(receipt.cleanup, {
    ephemeralResourcesZero: true,
    stagingTestDataRemoved: true,
    providerFixturesRevoked: true,
  });
  assert.equal(fs.readFileSync(item.callLog, 'utf8').trim().split('\n').length, 16);
});

test('wrong SHA, dirty source, production target and preexisting output fail before adapter execution', (t) => {
  const wrong = fixture(t);
  const wrongArgs = [...wrong.args];
  wrongArgs[wrongArgs.indexOf('--expected-sha') + 1] = 'f'.repeat(40);
  let result = run(wrong, { args: wrongArgs, mode: '--execute' });
  assert.notEqual(result.status, 0);
  assertNoAdapterCall(wrong);

  const dirty = fixture(t);
  fs.writeFileSync(path.join(dirty.repo, 'dirty.txt'), 'dirty\n');
  result = run(dirty, { mode: '--execute' });
  assert.notEqual(result.status, 0);
  assertNoAdapterCall(dirty);

  const production = fixture(t);
  const productionArgs = [...production.args];
  productionArgs[productionArgs.indexOf('--target') + 1] = 'production';
  result = run(production, { args: productionArgs, mode: '--execute' });
  assert.equal(result.status, 2);
  assertNoAdapterCall(production);

  const existing = fixture(t);
  fs.writeFileSync(path.join(existing.evidenceDir, 'staging-gate.json'), 'existing\n', { mode: 0o600 });
  result = run(existing, { mode: '--execute' });
  assert.notEqual(result.status, 0);
  assertNoAdapterCall(existing);
});

test('approval, rehearsal manifest and manifest-bound files reject symlinks, hard links and permissive modes', (t) => {
  for (const kind of ['approval-symlink', 'manifest-hardlink', 'config-mode']) {
    const item = fixture(t);
    const args = [...item.args];
    if (kind === 'approval-symlink') {
      const link = path.join(path.dirname(item.approvalPath), 'approval-link.json');
      fs.symlinkSync(item.approvalPath, link);
      args[args.indexOf('--approval') + 1] = link;
    } else if (kind === 'manifest-hardlink') {
      fs.linkSync(item.rehearsalManifestPath, `${item.rehearsalManifestPath}.hardlink`);
    } else {
      fs.chmodSync(item.adapters.redisOutage.configPath, 0o640);
    }
    const result = run(item, { args, mode: '--execute' });
    assert.notEqual(result.status, 0, kind);
    assertNoAdapterCall(item);
    assert.equal(fs.existsSync(path.join(item.evidenceDir, 'staging-gate.json')), false);
  }
});
