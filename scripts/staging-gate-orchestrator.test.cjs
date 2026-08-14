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
  return `#!${process.execPath}\n'use strict';\nconst crypto=require('node:crypto');\nconst fs=require('node:fs');\nconst {spawn}=require('node:child_process');\nconst argv=process.argv.slice(2);\nconst hash=(bytes)=>crypto.createHash('sha256').update(bytes).digest('hex');\nconst canonical=(value)=>Buffer.from(JSON.stringify(value)+'\\n');\nconst H=(label)=>hash(Buffer.from(label));\nif(argv.length!==26||argv[0]!=='--phase'||!['preflight','execute'].includes(argv[1])||argv[2]!=='--gate'||argv[3]!==${JSON.stringify(definition.slug)}||argv[4]!=='--run-id'||argv[6]!=='--source-sha'||argv[8]!=='--rehearsal-manifest-sha256'||argv[10]!=='--image-manifest-sha256'||argv[12]!=='--credential-policy-sha256'||argv[14]!=='--adapter-executable-sha256'||argv[16]!=='--adapter-config-sha256'||argv[18]!=='--target-sha256'||argv[20]!=='--rehearsal-manifest'||argv[22]!=='--config'||argv[24]!=='--output')process.exit(65);\nconst manifestBytes=fs.readFileSync(argv[21]);\nconst configBytes=fs.readFileSync(argv[23]);\nconst manifest=JSON.parse(manifestBytes);\nconst config=JSON.parse(configBytes);\nif(!manifestBytes.equals(canonical(manifest))||!configBytes.equals(canonical(config))||hash(manifestBytes)!==argv[9]||hash(configBytes)!==argv[17]||config.schemaVersion!==3||config.scope!=='neryth-production-like-staging-adapter-config'||config.gate!==argv[3]||canonical(config.target).compare(canonical(manifest.target))!==0||hash(canonical(manifest.target))!==argv[19])process.exit(66);\nfs.appendFileSync(${JSON.stringify(callLog)}, argv[3]+':'+argv[1]+'\\n');\nconst bindings={gate:argv[3],runId:argv[5],sourceSha:argv[7],rehearsalManifestSha256:argv[9],imageManifestSha256:argv[11],credentialPolicySha256:argv[13],adapterExecutableSha256:argv[15],adapterConfigSha256:argv[17],targetSha256:argv[19],targetDescriptorVerified:true};\nif(argv[1]==='preflight'){if(${JSON.stringify(behavior)}==='blocked')process.exit(78);const ready={schemaVersion:1,scope:'neryth-production-like-staging-adapter-preflight',...bindings,status:'READY',mutationPerformed:false};process.stdout.write(JSON.stringify(ready)+'\\n');process.exit(0);}\nif(${JSON.stringify(behavior)}==='hang'){for(const signal of ['SIGINT','SIGTERM','SIGHUP'])process.on(signal,()=>{});const descendant=spawn('/bin/sh',['-c','trap "" TERM INT HUP; while :; do /bin/sleep 1; done'],{stdio:'ignore'});fs.writeFileSync(${JSON.stringify(processRecordPath)},JSON.stringify({leader:process.pid,descendant:descendant.pid})+'\\n',{flag:'wx',mode:0o600});setInterval(()=>{},1000);}\nconst output=argv[25];\nif(${JSON.stringify(behavior)}==='malformed'){fs.writeFileSync(output,'{"status":"PASS"}\\n',{flag:'wx',mode:0o600});process.exit(0);}\nif(${JSON.stringify(behavior)}==='mutate')fs.appendFileSync(${JSON.stringify(mutationPath)},'mutation\\n');\nconst image=JSON.parse(fs.readFileSync(manifest.image.manifestPath));\nconst definitions=JSON.parse(fs.readFileSync(image.definitions.manifestPath));\nconst maps=JSON.parse(fs.readFileSync(image.sourceMaps.manifestPath));\nconst target=manifest.target;\nlet observations;\nswitch(argv[3]){\ncase 'backup-restore': observations={backupArtifactSha256:H('backup'),backupSignatureSha256:H('backup-signature'),sourceInventorySha256:H('inventory'),restoredInventorySha256:H('inventory'),restoredFixtureCount:3,residualFixtureCount:0};break;\ncase 'failed-deploy':{const baseline=hash(canonical(image.baseline));observations={baselineImageManifestSha256:baseline,candidateImageManifestSha256:argv[11],rollbackImageManifestSha256:baseline,baselineSourceSha:image.baseline.sourceSha,candidateSourceSha:argv[7],rollbackSourceSha:image.baseline.sourceSha,failureReadbackSha256:H('failed-readback'),healthReadbackSha256:H('healthy-readback'),failedTransactionCount:1};break;}\ncase 'forward-fix': observations={failedMigrationSha256:H('failed-migration'),repairMigrationSha256:H('repair-migration'),schemaBeforeSha256:H('schema-before'),schemaAfterFailureSha256:H('schema-before'),schemaAfterRepairSha256:H('schema-repaired'),failedMigrationCount:1,pendingMigrationCount:0,writerReadbackSha256:H('writer')};break;\ncase 'redis-outage': observations={submittedCount:3,terminalCount:3,uniqueTerminalCount:3,waitingCount:0,activeCount:0,delayedCount:0,failedCount:0,lostCount:0,duplicateCount:0};break;\ncase 'provider-outage': observations={mailIdentitySha256:hash(canonical(target.externalProviders.mail)),mailRouteReadbackSha256:H('mail-route'),mailDeliveryReadbackSha256:H('mail-delivery'),mailOutageCount:2,mailRecoveryCount:2,mailResidualCount:0,aiIdentitySha256:hash(canonical(target.externalProviders.ai)),aiChatReadbackSha256:H('ai-chat'),aiEmbeddingReadbackSha256:H('ai-embed'),aiOutageCount:2,aiRecoveryCount:2,aiResidualCount:0,storageIdentitySha256:hash(canonical(target.externalProviders.storage)),storageReadbackSha256:H('storage'),storageOutageCount:2,storageRecoveryCount:2,storageResidualCount:0,scannerIdentitySha256:hash(canonical(target.externalProviders.scanner)),scannerImageDigest:image.images.clamav,scannerDefinitionsDigest:definitions.definitionsDigest,scannerCleanCount:1,scannerInfectedCount:1,scannerFailedCount:1,scannerRagExcludedCount:2,scannerResidualCount:0,productionCredentialMatchCount:0};break;\ncase 'secret-rotation': observations={preCurrentAcceptedCount:1,preReplacementRejectedCount:1,overlapCurrentAcceptedCount:1,overlapReplacementAcceptedCount:1,postCurrentRejectedCount:1,postReplacementAcceptedCount:1,revokedFixtureResidualCount:0};break;\ncase 'sentry': observations={sentryProjectSha256:hash(canonical({organization:target.sentryOrganization,project:target.sentryProject,projectId:target.sentryProjectId})),releaseSha:argv[7],environmentSha256:hash(Buffer.from('staging')),deliveredEventSha256:H('event'),sourceMapUploadSha256:maps.hiddenSourceMapSha256,sourceMapReadbackSha256:maps.hiddenSourceMapSha256,deliveredEventCount:1,productionProjectMatchCount:0};break;\ncase 'cloudflare-waf': observations={baselineRulesetSha256:H('rules-baseline'),mutatedRulesetSha256:H('rules-mutated'),restoredRulesetSha256:H('rules-baseline'),productionRulesetBeforeSha256:H('prod-rules'),productionRulesetAfterSha256:H('prod-rules'),tunnelRouteSha256:hash(canonical({hostname:target.hostname,targetIp:target.targetIp,cloudflareAccountId:target.cloudflareAccountId,cloudflareParentZone:target.cloudflareParentZone})),challengeCount:1,blockCount:1,allowCount:1,temporaryRuleCountAfter:0};break;}\nconst cleanup={journalPendingCount:0,localObjectCount:0,remoteObjectCount:0,productFixtureCount:0,liveProcessGroupCount:0};\nconst evidence={schemaVersion:2,scope:'neryth-production-like-staging-adapter-evidence',...bindings,status:'PASS',assertions:${assertions},observations,cleanup};\nfs.writeFileSync(output,JSON.stringify(evidence)+'\\n',{flag:'wx',mode:0o600});\nfs.chmodSync(output,0o600);\n`;
}

function adapterSource(options) {
  const inputKeys = JSON.stringify(options.definition.inputKeys);
  const credentialClasses = JSON.stringify(Object.fromEntries(
    options.definition.inputKeys.map((key) => [key, contract.CREDENTIAL_CLASSES[key]]),
  ));
  return adapterSourceTemplate(options)
    .replace(
      'const config=JSON.parse(configBytes);\n',
      `const config=JSON.parse(configBytes);\nconst inputKeys=${inputKeys};\nconst credentialClasses=${credentialClasses};\nconst imageBytes=fs.readFileSync(manifest.image.manifestPath);\nconst imageValue=JSON.parse(imageBytes);\nconst policyBytes=fs.readFileSync(manifest.credentialPolicy.path);\nconst infrastructureBytes=fs.readFileSync(manifest.runtime.infrastructure.path);\nconst infrastructure=JSON.parse(infrastructureBytes);\nconst definitionsBytes=fs.readFileSync(imageValue.definitions.manifestPath);\nconst definitionsValue=JSON.parse(definitionsBytes);\nconst definitionsArtifactBytes=fs.readFileSync(definitionsValue.definitionsArtifactPath);\nconst sourceMapsBytes=fs.readFileSync(imageValue.sourceMaps.manifestPath);\nconst sourceMapsValue=JSON.parse(sourceMapsBytes);\nconst sourceMapBundleBytes=fs.readFileSync(sourceMapsValue.bundlePath);\nconst services=['api','frontend','postgres','redis','clamav','faultProxy'];\nconst infrastructureValid=hash(infrastructureBytes)===manifest.runtime.infrastructure.sha256&&infrastructure.runId===argv[5]&&infrastructure.sourceSha===argv[7]&&infrastructure.targetSha256===argv[19]&&infrastructure.compositionDriver==='docker-cli-primitives'&&Object.keys(infrastructure.services).join('\\0')===services.join('\\0')&&services.every((role)=>infrastructure.services[role].host==='127.0.0.1'&&Number.isSafeInteger(infrastructure.services[role].port)&&infrastructure.services[role].protocol==='tcp');\nconst artifactsValid=hash(definitionsBytes)===imageValue.definitions.manifestSha256&&hash(definitionsArtifactBytes)===definitionsValue.definitionsArtifactSha256&&definitionsValue.definitionsDigest==='sha256:'+definitionsValue.definitionsArtifactSha256&&hash(sourceMapsBytes)===imageValue.sourceMaps.manifestSha256&&hash(sourceMapBundleBytes)===sourceMapsValue.bundleSha256&&sourceMapsValue.hiddenSourceMapSha256===sourceMapsValue.bundleSha256;\nconst inputsValid=config.inputs&&Object.keys(config.inputs).join('\\0')===inputKeys.join('\\0')&&inputKeys.every((key)=>{const binding=config.inputs[key];if(!binding||Object.keys(binding).join('\\0')!=='path\\0sha256')return false;const bytes=fs.readFileSync(binding.path);let value;try{value=JSON.parse(bytes);}catch{return false;}return hash(bytes)===binding.sha256&&bytes.equals(canonical(value))&&Object.keys(value).join('\\0')==='schemaVersion\\0scope\\0runId\\0gate\\0input\\0targetSha256\\0credentialClass\\0secretMaterialBase64'&&value.schemaVersion===2&&value.scope==='neryth-production-like-staging-credential-secret'&&value.runId===argv[5]&&value.gate===argv[3]&&value.input===key&&value.targetSha256===argv[19]&&value.credentialClass===credentialClasses[key]&&typeof value.secretMaterialBase64==='string';});\n`,
    )
    .replace(
      'if(!manifestBytes.equals(canonical(manifest))',
      'if(hash(fs.readFileSync(__filename))!==argv[15]||hash(imageBytes)!==argv[11]||hash(policyBytes)!==argv[13]||!infrastructureValid||!artifactsValid||!inputsValid||!manifestBytes.equals(canonical(manifest))',
    )
    .replace(
      'const policyBytes=fs.readFileSync(manifest.credentialPolicy.path);',
      'const policyBytes=fs.readFileSync(manifest.credentialPolicy.path);const policyValue=JSON.parse(policyBytes);',
    )
    .replace(
      'const inputsValid=config.inputs',
      `const dependencyValid=manifest.adapters[${JSON.stringify(options.definition.key)}].dependencies.every((binding)=>hash(fs.readFileSync(binding.path))===binding.sha256);\nconst inputsValid=config.inputs`,
    )
    .replace(
      "&&typeof value.secretMaterialBase64==='string';});",
      "&&typeof value.secretMaterialBase64==='string'&&(()=>{if(!/^[A-Za-z0-9+/]+={0,2}$/.test(value.secretMaterialBase64))return false;const decoded=Buffer.from(value.secretMaterialBase64,'base64');if(decoded.toString('base64')!==value.secretMaterialBase64)return false;const text=decoded.toString('ascii');const denied=new Set(['active','previous','overlap'].flatMap((setName)=>policyValue.roles[key][setName]));if(denied.has(hash(decoded)))return false;if(value.credentialClass==='provider-bearer')return decoded.length>=32&&decoded.length<=4096&&/^[A-Za-z0-9._~+\\/-]+={0,2}$/.test(text);if(value.credentialClass==='scanner-fixture-login-password')return decoded.length>=32&&decoded.length<=128&&/^[A-Za-z0-9]+$/.test(text);if(value.credentialClass==='r2-secret-access-key')return decoded.length>=32&&decoded.length<=128&&((decoded.length===64&&/^[0-9a-f]{64}$/.test(text))||/^[A-Za-z0-9+/]+={0,2}$/.test(text));if(value.credentialClass==='email-correlation-secret')return decoded.length>=64&&decoded.length<=512&&/^[A-Za-z0-9._~+\\/-]+={0,2}$/.test(text);return decoded.length>=32&&decoded.length<=128&&/^[A-Za-z0-9._~-]+$/.test(text);})();});",
    )
    .replace('||!infrastructureValid||', '||!dependencyValid||!infrastructureValid||')
    .replace(
      `fs.appendFileSync(${JSON.stringify(options.callLog)}, argv[3]+':'+argv[1]+'\\n');\n`,
      '',
    )
    .replace(
      `if(${JSON.stringify(options.behavior)}==='hang')`,
      `fs.appendFileSync(${JSON.stringify(options.callLog)}, argv[3]+':execute\\n');\nif(${JSON.stringify(options.behavior)}==='blocked')process.exit(78);\nif(${JSON.stringify(options.behavior)}==='hang'||(${JSON.stringify(options.behavior)}==='hang-once'&&!fs.existsSync(${JSON.stringify(options.processRecordPath)})))`,
    )
    .replace(
      "const baseline=hash(canonical(image.baseline));observations={baselineImageManifestSha256:baseline,candidateImageManifestSha256:argv[11]",
      "const baseline=hash(canonical(image.baseline.images));const candidate=hash(canonical(image.images));observations={baselineImageSetSha256:baseline,candidateImageSetSha256:candidate",
    )
    .replace(
      'rollbackImageManifestSha256:baseline',
      'rollbackImageSetSha256:baseline',
    )
    .replace(
      'storageResidualCount:0,scannerIdentitySha256:',
      'storageResidualCount:0,preexistingSignedUrlCount:2,signedUrlMaxTtlSeconds:600,signedUrlDrainDurationSeconds:600,signedUrlExpiredCount:2,signedUrlPostExpiryDeniedCount:2,signedUrlExpiryReadbackSha256:H(\'signed-url-expiry\'),scannerIdentitySha256:',
    )
    .replace(
      "mailDeliveryReadbackSha256:H('mail-delivery')",
      "mailRestoredRouteReadbackSha256:H('mail-route')",
    )
    .replaceAll('maps.hiddenSourceMapSha256', 'maps.hiddenSourceMapSetSha256')
    .replace(
      'sourceMapsValue.hiddenSourceMapSha256===sourceMapsValue.bundleSha256',
      'sourceMapsValue.frontendImageDigest===imageValue.images.frontend&&sourceMapsValue.servedJsSetSha256===imageValue.sourceMaps.servedJsSha256&&/^[0-9a-f]{64}$/.test(sourceMapsValue.hiddenSourceMapSetSha256)&&sourceMapsValue.mapsExcludedFromImage===true',
    )
    .replace(
      'organization:target.sentryOrganization,project:',
      'organization:target.sentryOrganization,region:target.sentryRegion,project:',
    )
    .replace(
      'setInterval(()=>{},1000);',
      'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0);',
    );
}

function lifecycleSource(callLog) {
  const source = `#!${process.execPath}\n'use strict';\nconst crypto=require('node:crypto');\nconst fs=require('node:fs');\nconst argv=process.argv.slice(2);\nconst hash=(bytes)=>crypto.createHash('sha256').update(bytes).digest('hex');\nconst canonical=(value)=>Buffer.from(JSON.stringify(value)+'\\n');\nif(argv.length!==22||argv[0]!=='--phase'||!['preflight','provision','recover','finalize'].includes(argv[1])||argv[2]!=='--run-id'||argv[4]!=='--source-sha'||argv[6]!=='--rehearsal-manifest-sha256'||argv[8]!=='--target-sha256'||argv[10]!=='--rehearsal-manifest'||argv[12]!=='--journal'||argv[14]!=='--cleanup-evidence'||argv[16]!=='--config'||argv[18]!=='--lifecycle-executable-sha256'||argv[20]!=='--lifecycle-config-sha256')process.exit(65);\nconst phase=argv[1];\nfs.appendFileSync(${JSON.stringify(callLog)},'lifecycle:'+phase+'\\n');\nconst counts={journalPendingCount:0,localObjectCount:0,remoteObjectCount:0,productFixtureCount:0,liveProcessGroupCount:0};\nconst replace=(file,value)=>{const tmp=file+'.tmp-'+process.pid;fs.writeFileSync(tmp,canonical(value),{flag:'wx',mode:0o600});fs.renameSync(tmp,file);fs.chmodSync(file,0o600);};\nif(phase==='provision'){const journal=JSON.parse(fs.readFileSync(argv[13]));journal.phase='provisioned';replace(argv[13],journal);}\nif(phase==='recover'||phase==='finalize'){const journal=JSON.parse(fs.readFileSync(argv[13]));journal.phase='finalized';journal.status='cleanup-verified';journal.resources={localObjects:[],remoteObjects:[],productFixtures:[],processGroups:[]};replace(argv[13],journal);const journalBytes=fs.readFileSync(argv[13]);const inventory=hash(Buffer.from('restored-baseline'));const cleanup={schemaVersion:1,scope:'neryth-production-like-staging-cleanup-evidence',runId:argv[3],sourceSha:argv[5],rehearsalManifestSha256:argv[7],targetSha256:argv[9],journalSha256:hash(journalBytes),beforeInventorySha256:inventory,afterInventorySha256:inventory,counts};fs.writeFileSync(argv[15],canonical(cleanup),{flag:'wx',mode:0o600});fs.chmodSync(argv[15],0o600);}\nconst result={schemaVersion:1,scope:'neryth-production-like-staging-lifecycle-result',phase,runId:argv[3],sourceSha:argv[5],rehearsalManifestSha256:argv[7],targetSha256:argv[9],status:phase==='preflight'?'READY':'PASS',mutationPerformed:phase!=='preflight',counts};\nprocess.stdout.write(JSON.stringify(result)+'\\n');\n`;
  return source
    .replace(
      "const phase=argv[1];\n",
      "const manifestBytes=fs.readFileSync(argv[11]);\nconst configBytes=fs.readFileSync(argv[17]);\nlet manifest,config;try{manifest=JSON.parse(manifestBytes);config=JSON.parse(configBytes);}catch{process.exit(66);}\nconst dependenciesValid=manifest.lifecycle.dependencies.every((binding)=>hash(fs.readFileSync(binding.path))===binding.sha256);\nif(!dependenciesValid||hash(fs.readFileSync(__filename))!==argv[19]||hash(manifestBytes)!==argv[7]||hash(configBytes)!==argv[21]||!manifestBytes.equals(canonical(manifest))||!configBytes.equals(canonical(config))||config.runId!==argv[3]||config.sourceSha!==argv[5]||config.targetSha256!==argv[9])process.exit(66);\nconst phase=argv[1];\n",
    )
    .replace(
      `fs.appendFileSync(${JSON.stringify(callLog)},'lifecycle:'+phase+'\\n');`,
      `if(phase!=='preflight')fs.appendFileSync(${JSON.stringify(callLog)},'lifecycle:'+phase+'\\n');`,
    )
    .replace(
      "journal.phase='finalized';journal.status='cleanup-verified';journal.resources={localObjects:[],remoteObjects:[],productFixtures:[],processGroups:[]};",
      "journal.phase='finalizing';journal.status='pending-recovery';journal.resources={localObjects:[],remoteObjects:[],productFixtures:[],processGroups:journal.resources.processGroups};",
    )
    .replace(
      "const journalBytes=fs.readFileSync(argv[13]);const inventory=hash(Buffer.from('restored-baseline'));const cleanup={schemaVersion:1,scope:'neryth-production-like-staging-cleanup-evidence',runId:argv[3],sourceSha:argv[5],rehearsalManifestSha256:argv[7],targetSha256:argv[9],journalSha256:hash(journalBytes),beforeInventorySha256:inventory,afterInventorySha256:inventory,counts};fs.writeFileSync(argv[15],canonical(cleanup),{flag:'wx',mode:0o600});fs.chmodSync(argv[15],0o600);",
      '',
    )
    .replace(
      'const result={',
      "const inventory=hash(Buffer.from('restored-baseline'));\nconst result={",
    )
    .replace(
      "mutationPerformed:phase!=='preflight',counts",
      "mutationPerformed:phase!=='preflight',...((phase==='recover'||phase==='finalize')?{beforeInventorySha256:inventory,afterInventorySha256:inventory}:{}),counts",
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
  const testBin = path.join(root, 'test-bin');
  fs.mkdirSync(lib, { recursive: true, mode: 0o700 });
  fs.mkdirSync(testBin, { mode: 0o700 });
  const nodeCandidate = path.join(testBin, 'node-22.13.0');
  const nodeDigestFile = `${nodeCandidate}.sha256`;
  fs.copyFileSync(fs.realpathSync.native(process.execPath), nodeCandidate, fs.constants.COPYFILE_FICLONE);
  fs.chmodSync(nodeCandidate, 0o700);
  fs.writeFileSync(nodeDigestFile, `${sha256(fs.readFileSync(nodeCandidate))}\n`, { mode: 0o600 });
  fs.chmodSync(nodeDigestFile, 0o600);
  for (const relative of [
    'scripts/staging-gate-orchestrator.sh',
    'scripts/lib/staging-gate-contract.cjs',
    'scripts/lib/staging-adapter-runtime.cjs',
    'scripts/lib/staging-transaction-journal.cjs',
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
  const definitionsManifestPath = path.join(external, 'definitions.json');
  const sourceMapsManifestPath = path.join(external, 'source-maps.json');
  const definitionsArtifactPath = path.join(external, 'fresh-definitions.cvd');
  fs.writeFileSync(definitionsArtifactPath, Buffer.from('fresh-clamav-definitions-fixture'), { mode: 0o600 });
  fs.chmodSync(definitionsArtifactPath, 0o600);
  const definitionsArtifactSha256 = sha256(fs.readFileSync(definitionsArtifactPath));
  const sourceMapBundlePath = path.join(external, 'hidden-source-map.bundle');
  fs.writeFileSync(sourceMapBundlePath, Buffer.from('hidden-source-map-fixture'), { mode: 0o600 });
  fs.chmodSync(sourceMapBundlePath, 0o600);
  const sourceMapBundleSha256 = sha256(fs.readFileSync(sourceMapBundlePath));
  const imageDigests = {
    backend: `sha256:${'a'.repeat(64)}`,
    frontend: `sha256:${'b'.repeat(64)}`,
    worker: `sha256:${'c'.repeat(64)}`,
    postgres: `sha256:${'d'.repeat(64)}`,
    redis: `sha256:${'e'.repeat(64)}`,
    clamav: `sha256:${'f'.repeat(64)}`,
    faultProxy: `sha256:${'1'.repeat(64)}`,
  };
  const definitionsDigest = `sha256:${definitionsArtifactSha256}`;
  const definitions = writeCanonical(definitionsManifestPath, {
    schemaVersion: 1,
    clamavImageDigest: imageDigests.clamav,
    definitionsArtifactPath,
    definitionsArtifactSha256,
    definitionsDigest,
    capturedAt: new Date(Math.floor(Date.now() / 1000) * 1000).toISOString().replace('.000Z', 'Z'),
  });
  const servedJsSha256 = '3'.repeat(64);
  const sourceMaps = writeCanonical(sourceMapsManifestPath, {
    schemaVersion: 2,
    sourceSha: expectedSha,
    frontendImageDigest: imageDigests.frontend,
    servedJsSetSha256: servedJsSha256,
    hiddenSourceMapSetSha256: '4'.repeat(64),
    bundlePath: sourceMapBundlePath,
    bundleSha256: sourceMapBundleSha256,
    mapsExcludedFromImage: true,
  });
  const image = writeCanonical(imageManifestPath, {
    schemaVersion: 2,
    sourceSha: expectedSha,
    images: imageDigests,
    definitions: { manifestPath: definitionsManifestPath, manifestSha256: definitions.sha256 },
    sourceMaps: { manifestPath: sourceMapsManifestPath, manifestSha256: sourceMaps.sha256, servedJsSha256 },
    baseline: {
      sourceSha: '0'.repeat(40),
      capturedAt: '2026-08-14T00:00:00Z',
      images: Object.fromEntries(Object.keys(imageDigests).map((key, index) => [key, `sha256:${String(index + 5).repeat(64).slice(0, 64)}`])),
    },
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
    sentryRegion: 'us',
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
        imageDigest: imageDigests.clamav,
        definitionsDigest,
        writerContract: 'document-malware-scan-v1',
      },
    },
  };
  const targetSha256 = sha256(Buffer.from(`${JSON.stringify(target)}\n`));
  const runId = '20260814T010203Z-test';
  const adapterDependencyPath = path.join(adaptersDirectory, 'staging-adapter-helper.cjs');
  fs.writeFileSync(adapterDependencyPath, Buffer.from("'use strict';\nmodule.exports = {};\n"), { mode: 0o600 });
  fs.chmodSync(adapterDependencyPath, 0o600);
  const adapterDependency = { path: adapterDependencyPath, sha256: sha256(fs.readFileSync(adapterDependencyPath)) };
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
      const seed = sha256(Buffer.from(`${definition.slug}:${inputKey}`));
      let secretMaterial = `Role${seed.slice(0, 60)}`;
      if (contract.CREDENTIAL_CLASSES[inputKey] === 'provider-bearer') secretMaterial = `sk-${seed}`;
      if (contract.CREDENTIAL_CLASSES[inputKey] === 'r2-secret-access-key') secretMaterial = seed;
      if (contract.CREDENTIAL_CLASSES[inputKey] === 'scanner-fixture-login-password') secretMaterial = `Scan${seed.slice(0, 44)}`;
      if (contract.CREDENTIAL_CLASSES[inputKey] === 'email-correlation-secret') secretMaterial = `EmailCorrelation${seed}`;
      const input = writeCanonical(inputPath, {
        schemaVersion: 2,
        scope: contract.CREDENTIAL_SCOPE,
        runId,
        gate: definition.slug,
        input: inputKey,
        targetSha256,
        credentialClass: contract.CREDENTIAL_CLASSES[inputKey],
        secretMaterialBase64: Buffer.from(secretMaterial, 'ascii').toString('base64'),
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
      dependencies: [adapterDependency],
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
    {
      schemaVersion: 2,
      scope: contract.CREDENTIAL_POLICY_SCOPE,
      roles: Object.fromEntries(credentialRoles.map((role, index) => [role, {
        active: [sha256(Buffer.from(`production-active-${index}`))],
        previous: [sha256(Buffer.from(`production-previous-${index}`))],
        overlap: [sha256(Buffer.from(`production-overlap-${index}`))],
      }])),
    },
  );
  const sharedCorePath = path.join(repo, 'scripts', 'lib', 'staging-adapter-runtime.cjs');
  const compositionPath = path.join(adaptersDirectory, 'staging-composition.cjs');
  fs.writeFileSync(compositionPath, `'use strict';\nprocess.exitCode = 0;\n`, { mode: 0o700 });
  fs.chmodSync(compositionPath, 0o700);
  const isolation = {
    provider: 'colima',
    profile: 'neryth-staging-test',
    dockerContext: 'colima-neryth-staging-test',
    targetIp: '127.0.0.1',
    vmIdentitySha256: sha256(Buffer.from('fixture-colima-vm')),
  };
  const infrastructurePath = path.join(external, 'staging-infrastructure.json');
  const infrastructure = writeCanonical(infrastructurePath, {
    schemaVersion: 1,
    scope: 'neryth-production-like-staging-infrastructure',
    runId,
    sourceSha: expectedSha,
    targetSha256,
    compositionSha256: sha256(fs.readFileSync(compositionPath)),
    imageManifestSha256: image.sha256,
    isolationSha256: sha256(Buffer.from(`${JSON.stringify(isolation)}\n`)),
    compositionDriver: 'docker-cli-primitives',
    services: Object.fromEntries(contract.SERVICE_ROLE_KEYS.map((role, index) => [role, {
      host: '127.0.0.1', port: 25100 + index, protocol: 'tcp',
    }])),
    ownership: {
      composeProject: target.composeProject,
      dockerContext: isolation.dockerContext,
      profile: isolation.profile,
      networkName: `${target.composeProject}-network`,
      volumes: {
        postgres: `${target.composeProject}-postgres`,
        redis: `${target.composeProject}-redis`,
        clamav: `${target.composeProject}-clamav`,
      },
    },
  });
  const fakeTools = {};
  for (const role of ['docker', 'cloudflared', 'colima']) {
    const toolPath = path.join(adaptersDirectory, role);
    fs.writeFileSync(toolPath, `#!${process.execPath}\n'use strict';\nprocess.exitCode=0;\n`, { mode: 0o700 });
    fs.chmodSync(toolPath, 0o700);
    fakeTools[role] = { path: toolPath, sha256: sha256(fs.readFileSync(toolPath)) };
  }
  const gitPath = fs.realpathSync.native(git);
  const sshKeygenPath = fs.realpathSync.native('/usr/bin/ssh-keygen');
  const tools = {
    git: { path: gitPath, sha256: sha256(fs.readFileSync(gitPath)) },
    sshKeygen: { path: sshKeygenPath, sha256: sha256(fs.readFileSync(sshKeygenPath)) },
    docker: fakeTools.docker,
    cloudflared: fakeTools.cloudflared,
    colima: fakeTools.colima,
    ps: { path: fs.realpathSync.native('/bin/ps'), sha256: sha256(fs.readFileSync(fs.realpathSync.native('/bin/ps'))) },
  };
  const lifecycleExecutablePath = path.join(adaptersDirectory, 'staging-lifecycle.cjs');
  const lifecycleBytes = Buffer.from(lifecycleSource(callLog));
  fs.writeFileSync(lifecycleExecutablePath, lifecycleBytes, { mode: 0o700 });
  fs.chmodSync(lifecycleExecutablePath, 0o700);
  const lifecycleConfigPath = path.join(external, 'staging-lifecycle-config.json');
  const lifecycleConfig = writeCanonical(lifecycleConfigPath, {
    schemaVersion: 1,
    scope: 'neryth-production-like-staging-lifecycle-config',
    runId,
    sourceSha: expectedSha,
    targetSha256,
    artifacts: {
      infrastructureSha256: infrastructure.sha256,
      compositionSha256: sha256(fs.readFileSync(compositionPath)),
      imageManifestSha256: image.sha256,
      isolationSha256: sha256(Buffer.from(`${JSON.stringify(isolation)}\n`)),
    },
  });
  const journalPath = path.join(stateDirectory, 'staging-transaction-journal.json');
  const cleanupEvidencePath = path.join(stateDirectory, 'staging-cleanup-evidence.json');
  const rehearsalManifestPath = path.join(external, 'rehearsal.json');
  const rehearsal = writeCanonical(rehearsalManifestPath, {
    schemaVersion: 4,
    scope: 'neryth-production-like-staging-rehearsal',
    run: { id: runId },
    source: { sha: expectedSha },
    image: { manifestPath: imageManifestPath, manifestSha256: image.sha256 },
    runtime: {
      sharedCore: { path: sharedCorePath, sha256: sha256(fs.readFileSync(sharedCorePath)) },
      coreDependencies: {
        contract: { path: path.join(repo, 'scripts/lib/staging-gate-contract.cjs'), sha256: sha256(fs.readFileSync(path.join(repo, 'scripts/lib/staging-gate-contract.cjs'))) },
        receiptVerifier: { path: path.join(repo, 'scripts/lib/verify-staging-receipt.cjs'), sha256: sha256(fs.readFileSync(path.join(repo, 'scripts/lib/verify-staging-receipt.cjs'))) },
        journal: { path: path.join(repo, 'scripts/lib/staging-transaction-journal.cjs'), sha256: sha256(fs.readFileSync(path.join(repo, 'scripts/lib/staging-transaction-journal.cjs'))) },
      },
      composition: { path: compositionPath, sha256: sha256(fs.readFileSync(compositionPath)) },
      infrastructure: { path: infrastructurePath, sha256: infrastructure.sha256 },
      isolation,
      node: {
        path: nodeCandidate,
        sha256: sha256(fs.readFileSync(nodeCandidate)),
        version: '22.13.0',
      },
      tools,
    },
    lifecycle: {
      executablePath: lifecycleExecutablePath,
      executableSha256: sha256(lifecycleBytes),
      configPath: lifecycleConfigPath,
      configSha256: lifecycleConfig.sha256,
      dependencies: [],
      journalPath,
      cleanupEvidencePath,
    },
    target,
    adapters,
    credentialPolicy: {
      path: forbiddenSecretDigestsPath,
      sha256: forbiddenSecretDigests.sha256,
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
    journalPath,
    cleanupEvidencePath,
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
    if (error?.code === 'EPERM') return true;
    throw error;
  }
}

test('default and explicit dry-run use only trusted parent validation without adapter or lifecycle mutation', (t) => {
  for (const mode of [undefined, '--dry-run']) {
    const item = fixture(t);
    const before = fs.readdirSync(item.evidenceDir);
    const result = run(item, { mode });
    assert.equal(result.status, 0, result.stderr || result.error?.message);
    assert.match(result.stdout, /STAGING_GATE_PREFLIGHT.*mode=dry-run.*result=READY/);
    assert.deepEqual(fs.readdirSync(item.evidenceDir), before);
    assert.equal(fs.existsSync(item.callLog), false);
    assert.equal(fs.existsSync(item.journalPath), false);
    assert.equal(fs.existsSync(item.cleanupEvidencePath), false);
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
      fs.rmSync(manifest.credentialPolicy.path);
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
      10_000,
      'adapter process record was not created',
    );
    await waitUntil(
      () => fs.existsSync(item.journalPath)
        && JSON.parse(fs.readFileSync(item.journalPath, 'utf8')).resources.processGroups.length === 1,
      10_000,
      'durable adapter process-group journal entry was not created',
    );
    adapterPgid = JSON.parse(fs.readFileSync(item.journalPath, 'utf8')).resources.processGroups[0].pgid;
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

test('parent SIGKILL leaves a durable process-group record that recovery retires before new mutation', { timeout: 45_000 }, async (t) => {
  const item = fixture(t, { behaviorGate: 'backup-restore', behavior: 'hang-once' });
  const child = spawn('/bin/bash', ['-p', item.runner, ...item.args, '--execute'], {
    cwd: item.repo,
    env: item.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let adapterPgid;
  t.after(() => {
    try { child.kill('SIGKILL'); } catch { /* already exited */ }
    if (adapterPgid) {
      try { process.kill(-adapterPgid, 'SIGKILL'); } catch { /* verified absent or test cleanup */ }
    }
  });
  await waitUntil(() => fs.existsSync(item.processRecordPath)
    && fs.existsSync(item.journalPath)
    && JSON.parse(fs.readFileSync(item.journalPath, 'utf8')).resources.processGroups.length === 1,
  15_000, 'mutation did not begin behind a durable process-group lease');
  const pending = JSON.parse(fs.readFileSync(item.journalPath, 'utf8'));
  adapterPgid = pending.resources.processGroups[0].pgid;
  assert.equal(groupExists(adapterPgid), true, 'leased adapter process group must be live before parent SIGKILL');
  assert.equal(child.kill('SIGKILL'), true);
  await new Promise((resolve) => child.once('close', resolve));
  await waitUntil(() => !groupExists(adapterPgid), 3_000, 'lease-loss cleanup did not drain the old process group');
  assert.equal(fs.existsSync(item.journalPath), true, 'SIGKILL must leave the durable recovery marker');
  assert.deepEqual(fs.readdirSync(item.evidenceDir), [], 'killed mutation lease must not leave adapter evidence');

  const result = run(item, { mode: '--execute' });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  const calls = fs.readFileSync(item.callLog, 'utf8').trim().split('\n');
  const recoverIndex = calls.indexOf('lifecycle:recover');
  const secondProvisionIndex = calls.lastIndexOf('lifecycle:provision');
  assert.ok(recoverIndex >= 0 && recoverIndex < secondProvisionIndex, 'recovery must finish before the next provision/mutation');
  assert.equal(fs.existsSync(item.journalPath), false);
  assert.equal(fs.existsSync(path.join(item.evidenceDir, 'staging-gate.json')), true);
  adapterPgid = undefined;
});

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
  assert.equal(receipt.releaseAllowed, false);
  assert.deepEqual(receipt.externalGates, {
    ownerReleaseApproval: { status: 'REQUIRED' },
    mobileRelease: { status: 'FROZEN_EXTERNAL' },
  });
  assert.deepEqual(Object.keys(receipt.gates), contract.GATE_DEFINITIONS.map((gate) => gate.key));
  assert.ok(Object.values(receipt.gates).every((gate) => gate.status === 'PASS'));
  assert.deepEqual(receipt.cleanup, {
    journalPendingCount: 0,
    localObjectCount: 0,
    remoteObjectCount: 0,
    productFixtureCount: 0,
    liveProcessGroupCount: 0,
  });
  assert.deepEqual(fs.readFileSync(item.callLog, 'utf8').trim().split('\n'), [
    'lifecycle:provision',
    ...contract.GATE_DEFINITIONS.map((definition) => `${definition.slug}:execute`),
    'lifecycle:finalize',
  ]);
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

test('execution orders recovery then trusted parent preflight before provision, eight executes and finalization', () => {
  const runtime = fs.readFileSync(path.join(sourceRoot, 'scripts/lib/staging-adapter-runtime.cjs'), 'utf8');
  for (const required of [
    'recoverStagingTransaction',
    'preflightRun',
    'provisionStagingTransaction',
    'finalizeStagingTransaction',
    'assertGlobalEphemeralResourcesZero',
  ]) assert.match(runtime, new RegExp(required), required);
  for (const forbidden of [
    'runAllAdapterPreflights', 'lifecyclePreflight', 'parseAdapterPreflight',
    'validateAdapterPreflight', "phase: 'preflight'", 'PREFLIGHT_SCOPE',
  ]) assert.equal(runtime.includes(forbidden), false, forbidden);
  const executeStart = runtime.indexOf('async function executeRun(options)');
  const recover = runtime.indexOf('await recoverStagingTransaction(recoveryContract)', executeStart);
  const parentPreflight = runtime.indexOf('const preflight = await preflightRun(options)', recover);
  const provision = runtime.indexOf('await provisionStagingTransaction', parentPreflight);
  const finalize = runtime.indexOf('await finalizeStagingTransaction', provision);
  assert.ok(executeStart >= 0 && executeStart < recover && recover < parentPreflight
    && parentPreflight < provision && provision < finalize,
  'execute order must be recovery -> trusted parent preflight -> provision/execute -> finalize');
});

test('a canonical 0600 pending SIGKILL journal is recovered before provision or adapter mutation', (t) => {
  const item = fixture(t);
  const manifest = JSON.parse(fs.readFileSync(item.rehearsalManifestPath, 'utf8'));
  writeCanonical(item.journalPath, {
    schemaVersion: 1,
    scope: 'neryth-production-like-staging-transaction-journal',
    runId: item.runId,
    sourceSha: item.expectedSha,
    rehearsalManifestSha256: sha256(fs.readFileSync(item.rehearsalManifestPath)),
    targetSha256: sha256(Buffer.from(`${JSON.stringify(manifest.target)}\n`)),
    phase: 'provisioned',
    status: 'pending-recovery',
    resources: { localObjects: [], remoteObjects: [], productFixtures: [], processGroups: [] },
  });
  const result = run(item, { mode: '--execute' });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  assert.equal(fs.existsSync(item.journalPath), false, 'the recovered journal must be retired before a new provision step');
  assert.match(fs.readFileSync(item.callLog, 'utf8'), /^lifecycle:recover/m, 'recovery evidence must precede every adapter mutation');
});
