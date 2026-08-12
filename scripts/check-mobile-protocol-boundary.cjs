#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const DEFAULT_ROOT = path.resolve(__dirname, '..');
const DEFAULT_MOBILE_REPO = '/Users/kaantufan/Desktop/neryth-mobile-v1';
const MOBILE_BRANCH = 'codex/mobile-app-v1';
const EXPECTED_MOBILE_SOURCE_SHA = 'd77d1a242014c0ab76dcab5fffce242cfd13a26a';
const EXPECTED_IMPLEMENTATION_SOURCE_SHA = '017c5cab88fe43e9338c72baceb30d7d68dcbc32';
const EXPECTED_PROTOCOL_DIGEST_SHA256 = 'b0a69ab59fb6fc24f69518109a21ee49431237497ec0941866dc3e97dc20f8fc';
const EXPECTED_MIGRATION_DIGEST_SHA256 = '728a116036eb9ebd8bef3040a4e09bc480810e76c9143df3d769729ef91d5d85';
const EXPECTED_PRODUCT_MIGRATION_COUNT = 63;
const RECEIPT_PATH = 'docs/reports/neryth-prod-12aug/phase-e-mobile-protocol-boundary.receipt.json';
const RECEIPT_SIDECAR_PATH = `${RECEIPT_PATH}.sha256`;

const EXPECTED_PROTOCOL_SOURCES = Object.freeze([
  { path: 'shared/types/mobile/index.ts', sha256: '0d3e16a782419c2cadac3c096343b5dc0e29900e0ed12ddd708156b3f2d0c527' },
  { path: 'shared/types/mobile/signing.ts', sha256: 'ed101a3bd2ae9c172b69262abe7ed2e9ece94f7049d23443aeb8fbce387fb0a2' },
  { path: 'backend/src/routes/mobile.ts', sha256: 'ef7ff364df394f1e46ef76428d31e5f90cfa16c0f2eac97d5f0caa654ec384cc' },
  { path: 'backend/src/services/mobileAuthService.ts', sha256: '14d17e87c6b193444a44ec2c2bc2641a776ba725d34dbe2fe3d0ddf59aa9a05a' },
  { path: 'backend/src/services/mobileAuthorizationService.ts', sha256: '20b20087a2249dcfafe8dd8c87b4b4c5e3e939c2e58834423f7fe0895b4f7507' },
  { path: 'backend/src/services/mobileSyncProtocol.ts', sha256: '6ffe1269bfbd9ae7191424140814a9bc206cb19b525f1d55b9dec452fb8d649c' },
  { path: 'backend/src/services/mobileSyncService.ts', sha256: 'c97e2a93dc4f0df44febdbbea7585426251c258fd3ed46147c76863adff40566' },
  { path: 'backend/src/services/mobileSyncProcessor.ts', sha256: 'b18e416504586f26ae908828c6f4615a01704b9bd8150ce3a16d1172b5fe48e5' },
  { path: 'backend/src/services/mobileFieldAccessService.ts', sha256: '533da41a687667dd1a5ce3fdaba2f0fa4470190224a4a0d10bfb3925867a1ddd' },
  { path: 'backend/src/services/mobileFieldOperationsService.ts', sha256: 'b986fe5bee49038f72b4513f973f76b84b8fa2531a277ff9b5d33612eb6da112' },
  { path: 'backend/src/workers/mobileSyncWorker.ts', sha256: 'cc683026d2b8454823a8af05e7fb45b9442592e21d56e010dde84145ac7ecab8' },
  { path: 'backend/src/services/mobileAttachmentRuntime.ts', sha256: 'ed6707160f87ab567fa03fb7fec6ca221c6c778e34a1f3133531188b3df533de' },
  { path: 'backend/src/services/mobileAttachmentService.ts', sha256: 'd95358225c8f9c0669c448a9ccee803bb8569091a20fa962520a47c2d896c635' },
]);

const EXPECTED_MIGRATIONS = Object.freeze([
  { name: '20260804231000_mobile_auth_device', path: 'backend/prisma/migrations/20260804231000_mobile_auth_device/migration.sql', sha256: 'c5ea94bde428445a78952b6c651b2bcf04e6ed5ba887e5f5bdf1d71f9f41dc08' },
  { name: '20260805020000_mobile_durable_sync', path: 'backend/prisma/migrations/20260805020000_mobile_durable_sync/migration.sql', sha256: '61b5f16b92b72627824c397f32542ea4543b9c4e782c2a9dad3845c973739825' },
  { name: '20260805040000_mobile_durable_sync_remediation', path: 'backend/prisma/migrations/20260805040000_mobile_durable_sync_remediation/migration.sql', sha256: 'dddcb67fdf0ad4e50e5b3778c53c204d61540df2b53bcc04ce35b83bb0a83372' },
  { name: '20260805050000_mobile_attachment_allocation_recovery', path: 'backend/prisma/migrations/20260805050000_mobile_attachment_allocation_recovery/migration.sql', sha256: '3c35101ce14f47322595f8e0648a2aabaa2b47df44fb0895d9ac12b450d48413' },
  { name: '20260805060000_mobile_attachment_cleanup_fencing', path: 'backend/prisma/migrations/20260805060000_mobile_attachment_cleanup_fencing/migration.sql', sha256: '0a382d5aa0d8d37a14c0e1b206c6b98891e9fb62e9ef546099f3d89e931728d5' },
  { name: '20260805070000_mobile_attachment_completion_fencing', path: 'backend/prisma/migrations/20260805070000_mobile_attachment_completion_fencing/migration.sql', sha256: '3c676f929576727fcf5d4b4457a49ad3684dca70e34ca8a48d6cc79070528a89' },
  { name: '20260805080000_mobile_attachment_provider_deadline_fencing', path: 'backend/prisma/migrations/20260805080000_mobile_attachment_provider_deadline_fencing/migration.sql', sha256: '8c0c8943734b18f5ce6bc08dc4606de6f891d2bc88a6a0e01613ac505257c3f5' },
  { name: '20260805090000_mobile_attachment_claim_phase_fencing', path: 'backend/prisma/migrations/20260805090000_mobile_attachment_claim_phase_fencing/migration.sql', sha256: '2a9ae3829ea46169bfcbc7922f7ef777633fff380994fd17b6ca82adf97cbbe4' },
  { name: '20260805100000_mobile_attachment_guc_removal_fencing', path: 'backend/prisma/migrations/20260805100000_mobile_attachment_guc_removal_fencing/migration.sql', sha256: '934fb1c63eeaba2d62b2e20bfb60aecd8e3c2610e26cb8543593533f184ffe6b' },
  { name: '20260805110000_mobile_attachment_client_evidence_idempotency', path: 'backend/prisma/migrations/20260805110000_mobile_attachment_client_evidence_idempotency/migration.sql', sha256: '926a4281990d5d742f36e90df7ac7f7bae0412aa61a513f86b81c1a222da6153' },
  { name: '20260805120000_mobile_attachment_late_recovery_fencing', path: 'backend/prisma/migrations/20260805120000_mobile_attachment_late_recovery_fencing/migration.sql', sha256: '408b12b3ed8c3ede1025cd312404d856f1e11f52ad05cfd8caa4a3931274ee8f' },
]);

const REQUIRED_IMPLEMENTATION_COMMITS = Object.freeze([
  { sha: 'bb20f73e130ae597d5ae788f97d626ce2df8440d', purpose: 'shared mobile runtime contracts' },
  { sha: '46832e8888e95b587b1cf7d828ab94b0f93a9b08', purpose: 'tenant-safe auth and device contract' },
  { sha: '4391e1efedc441e944d61ea698120d156bfed4f5', purpose: 'durable tenant sync server' },
  { sha: 'd3d49d82719d61493f894478a169d1ba470e68d4', purpose: 'fenced attachment workflow' },
  { sha: '7d3a449aa678986623545b56b2542d943a55dea0', purpose: 'attachment PostgreSQL fencing harness' },
  { sha: '00563b0ded6e60601e78e2e091ba1971f09e2267', purpose: 'field operation boundary' },
  { sha: '26c71c3dd3ad54960e1c066f5d0ec6f573da572f', purpose: 'product integration merge' },
]);

const REQUIRED_FOCUSED_TESTS = Object.freeze([
  {
    id: 'shared-mobile-contracts',
    command: 'npm test --prefix shared',
  },
  {
    id: 'backend-mobile-protocol',
    command: 'cd backend && npx vitest run src/routes/mobile.contract.test.ts src/services/mobileAuthHardening.test.ts src/services/mobileAuthService.test.ts src/services/mobileAuthorizationService.test.ts src/services/mobileSyncProtocol.test.ts src/services/mobileSyncService.test.ts src/services/mobileSyncProcessor.test.ts src/services/mobileFieldAccessService.test.ts src/services/mobileFieldOperationsService.test.ts src/workers/mobileSyncWorker.test.ts src/services/mobileAttachmentRuntime.test.ts src/services/mobileAttachmentService.contract.test.ts src/services/mobileE2eAttachmentProvider.test.ts src/__tests__/mobileMigrationContract.test.ts src/__tests__/mobileSyncMigrationContract.test.ts',
  },
]);

const REQUIRED_POSTGRES_COMMAND = 'cd backend && RUN_POSTGRES_INTEGRATION=1 NERYTH_MOBILE_ATTACHMENT_TRIGGER_TEST_DATABASE_URL="$DISPOSABLE_URL" npx vitest run src/__tests__/integration/mobile-attachment-trigger.postgres.test.ts --no-file-parallelism --maxWorkers=1';

const RISK_BOUNDARIES = Object.freeze([
  { code: 'TENANT_SCOPE_EVIDENCE_REQUIRED', area: 'tenant' },
  { code: 'FACILITY_SCOPE_EVIDENCE_REQUIRED', area: 'facility' },
  { code: 'REPLAY_IDEMPOTENCY_EVIDENCE_REQUIRED', area: 'replay' },
  { code: 'ATTACHMENT_RACE_EVIDENCE_REQUIRED', area: 'attachment-race' },
]);

function parseArguments(argv) {
  let rootDir = DEFAULT_ROOT;
  let mobileRepo = process.env.NERYTH_MOBILE_REPO || DEFAULT_MOBILE_REPO;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--root') {
      if (!argv[index + 1]) throw new Error('--root requires a path.');
      rootDir = path.resolve(argv[++index]);
    } else if (argument === '--mobile-repo') {
      if (!argv[index + 1]) throw new Error('--mobile-repo requires a path.');
      mobileRepo = path.resolve(argv[++index]);
    } else if (argument === '--help' || argument === '-h') {
      process.stdout.write('Usage: node scripts/check-mobile-protocol-boundary.cjs [--root REPOSITORY_ROOT] [--mobile-repo REFERENCE_ONLY_MOBILE_REPOSITORY]\n');
      return { help: true, rootDir, mobileRepo };
    } else {
      throw new Error(`Unknown argument: ${argument}`);
    }
  }
  return { help: false, rootDir, mobileRepo };
}

function git(repo, args) {
  return execFileSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
}

function gitProbe(repo, args) {
  try {
    return { ok: true, value: git(repo, args) };
  } catch {
    return { ok: false, value: null };
  }
}

function gitBufferProbe(repo, args) {
  try {
    return {
      ok: true,
      value: execFileSync('git', ['-C', repo, ...args], {
        stdio: ['ignore', 'pipe', 'ignore'],
        maxBuffer: 16 * 1024 * 1024,
      }),
    };
  } catch {
    return { ok: false, value: null };
  }
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function exactStringArray(actual, expected) {
  return Array.isArray(actual)
    && actual.length === expected.length
    && actual.every((entry, index) => entry === expected[index]);
}

function countsPass(value, minimumPassed = 1) {
  return isPlainObject(value)
    && Number.isInteger(value.passed)
    && value.passed >= minimumPassed
    && value.failed === 0
    && value.skipped === 0;
}

function isWholeSecondUtc(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value)) return false;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp)
    && new Date(timestamp).toISOString().replace('.000Z', 'Z') === value;
}

function inspectFile(rootDir, expected) {
  const absolutePath = path.join(rootDir, expected.path);
  let stat;
  try {
    stat = fs.lstatSync(absolutePath);
  } catch {
    return {
      path: expected.path,
      present: false,
      regular_file: false,
      symlink: false,
      tracked: false,
      clean_at_head: false,
      sha256: null,
      expected_sha256: expected.sha256,
      digest_matches: false,
    };
  }
  const regularFile = stat.isFile();
  const symlink = stat.isSymbolicLink();
  const digest = regularFile && !symlink ? sha256(fs.readFileSync(absolutePath)) : null;
  return {
    path: expected.path,
    present: true,
    regular_file: regularFile,
    symlink,
    tracked: gitProbe(rootDir, ['ls-files', '--error-unmatch', '--', expected.path]).ok,
    clean_at_head: gitProbe(rootDir, ['diff', '--quiet', 'HEAD', '--', expected.path]).ok,
    sha256: digest,
    expected_sha256: expected.sha256,
    digest_matches: digest === expected.sha256,
  };
}

function aggregateDigest(states) {
  if (!states.every((state) => typeof state.sha256 === 'string')) return null;
  return sha256(states.map((state) => `${state.sha256}  ${state.path}\n`).join(''));
}

function inspectMigrationOrder(rootDir) {
  const migrationRoot = path.join(rootDir, 'backend/prisma/migrations');
  try {
    const all = fs.readdirSync(migrationRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    const mobile = all.filter((name) => name.includes('_mobile_'));
    const expected = EXPECTED_MIGRATIONS.map(({ name }) => name);
    return {
      readable: true,
      total_migrations: all.length,
      expected_total_migrations: EXPECTED_PRODUCT_MIGRATION_COUNT,
      mobile_migrations: mobile,
      expected_mobile_migrations: expected,
      exact_order_and_set: exactStringArray(mobile, expected),
    };
  } catch {
    return {
      readable: false,
      total_migrations: null,
      expected_total_migrations: EXPECTED_PRODUCT_MIGRATION_COUNT,
      mobile_migrations: [],
      expected_mobile_migrations: EXPECTED_MIGRATIONS.map(({ name }) => name),
      exact_order_and_set: false,
    };
  }
}

function inspectLineage(rootDir, productHead) {
  const implementationSource = gitProbe(rootDir, ['cat-file', '-e', `${EXPECTED_IMPLEMENTATION_SOURCE_SHA}^{commit}`]);
  const sourceReachable = implementationSource.ok
    && gitProbe(rootDir, ['merge-base', '--is-ancestor', EXPECTED_IMPLEMENTATION_SOURCE_SHA, productHead]).ok;
  const commits = REQUIRED_IMPLEMENTATION_COMMITS.map((commit) => {
    const present = gitProbe(rootDir, ['cat-file', '-e', `${commit.sha}^{commit}`]).ok;
    return {
      ...commit,
      present,
      reachable_from_head: present
        && gitProbe(rootDir, ['merge-base', '--is-ancestor', commit.sha, productHead]).ok,
    };
  });
  return {
    implementation_source_sha: EXPECTED_IMPLEMENTATION_SOURCE_SHA,
    implementation_source_present: implementationSource.ok,
    implementation_source_reachable_from_head: sourceReachable,
    commits,
  };
}

function inspectReceiptTestedTree(rootDir, receipt, productHead) {
  const testedProductSha = receipt?.testedProductSha;
  if (typeof testedProductSha !== 'string' || !/^[0-9a-f]{40}$/.test(testedProductSha)) {
    return {
      tested_product_sha: testedProductSha ?? null,
      present: false,
      reachable_from_head: false,
      implementation_source_reachable: false,
      protocol_digest_sha256: null,
      migration_digest_sha256: null,
      matches_reviewed_tree: false,
    };
  }
  const present = gitProbe(rootDir, ['cat-file', '-e', `${testedProductSha}^{commit}`]).ok;
  const reachableFromHead = present
    && gitProbe(rootDir, ['merge-base', '--is-ancestor', testedProductSha, productHead]).ok;
  const implementationSourceReachable = present
    && gitProbe(rootDir, ['merge-base', '--is-ancestor', EXPECTED_IMPLEMENTATION_SOURCE_SHA, testedProductSha]).ok;
  const digestAtCommit = (entries) => {
    const manifest = [];
    for (const entry of entries) {
      const blob = gitBufferProbe(rootDir, ['show', `${testedProductSha}:${entry.path}`]);
      if (!blob.ok) return null;
      manifest.push(`${sha256(blob.value)}  ${entry.path}\n`);
    }
    return sha256(manifest.join(''));
  };
  const protocolDigest = present ? digestAtCommit(EXPECTED_PROTOCOL_SOURCES) : null;
  const migrationDigest = present ? digestAtCommit(EXPECTED_MIGRATIONS) : null;
  return {
    tested_product_sha: testedProductSha,
    present,
    reachable_from_head: reachableFromHead,
    implementation_source_reachable: implementationSourceReachable,
    protocol_digest_sha256: protocolDigest,
    migration_digest_sha256: migrationDigest,
    matches_reviewed_tree: protocolDigest === EXPECTED_PROTOCOL_DIGEST_SHA256
      && migrationDigest === EXPECTED_MIGRATION_DIGEST_SHA256,
  };
}

function receiptFinding(findings, condition, code, message) {
  if (!condition) findings.push({ code, message });
}

function validateEvidenceReceipt(receipt) {
  const findings = [];
  receiptFinding(findings, isPlainObject(receipt), 'EVIDENCE_RECEIPT_INVALID', 'Receipt root must be a JSON object.');
  if (!isPlainObject(receipt)) return { valid: false, findings };

  receiptFinding(findings, receipt.schemaVersion === 2, 'EVIDENCE_SCHEMA_INVALID', 'Receipt schemaVersion must be 2.');
  receiptFinding(findings, receipt.kind === 'mobile-protocol-boundary-evidence', 'EVIDENCE_KIND_INVALID', 'Receipt kind is invalid.');
  receiptFinding(findings, receipt.status === 'PASS', 'EVIDENCE_STATUS_INVALID', 'Receipt status must be PASS.');
  receiptFinding(
    findings,
    isWholeSecondUtc(receipt.recordedAt),
    'EVIDENCE_RECORDED_AT_INVALID',
    'Receipt recordedAt must be a whole-second UTC timestamp.',
  );
  receiptFinding(
    findings,
    receipt.implementationSourceSha === EXPECTED_IMPLEMENTATION_SOURCE_SHA,
    'EVIDENCE_SOURCE_SHA_MISMATCH',
    'Receipt is not bound to the reviewed implementation source SHA.',
  );
  receiptFinding(
    findings,
    typeof receipt.testedProductSha === 'string' && /^[0-9a-f]{40}$/.test(receipt.testedProductSha),
    'EVIDENCE_TESTED_SHA_INVALID',
    'Receipt testedProductSha must be a full lowercase Git commit SHA.',
  );
  receiptFinding(
    findings,
    exactStringArray(receipt.implementationCommits, REQUIRED_IMPLEMENTATION_COMMITS.map(({ sha }) => sha)),
    'EVIDENCE_LINEAGE_MISMATCH',
    'Receipt implementation commit lineage is incomplete or reordered.',
  );

  const productTree = receipt.productTree;
  receiptFinding(findings, isPlainObject(productTree), 'EVIDENCE_PRODUCT_TREE_INVALID', 'Receipt productTree is required.');
  if (isPlainObject(productTree)) {
    receiptFinding(
      findings,
      productTree.protocolDigestSha256 === EXPECTED_PROTOCOL_DIGEST_SHA256,
      'EVIDENCE_PROTOCOL_DIGEST_MISMATCH',
      'Receipt protocol aggregate digest does not match the reviewed tree.',
    );
    receiptFinding(
      findings,
      productTree.migrationDigestSha256 === EXPECTED_MIGRATION_DIGEST_SHA256,
      'EVIDENCE_MIGRATION_DIGEST_MISMATCH',
      'Receipt migration aggregate digest does not match the reviewed tree.',
    );
    const protocolPathsValid = Array.isArray(productTree.protocolPaths)
      && productTree.protocolPaths.length === EXPECTED_PROTOCOL_SOURCES.length
      && productTree.protocolPaths.every((entry, index) => (
        isPlainObject(entry)
        && entry.path === EXPECTED_PROTOCOL_SOURCES[index].path
        && entry.sha256 === EXPECTED_PROTOCOL_SOURCES[index].sha256
      ));
    receiptFinding(findings, protocolPathsValid, 'EVIDENCE_PROTOCOL_PATHS_MISMATCH', 'Receipt protocol path manifest is incomplete, reordered, or changed.');
    const migrationsValid = Array.isArray(productTree.migrations)
      && productTree.migrations.length === EXPECTED_MIGRATIONS.length
      && productTree.migrations.every((entry, index) => (
        isPlainObject(entry)
        && entry.ordinal === index + 1
        && entry.path === EXPECTED_MIGRATIONS[index].path
        && entry.sha256 === EXPECTED_MIGRATIONS[index].sha256
      ));
    receiptFinding(findings, migrationsValid, 'EVIDENCE_MIGRATION_MANIFEST_MISMATCH', 'Receipt migration manifest is incomplete, reordered, or changed.');
  }

  const focusedTests = receipt.focusedTests;
  receiptFinding(
    findings,
    Array.isArray(focusedTests) && focusedTests.length === REQUIRED_FOCUSED_TESTS.length,
    'EVIDENCE_FOCUSED_TEST_SET_INVALID',
    'Receipt must contain the exact focused test set.',
  );
  if (Array.isArray(focusedTests)) {
    for (const required of REQUIRED_FOCUSED_TESTS) {
      const entry = focusedTests.find((candidate) => candidate?.id === required.id);
      receiptFinding(
        findings,
        isPlainObject(entry)
          && entry.command === required.command
          && entry.sourceSha === receipt.testedProductSha
          && entry.result === 'PASS'
          && countsPass(entry.counts),
        'EVIDENCE_FOCUSED_TEST_INVALID',
        `Focused test receipt ${required.id} is missing, skipped, failed, or not bound to the reviewed source.`,
      );
    }
  }

  const scopeGates = receipt.scopeGates;
  receiptFinding(
    findings,
    isPlainObject(scopeGates)
      && scopeGates.rawSql?.command === 'npm run check:raw-sql'
      && scopeGates.rawSql?.result === 'PASS'
      && scopeGates.upsert?.command === 'npm run check:upsert'
      && scopeGates.upsert?.result === 'PASS',
    'EVIDENCE_SCOPE_GATES_INVALID',
    'Raw-SQL and upsert scope gates must both be recorded as PASS.',
  );

  const postgres = receipt.postgres;
  receiptFinding(findings, isPlainObject(postgres), 'EVIDENCE_POSTGRES_INVALID', 'Receipt PostgreSQL evidence is required.');
  if (isPlainObject(postgres)) {
    receiptFinding(
      findings,
      postgres.result === 'PASS'
        && postgres.command === REQUIRED_POSTGRES_COMMAND
        && postgres.sourceSha === receipt.testedProductSha
        && postgres.image === 'pgvector/pgvector:0.8.2-pg16-bookworm'
        && postgres.engineMajor === 16
        && postgres.disposable === true
        && postgres.productionDatabaseUsed === false,
      'EVIDENCE_POSTGRES_RUNTIME_INVALID',
      'PostgreSQL proof must use the exact disposable PG16/pgvector command and reviewed source.',
    );
    receiptFinding(
      findings,
      postgres.roleFlags?.rolsuper === false
        && postgres.roleFlags?.rolbypassrls === false
        && postgres.roleFlags?.rolcreatedb === false
        && postgres.roleFlags?.rolcreaterole === false,
      'EVIDENCE_POSTGRES_ROLE_PRIVILEGED',
      'PostgreSQL application role must be non-superuser, non-BYPASSRLS, non-CREATEDB, and non-CREATEROLE.',
    );
    receiptFinding(
      findings,
      postgres.migrations?.applied === EXPECTED_PRODUCT_MIGRATION_COUNT
        && postgres.migrations?.pending === 0
        && exactStringArray(postgres.migrations?.mobileAppliedInOrder, EXPECTED_MIGRATIONS.map(({ name }) => name))
        && postgres.migrations?.mobileDigestSha256 === EXPECTED_MIGRATION_DIGEST_SHA256,
      'EVIDENCE_POSTGRES_MIGRATIONS_INVALID',
      'PostgreSQL migration count, pending state, mobile order, or checksum is invalid.',
    );
    receiptFinding(findings, countsPass(postgres.migrationReplay, 2), 'EVIDENCE_MIGRATION_REPLAY_INVALID', 'Migration replay must pass twice with zero failures or skips.');
    receiptFinding(findings, countsPass(postgres.attachmentRaceTests), 'EVIDENCE_ATTACHMENT_RACE_INVALID', 'Attachment race proof must pass with zero failures or skips.');
    receiptFinding(findings, countsPass(postgres.tenantFacilityHostileTests), 'EVIDENCE_SCOPE_HOSTILE_INVALID', 'Tenant/facility hostile proof must pass with zero failures or skips.');
    receiptFinding(
      findings,
      postgres.ownerReadback?.foreignRowsChanged === 0
        && postgres.ownerReadback?.remainingFixtureRows === 0,
      'EVIDENCE_OWNER_READBACK_INVALID',
      'Owner readback must show zero foreign-row changes and zero fixture rows.',
    );
    receiptFinding(
      findings,
      postgres.cleanup?.databaseDropped === true
        && postgres.cleanup?.containerRemoved === true
        && postgres.cleanup?.ownedResourcesRemaining === 0,
      'EVIDENCE_CLEANUP_INVALID',
      'Disposable database, container, and owned resources must be cleaned exactly.',
    );
  }

  return { valid: findings.length === 0, findings };
}

function loadTrackedReceipt(rootDir) {
  const receiptFile = path.join(rootDir, RECEIPT_PATH);
  const sidecarFile = path.join(rootDir, RECEIPT_SIDECAR_PATH);
  const findings = [];
  const receiptExists = fs.existsSync(receiptFile);
  const sidecarExists = fs.existsSync(sidecarFile);
  if (!receiptExists && !sidecarExists) {
    return {
      status: 'MISSING',
      path: RECEIPT_PATH,
      sidecar_path: RECEIPT_SIDECAR_PATH,
      sha256: null,
      receipt: null,
      findings: [{ code: 'EVIDENCE_RECEIPT_MISSING', message: 'Tracked PostgreSQL/test evidence receipt and sha256 sidecar are absent.' }],
    };
  }
  if (!receiptExists || !sidecarExists) {
    findings.push({ code: 'EVIDENCE_RECEIPT_INCOMPLETE', message: 'Receipt and sha256 sidecar must both exist.' });
  }

  for (const [relativePath, absolutePath] of [[RECEIPT_PATH, receiptFile], [RECEIPT_SIDECAR_PATH, sidecarFile]]) {
    if (!fs.existsSync(absolutePath)) continue;
    const stat = fs.lstatSync(absolutePath);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      findings.push({ code: 'EVIDENCE_RECEIPT_FILE_INVALID', path: relativePath, message: 'Evidence files must be regular non-symlink files.' });
    }
    if (stat.size <= 0 || stat.size > 262_144) {
      findings.push({ code: 'EVIDENCE_RECEIPT_SIZE_INVALID', path: relativePath, message: 'Evidence file size is outside the bounded contract.' });
    }
    if (!gitProbe(rootDir, ['ls-files', '--error-unmatch', '--', relativePath]).ok) {
      findings.push({ code: 'EVIDENCE_RECEIPT_UNTRACKED', path: relativePath, message: 'Evidence file is not tracked by git.' });
    }
  }
  if (!gitProbe(rootDir, ['diff', '--quiet', 'HEAD', '--', RECEIPT_PATH, RECEIPT_SIDECAR_PATH]).ok) {
    findings.push({ code: 'EVIDENCE_RECEIPT_DIRTY', message: 'Evidence receipt or sidecar differs from HEAD.' });
  }

  let digest = null;
  let receipt = null;
  if (receiptExists && sidecarExists) {
    try {
      const serialized = fs.readFileSync(receiptFile);
      digest = sha256(serialized);
      const expectedSidecar = `${digest}  ${RECEIPT_PATH}\n`;
      const actualSidecar = fs.readFileSync(sidecarFile, 'utf8');
      if (actualSidecar !== expectedSidecar) {
        findings.push({ code: 'EVIDENCE_RECEIPT_HASH_MISMATCH', message: 'Receipt sha256 sidecar does not exactly match the tracked JSON bytes.' });
      }
      receipt = JSON.parse(serialized.toString('utf8'));
    } catch {
      findings.push({ code: 'EVIDENCE_RECEIPT_JSON_INVALID', message: 'Evidence receipt is not valid bounded JSON.' });
    }
  }
  return {
    status: findings.length === 0 ? 'VERIFIED' : 'INVALID',
    path: RECEIPT_PATH,
    sidecar_path: RECEIPT_SIDECAR_PATH,
    sha256: digest,
    receipt,
    findings,
  };
}

function auditBoundary(rootDir = DEFAULT_ROOT, mobileRepo = process.env.NERYTH_MOBILE_REPO || DEFAULT_MOBILE_REPO) {
  const productHead = gitProbe(rootDir, ['rev-parse', 'HEAD']);
  if (!productHead.ok) return failedEvidence('PRODUCT_GIT_UNAVAILABLE', rootDir, mobileRepo);

  const sourceStates = EXPECTED_PROTOCOL_SOURCES.map((expected) => inspectFile(rootDir, expected));
  const migrationStates = EXPECTED_MIGRATIONS.map((expected) => inspectFile(rootDir, expected));
  const protocolDigest = aggregateDigest(sourceStates);
  const migrationDigest = aggregateDigest(migrationStates);
  const migrationOrder = inspectMigrationOrder(rootDir);
  const lineage = inspectLineage(rootDir, productHead.value);
  const integrityFindings = [];

  for (const state of sourceStates) {
    if (!state.present || !state.regular_file || state.symlink || !state.tracked || !state.clean_at_head || !state.digest_matches) {
      integrityFindings.push({ code: 'PRODUCT_PROTOCOL_INTEGRITY_MISMATCH', path: state.path, message: 'Protocol source is missing, untracked, dirty, symlinked, or digest-mismatched.' });
    }
  }
  for (const state of migrationStates) {
    if (!state.present || !state.regular_file || state.symlink || !state.tracked || !state.clean_at_head || !state.digest_matches) {
      integrityFindings.push({ code: 'PRODUCT_MIGRATION_INTEGRITY_MISMATCH', path: state.path, message: 'Mobile migration is missing, untracked, dirty, symlinked, or digest-mismatched.' });
    }
  }
  if (protocolDigest !== EXPECTED_PROTOCOL_DIGEST_SHA256) {
    integrityFindings.push({ code: 'PRODUCT_PROTOCOL_AGGREGATE_MISMATCH', message: 'Protocol source aggregate digest differs from the reviewed tree.' });
  }
  if (migrationDigest !== EXPECTED_MIGRATION_DIGEST_SHA256) {
    integrityFindings.push({ code: 'PRODUCT_MIGRATION_AGGREGATE_MISMATCH', message: 'Mobile migration aggregate digest differs from the reviewed tree.' });
  }
  if (!migrationOrder.exact_order_and_set || migrationOrder.total_migrations !== EXPECTED_PRODUCT_MIGRATION_COUNT) {
    integrityFindings.push({ code: 'PRODUCT_MIGRATION_ORDER_MISMATCH', message: 'Migration set, order, or total count differs from the reviewed implementation source.' });
  }
  if (!lineage.implementation_source_present || !lineage.implementation_source_reachable_from_head) {
    integrityFindings.push({ code: 'PRODUCT_SOURCE_LINEAGE_MISMATCH', message: 'Reviewed implementation source SHA is missing or is not an ancestor of HEAD.' });
  }
  for (const commit of lineage.commits) {
    if (!commit.present || !commit.reachable_from_head) {
      integrityFindings.push({ code: 'PRODUCT_IMPLEMENTATION_COMMIT_MISSING', sha: commit.sha, message: 'Required reviewed implementation commit is missing from HEAD lineage.' });
    }
  }

  const loadedReceipt = loadTrackedReceipt(rootDir);
  const validation = loadedReceipt.status === 'VERIFIED'
    ? validateEvidenceReceipt(loadedReceipt.receipt)
    : { valid: false, findings: [] };
  const receiptFindings = [...loadedReceipt.findings, ...validation.findings];
  const receiptTestedTree = loadedReceipt.status === 'VERIFIED' && validation.valid
    ? inspectReceiptTestedTree(rootDir, loadedReceipt.receipt, productHead.value)
    : null;
  if (receiptTestedTree && (
    !receiptTestedTree.present
    || !receiptTestedTree.reachable_from_head
    || !receiptTestedTree.implementation_source_reachable
    || !receiptTestedTree.matches_reviewed_tree
  )) {
    receiptFindings.push({
      code: 'EVIDENCE_TESTED_TREE_MISMATCH',
      message: 'Receipt testedProductSha is not a reachable descendant with the reviewed protocol and migration tree.',
    });
  }
  const receiptValid = loadedReceipt.status === 'VERIFIED'
    && validation.valid
    && receiptTestedTree !== null
    && receiptFindings.length === 0;
  const status = integrityFindings.length > 0
    ? 'BLOCKED_IMPLEMENTATION_INTEGRITY'
    : receiptValid
      ? 'PASS_SERVER_PROTOCOL_BOUNDARY'
      : 'BLOCKED_EVIDENCE_UNAVAILABLE';
  const serverProtocolPassed = status === 'PASS_SERVER_PROTOCOL_BOUNDARY';

  return {
    schema_version: 2,
    kind: 'mobile-protocol-boundary',
    status,
    promotion_allowed: serverProtocolPassed,
    release_allowed: false,
    generated_at: new Date().toISOString(),
    product: {
      root: rootDir,
      head: productHead.value,
      implementation_integrity: integrityFindings.length === 0 ? 'VERIFIED' : 'BLOCKED',
      protocol_digest_sha256: protocolDigest,
      expected_protocol_digest_sha256: EXPECTED_PROTOCOL_DIGEST_SHA256,
      migration_digest_sha256: migrationDigest,
      expected_migration_digest_sha256: EXPECTED_MIGRATION_DIGEST_SHA256,
      protocol_paths: sourceStates,
      migration_paths: migrationStates,
      migration_order: migrationOrder,
      lineage,
    },
    mobile_source: {
      root: mobileRepo,
      branch: MOBILE_BRANCH,
      expected_head: EXPECTED_MOBILE_SOURCE_SHA,
      reference_only: true,
      required_for_gate: false,
      checkout_or_write_performed: false,
    },
    evidence_receipt: {
      status: loadedReceipt.status,
      path: RECEIPT_PATH,
      sidecar_path: RECEIPT_SIDECAR_PATH,
      sha256: loadedReceipt.sha256,
      contract_valid: validation.valid,
      tested_tree: receiptTestedTree,
    },
    external_gates: {
      postgres: serverProtocolPassed
        ? { status: 'PASS', receipt_sha256: loadedReceipt.sha256 }
        : { status: 'BLOCKED', reason: 'TRACKED_DURABLE_RECEIPT_MISSING_OR_INVALID' },
      device_or_emulator: {
        status: 'BLOCKED_EXTERNAL',
        reason: 'NATIVE_OFFLINE_CONVERGENCE_AND_EVIDENCE_UPLOAD_NOT_RUN_BY_SERVER_PROTOCOL_GATE',
      },
      signed_native_build_and_store: {
        status: 'BLOCKED_EXTERNAL',
        reason: 'SIGNED_AAB_IPA_AND_STORE_REVIEW_ARE_OUTSIDE_SERVER_PROTOCOL_GATE',
      },
    },
    risks: RISK_BOUNDARIES.map((risk) => ({
      ...risk,
      status: serverProtocolPassed ? 'VERIFIED_BY_TRACKED_RECEIPT' : 'BLOCKED_EVIDENCE_REQUIRED',
    })),
    findings: [...integrityFindings, ...receiptFindings],
    safety: {
      source_only: true,
      mobile_checkout: false,
      product_writes: false,
      database_mutations: false,
      device_mutations: false,
      production_mutations: false,
      secrets_logged: false,
    },
  };
}

function failedEvidence(reason, rootDir = null, mobileRepo = null) {
  return {
    schema_version: 2,
    kind: 'mobile-protocol-boundary',
    status: 'FAILED_GUARD',
    promotion_allowed: false,
    release_allowed: false,
    generated_at: new Date().toISOString(),
    reason,
    product: { root: rootDir },
    mobile_source: { root: mobileRepo, reference_only: true, checkout_or_write_performed: false },
    evidence_receipt: { status: 'NOT_EVALUATED', path: RECEIPT_PATH, sidecar_path: RECEIPT_SIDECAR_PATH },
    external_gates: {
      postgres: { status: 'BLOCKED', reason: 'GUARD_FAILED' },
      device_or_emulator: { status: 'BLOCKED_EXTERNAL', reason: 'GUARD_FAILED' },
    },
    findings: [{ code: reason, message: 'Protocol boundary guard could not evaluate the product worktree.' }],
    safety: {
      source_only: true,
      mobile_checkout: false,
      product_writes: false,
      database_mutations: false,
      device_mutations: false,
      production_mutations: false,
      secrets_logged: false,
    },
  };
}

function main(argv = process.argv.slice(2)) {
  try {
    const { help, rootDir, mobileRepo } = parseArguments(argv);
    if (help) return 0;
    const evidence = auditBoundary(rootDir, mobileRepo);
    process.stdout.write(`${JSON.stringify(evidence, null, 2)}\n`);
    if (evidence.status === 'PASS_SERVER_PROTOCOL_BOUNDARY') return 0;
    if (evidence.status === 'FAILED_GUARD') return 2;
    return 1;
  } catch (error) {
    process.stdout.write(`${JSON.stringify(failedEvidence(error instanceof Error ? error.message : 'ARGUMENT_INVALID'), null, 2)}\n`);
    return 2;
  }
}

if (require.main === module) process.exitCode = main();

module.exports = {
  EXPECTED_IMPLEMENTATION_SOURCE_SHA,
  EXPECTED_MIGRATIONS,
  EXPECTED_MIGRATION_DIGEST_SHA256,
  EXPECTED_PROTOCOL_DIGEST_SHA256,
  EXPECTED_PROTOCOL_SOURCES,
  MOBILE_BRANCH,
  RECEIPT_PATH,
  RECEIPT_SIDECAR_PATH,
  REQUIRED_FOCUSED_TESTS,
  REQUIRED_IMPLEMENTATION_COMMITS,
  REQUIRED_POSTGRES_COMMAND,
  RISK_BOUNDARIES,
  auditBoundary,
  loadTrackedReceipt,
  main,
  validateEvidenceReceipt,
};
