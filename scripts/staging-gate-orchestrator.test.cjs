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

function credentialToken(input, seed) {
  if (input === 'r2SecretAccessKeyCredential') return sha256(Buffer.from(seed)).repeat(2);
  if (input === 'sentryIngestCredential') return sha256(Buffer.from(seed));
  if (input === 'scannerWriterCredential') return `ScannerFixture${sha256(Buffer.from(seed)).slice(0, 48)}`;
  if (input === 'rotationCurrentCredential' || input === 'rotationReplacementCredential') return `EmailCorrelationSecret${sha256(Buffer.from(seed))}`;
  if (input.endsWith('Credential') && /(sendgrid|openai|sentry|cloudflare|Smtp)/i.test(input)) return `ProviderBearer${sha256(Buffer.from(seed))}`;
  return `RoleSecret${sha256(Buffer.from(seed)).slice(0, 48)}`;
}

function signedWorkloadJwt(input, { runId, fixtures, authorization }) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({
    userId: fixtures.adminUserId,
    email: authorization.email,
    role: authorization.role,
    companyId: fixtures.companyId,
    type: 'user',
    authzVersion: authorization.authzVersion,
    securityVersion: authorization.securityVersion,
    jti: sha256(Buffer.from(`${runId}\0${input}`)),
    iat: Date.parse(authorization.createdAt) / 1000,
    exp: (Date.parse(authorization.createdAt) / 1000) + 900,
  })).toString('base64url');
  const deployment = credentialToken('deploymentCredential', 'failed-deploy:deploymentCredential');
  const signature = crypto.createHmac('sha256', deployment)
    .update(`${header}.${payload}`, 'ascii').digest('base64url');
  return `${header}.${payload}.${signature}`;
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
      `const config=JSON.parse(configBytes);\nconst inputKeys=${inputKeys};\nconst credentialClasses=${credentialClasses};\nconst imageBytes=fs.readFileSync(manifest.image.manifestPath);\nconst imageValue=JSON.parse(imageBytes);\nconst policyBytes=fs.readFileSync(manifest.credentialPolicy.path);\nconst infrastructureBytes=fs.readFileSync(manifest.runtime.infrastructure.path);\nconst infrastructure=JSON.parse(infrastructureBytes);\nconst applicationConfigBytes=fs.readFileSync(manifest.runtime.applicationConfig.path);\nconst applicationConfig=JSON.parse(applicationConfigBytes);\nconst definitionsBytes=fs.readFileSync(imageValue.definitions.manifestPath);\nconst definitionsValue=JSON.parse(definitionsBytes);\nconst definitionsArtifactBytes=fs.readFileSync(definitionsValue.definitionsArtifactPath);\nconst sourceMapsBytes=fs.readFileSync(imageValue.sourceMaps.manifestPath);\nconst sourceMapsValue=JSON.parse(sourceMapsBytes);\nconst sourceMapBundleBytes=fs.readFileSync(sourceMapsValue.sourceMapArtifact.path);\nconst services=['api','frontend','postgres','redis','clamav','faultProxy'];\nconst infrastructureValid=hash(infrastructureBytes)===manifest.runtime.infrastructure.sha256&&hash(applicationConfigBytes)===manifest.runtime.applicationConfig.sha256&&applicationConfig.runId===argv[5]&&applicationConfig.sourceSha===argv[7]&&applicationConfig.targetSha256===argv[19]&&infrastructure.runId===argv[5]&&infrastructure.sourceSha===argv[7]&&infrastructure.targetSha256===argv[19]&&infrastructure.compositionDriver==='docker-cli-primitives'&&Object.keys(infrastructure.services).join('\\0')===services.join('\\0')&&services.every((role)=>infrastructure.services[role].host==='127.0.0.1'&&Number.isSafeInteger(infrastructure.services[role].port)&&infrastructure.services[role].protocol==='tcp');\nconst artifactsValid=hash(definitionsBytes)===imageValue.definitions.manifestSha256&&hash(definitionsArtifactBytes)===definitionsValue.definitionsArtifactSha256&&definitionsValue.definitionsDigest==='sha256:'+definitionsValue.definitionsArtifactSha256&&hash(sourceMapsBytes)===imageValue.sourceMaps.manifestSha256&&hash(sourceMapBundleBytes)===sourceMapsValue.sourceMapArtifact.sha256&&sourceMapsValue.hiddenSourceMapSetSha256===JSON.parse(sourceMapBundleBytes).hiddenSourceMapSetSha256;\nconst inputsValid=config.inputs&&Object.keys(config.inputs).join('\\0')===inputKeys.join('\\0')&&inputKeys.every((key)=>{const binding=config.inputs[key];if(!binding||Object.keys(binding).join('\\0')!=='path\\0sha256')return false;const bytes=fs.readFileSync(binding.path);let value;try{value=JSON.parse(bytes);}catch{return false;}return hash(bytes)===binding.sha256&&bytes.equals(canonical(value))&&Object.keys(value).join('\\0')==='schemaVersion\\0scope\\0runId\\0gate\\0input\\0targetSha256\\0credentialClass\\0secretMaterialBase64'&&value.schemaVersion===2&&value.scope==='neryth-production-like-staging-credential-secret'&&value.runId===argv[5]&&value.gate===argv[3]&&value.input===key&&value.targetSha256===argv[19]&&value.credentialClass===credentialClasses[key]&&typeof value.secretMaterialBase64==='string';});\n`,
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
    .replace(
      "if(value.credentialClass==='provider-bearer')",
      "if(value.credentialClass==='staging-user-jwt')return decoded.length>=128&&decoded.length<=4096&&/^[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+$/.test(text);if(value.credentialClass==='provider-bearer')",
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
    .replace(
      "schemaAfterFailureSha256:H('schema-before')",
      "schemaAfterFailureSha256:H('schema-failed')",
    )
    .replaceAll('maps.hiddenSourceMapSha256', 'maps.hiddenSourceMapSetSha256')
    .replace(
      'sourceMapReadbackSha256:maps.hiddenSourceMapSetSha256,deliveredEventCount:1',
      "sourceMapReadbackSha256:maps.hiddenSourceMapSetSha256,uploadedFileCount:2,symbolicatedFrameSha256:H('symbolicated-frame'),deliveredEventCount:1,issueResidualCount:0",
    )
    .replace(
      'sourceMapsValue.hiddenSourceMapSetSha256===JSON.parse(sourceMapBundleBytes).hiddenSourceMapSetSha256',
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
      "const manifestBytes=fs.readFileSync(argv[11]);\nconst configBytes=fs.readFileSync(argv[17]);\nlet manifest,config,executionConfig;try{manifest=JSON.parse(manifestBytes);config=JSON.parse(configBytes);executionConfig=JSON.parse(fs.readFileSync(manifest.runtime.executionConfig.path));}catch{process.exit(66);}\nconst dependenciesValid=manifest.lifecycle.dependencies.every((binding)=>hash(fs.readFileSync(binding.path))===binding.sha256);\nif(!dependenciesValid||hash(fs.readFileSync(__filename))!==argv[19]||hash(manifestBytes)!==argv[7]||hash(configBytes)!==argv[21]||!manifestBytes.equals(canonical(manifest))||!configBytes.equals(canonical(config))||config.runId!==argv[3]||config.sourceSha!==argv[5]||config.targetSha256!==argv[9])process.exit(66);\nconst phase=argv[1];\n",
    )
    .replace(
      `fs.appendFileSync(${JSON.stringify(callLog)},'lifecycle:'+phase+'\\n');`,
      `if(phase!=='preflight')fs.appendFileSync(${JSON.stringify(callLog)},'lifecycle:'+phase+'\\n');`,
    )
    .replace(
      "if(phase==='recover'||phase==='finalize'){const journal=",
      "if(phase==='recover'||phase==='finalize'){for(const file of [executionConfig.cloudflaredConnector.readyFilePath,executionConfig.cloudflaredConnector.tokenFilePath]){try{fs.unlinkSync(file);}catch(error){if(error.code!=='ENOENT')throw error;}}const journal=",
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
  const fixtureAllowedSignersPath = path.join(root, 'external', 'allowed_signers');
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
        .replace("TRUSTED_STAGING_ENGINE_ROOT='/opt/neryth/staging-gate'", `TRUSTED_STAGING_ENGINE_ROOT='${scripts}'`)
        .replace("TRUSTED_STAGING_SOURCE_ROOT='/opt/neryth/source'", `TRUSTED_STAGING_SOURCE_ROOT='${repo}'`)
        .replace('NODE_OWNER_UID=0', `NODE_OWNER_UID=${process.getuid()}`));
    }
    if (relative === 'scripts/lib/staging-adapter-runtime.cjs') {
      bytes = Buffer.from(bytes.toString('utf8').replaceAll(
        '/private/etc/neryth/staging-gate/allowed_signers',
        fixtureAllowedSignersPath,
      ));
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
  const minifiedName = '~/assets/index.js';
  const sourceMapName = `${minifiedName}.map`;
  const minifiedBytes = Buffer.from('function nerythStagingProbe(){throw new Error("staging-probe")}\n');
  const sourceMapBytes = Buffer.from(`${JSON.stringify({
    version: 3,
    file: 'index.js',
    sources: ['src/staging-probe.ts'],
    sourcesContent: ['export function nerythStagingProbe(){ throw new Error("staging-probe"); }'],
    names: ['nerythStagingProbe'],
    mappings: 'AAAA,SAASA,kBAAkB,CAAC,CAAC,MAAM,IAAIC,KAAK,CAAC,eAAe,CAAC,CAAC',
  })}\n`);
  const servedJsSha256 = sha256(Buffer.from(`${JSON.stringify([[minifiedName, sha256(minifiedBytes)]])}\n`));
  const hiddenSourceMapSetSha256 = sha256(Buffer.from(`${JSON.stringify([[sourceMapName, sha256(sourceMapBytes)]])}\n`));
  const sourceMapBundlePath = path.join(external, 'source-map-artifact.json');
  const sourceMapArtifact = writeCanonical(sourceMapBundlePath, {
    schemaVersion: 2,
    sourceSha: expectedSha,
    servedJsSetSha256: servedJsSha256,
    hiddenSourceMapSetSha256,
    files: [{
      minifiedName,
      minifiedSha256: sha256(minifiedBytes),
      minifiedBytesBase64: minifiedBytes.toString('base64'),
      sourceMapName,
      sourceMapSha256: sha256(sourceMapBytes),
      sourceMapBytesBase64: sourceMapBytes.toString('base64'),
      probe: {
        minifiedLine: 1,
        minifiedColumn: 30,
        originalSource: 'src/staging-probe.ts',
        originalLine: 1,
        originalColumn: 0,
        originalFunction: 'nerythStagingProbe',
      },
    }],
  });
  const sourceMapBundleSha256 = sourceMapArtifact.sha256;
  const imageDigests = {
    backend: `sha256:${'a'.repeat(64)}`,
    frontend: `sha256:${'b'.repeat(64)}`,
    worker: `sha256:${'c'.repeat(64)}`,
    postgres: `sha256:${'d'.repeat(64)}`,
    redis: `sha256:${'e'.repeat(64)}`,
    clamav: `sha256:${'f'.repeat(64)}`,
    faultProxy: `sha256:${'1'.repeat(64)}`,
  };
  const imageProvenanceReceiptPath = path.join(external, 'image-provenance.json');
  const imageProvenanceReceipt = writeCanonical(imageProvenanceReceiptPath, {
    schemaVersion: 2, scope: 'neryth-staging-image-provenance', sourceSha: expectedSha,
  });
  const imageProvenanceSignaturePath = path.join(external, 'image-provenance.json.sig');
  fs.writeFileSync(imageProvenanceSignaturePath, 'fixture image provenance signature\n', { mode: 0o600 });
  fs.chmodSync(imageProvenanceSignaturePath, 0o600);
  const definitionsDigest = `sha256:${definitionsArtifactSha256}`;
  const definitions = writeCanonical(definitionsManifestPath, {
    schemaVersion: 1,
    clamavImageDigest: imageDigests.clamav,
    definitionsArtifactPath,
    definitionsArtifactSha256,
    definitionsDigest,
    capturedAt: new Date(Math.floor(Date.now() / 1000) * 1000).toISOString().replace('.000Z', 'Z'),
  });
  const sourceMaps = writeCanonical(sourceMapsManifestPath, {
    schemaVersion: 3,
    sourceSha: expectedSha,
    frontendImageDigest: imageDigests.frontend,
    servedJsSetSha256: servedJsSha256,
    hiddenSourceMapSetSha256,
    sourceMapArtifact: { path: sourceMapBundlePath, sha256: sourceMapBundleSha256 },
    mapsExcludedFromImage: true,
  });
  const image = writeCanonical(imageManifestPath, {
    schemaVersion: 3,
    sourceSha: expectedSha,
    images: imageDigests,
    definitions: { manifestPath: definitionsManifestPath, manifestSha256: definitions.sha256 },
    sourceMaps: { manifestPath: sourceMapsManifestPath, manifestSha256: sourceMaps.sha256, servedJsSha256 },
    baseline: {
      sourceSha: '0'.repeat(40),
      capturedAt: '2026-08-14T00:00:00Z',
      images: Object.fromEntries(Object.keys(imageDigests).map((key, index) => [key, `sha256:${String(index + 5).repeat(64).slice(0, 64)}`])),
    },
    provenance: {
      receiptPath: imageProvenanceReceiptPath,
      receiptSha256: imageProvenanceReceipt.sha256,
      signaturePath: imageProvenanceSignaturePath,
      signatureSha256: sha256(fs.readFileSync(imageProvenanceSignaturePath)),
    },
  });
  const callLog = path.join(external, 'adapter-calls.log');
  const processRecordPath = path.join(external, 'adapter-processes.json');
  const runId = '20260814T010203Z-test';
  const webhookKeyPair = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const webhookMaterial = webhookKeyPair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  const target = {
    environment: 'staging',
    hostname: `neryth-staging-${sha256(Buffer.from(runId)).slice(0, 12)}.neryth.com`,
    targetIp: '127.0.0.1',
    stateDirectory,
    composeProject: 'neryth-staging-test',
    cloudflareParentZone: 'neryth.com',
    cloudflareAccountId: '1'.repeat(32),
    sentryOrganization: 'neryth',
    sentryRegion: 'us',
    sentryProject: 'neryth-staging',
    sentryProjectId: '4501234567890123',
    externalProviders: {
      mail: {
        provider: 'sendgrid',
        parentUsername: 'support.neryth',
        subuser: 'neryth-staging-gate',
        subuserId: 123456789,
        senderAddress: 'gate@staging.example.invalid',
        testRecipientAddress: 'receipt@staging.example.invalid',
        eventWebhookPublicKeySha256: sha256(Buffer.from(webhookMaterial)),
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
  const fixtureIds = {
    companyId: contract.deterministicFixtureId(runId, 'company'),
    facilityId: contract.deterministicFixtureId(runId, 'facility'),
    adminUserId: contract.deterministicFixtureId(runId, 'admin'),
    systemId: contract.deterministicFixtureId(runId, 'system'),
    partId: contract.deterministicFixtureId(runId, 'part'),
    testDocumentId: contract.deterministicFixtureId(runId, 'test-document'),
    workOrderId: contract.deterministicFixtureId(runId, 'work-order'),
    maintenanceRecordId: contract.deterministicFixtureId(runId, 'maintenance-record'),
  };
  const fixtureAuthorization = contract.deterministicFixtureAuthorization(runId, fixtureIds, target.hostname);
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
      const secretMaterial = ['workloadAuthorizationCredential', 'providerWorkloadAuthorizationCredential'].includes(inputKey)
        ? signedWorkloadJwt(inputKey, { runId, fixtures: fixtureIds, authorization: fixtureAuthorization })
        : credentialToken(inputKey, `${definition.slug}:${inputKey}`);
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
  const allowedSignersPath = path.join(external, 'allowed_signers');
  const allowedSignersBytes = Buffer.from(`neryth-staging-gate ${fs.readFileSync(`${signingKeyPath}.pub`, 'utf8').trim()}\n`);
  fs.writeFileSync(allowedSignersPath, allowedSignersBytes, { mode: 0o600 });
  fs.chmodSync(allowedSignersPath, 0o600);
  const credentialRoles = contract.CREDENTIAL_ROLE_KEYS;
  const forbiddenSecretDigestsPath = path.join(external, 'staging-forbidden-secret-digests.json');
  const forbiddenSecretDigests = writeCanonical(
    forbiddenSecretDigestsPath,
    {
      schemaVersion: 4,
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
    profile: 'neryth-staging',
    dockerContext: 'colima-neryth-staging',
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
        uploads: `${target.composeProject}-uploads`,
      },
    },
  });
  const applicationConfigPath = path.join(external, 'staging-application-config.json');
  const applicationConfig = writeCanonical(applicationConfigPath, {
    schemaVersion: 1,
    scope: contract.APPLICATION_CONFIG_SCOPE,
    runId,
    sourceSha: expectedSha,
    targetSha256,
    database: {
      host: '127.0.0.1', port: 25102, databaseName: 'neryth_staging_test',
      appUsername: 'neryth_staging_app', ownerUsername: 'neryth_staging_owner',
      migrationUsername: 'neryth_staging_migration', providerUsername: 'neryth_staging_provider',
    },
    redis: { host: '127.0.0.1', port: 25103, database: 7, username: 'neryth-staging-app' },
    http: { host: '127.0.0.1', apiPort: 25100, frontendPort: 25101 },
    fixtures: fixtureIds,
    authorization: fixtureAuthorization,
    scanner: { writerUsername: 'scanner-staging-writer' },
    mail: { ...target.externalProviders.mail },
    turnstile: {
      siteKey: 'neryth-staging-turnstile-site-key',
      expectedHostname: target.hostname,
      expectedAction: 'admin-login',
      secretSha256: sha256(Buffer.from(credentialToken('turnstileCredential', 'secret-rotation:turnstileCredential'))),
    },
  });
  const privateArtifact = (name, bytes) => {
    const artifactPath = path.join(external, name);
    fs.writeFileSync(artifactPath, bytes, { mode: 0o600 });
    fs.chmodSync(artifactPath, 0o600);
    return { path: artifactPath, sha256: sha256(bytes) };
  };
  const writeExecutable = (name, body = `#!${process.execPath}\n'use strict';\nprocess.exitCode=0;\n`) => {
    const executablePath = path.join(adaptersDirectory, name);
    const bytes = Buffer.from(body);
    fs.writeFileSync(executablePath, bytes, { mode: 0o700 });
    fs.chmodSync(executablePath, 0o700);
    return { path: executablePath, sha256: sha256(bytes) };
  };
  const failedMigration = privateArtifact('failed-migration.sql', Buffer.from('BEGIN;\nSELECT 1/0;\n'));
  const repairMigration = privateArtifact('repair-migration.sql', Buffer.from('BEGIN;\nSELECT 1;\nCOMMIT;\n'));
  const durableWorkload = privateArtifact('durable-workload.json', Buffer.from(`${JSON.stringify([{
    fileName: 'neryth-staging-redis-probe.txt',
    fileType: 'text/plain',
    fileBytesBase64: Buffer.from('neryth staging redis outage queue probe').toString('base64'),
  }])}\n`));
  const sendgridWebhookPublicKey = privateArtifact('sendgrid-webhook-public-key.txt', Buffer.from(`${webhookMaterial}\n`));
  const faultRoutes = {
    mail: { route: 'neryth-staging-mail', protocol: 'tcp', listenPort: 587, upstreamHost: 'smtp.sendgrid.net', upstreamPort: 587, sni: null },
    ai: { route: 'neryth-staging-openai', protocol: 'tls-sni', listenPort: 443, upstreamHost: 'api.openai.com', upstreamPort: 443, sni: 'api.openai.com' },
    storage: { route: 'neryth-staging-storage', protocol: 'tls-sni', listenPort: 443, upstreamHost: `${target.externalProviders.storage.accountId}.r2.cloudflarestorage.com`, upstreamPort: 443, sni: `${target.externalProviders.storage.accountId}.r2.cloudflarestorage.com` },
    scanner: { route: 'neryth-staging-scanner', protocol: 'tcp', listenPort: 3310, upstreamHost: 'clamav', upstreamPort: 3310, sni: null },
  };
  const faultProxyConfig = privateArtifact('fault-proxy.json', Buffer.from(`${JSON.stringify({
    schemaVersion: 1,
    interface: 'neryth-fault-proxy-v1',
    adminPort: 8474,
    upstreamResolver: { protocol: 'udp', host: '1.1.1.1', port: 53 },
    routes: faultRoutes,
  })}\n`));
  const faultProxyProducer = writeExecutable('fault-proxy-image-producer');
  const faultProxySource = writeExecutable('fault-proxy-source');
  const faultProxyDockerfile = privateArtifact('fault-proxy.Dockerfile', Buffer.from(
    `FROM node:22.13.0-alpine@${contract.FAULT_PROXY_ARM64_BASE_DIGEST}\n`,
  ));
  const dockerTool = writeExecutable('docker');
  const cloudflaredTool = writeExecutable('cloudflared');
  const faultProxyImageManifestPath = path.join(external, 'fault-proxy-image.json');
  const faultProxyImageManifest = writeCanonical(faultProxyImageManifestPath, {
    schemaVersion: 1,
    scope: 'neryth-staging-fault-proxy-image',
    sourceSha: expectedSha,
    platform: 'linux/arm64',
    baseImageDigest: contract.FAULT_PROXY_ARM64_BASE_DIGEST,
    imageDigest: imageDigests.faultProxy,
    sourceSha256: faultProxySource.sha256,
    dockerfileSha256: faultProxyDockerfile.sha256,
    dockerClientSha256: dockerTool.sha256,
    dockerContext: isolation.dockerContext,
    faultctlPath: '/neryth-faultctl',
    daemonPath: '/opt/neryth/fault-proxy.cjs',
  });
  const connectorSupervisor = writeExecutable('cloudflared-connector-supervisor', `#!${process.execPath}
'use strict';
const crypto=require('node:crypto');
const fs=require('node:fs');
const argv=process.argv.slice(2);
const canonical=(value)=>Buffer.from(JSON.stringify(value)+'\\n');
const hash=(bytes)=>crypto.createHash('sha256').update(bytes).digest('hex');
if(argv.length!==14||argv[0]!=='--run-id'||argv[2]!=='--source-sha'||argv[4]!=='--rehearsal-manifest-sha256'||argv[6]!=='--target-sha256'||argv[8]!=='--rehearsal-manifest'||argv[10]!=='--journal'||argv[12]!=='--supervisor-executable-sha256')process.exit(65);
const manifest=JSON.parse(fs.readFileSync(argv[9]));
const execution=JSON.parse(fs.readFileSync(manifest.runtime.executionConfig.path));
const connector=execution.cloudflaredConnector;
const metricsSha256=hash(Buffer.from('cloudflared-ha-ready'));
const publicHealthSha256=hash(Buffer.from('public-health-ready'));
fs.writeFileSync(connector.readyFilePath,canonical({schemaVersion:1,scope:'neryth-cloudflared-connector-ready',runId:argv[1],sourceSha:argv[3],targetSha256:argv[7],tunnelId:connector.tunnelId,hostname:connector.hostname,origin:connector.origin,metricsPort:connector.metricsPort,metricsSha256,publicHealthSha256}),{flag:'wx',mode:0o600});
fs.chmodSync(connector.readyFilePath,0o600);
process.on('SIGTERM',()=>{for(const file of [connector.readyFilePath,connector.tokenFilePath]){try{fs.unlinkSync(file);}catch(error){if(error.code!=='ENOENT')throw error;}}process.stdout.write(canonical({schemaVersion:1,scope:'neryth-cloudflared-supervisor-result',status:'PASS',runId:argv[1],sourceSha:argv[3],targetSha256:argv[7],metricsSha256,publicHealthSha256}));process.exit(0);});
setInterval(()=>{},1000);
`);
  const executionConfigPath = path.join(external, 'staging-execution-config.json');
  const executionConfig = writeCanonical(executionConfigPath, {
    schemaVersion: 2,
    scope: contract.EXECUTION_CONFIG_SCOPE,
    runId,
    sourceSha: expectedSha,
    targetSha256,
    executionLocus: { kind: 'host-controller', dockerContext: isolation.dockerContext, targetIp: '127.0.0.1' },
    persistentBaseline: [
      { kind: 'colima-profile', identity: isolation.profile, identitySha256: sha256(Buffer.from(isolation.profile)) },
      { kind: 'provider-account', identity: target.externalProviders.mail.parentUsername, identitySha256: sha256(Buffer.from(target.externalProviders.mail.parentUsername)) },
    ],
    faultProxy: {
      schemaVersion: 1,
      interface: 'neryth-fault-proxy-v1',
      adminPort: 8474,
      upstreamResolver: { protocol: 'udp', host: '1.1.1.1', port: 53 },
      config: faultProxyConfig,
      supplyChain: {
        platform: 'linux/arm64',
        baseImageDigest: contract.FAULT_PROXY_ARM64_BASE_DIGEST,
        producer: faultProxyProducer,
        source: faultProxySource,
        dockerfile: faultProxyDockerfile,
        imageManifest: { path: faultProxyImageManifestPath, sha256: faultProxyImageManifest.sha256 },
      },
      routes: faultRoutes,
    },
    cloudflaredConnector: {
      schemaVersion: 1,
      interface: 'neryth-cloudflared-connector-v1',
      supervisor: connectorSupervisor,
      tokenFilePath: path.join(stateDirectory, 'cloudflared-token'),
      readyFilePath: path.join(stateDirectory, 'cloudflared-ready.json'),
      metricsPort: 60123,
      maxLifetimeSeconds: 7200,
      tunnelId: '123e4567-e89b-42d3-a456-426614174000',
      hostname: target.hostname,
      origin: 'http://127.0.0.1:25101',
    },
    runtimeMounts: {
      secretsTmpfs: '/run/neryth-staging-secrets',
      uploadsTarget: '/app/uploads',
      postgresPasswordTarget: '/run/neryth-staging-secrets/postgres-password',
      postgresInitTarget: '/run/neryth-staging-secrets/postgres-init.sql',
      postgresBootstrapPasswordTarget: '/run/neryth-staging-secrets/postgres-bootstrap-password',
      databaseAppPasswordTarget: '/run/neryth-staging-secrets/database-app-password',
      migrationPasswordTarget: '/run/neryth-staging-secrets/migration-password',
      providerDatabasePasswordTarget: '/run/neryth-staging-secrets/provider-database-password',
      redisConfigTarget: '/run/neryth-staging-secrets/redis.conf',
      backendEnvironmentTarget: '/run/neryth-staging-secrets/backend.env',
      frontendConfigTarget: '/run/neryth-staging-secrets/Caddyfile',
      faultProxyConfigTarget: '/run/neryth-staging-secrets/fault-proxy.json',
    },
    gateCapabilities: {
      backupRestore: { backupArtifactPath: path.join(stateDirectory, 'backup.dump'), restoreDatabaseName: 'neryth_staging_restore' },
      failedDeploy: { candidateTransactionId: 'neryth-staging-candidate', rollbackTransactionId: 'neryth-staging-rollback', failureInjectionId: 'neryth-staging-failure' },
      forwardFix: { failedMigration, repairMigration, recoveryDatabaseName: 'neryth_staging_forward_fix' },
      redisOutage: { workload: durableWorkload, submitPath: '/api/v1/documents/upload/wo', statusPath: '/api/v1/documents' },
      providerOutage: {
        faultRoutes: { mail: 'neryth-staging-mail', ai: 'neryth-staging-openai', storage: 'neryth-staging-storage', scanner: 'neryth-staging-scanner' },
        sendgridWebhookId: '123456789',
        sendgridWebhookPath: '/api/v1/webhooks/sendgrid',
        sendgridWebhookEvents: ['bounce', 'deferred', 'delivered', 'dropped', 'processed', 'spam_report'],
        sendgridWebhookPublicKey,
        signedUrlReceipt: {
          path: path.join(stateDirectory, 'signed-url-issuance-receipt.json'),
          routeTemplate: '/api/v1/documents/{documentId}/download',
          responseMode: 'redirect-location-v1',
          maxTtlSeconds: 600,
        },
      },
      secretRotation: { boundary: 'email-delivery-correlation', containerRole: 'api', currentVariable: 'EMAIL_DELIVERY_CORRELATION_SECRET', previousVariable: 'EMAIL_DELIVERY_CORRELATION_SECRET_PREVIOUS' },
      sentry: {
        sourceMapArtifact: { path: sourceMapBundlePath, sha256: sourceMapBundleSha256 },
        runtimeDsn: `https://${credentialToken('sentryIngestCredential', 'sentry:sentryIngestCredential')}@o123.ingest.sentry.io/${target.sentryProjectId}`,
      },
      cloudflareWaf: {
        zoneId: 'a'.repeat(32),
        dnsRecordId: 'b'.repeat(32),
        tunnelId: '123e4567-e89b-42d3-a456-426614174000',
        tunnelRouteHostname: target.hostname,
        tunnelConfigurationSha256: 'd'.repeat(64),
        tunnelOrigin: 'http://127.0.0.1:25101',
        rulesetId: 'c'.repeat(32),
        wafPhase: 'http_request_firewall_custom',
        wafEntrypoint: 'entry_point_ruleset',
      },
    },
  });
  const gitPath = fs.realpathSync.native(git);
  const sshKeygenPath = fs.realpathSync.native('/usr/bin/ssh-keygen');
  const tools = {
    git: { path: gitPath, sha256: sha256(fs.readFileSync(gitPath)) },
    sshKeygen: { path: sshKeygenPath, sha256: sha256(fs.readFileSync(sshKeygenPath)) },
    docker: dockerTool,
    cloudflared: cloudflaredTool,
    ps: { path: fs.realpathSync.native('/bin/ps'), sha256: sha256(fs.readFileSync(fs.realpathSync.native('/bin/ps'))) },
  };
  const lifecycleExecutablePath = path.join(adaptersDirectory, 'staging-lifecycle.cjs');
  const lifecycleBytes = Buffer.from(lifecycleSource(callLog));
  fs.writeFileSync(lifecycleExecutablePath, lifecycleBytes, { mode: 0o700 });
  fs.chmodSync(lifecycleExecutablePath, 0o700);
  const lifecycleConfigPath = path.join(external, 'staging-lifecycle-config.json');
  const lifecycleConfig = writeCanonical(lifecycleConfigPath, {
    schemaVersion: 3,
    scope: 'neryth-production-like-staging-lifecycle-config',
    runId,
    sourceSha: expectedSha,
    targetSha256,
    artifacts: {
      infrastructureSha256: infrastructure.sha256,
      applicationConfigSha256: applicationConfig.sha256,
      executionConfigSha256: executionConfig.sha256,
      compositionSha256: sha256(fs.readFileSync(compositionPath)),
      imageManifestSha256: image.sha256,
      isolationSha256: sha256(Buffer.from(`${JSON.stringify(isolation)}\n`)),
    },
  });
  const journalPath = path.join(stateDirectory, 'staging-transaction-journal.json');
  const cleanupEvidencePath = path.join(stateDirectory, 'staging-cleanup-evidence.json');
  const rehearsalManifestPath = path.join(external, 'rehearsal.json');
  const rehearsal = writeCanonical(rehearsalManifestPath, {
    schemaVersion: 6,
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
      applicationConfig: { path: applicationConfigPath, sha256: applicationConfig.sha256 },
      executionConfig: { path: executionConfigPath, sha256: executionConfig.sha256 },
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
    signing: {
      privateKeyPath: signingKeyPath,
      privateKeySha256: sha256(signingBytes),
      allowedSignersPath,
      allowedSignersSha256: sha256(allowedSignersBytes),
      signerIdentity: 'neryth-staging-gate',
    },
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
      fs.rmSync(config.inputs.migrationOwnerCredential.path);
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
        && JSON.parse(fs.readFileSync(item.journalPath, 'utf8')).resources.processGroups.some((entry) => (
          entry.adapterExecutableSha256 === item.adapters.backupRestore.executableSha256
        )),
      10_000,
      'durable adapter process-group journal entry was not created',
    );
    adapterPgid = JSON.parse(fs.readFileSync(item.journalPath, 'utf8')).resources.processGroups.find((entry) => (
      entry.adapterExecutableSha256 === item.adapters.backupRestore.executableSha256
    )).pgid;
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
    && JSON.parse(fs.readFileSync(item.journalPath, 'utf8')).resources.processGroups.some((entry) => (
      entry.adapterExecutableSha256 === item.adapters.backupRestore.executableSha256
    )),
  15_000, 'mutation did not begin behind a durable process-group lease');
  adapterPgid = JSON.parse(fs.readFileSync(item.journalPath, 'utf8')).resources.processGroups.find((entry) => (
    entry.adapterExecutableSha256 === item.adapters.backupRestore.executableSha256
  )).pgid;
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
