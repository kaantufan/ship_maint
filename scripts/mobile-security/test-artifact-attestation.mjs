#!/usr/bin/env node

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

const root = resolve(new URL('../..', import.meta.url).pathname);
const sourceSbom = process.argv[2];
if (!sourceSbom) {
  console.error('Usage: test-artifact-attestation.mjs SBOM_FILE');
  process.exit(2);
}

const generator = join(root, 'scripts/mobile-security/create-artifact-attestation.sh');
const validator = join(root, 'scripts/mobile-security/validate-artifact-attestation.mjs');
const artifact = join(root, 'mobile/package.json');
const temporary = mkdtempSync(join(tmpdir(), 'neryth-attestation-test-'));
const sbom = join(temporary, 'mobile.cdx.json');
copyFileSync(resolve(sourceSbom), sbom);
const recordPath = join(temporary, 'record.json');

const baseArguments = [
  generator,
  '--artifact', artifact,
  '--platform', 'ios',
  '--version', '1.0.0',
  '--build-number', '1',
  '--builder-id', 'contract-test',
  '--workflow', 'local-contract-test',
  '--run-id', 'local-contract-test',
  '--sbom', sbom,
  '--output', recordPath,
];

try {
  const generated = spawnSync('bash', baseArguments, { cwd: root, encoding: 'utf8' });
  assert.equal(generated.status, 0, generated.stderr || generated.stdout);
  const record = JSON.parse(readFileSync(recordPath, 'utf8'));
  assert.equal(record.recordState, 'UNSIGNED_DRAFT');
  assert.equal(record.provenance.provider, 'none');
  assert.equal(record.provenance.verificationState, 'NOT_VERIFIED');
  assert.equal(record.provenance.proof, null);
  assert.equal(record.provenance.policy, null);

  const validated = spawnSync('node', [validator, recordPath, artifact], { cwd: root, encoding: 'utf8' });
  assert.equal(validated.status, 0, validated.stderr || validated.stdout);

  const overwrite = spawnSync('bash', baseArguments, { cwd: root, encoding: 'utf8' });
  assert.notEqual(overwrite.status, 0, 'attestation generator must not overwrite an existing evidence record');
  assert.match(overwrite.stderr, /record and proof outputs must be new paths/u);

  const invalidSbom = join(temporary, 'not-a-sbom.json');
  writeFileSync(invalidSbom, '{}\n', { mode: 0o600 });
  const invalidSbomArguments = [...baseArguments];
  invalidSbomArguments[invalidSbomArguments.indexOf('--sbom') + 1] = invalidSbom;
  invalidSbomArguments[invalidSbomArguments.indexOf('--output') + 1] = join(temporary, 'invalid-sbom-generation-record.json');
  const invalidSbomGeneration = spawnSync('bash', invalidSbomArguments, { cwd: root, encoding: 'utf8' });
  assert.notEqual(invalidSbomGeneration.status, 0, 'non-CycloneDX input must not be recorded as an SBOM');

  const invalidSbomRecordPath = join(temporary, 'invalid-sbom-record.json');
  const invalidSbomSha = createHash('sha256').update(readFileSync(invalidSbom)).digest('hex');
  const invalidSbomRecord = {
    ...record,
    inputs: { ...record.inputs, sbom: { path: basename(invalidSbom), sha256: invalidSbomSha } },
  };
  writeFileSync(invalidSbomRecordPath, `${JSON.stringify(invalidSbomRecord, null, 2)}\n`, { mode: 0o600 });
  const invalidSbomValidation = spawnSync('node', [validator, invalidSbomRecordPath, artifact], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.notEqual(invalidSbomValidation.status, 0, 'retained records must revalidate CycloneDX semantics');
  assert.match(invalidSbomValidation.stderr, /SBOM validation failed/u);

  const completeSbom = JSON.parse(readFileSync(resolve(sbom), 'utf8'));
  const minimalSbom = join(temporary, 'minimal-plausible.cdx.json');
  const retainedComponent = completeSbom.components[0];
  writeFileSync(minimalSbom, `${JSON.stringify({
    bomFormat: 'CycloneDX',
    specVersion: completeSbom.specVersion,
    serialNumber: completeSbom.serialNumber,
    version: 1,
    metadata: { component: completeSbom.metadata.component },
    components: [retainedComponent],
    dependencies: [
      { ref: completeSbom.metadata.component['bom-ref'], dependsOn: [retainedComponent['bom-ref']] },
      { ref: retainedComponent['bom-ref'], dependsOn: [] },
    ],
  })}\n`, { mode: 0o600 });
  const minimalSbomArguments = [...baseArguments];
  minimalSbomArguments[minimalSbomArguments.indexOf('--sbom') + 1] = minimalSbom;
  minimalSbomArguments[minimalSbomArguments.indexOf('--output') + 1] = join(temporary, 'minimal-sbom-generation-record.json');
  const minimalSbomGeneration = spawnSync('bash', minimalSbomArguments, { cwd: root, encoding: 'utf8' });
  assert.notEqual(minimalSbomGeneration.status, 0, 'shape-valid but lockfile-incomplete SBOM must fail closed');
  assert.match(minimalSbomGeneration.stderr, /lockfile package identity/u);

  const arbitraryProof = join(temporary, 'arbitrary-proof.json');
  writeFileSync(arbitraryProof, '{}\n', { mode: 0o600 });
  const deprecatedBypass = spawnSync('bash', [...baseArguments, '--verified-proof', arbitraryProof], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.notEqual(deprecatedBypass.status, 0, 'caller-supplied proof option must be rejected');

  const maliciousRecordPath = join(temporary, 'malicious-record.json');
  const proofSha = createHash('sha256').update(readFileSync(arbitraryProof)).digest('hex');
  const malicious = {
    ...record,
    recordState: 'VERIFIED_SIGNED_ATTESTATION',
    source: { ...record.source, treeState: 'CLEAN' },
    provenance: {
      provider: 'github-artifact-attestation',
      verificationState: 'VERIFIED',
      proof: { path: basename(arbitraryProof), sha256: proofSha },
      policy: {
        repository: 'KaanTufan/ship_maint',
        signerWorkflow: 'KaanTufan/ship_maint/.github/workflows/mobile-release.yml',
        sourceRef: 'refs/heads/codex/mobile-app-v1',
        sourceDigest: record.source.commit,
        predicateType: 'https://slsa.dev/provenance/v1',
        denySelfHostedRunners: true,
      },
    },
  };
  writeFileSync(maliciousRecordPath, `${JSON.stringify(malicious, null, 2)}\n`, { mode: 0o600 });
  const forgedValidation = spawnSync('node', [validator, maliciousRecordPath, artifact], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.notEqual(forgedValidation.status, 0, 'proof digest alone must never validate a signed claim');
  assert.match(forgedValidation.stderr, /policy must be supplied|cryptographic attestation verification/u);

  const emptyPolicyRecordPath = join(temporary, 'empty-policy-record.json');
  const emptyPolicy = {
    ...malicious,
    provenance: {
      ...malicious.provenance,
      policy: {
        ...malicious.provenance.policy,
        repository: '',
        signerWorkflow: '',
        sourceRef: '',
      },
    },
  };
  writeFileSync(emptyPolicyRecordPath, `${JSON.stringify(emptyPolicy, null, 2)}\n`, { mode: 0o600 });
  const emptyPolicyValidation = spawnSync('node', [validator, emptyPolicyRecordPath, artifact], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.notEqual(emptyPolicyValidation.status, 0, 'empty policy must never skip live verification');
  assert.match(emptyPolicyValidation.stderr, /exactly three live GitHub verification policy arguments/u);

  const unknownFieldRecordPath = join(temporary, 'unknown-field-record.json');
  writeFileSync(unknownFieldRecordPath, `${JSON.stringify({ ...record, trusted: true }, null, 2)}\n`, { mode: 0o600 });
  const unknownFieldValidation = spawnSync('node', [validator, unknownFieldRecordPath, artifact], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.notEqual(unknownFieldValidation.status, 0, 'unknown record fields must fail closed');
  assert.match(unknownFieldValidation.stderr, /record contains missing or unknown fields/u);

  console.log('PASS: unsigned inventory and required-lock CycloneDX validate; overwrite, invalid/minimal-SBOM, caller-proof, digest-only, empty-policy, and unknown-field bypasses fail closed');
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
