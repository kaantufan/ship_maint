#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const DEFAULT_ROOT = path.resolve(__dirname, '..');
const DEFAULT_MOBILE_REPO = '/Users/kaantufan/Desktop/neryth-mobile-v1';
const MOBILE_BRANCH = 'codex/mobile-app-v1';

// These are the server-side protocol files named by Tasks 16/17. They are
// intentionally enumerated rather than discovered by a broad grep: a newly
// introduced similarly named route cannot silently become an approved merge.
const PRODUCT_PROTOCOL_PATHS = Object.freeze([
  'shared/types/mobile/index.ts',
  'shared/types/mobile/signing.ts',
  'backend/src/routes/mobile.ts',
  'backend/src/services/mobileAuthService.ts',
  'backend/src/services/mobileAuthorizationService.ts',
  'backend/src/services/mobileSyncProtocol.ts',
  'backend/src/services/mobileSyncService.ts',
  'backend/src/services/mobileSyncProcessor.ts',
  'backend/src/services/mobileFieldAccessService.ts',
  'backend/src/services/mobileFieldOperationsService.ts',
  'backend/src/workers/mobileSyncWorker.ts',
  'backend/src/services/mobileAttachmentRuntime.ts',
  'backend/src/services/mobileAttachmentService.ts',
]);

const PRODUCT_MIGRATION_PATHS = Object.freeze([
  'backend/prisma/migrations/20260804231000_mobile_auth_device',
  'backend/prisma/migrations/20260805020000_mobile_durable_sync',
  'backend/prisma/migrations/20260805040000_mobile_durable_sync_remediation',
  'backend/prisma/migrations/20260805050000_mobile_attachment_allocation_recovery',
  'backend/prisma/migrations/20260805060000_mobile_attachment_cleanup_fencing',
  'backend/prisma/migrations/20260805070000_mobile_attachment_completion_fencing',
  'backend/prisma/migrations/20260805080000_mobile_attachment_provider_deadline_fencing',
  'backend/prisma/migrations/20260805090000_mobile_attachment_claim_phase_fencing',
  'backend/prisma/migrations/20260805100000_mobile_attachment_guc_removal_fencing',
  'backend/prisma/migrations/20260805110000_mobile_attachment_client_evidence_idempotency',
  'backend/prisma/migrations/20260805120000_mobile_attachment_late_recovery_fencing',
]);

// Immutable source candidates observed on codex/mobile-app-v1. Keep the full
// candidate chain: dropping a hardening commit would make a partial cherry-pick
// look like a complete protocol.
const MOBILE_CANDIDATES = Object.freeze([
  { sha: '1967ddd0bcddce2ca99e2264d903dfd200ab8df1', category: 'shared' },
  { sha: '9dc995307e4ee439576e0b9f15b44e082ef94c9b', category: 'shared' },
  { sha: '5755ebd4255252b46d77529424ed250569d49f33', category: 'auth/device' },
  { sha: '262f2a1354638717c052988661f8be8948d3bec3', category: 'auth/device' },
  { sha: '60512c06d9f4de98ee4a05fd38ebe196543833d0', category: 'auth/device' },
  { sha: '36c58b34ed3d52a61ad7985044a9e7b5900290d2', category: 'shared' },
  { sha: 'c6602b4d5722637b8d13ae8d81653202a6858dba', category: 'shared' },
  { sha: 'c5005a3dc941bee075f97b7e5ee439f2a7080032', category: 'shared' },
  { sha: 'ff7aa44a68f9a9dfad2dcc384266a711445a496d', category: 'sync' },
  { sha: '6bba176bf129c0d846760d4808a441dd06688c0b', category: 'sync' },
  { sha: '173914f21039c7dbd4d5bc9fdcc1bfac4528bb76', category: 'sync' },
  { sha: '0ffe71efd04599177d3d5abb219c5994a3fdf88f', category: 'attachment' },
  { sha: 'ad402ef1bdad26e5531ee0d33933e492210ee4f2', category: 'attachment' },
  { sha: '78ab982b4263752724a53ecd9ce32ba8f75e040a', category: 'attachment' },
  { sha: 'ec68259ec73b164daff207a39e5ed1c5749c7925', category: 'attachment' },
  { sha: '71938b046fa8523973b8cb692a84eac5aa6a1640', category: 'attachment' },
  { sha: '6731094e18dfc169accd8c734b52fa18d98eae9e', category: 'attachment' },
  { sha: '8588522a8c1984859810adb22406be4833903481', category: 'sync' },
  { sha: 'a18db0105f6a8e83e36ae4b75bf1334aaece2e28', category: 'sync' },
  { sha: '589bbdc55a98f9cb7a5ee5614632af58bfdccd8d', category: 'auth/device' },
  { sha: '36c5e8dddca7cf86a58d4f16af1bbeaf42d19188', category: 'sync' },
  { sha: '4aa0046d2071dabd0d791c9e6197f16d1e6b2ebc', category: 'auth/device' },
  { sha: '807f6878b70d5c05cf8cfdcf5c45c7a4f364e5f9', category: 'sync' },
  { sha: '61ace236bc0240724412e12702e3f5db27c8e909', category: 'sync' },
  { sha: '74a800e3c0c01352617d3385e9c86d808e979950', category: 'sync' },
  { sha: '56f286467f0b168115388a16279d9c83ba1e578d', category: 'attachment' },
  { sha: '2895ac3223ca8ddd4271e103a81e159ef1265cad', category: 'attachment' },
  { sha: '69158ba13ea8615f7e94c2ac952b441530508a16', category: 'attachment' },
  { sha: 'ddb8ca7ed547bd0c10a8112f1a226604c47080f3', category: 'field operations' },
  { sha: 'eb37918ad63c0dcf4f7a52ab25d9db8d205c218a', category: 'sync' },
  { sha: '1c2a7283fba55a0a87aad701aad5fc680dee0b1c', category: 'sync' },
  { sha: '66af94f024a62adc00e6d6b693148f57d50f3e32', category: 'field operations' },
  { sha: '067d2c23bfcd765bf7ad80315c62b4b664721984', category: 'field operations' },
  { sha: '38f212aa7a565cdb91230d6eabda0ebf268ee03e', category: 'field operations' },
  { sha: '343320161296e67783251d1f1515798b405558bc', category: 'attachment' },
  { sha: 'f77a253a623c8a0c3606138c166c5c484ffbe734', category: 'sync' },
]);

const RISK_BOUNDARIES = Object.freeze([
  {
    code: 'TENANT_SCOPE_UNPROVEN',
    area: 'tenant',
    message: 'Product branch has no reviewed mobile tenant-scoped route/service boundary.',
  },
  {
    code: 'FACILITY_SCOPE_UNPROVEN',
    area: 'facility',
    message: 'Product branch has no mobile facility authorization integration or contract evidence.',
  },
  {
    code: 'REPLAY_IDEMPOTENCY_UNPROVEN',
    area: 'replay',
    message: 'No product sync queue, clientMutationId uniqueness, or replay rejection proof exists.',
  },
  {
    code: 'ATTACHMENT_RACE_UNPROVEN',
    area: 'attachment-race',
    message: 'No product attachment prepare/allocate/upload/complete fencing or late-result proof exists.',
  },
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
      process.stdout.write('Usage: node scripts/check-mobile-protocol-boundary.cjs [--root REPOSITORY_ROOT] [--mobile-repo MOBILE_REPOSITORY]\n');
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

function pathState(rootDir, relativePath) {
  const absolutePath = path.join(rootDir, relativePath);
  try {
    const stat = fs.lstatSync(absolutePath);
    return {
      path: relativePath,
      present: true,
      regular: stat.isFile() || stat.isDirectory(),
      symlink: stat.isSymbolicLink(),
    };
  } catch {
    return { path: relativePath, present: false, regular: false, symlink: false };
  }
}

function checkCandidate(repo, branch, candidate) {
  const object = gitProbe(repo, ['cat-file', '-e', `${candidate.sha}^{commit}`]);
  const ancestor = object.ok
    ? gitProbe(repo, ['merge-base', '--is-ancestor', candidate.sha, branch]).ok
    : false;
  return {
    ...candidate,
    present: object.ok,
    reachable_from_branch: ancestor,
  };
}

function auditBoundary(rootDir = DEFAULT_ROOT, mobileRepo = process.env.NERYTH_MOBILE_REPO || DEFAULT_MOBILE_REPO) {
  const productHead = gitProbe(rootDir, ['rev-parse', 'HEAD']);
  const mobileRepoPresent = fs.existsSync(path.join(mobileRepo, '.git'));
  const mobileHead = mobileRepoPresent ? gitProbe(mobileRepo, ['rev-parse', MOBILE_BRANCH]) : { ok: false, value: null };
  const mobileStatus = mobileRepoPresent ? gitProbe(mobileRepo, ['status', '--short']) : { ok: false, value: null };
  const branchRelation = mobileRepoPresent
    ? gitProbe(mobileRepo, ['rev-list', '--left-right', '--count', `server_switch...${MOBILE_BRANCH}`])
    : { ok: false, value: null };
  const sourceStates = PRODUCT_PROTOCOL_PATHS.map((file) => pathState(rootDir, file));
  const migrationStates = PRODUCT_MIGRATION_PATHS.map((file) => pathState(rootDir, file));
  const candidates = mobileRepoPresent && mobileHead.ok
    ? MOBILE_CANDIDATES.map((candidate) => checkCandidate(mobileRepo, MOBILE_BRANCH, candidate))
    : MOBILE_CANDIDATES.map((candidate) => ({ ...candidate, present: false, reachable_from_branch: false }));

  const findings = [];
  if (!productHead.ok) findings.push({ code: 'PRODUCT_GIT_UNAVAILABLE', message: 'Product root is not a readable git worktree.' });
  if (!mobileRepoPresent || !mobileHead.ok) {
    findings.push({ code: 'MOBILE_SOURCE_UNAVAILABLE', message: 'Mobile candidate repository or branch is unavailable.' });
  }
  for (const state of sourceStates) {
    if (state.present) findings.push({ code: 'PRODUCT_PROTOCOL_PATH_PRESENT', path: state.path, message: 'Unexpected partial integration requires a three-way review; it is not promoted.' });
  }
  for (const state of migrationStates) {
    if (state.present) findings.push({ code: 'PRODUCT_MOBILE_MIGRATION_PRESENT', path: state.path, message: 'Migration presence without disposable replay evidence is blocked.' });
  }
  for (const candidate of candidates) {
    if (!candidate.present || !candidate.reachable_from_branch) {
      findings.push({ code: 'MOBILE_CANDIDATE_SHA_UNVERIFIED', sha: candidate.sha, message: 'Candidate is not proven to exist on the selected mobile branch.' });
    }
  }
  for (const risk of RISK_BOUNDARIES) findings.push({ code: risk.code, area: risk.area, message: risk.message });

  const allProductProtocolMissing = sourceStates.every((state) => !state.present)
    && migrationStates.every((state) => !state.present);
  const allCandidatesVerified = candidates.every((candidate) => candidate.present && candidate.reachable_from_branch);
  const status = !productHead.ok || !mobileRepoPresent || !mobileHead.ok
    ? 'FAILED_GUARD'
    : allProductProtocolMissing && allCandidatesVerified
      ? 'BLOCKED_MOBILE_PROTOCOL_NOT_IN_PRODUCT'
      : 'BLOCKED_UNREVIEWED_PARTIAL_INTEGRATION';

  return {
    schema_version: 1,
    kind: 'mobile-protocol-boundary',
    status,
    promotion_allowed: false,
    generated_at: new Date().toISOString(),
    product: {
      root: rootDir,
      head: productHead.value,
      protocol_paths: sourceStates,
      migration_paths: migrationStates,
    },
    mobile_source: {
      root: mobileRepo,
      branch: MOBILE_BRANCH,
      head: mobileHead.value,
      worktree_status: mobileStatus.value,
      comparison: {
        base_branch: 'server_switch',
        base_only_commits: branchRelation.ok ? Number(branchRelation.value.split(/\s+/)[0]) : null,
        mobile_only_commits: branchRelation.ok ? Number(branchRelation.value.split(/\s+/)[1]) : null,
      },
      candidates,
    },
    external_gates: {
      postgres: { status: 'SKIPPED', reason: 'NO_DISPOSABLE_POSTGRES_RUN_IN_THIS_AUDIT' },
      device_or_emulator: { status: 'SKIPPED', reason: 'NO_DEVICE_OR_EMULATOR_RUN_IN_THIS_AUDIT' },
    },
    risks: RISK_BOUNDARIES.map((risk) => ({ ...risk, status: 'BLOCKED_UNPROVEN' })),
    findings,
    safety: {
      source_only: true,
      mobile_checkout: false,
      product_writes: false,
      database_mutations: false,
      device_mutations: false,
      secrets_logged: false,
    },
  };
}

function failedEvidence(reason) {
  return {
    schema_version: 1,
    kind: 'mobile-protocol-boundary',
    status: 'FAILED_GUARD',
    promotion_allowed: false,
    generated_at: new Date().toISOString(),
    reason,
    external_gates: {
      postgres: { status: 'SKIPPED', reason: 'NO_DISPOSABLE_POSTGRES_RUN_IN_THIS_AUDIT' },
      device_or_emulator: { status: 'SKIPPED', reason: 'NO_DEVICE_OR_EMULATOR_RUN_IN_THIS_AUDIT' },
    },
    findings: [],
    safety: {
      source_only: true,
      mobile_checkout: false,
      product_writes: false,
      database_mutations: false,
      device_mutations: false,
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
    return evidence.status === 'BLOCKED_MOBILE_PROTOCOL_NOT_IN_PRODUCT' ? 1 : 2;
  } catch (error) {
    process.stdout.write(`${JSON.stringify(failedEvidence(error instanceof Error ? error.message : 'ARGUMENT_INVALID'), null, 2)}\n`);
    return 2;
  }
}

if (require.main === module) process.exitCode = main();

module.exports = {
  MOBILE_BRANCH,
  MOBILE_CANDIDATES,
  PRODUCT_MIGRATION_PATHS,
  PRODUCT_PROTOCOL_PATHS,
  RISK_BOUNDARIES,
  auditBoundary,
  main,
};
