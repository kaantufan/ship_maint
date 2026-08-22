#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const { assertQuicContract } = require('./lib/quic-contract.cjs');

const root = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const failures = [];
const requireMatch = (condition, message) => {
  if (!condition) failures.push(message);
};

const rootPackage = JSON.parse(read('package.json'));
const opsSecurityCommand = rootPackage.scripts?.['check:ops-security'] || '';
const serverSwitchCommand = rootPackage.scripts?.['check:server-switch'] || '';
requireMatch(
  opsSecurityCommand.includes('&& node scripts/deploy-email-quiesce.test.cjs &&') &&
    !/node --test[^&]*deploy-email-quiesce\.test\.cjs/.test(opsSecurityCommand),
  'The deploy quiescence harness must run directly so CI Node versions cannot silently collect only its top-level helper tests',
);
for (const gateEntry of [
  'scripts/deploy.sh',
  'scripts/deploy-server-switch-target.test.cjs',
  'scripts/set-cutover-write-mode.sh',
  'scripts/set-cutover-write-mode.test.cjs',
  'scripts/revoke-server-switch-recovery-keys.sh',
  'scripts/cloudflare-server-switch-dns.sh',
  'scripts/attest-server-switch-target-blocked.sh',
  'scripts/attest-server-switch-post-dns-soak.sh',
  'scripts/attest-server-switch-post-dns-soak.test.cjs',
  'scripts/attest-server-switch-write-activation.sh',
  'scripts/attest-server-switch-write-activation.test.cjs',
  'scripts/reactivate-server-switch-source.sh',
  'scripts/revoke-server-switch-recovery-keys.test.cjs',
  'scripts/cloudflare-server-switch-dns.test.cjs',
  'scripts/server-switch-source-reactivation.test.cjs',
]) {
  requireMatch(
    opsSecurityCommand.includes(gateEntry) && serverSwitchCommand.includes(gateEntry),
    `Both production security gates must execute ${gateEntry}`,
  );
}

const backendPackage = JSON.parse(read('backend/package.json'));
const backendPackageLock = JSON.parse(read('backend/package-lock.json'));
const pdfJsLock = backendPackageLock.packages?.['node_modules/pdfjs-dist'];
const documentProcessor = read('backend/src/services/ai/documentProcessor.ts');
const documentLoader = read('backend/src/services/ai/documentLoader.ts');
requireMatch(
  backendPackage.dependencies?.['pdfjs-dist'] === '5.4.296'
    && backendPackage.dependencies?.['pdf-parse'] === undefined
    && backendPackage.devDependencies?.['@types/pdf-parse'] === undefined
    && backendPackageLock.packages?.['']?.dependencies?.['pdfjs-dist'] === '5.4.296'
    && pdfJsLock?.version === '5.4.296'
    && pdfJsLock?.resolved === 'https://registry.npmjs.org/pdfjs-dist/-/pdfjs-dist-5.4.296.tgz'
    && pdfJsLock?.integrity === 'sha512-DlOzet0HO7OEnmUmB6wWGJrrdvbyJKftI1bhMitK7O2N8W2gc757yyYBbINy9IDafXAV9wmKr9t7xsTaNKRG5Q=='
    && backendPackageLock.packages?.['node_modules/pdf-parse'] === undefined,
  'PDF extraction must use the approved exact patched PDF.js artifact without the vulnerable bundled parser',
);
requireMatch(
  documentProcessor.includes("require.resolve('pdfjs-dist/legacy/build/pdf.mjs')")
    && (documentProcessor.match(/pdfJs\.getDocument\(\{/g) || []).length === 1
    && documentProcessor.includes('data: new Uint8Array(input)')
    && documentProcessor.includes('isEvalSupported: false')
    && documentProcessor.includes('useWorkerFetch: false')
    && documentProcessor.includes('disableAutoFetch: true')
    && documentProcessor.includes('disableRange: true')
    && documentProcessor.includes('disableStream: true')
    && documentProcessor.includes('useSystemFonts: false')
    && documentProcessor.includes('useWasm: false')
    && documentProcessor.includes('enableXfa: false')
    && !documentProcessor.includes('pdf-parse')
    && documentLoader.includes("import { extractPdfDocument } from './documentProcessor';")
    && !documentLoader.includes('pdf-parse'),
  'Every PDF consumer must use the shared eval-off, fetch-off, resource-bounded PDF.js extractor',
);

const dockerignore = read('.dockerignore');
for (const entry of [
  'backups',
  'backend/coverage',
  'frontend/coverage',
  'backend/prisma/seed.ts',
  'backend/prisma/data-migration.ts',
  'test-results',
]) {
  requireMatch(dockerignore.split(/\r?\n/).includes(entry), `.dockerignore must exclude ${entry}`);
}

const ciWorkflow = read('.github/workflows/ci.yml');
const securityRootInstall = ciWorkflow.indexOf('- name: Install root test dependencies');
const securityBrowserInstall = ciWorkflow.indexOf('- name: Install Playwright Chromium', securityRootInstall);
const securityK6Install = ciWorkflow.indexOf('- name: Install pinned k6', securityBrowserInstall);
const securityOpsGate = ciWorkflow.indexOf('- name: Production operations security + lifecycle contracts');
const securityServerSwitchGate = ciWorkflow.indexOf('- name: Server-switch commissioning contracts', securityOpsGate);
requireMatch(
  securityRootInstall >= 0
    && securityBrowserInstall > securityRootInstall
    && securityOpsGate > securityBrowserInstall
    && ciWorkflow.slice(securityBrowserInstall, securityOpsGate).includes('run: npx playwright install --with-deps chromium'),
  'CI security lifecycle contracts must install the root-owned Playwright Chromium runtime before execution',
);
requireMatch(
  securityK6Install > securityBrowserInstall
    && securityServerSwitchGate > securityK6Install
    && ciWorkflow.slice(securityK6Install, securityServerSwitchGate).includes("k6-version: '2.1.0'"),
  'CI server-switch contracts must install the approved pinned k6 runtime before execution',
);
const pinnedCiPgvector = 'pgvector/pgvector@sha256:84a355869251af1a3379cfc9fa7b4dbf962c03f642a4bb7b339a203925071c43';
requireMatch(
  ciWorkflow.includes(`image: ${pinnedCiPgvector} # pg16 linux/amd64`) &&
    !/^\s*image:\s*pgvector\/pgvector:pg16\s*$/m.test(ciWorkflow),
  'CI PostgreSQL must use the approved immutable linux/amd64 pgvector image digest',
);
const approvedActions = new Map([
  ['actions/checkout', ['11d5960a326750d5838078e36cf38b85af677262', 'v4.4.0']],
  ['actions/setup-node', ['49933ea5288caeca8642d1e84afbd3f7d6820020', 'v4.4.0']],
  ['actions/upload-artifact', ['ea165f8d65b6e75b540449e92b4886f43607fa02', 'v4.6.2']],
  ['aquasecurity/trivy-action', ['ed142fd0673e97e23eac54620cfb913e5ce36c25', 'v0.36.0']],
  ['grafana/setup-k6-action', ['db07bd9765aac508ef18982e52ab937fe633a065', 'v1.2.1']],
]);
const ciActionUses = [...ciWorkflow.matchAll(/^\s*-?\s*uses:\s+([^\s#]+)(?:\s+#\s+(\S+))?\s*$/gm)];
requireMatch(ciActionUses.length === 19, 'CI must keep every action reference visible to the immutable-action contract');
for (const [, actionRef, version] of ciActionUses) {
  const separator = actionRef.lastIndexOf('@');
  const action = actionRef.slice(0, separator);
  const revision = actionRef.slice(separator + 1);
  const approved = approvedActions.get(action);
  requireMatch(
    approved?.[0] === revision && approved?.[1] === version && /^[0-9a-f]{40}$/.test(revision),
    `CI action ${action} must use its approved immutable commit SHA and matching version comment`,
  );
}

const deploy = read('scripts/deploy.sh');
const walArchive = read('scripts/wal-archive.sh');
const localPitrRotate = read('scripts/pitr-local-rotate.sh');
const caddyEnvGuard = read('scripts/lib/caddy-env-guard.sh');
const landingCaddy = read('Caddyfile');
const landingMonitor = read('scripts/monitor.sh');
const productionCompose = read('docker-compose.prod.yml');
try {
  assertQuicContract({
    caddyfile: landingCaddy,
    productionCompose,
  });
} catch (error) {
  requireMatch(false, `Caddy QUIC/production port contract failed: ${error.message}`);
}
requireMatch(
  deploy.includes('source "${SCRIPT_DIR}/lib/caddy-env-guard.sh"'),
  'Deploy must source the Caddy runtime environment guard',
);
requireMatch(
  /load_env_file_safely \.env \|\| exit 1\nvalidate_and_export_caddy_env\nvalidate_postgres_wal_archive_compose_contract/.test(deploy) &&
    deploy.indexOf('validate_and_export_caddy_env') < deploy.indexOf('docker compose -f "$COMPOSE_FILE" build --no-cache'),
  'Deploy must safely load .env and validate Caddy values before Compose validation, URL derivation, or build',
);
requireMatch(
  caddyEnvGuard.includes('export APP_DOMAIN ACME_EMAIL DNS_PROVIDER DNS_API_TOKEN') &&
    caddyEnvGuard.includes('readonly APP_DOMAIN ACME_EMAIL DNS_PROVIDER DNS_API_TOKEN') &&
    caddyEnvGuard.includes('export SERVER_SWITCH_CANDIDATE_SOURCE_CIDR SERVER_SWITCH_CANDIDATE_ORIGIN_ATTESTATION') &&
    caddyEnvGuard.includes('readonly SERVER_SWITCH_CANDIDATE_SOURCE_CIDR SERVER_SWITCH_CANDIDATE_ORIGIN_ATTESTATION') &&
    !caddyEnvGuard.includes('printf \'%s\' "$effective_dns_token"'),
  'Caddy environment guard must export immutable effective values without printing the DNS token',
);

const hostBootstrap = read('scripts/bootstrap-host.sh');
const sshBootstrapConfirmation = read('scripts/lib/bootstrap-ssh-confirmation.sh');
const cutoverSwitch = read('scripts/set-cutover-write-mode.sh');
const serverSwitchTransfer = read('scripts/server-switch-db-transfer.sh');
const recoveryKeyRevocation = read('scripts/revoke-server-switch-recovery-keys.sh');
const candidateGate = read('scripts/run-server-switch-candidate-gate.sh');
const candidateVerifier = read('scripts/verify-server-switch-candidate-receipt.sh');
const cloudflareDnsSwitch = read('scripts/cloudflare-server-switch-dns.sh');
const targetBlockedAttestation = read('scripts/attest-server-switch-target-blocked.sh');
const postDnsSoakAttestation = read('scripts/attest-server-switch-post-dns-soak.sh');
const writeActivationAttestation = read('scripts/attest-server-switch-write-activation.sh');
const sourceReactivation = read('scripts/reactivate-server-switch-source.sh');
for (const [label, source] of [
  ['candidate gate', candidateGate],
  ['candidate verifier', candidateVerifier],
  ['target blocked attester', targetBlockedAttestation],
  ['Cloudflare DNS switch', cloudflareDnsSwitch],
  ['cutover write-mode switch', cutoverSwitch],
  ['write-activation attester', writeActivationAttestation],
  ['source reactivation', sourceReactivation],
]) {
  requireMatch(
    source.includes('docker context show') &&
      source.includes('docker context inspect default') &&
      source.includes('unix:///var/run/docker.sock') &&
      source.includes('SkipTLSVerify'),
    `${label} must pin the local default Docker daemon before protected runtime operations`,
  );
}
requireMatch(
  productionCompose.includes('--maxmemory-policy noeviction') &&
    !productionCompose.includes('--maxmemory-policy allkeys-lru'),
  'Production Redis must use noeviction so BullMQ job keys cannot be silently evicted',
);
requireMatch(
  (productionCompose.match(/CUTOVER_WRITE_MODE: \$\{CUTOVER_WRITE_MODE:-blocked\}/g) || []).length === 2,
  'Backend and worker must both receive the fail-closed cutover write mode',
);
requireMatch(
  deploy.includes('--bootstrap-empty-host') &&
    deploy.includes('require_empty_host_state') &&
    deploy.includes('provision_app_database_roles') &&
    deploy.includes('verify_new_runtime_images'),
  'Deploy must expose only the guarded fresh-host bootstrap path',
);
requireMatch(
  deploy.includes('--prepare-server-switch-target') &&
    deploy.includes('PREPARE_SERVER_SWITCH_TARGET:${EXPECTED_SHA}') &&
    deploy.includes('CONFIRM_NO_REAL_USER_DATA_SKIP_BACKUP:${EXPECTED_SHA}') &&
    deploy.includes('acquire_server_switch_target_schedule_fence') &&
    deploy.includes('verify_server_switch_target_schedule_fence') &&
    deploy.includes('SERVER_SWITCH_TARGET_SCHEDULE_FENCE_PATHS') &&
    deploy.includes('verify_server_switch_target_schedule_quiescence') &&
    deploy.includes('wait_for_local_application_health') &&
    deploy.includes('release_server_switch_target_schedule_fence'),
  'Pre-DNS target deploy must be exact-SHA approved, local-only and hold the canonical schedule locks across the durable release commit',
);
const releaseManifestCommit = deploy.lastIndexOf('write_release_image_manifest \\\n    "$NEW_SHA"');
const releaseShaCommit = deploy.lastIndexOf('write_deployed_marker "$NEW_SHA"');
requireMatch(
  deploy.includes('RELEASE_IMAGE_DIGESTS_FILE="${STATE_DIR}/release-image-digests.json"') &&
    deploy.includes("'{version: 1, sha: $sha, images: {backend: $backend, worker: $worker, frontend: $frontend}}'") &&
    deploy.includes('restore_release_image_manifest') &&
    releaseManifestCommit >= 0 && releaseManifestCommit < releaseShaCommit,
  'Deploy must atomically commit and rollback the exact release SHA plus runtime image-digest manifest',
);
requireMatch(
  !deploy.includes('source .env') && deploy.includes('load_env_file_safely .env'),
  'Deploy must parse the owner-only environment without shell evaluation',
);
requireMatch(
  deploy.includes('NERYTH_SCHEDULE_OWNER') &&
    deploy.includes('systemd_timers') &&
    deploy.includes('Retired legacy Neryth cron entries') &&
    deploy.includes('Refusing mixed schedule ownership') &&
    deploy.includes('schedule ownership is unknown') &&
    deploy.includes('systemctl is-enabled --quiet') &&
    deploy.includes('systemctl is-active --quiet'),
  'Deploy must enforce one recurring schedule owner and retire conflicting legacy cron entries',
);
requireMatch(
  hostBootstrap.includes('--dry-run') && hostBootstrap.includes('--apply') &&
    hostBootstrap.includes('DOCKER-USER') && hostBootstrap.includes('neryth-host-baseline.timer'),
  'Host bootstrap must retain explicit modes, Docker ingress policy, and baseline timer',
);
const sshConfirmationGate = hostBootstrap.indexOf('if [ "$BOOTSTRAP_FINALIZED" = false ]');
const sshHardeningMutation = hostBootstrap.indexOf('cat > "$TEMP_DIR/00-neryth-hardening.conf"');
requireMatch(
  hostBootstrap.includes('trap cleanup EXIT') &&
    !hostBootstrap.includes('trap cleanup EXIT INT TERM HUP') &&
    hostBootstrap.includes("trap 'handle_signal 129' HUP") &&
    hostBootstrap.includes("trap 'handle_signal 130' INT") &&
    hostBootstrap.includes("trap 'handle_signal 143' TERM"),
  'Host bootstrap signals must terminate non-zero and run cleanup only through EXIT',
);
requireMatch(
  hostBootstrap.includes('--confirm-ssh-access') &&
    sshConfirmationGate >= 0 && sshConfirmationGate < sshHardeningMutation &&
    hostBootstrap.slice(sshConfirmationGate, sshHardeningMutation).includes('exit 10') &&
    hostBootstrap.includes('SSH_CONNECTION') && hostBootstrap.includes('SSH_TTY') &&
    hostBootstrap.includes('_COMM=sshd') && hostBootstrap.includes('Accepted publickey for') &&
    sshBootstrapConfirmation.includes('bootstrap_validate_ssh_confirmation') &&
    sshBootstrapConfirmation.includes('BOOTSTRAP_CONFIRM_REMOTE_IP') &&
    sshBootstrapConfirmation.includes('BOOTSTRAP_CONFIRM_REMOTE_PORT'),
  'SSH hardening must require a fresh exact-inventory confirmation plus independent successful public-key sshd evidence',
);
requireMatch(
  cutoverSwitch.includes('flock -n') && cutoverSwitch.includes('rollback_env') &&
    cutoverSwitch.includes('DEPLOYED_SHA_FILE') && !cutoverSwitch.includes('source .env') &&
    cutoverSwitch.includes('--dry-run') && cutoverSwitch.includes('--apply') &&
    cutoverSwitch.includes('APPROVAL_TTL_SECONDS=900') &&
    cutoverSwitch.includes('approval request does not match the exact dry-run state') &&
    cutoverSwitch.indexOf("rm -f -- \"$APPROVAL_REQUEST_FILE\"") < cutoverSwitch.indexOf('install -m 600 "$ENV_FILE"'),
  'Cutover write-mode switch must be dry-run approved, single-use, exact-release-bound, rollback-safe, and non-evaluating',
);
requireMatch(
  cutoverSwitch.includes('--target-ip') &&
    cutoverSwitch.includes('--target-restore-evidence') &&
    cutoverSwitch.includes('--target-restore-signature') &&
    cutoverSwitch.includes('--candidate-receipt') &&
    cutoverSwitch.includes('--candidate-signature') &&
    cutoverSwitch.includes('--candidate-revocation-evidence') &&
    cutoverSwitch.includes('--candidate-revocation-signature') &&
    cutoverSwitch.includes('--cloudflare-dns-receipt') &&
    cutoverSwitch.includes('--cloudflare-dns-signature') &&
    cutoverSwitch.includes('--post-dns-soak-attestation') &&
    cutoverSwitch.includes('--post-dns-soak-signature') &&
    cutoverSwitch.includes('BACKUP_SIGNING_FINGERPRINT') &&
    cutoverSwitch.includes('RELEASE_EVIDENCE_SIGNING_FINGERPRINT') &&
    cutoverSwitch.includes('verify_exact_signature') &&
    cutoverSwitch.includes('.version == 4') &&
    cutoverSwitch.includes('source_backup_manifest_sha256') &&
    cutoverSwitch.includes('evidence_signing_requirement') &&
    cutoverSwitch.includes('.source_release_sha | test("^[a-f0-9]{40}$")') &&
    cutoverSwitch.includes('verify_recovery_key_revocation') &&
    cutoverSwitch.includes('Recovery-key revocation must follow restore and predate the candidate gate') &&
    cutoverSwitch.includes('Candidate receipt must postdate the verified target restore') &&
    cutoverSwitch.includes('Cloudflare DNS cutover must postdate candidate-origin revocation') &&
    cutoverSwitch.includes('targetRestoreEvidenceSha256') &&
    cutoverSwitch.includes('targetRestoreSignatureSha256') &&
    cutoverSwitch.includes('candidateReceiptSha256') &&
    cutoverSwitch.includes('candidateSignatureSha256') &&
    cutoverSwitch.includes('candidateRevocationEvidenceSha256') &&
    cutoverSwitch.includes('candidateRevocationSignatureSha256') &&
    cutoverSwitch.includes('cloudflareDnsReceiptSha256') &&
    cutoverSwitch.includes('cloudflareDnsSignatureSha256') &&
    cutoverSwitch.includes('postDnsSoakAttestationSha256') &&
    cutoverSwitch.includes('postDnsSoakSignatureSha256') &&
    cutoverSwitch.includes('writeActivationAttestationSha256') &&
    cutoverSwitch.includes('writeActivationSignatureSha256') &&
    cutoverSwitch.includes('writeActivationNonce') &&
    cutoverSwitch.includes('writeActivationExpiresAt') &&
    cutoverSwitch.includes('commissioningEvidenceSetSha256') &&
    cutoverSwitch.includes('recoveryKeyRevocationReceiptSha256') &&
    cutoverSwitch.includes('recoveryKeyRevocationDigestSha256') &&
    cutoverSwitch.includes("cutover evidence arguments are valid only with --mode enabled") &&
    /if \[ "\$REQUESTED_MODE" = enabled \]; then\n\s+verify_commissioning_disabled_live[\s\S]{0,240}\n\s+verify_enable_evidence\nfi/.test(cutoverSwitch),
  'Enabled cutover must consume the v4 restore, JIT key revocation, commissioning, candidate/revocation, signed DNS, full post-DNS soak and short-lived activation chain and bind every digest into approval',
);
requireMatch(
  writeActivationAttestation.includes('gpg --batch --status-fd 1 --verify "$POST_DNS_SOAK_SIGNATURE" "$POST_DNS_SOAK"') &&
    writeActivationAttestation.includes('--header "@$AUTH_FILE"') &&
    writeActivationAttestation.includes('length == 4 and map({id,name})') &&
    writeActivationAttestation.includes('.content == $ip and .proxied == true and .ttl == 1') &&
    writeActivationAttestation.includes('flock -n 9') &&
    writeActivationAttestation.includes("grep -Fxc 'CUTOVER_WRITE_MODE=blocked'") &&
    writeActivationAttestation.includes("grep -Fxc 'CUTOVER_CONTROL_PLANE_COMMISSIONING=false'") &&
    writeActivationAttestation.includes("grep -Ec '^SERVER_SWITCH_CANDIDATE_SOURCE_CIDR='") &&
    writeActivationAttestation.includes("grep -Ec '^SERVER_SWITCH_CANDIDATE_ORIGIN_ATTESTATION='") &&
    writeActivationAttestation.includes('server-switch-write-boundary-crossed.json') &&
    writeActivationAttestation.includes('server-switch-prewrite-rollback-reservation.json') &&
    writeActivationAttestation.includes('openssl rand -hex 32') &&
    writeActivationAttestation.includes('expires_epoch="$((observed_epoch + 60))"') &&
    writeActivationAttestation.includes('postDnsSoak:{attestationSha256:$soakAttestationSha,signatureSha256:$soakSignatureSha') &&
    writeActivationAttestation.includes('server-switch-write-activation-evidence') &&
    writeActivationAttestation.includes('attestation_base64="$(base64 < "$staged_attestation"') &&
    writeActivationAttestation.includes('signature_base64="$(base64 < "$staged_signature"') &&
    writeActivationAttestation.includes('attestation_base64="$6"; signature_base64="$7"') &&
    writeActivationAttestation.includes('actual_attestation_sha="$(sha256sum "${staging}/attestation.json"') &&
    writeActivationAttestation.includes('actual_signature_sha="$(sha256sum "${staging}/attestation.json.asc"') &&
    writeActivationAttestation.includes('ssh -o BatchMode=yes -o StrictHostKeyChecking=yes "$SSH_ALIAS" bash -s --') &&
    writeActivationAttestation.includes('"$attestation_base64" "$signature_base64" <<< "$remote_transfer_script"') &&
    !writeActivationAttestation.includes('TRANSFER_PAYLOAD') &&
    !writeActivationAttestation.includes('DNS_API_TOKEN="$2"'),
  'Write activation must be RELEASE-signed on the trusted workstation and bind fresh exact DNS, blocked target identity, commissioning-off state and a 60-second nonce without sending provider or signing secrets to the target',
);
requireMatch(
  cutoverSwitch.includes('WRITE_ACTIVATION_DIR="$STATE_DIR/server-switch-write-activation-evidence"') &&
    cutoverSwitch.includes('verify_write_activation_evidence') &&
    cutoverSwitch.includes('Write-activation validity window must be exactly 60 seconds') &&
    cutoverSwitch.includes('Write-activation evidence is stale or future-dated') &&
    cutoverSwitch.includes('consume_write_activation_evidence') &&
    cutoverSwitch.includes('server-switch-write-activation-consumed-${WRITE_ACTIVATION_NONCE}') &&
    cutoverSwitch.includes('server-switch-write-activation-consumption') &&
    cutoverSwitch.includes('mv -T -n -- "$WRITE_ACTIVATION_DIR" "$WRITE_ACTIVATION_CONSUMED_DIR"') &&
    cutoverSwitch.indexOf('consume_write_activation_evidence') < cutoverSwitch.lastIndexOf('publish_write_boundary_marker') &&
    !cutoverSwitch.includes('rm -rf -- "$WRITE_ACTIVATION_CONSUMED_DIR"'),
  'Write enable must verify and atomically consume the one-use 60-second activation nonce while retaining its consumed audit directory',
);
requireMatch(
  cutoverSwitch.includes('server-switch-write-boundary-crossed.json') &&
    cutoverSwitch.includes('server-switch-write-boundary-crossed') &&
    cutoverSwitch.includes('workerStartState:"pending"') &&
    cutoverSwitch.includes('chmod 400 "$WRITE_BOUNDARY_STAGING"') &&
    cutoverSwitch.includes('ln "$WRITE_BOUNDARY_STAGING" "$WRITE_BOUNDARY_MARKER"') &&
    cutoverSwitch.lastIndexOf('publish_write_boundary_marker') < cutoverSwitch.lastIndexOf('pinned_compose_up worker') &&
    cutoverSwitch.lastIndexOf('publish_write_boundary_marker') < cutoverSwitch.lastIndexOf('IRREVERSIBLE_ACTIVATION_STARTED=true') &&
    !cutoverSwitch.includes('rm -f -- "$WRITE_BOUNDARY_MARKER"'),
  'Enabled cutover must publish a durable non-overwriting 0400 write-boundary marker before worker start and never delete it on block',
);
requireMatch(
  serverSwitchTransfer.includes('--reset-target') &&
    serverSwitchTransfer.includes('reset-target:${EXPECTED_SHA}:${PREFLIGHT_INPUT_DIGEST}') &&
    serverSwitchTransfer.includes('server-switch-target-reset-${EXPECTED_SHA}') &&
    serverSwitchTransfer.includes('Encrypted pre-reset database snapshot is empty') &&
    serverSwitchTransfer.includes('Target reset completed with an encrypted snapshot and zero domain state') &&
    serverSwitchTransfer.includes("'{version:4,kind:\"server-switch-target-restore\"") &&
    serverSwitchTransfer.includes('source_backup_manifest_sha256') &&
    serverSwitchTransfer.includes('evidence_signing_requirement') &&
    serverSwitchTransfer.includes('external release-evidence signature required') &&
    !serverSwitchTransfer.includes('sign_backup_manifest "$TARGET_EVIDENCE"'),
  'Target reset must be destructive-token-bound while restore emits unsigned v4 evidence for external release signing',
);
requireMatch(
  recoveryKeyRevocation.includes('--dry-run|--apply') &&
    !recoveryKeyRevocation.includes('source "$ENV_FILE"') &&
    recoveryKeyRevocation.includes('parse_production_dotenv') &&
    recoveryKeyRevocation.includes('Production .env contains forbidden shell expansion syntax') &&
    recoveryKeyRevocation.includes('--source-backup-signer') &&
    recoveryKeyRevocation.includes('--recovery-recipient') &&
    recoveryKeyRevocation.includes('--recovery-encryption-subkey') &&
    recoveryKeyRevocation.includes('--target-backup-signer') &&
    recoveryKeyRevocation.includes('SERVER_SWITCH_RECOVERY_KEY_REVOCATION_APPROVAL') &&
    recoveryKeyRevocation.includes('RELEASE_EVIDENCE private key must never be present on the target') &&
    recoveryKeyRevocation.includes('gpg --batch --yes --delete-secret-keys "$SOURCE_BACKUP_SIGNER"') &&
    recoveryKeyRevocation.includes('usable_secret_components()') &&
    recoveryKeyRevocation.includes('validate_recovery_encryption_subkey_keygrip') &&
    recoveryKeyRevocation.includes('gpg-connect-agent "DELETE_KEY --force ${RECOVERY_ENCRYPTION_SUBKEY_KEYGRIP}"') &&
    recoveryKeyRevocation.includes('recovery_encryption_subkey_keygrip:$recoverySubkeyKeygrip') &&
    recoveryKeyRevocation.includes('server-switch-recovery-key-revocation-${BACKUP_SET_ID}.json') &&
    recoveryKeyRevocation.includes('recovery-key revocation was incomplete; backend and worker remain stopped'),
  'JIT recovery cleanup must be signed-restore-bound, preserve distinct public/target trust and fail closed on partial deletion',
);
requireMatch(
  candidateGate.includes('--recovery-key-revocation-receipt') &&
    candidateGate.includes('verify_recovery_key_revocation') &&
    candidateGate.includes('candidate-origin-revocation-${EXPECTED_SHA}.json') &&
    candidateGate.includes('NERYTH_CANDIDATE_ORIGIN_ATTESTATION') &&
    candidateGate.includes('secretTransferRemoved') &&
    candidateVerifier.includes('--revocation-evidence') &&
    candidateVerifier.includes('--revocation-signature') &&
    candidateVerifier.includes('--commissioning-evidence-dir') &&
    cloudflareDnsSwitch.includes('--commissioning-evidence-dir "$(dirname "$CANDIDATE_RECEIPT")"') &&
    candidateVerifier.includes('Recovery-key revocation must be fresh and predate the candidate gate') &&
    candidateVerifier.includes('Current target recovery-key revocation proof failed'),
  'Candidate proof must bind live JIT-key removal and signed direct-origin exception revocation',
);
requireMatch(
  postDnsSoakAttestation.includes('SOAK_SECONDS=3600') &&
    postDnsSoakAttestation.includes('POLL_SECONDS=60') &&
    postDnsSoakAttestation.includes('MAX_SAMPLE_GAP_SECONDS=120') &&
    postDnsSoakAttestation.includes('signatureVerifiedAt') &&
    postDnsSoakAttestation.includes('sample_cloudflare_inventory') &&
    postDnsSoakAttestation.includes('server-switch-post-dns-soak-attestation') &&
    postDnsSoakAttestation.includes('commissioningEvidenceSetSha256') &&
    postDnsSoakAttestation.includes('gpg --batch --armor --local-user "$fingerprint" --detach-sign'),
  'Post-DNS acceptance must observe the blocked target and exact four-record Cloudflare inventory for a signed full hour before write enable',
);
for (const [recordId, recordName] of [
  ['216c5c628b29b8958d7de3db35a6b704', 'admin.neryth.com'],
  ['ed475d224790ff3232f91e9dddef8608', 'app.neryth.com'],
  ['ce7f1e4a8a5928ec6ecf57e87776648d', 'neryth.com'],
  ['b7c987cd3a56113ffceb8051e3f78ac2', 'www.neryth.com'],
]) {
  requireMatch(
    cloudflareDnsSwitch.includes(`{"id":"${recordId}","name":"${recordName}"}`),
    `Cloudflare server-switch CAS must pin ${recordName} to its reviewed record ID`,
  );
}
requireMatch(
  cloudflareDnsSwitch.includes('--direction cutover|rollback') &&
    cloudflareDnsSwitch.includes('--candidate-signature') &&
    cloudflareDnsSwitch.includes('--candidate-revocation-signature') &&
    cloudflareDnsSwitch.includes('--target-blocked-attestation') &&
    cloudflareDnsSwitch.includes('--target-blocked-signature') &&
    cloudflareDnsSwitch.includes('Target-blocked attestation arguments are valid only for rollback direction.') &&
    cloudflareDnsSwitch.includes('Rollback requires a fresh signed target-blocked attestation.') &&
    cloudflareDnsSwitch.includes('writeBoundaryMarkerAbsent == true') &&
    cloudflareDnsSwitch.includes('targetBlockedBindings') &&
    cloudflareDnsSwitch.includes('Current target is not eligible for pre-write DNS rollback.') &&
    cloudflareDnsSwitch.includes('Live DNS changed after dry-run; CAS refused') &&
    cloudflareDnsSwitch.includes('restore_snapshot || fail') &&
    cloudflareDnsSwitch.includes('public DNS verification') &&
    cloudflareDnsSwitch.includes('writes an unsigned canonical receipt plus its .sha256 sibling') &&
    !cloudflareDnsSwitch.includes('gpg --detach-sign'),
  'Cloudflare cutover/rollback must use exact four-record CAS, direction-bound signed inputs, live target-boundary readback and external receipt signing',
);
requireMatch(
  targetBlockedAttestation.includes('StrictHostKeyChecking=yes') &&
    targetBlockedAttestation.includes('RELEASE_EVIDENCE_SIGNING_FINGERPRINT') &&
    targetBlockedAttestation.includes('targetWriteBoundary:"not-crossed"') &&
    targetBlockedAttestation.includes('server-switch-write-boundary-crossed.json') &&
    targetBlockedAttestation.includes('writeBoundaryMarkerAbsent:true') &&
    targetBlockedAttestation.includes('[ ! -e "$write_boundary_marker" ] && [ ! -L "$write_boundary_marker" ]') &&
    targetBlockedAttestation.includes('candidateOriginRevoked:true') &&
    sourceReactivation.includes('--prepare|--dry-run|--apply') &&
    sourceReactivation.includes('decision:"PRE_WRITE_ROLLBACK"') &&
    sourceReactivation.includes('server-switch-source-reactivation-${EXPECTED_SHA}.json') &&
    sourceReactivation.includes('Target blocked attestation must follow DNS rollback') &&
    sourceReactivation.includes('IRREVERSIBLE_WORKER_STARTED=true'),
  'Pre-write source reactivation must require locally signed DNS rollback, target-blocked and host-bound authorization evidence',
);
for (const range of [
  '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22',
  '141.101.64.0/18', '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20',
  '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13',
  '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22', '2400:cb00::/32',
  '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32',
  '2a06:98c0::/29', '2c0f:f248::/32',
]) {
  requireMatch(
    (landingCaddy.match(new RegExp(range.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')) || []).length === 2,
    `Caddy trusted-proxy and origin-gate sources must both include Cloudflare range ${range}`,
  );
}
requireMatch(
  /servers\s*\{[\s\S]*?trusted_proxies static[\s\S]*?trusted_proxies_strict[\s\S]*?client_ip_headers CF-Connecting-IP X-Forwarded-For[\s\S]*?\}/.test(landingCaddy),
  'Caddy must derive client IPs only through strict trusted-proxy parsing',
);
requireMatch(
  /\border route first\b/.test(landingCaddy) &&
    (landingCaddy.match(/^\s*route\s*\{/gm) || []).length === 1,
  'The fixed-host origin-gate route must be the only authored route and execute before content handlers',
);
requireMatch(
  landingCaddy.includes('(backend_proxy_headers)') &&
    (landingCaddy.match(/import backend_proxy_headers/g) || []).length === 9,
  'Every API, upload, and socket proxy must import the normalized client-IP contract',
);
for (const header of ['CF-Connecting-IP', 'X-Real-IP', 'X-Forwarded-For']) {
  requireMatch(
    landingCaddy.includes(`header_up ${header} {client_ip}`),
    `Backend proxy contract must overwrite ${header} with the trusted client IP`,
  );
}
requireMatch(
  !landingCaddy.includes('{http.request.header.CF-Connecting-IP}'),
  'Raw client-supplied CF-Connecting-IP must never reach a backend proxy',
);
const originGateStart = landingCaddy.indexOf('(cloudflare_origin_only)');
const originGateEnd = landingCaddy.indexOf('\n# ═══════════════════════════════════════════════════════════════════\n# 1)', originGateStart);
const originGate = landingCaddy.slice(originGateStart, originGateEnd);
const customDomainStart = landingCaddy.indexOf('# 4) ON-DEMAND TLS');
const customDomainBlock = landingCaddy.slice(customDomainStart);
requireMatch(
  originGateStart >= 0 &&
    /route\s*\{[\s\S]*?@direct_origin not remote_ip[\s\S]*?SERVER_SWITCH_CANDIDATE_SOURCE_CIDR[\s\S]*?abort @direct_origin[\s\S]*?@candidate_without_attestation[\s\S]*?remote_ip \{\$SERVER_SWITCH_CANDIDATE_SOURCE_CIDR[\s\S]*?not header X-Neryth-Origin-Attestation \{\$SERVER_SWITCH_CANDIDATE_ORIGIN_ATTESTATION[\s\S]*?abort @candidate_without_attestation[\s\S]*?\}/.test(originGate) &&
    (landingCaddy.match(/import cloudflare_origin_only/g) || []).length === 4,
  'Fixed Neryth hosts must keep Cloudflare-only access while requiring exact-CIDR secret attestation during the bounded candidate soak',
);
requireMatch(
  productionCompose.includes('SERVER_SWITCH_CANDIDATE_SOURCE_CIDR: ${SERVER_SWITCH_CANDIDATE_SOURCE_CIDR:-127.0.0.1/32}') &&
    productionCompose.includes('SERVER_SWITCH_CANDIDATE_ORIGIN_ATTESTATION: ${SERVER_SWITCH_CANDIDATE_ORIGIN_ATTESTATION:-neryth-candidate-origin-access-disabled}'),
  'Production Caddy must receive both candidate-origin controls with a loopback-only disabled default',
);
requireMatch(
  !customDomainBlock.includes('import cloudflare_origin_only'),
  'The on-demand custom-domain listener must remain reachable without Cloudflare',
);
const landingBlockStart = landingCaddy.indexOf('{$APP_DOMAIN:localhost} {');
const landingBlockEnd = landingCaddy.indexOf('\n# ═══════════════════════════════════════════════════════════════════\n# 1b)', landingBlockStart);
const landingBlock = landingCaddy.slice(landingBlockStart, landingBlockEnd);
requireMatch(
  landingCaddy.includes('(landing_security_headers)') &&
    (landingBlock.match(/import landing_security_headers/g) || []).length === 2,
  'Landing success and error routes must share one security-header snippet',
);
requireMatch(
  /handle_errors\s*\{[\s\S]*?import landing_security_headers[\s\S]*?respond "" \{err\.status_code\}[\s\S]*?\}/.test(landingBlock),
  'Landing file-server errors must return an empty original status through the security-header contract',
);
for (const header of [
  'content-security-policy',
  'strict-transport-security',
  'x-content-type-options',
  'x-frame-options',
  'referrer-policy',
  'permissions-policy',
]) {
  requireMatch(
    landingMonitor.includes(header),
    `Production monitor must require ${header} on landing error responses`,
  );
}
requireMatch(
  landingMonitor.includes('assert_landing_security_header "$unknown_headers" "$required_header"') &&
    landingMonitor.includes('assert_landing_security_header "$method_headers" "$required_header"'),
  'Production monitor must verify the complete header list on unknown-route and method-error responses',
);
requireMatch(!/--fresh|dist\/prisma\/seed/.test(deploy), 'Production deploy must never expose or execute the development seed');
requireMatch(deploy.includes('BACKUP_KIND=predeploy "${SCRIPT_DIR}/backup.sh"'), 'Deploy backups must use the independent predeploy retention class');
requireMatch(/flock is required for concurrency-safe production deployments/.test(deploy), 'Production deploy must fail closed without flock');
requireMatch(deploy.includes('docker builder prune --all --force'), 'Deploy must remove all unused BuildKit cache around no-cache builds');
requireMatch(!deploy.includes('until=168h'), 'Deploy cleanup must not retain seven days of no-cache build waste');
requireMatch(deploy.includes('DEPLOY_MIN_FREE_GB:-20'), 'Deploy must reserve at least 20 GB before a no-cache build by default');
requireMatch(deploy.includes('docker image prune --force') && !deploy.includes('docker image prune -a'), 'Deploy may prune dangling images but must never prune all inactive tagged images');
requireMatch(!/docker\s+volume\s+prune/.test(deploy), 'Deploy cleanup must never prune named volumes');
const buildCachePruneCalls = [...deploy.matchAll(/^\s*prune_unused_build_cache\s*$/gm)].map((match) => match.index);
const buildIndex = deploy.indexOf('docker compose -f "$COMPOSE_FILE" build --no-cache');
const applicationHealthCall = /if ! wait_for_health "Application" 12 true true \\\r?\n\s*"\$NEW_SHA" "\$NEW_SHA" \\\r?\n\s*"\$NEW_BACKEND_IMAGE_ID" "\$NEW_WORKER_IMAGE_ID" "\$NEW_FRONTEND_IMAGE_ID"; then/.exec(deploy);
const healthIndex = applicationHealthCall?.index ?? -1;
const imageCleanupIndex = deploy.indexOf('prune_old_rollback_images', healthIndex);
const deployedMarkerIndex = deploy.indexOf('write_deployed_marker "$NEW_SHA"', healthIndex);
requireMatch(
  buildCachePruneCalls.length === 2 &&
    buildCachePruneCalls[0] < buildIndex &&
    healthIndex >= 0 &&
    healthIndex < buildCachePruneCalls[1] &&
    buildCachePruneCalls[1] < imageCleanupIndex &&
    imageCleanupIndex < deployedMarkerIndex,
  'Deploy must prune cache before build and prune cache plus dangling images after health but before committing the SHA marker',
);
requireMatch(/DIRECT_URL="\$MIGRATION_DATABASE_URL"[\s\S]{0,160}?-e DIRECT_URL/.test(deploy), 'Migration owner URL must be passed through environment, not argv');
requireMatch(!/-e\s+["']DIRECT_URL=/.test(deploy), 'Migration database credentials must not appear in process argv');
requireMatch(
  deploy.includes('EMAIL_MIGRATION_ONE="20260719120000_email_submission_quarantine"') &&
    deploy.includes('EMAIL_MIGRATION_TWO="20260719123000_email_submission_quarantine_hardening"'),
  'Deploy must pin both email quarantine migration names',
);
requireMatch(
  deploy.includes('sleep 120') && !/EMAIL_QUIESCENCE|QUIESCENCE_SECONDS|sleep\s+"?\$\{?[^\n]*QUIESC/i.test(deploy),
  'Email migration quiescence must use a fixed non-overridable 120-second wait',
);
requireMatch(
  deploy.includes('neryth:migration-history') &&
    deploy.includes('neryth:app-sessions') &&
    deploy.includes('neryth:active-email-leases') &&
    deploy.includes('neryth:expired-email-leases'),
  'Deploy must classify migration history and gate app sessions plus active and expired leases through owner psql',
);
requireMatch(
  deploy.includes("[ \"$checksum\" = \"$EMAIL_MIGRATION_ONE_CHECKSUM\" ] || one_invalid=true") &&
    deploy.includes('one_successes=$((one_successes + 1))') &&
    deploy.includes('[ "$one_max_rollback_at" -ge "$one_success_at" ]') &&
    deploy.includes('[ "$one_success_at" -ge "$two_min_started_at" ]') &&
    deploy.includes("history.migration_name || '|' || history.checksum") &&
    deploy.includes('ORDER BY expected.ordinal, history.started_at, history.id'),
  'Migration classifier must consume raw rows and require exact checksum, one success, no unresolved row, and older rollback history',
);
requireMatch(
  deploy.includes("WHERE usename = :'app_user'") && deploy.includes('pid <> pg_backend_pid()'),
  'Application-session gate must count only the app role and exclude its owner query',
);
requireMatch(
  deploy.includes('bull:email-notification:wait') &&
    deploy.includes('bull:email-notification:active') &&
    deploy.includes('bull:email-notification:delayed') &&
    deploy.includes('bull:email-notification:prioritized') &&
    deploy.includes('bull:email-notification:waiting-children') &&
    deploy.includes('bull:email-notification:paused'),
  'Deploy must aggregate every retired BullMQ runnable state without reading payloads',
);
requireMatch(
  deploy.includes('export REDISCLI_AUTH="$REDIS_PASSWORD"') &&
    deploy.includes('redis-cli --no-auth-warning --raw EVAL') &&
    !/redis-cli[^\n]*(?:-a|--pass)\s/.test(deploy),
  'Retired Redis queue gate must authenticate from container environment without secret argv',
);
requireMatch(
  deploy.includes('RECOVERY_MANIFEST="${STATE_DIR}/email-quarantine-forward-recovery.json"') &&
    deploy.includes('--resume-forward') &&
    deploy.includes('MIGRATION_STARTED=true'),
  'Deploy must persist an owner-only recovery manifest and expose explicit forward recovery',
);
const maintenanceStart = deploy.indexOf('if [ "$EMAIL_MIGRATION_ONE_STATE" = pending ] || [ "$EMAIL_MIGRATION_TWO_STATE" = pending ]');
const maintenanceBlock = deploy.slice(maintenanceStart, deploy.indexOf('\nelse\n    # Both exact migrations', maintenanceStart));
const replacementAttemptIndex = maintenanceBlock.indexOf('APP_REPLACEMENT_ATTEMPTED=true');
const exactStopIndex = maintenanceBlock.indexOf('docker stop "$OLD_BACKEND_CONTAINER_ID" "$OLD_WORKER_CONTAINER_ID"');
const manifestIndex = maintenanceBlock.indexOf('write_recovery_manifest');
const sessionGateIndexes = [...maintenanceBlock.matchAll(/^\s*require_zero_app_sessions \|\| false$/gm)].map((match) => match.index);
const boundaryIndex = maintenanceBlock.indexOf('MIGRATION_STARTED=true');
const prismaIndex = maintenanceBlock.indexOf('backend npx prisma migrate deploy');
requireMatch(
  maintenanceStart >= 0 && replacementAttemptIndex >= 0 && replacementAttemptIndex < exactStopIndex,
  'Maintenance deploy must mark replacement attempted before stopping exact old writers',
);
requireMatch(
  sessionGateIndexes.length === 2 && manifestIndex < sessionGateIndexes[1] && sessionGateIndexes[1] < boundaryIndex && boundaryIndex < prismaIndex,
  'Maintenance deploy must persist recovery state and recheck app sessions immediately before the migration boundary',
);
requireMatch(
  deploy.includes("trap 'deployment_failed 130' INT") &&
    deploy.includes("trap 'deployment_failed 143' TERM") &&
    deploy.includes("trap 'deployment_failed 129' HUP"),
  'Deploy must route operational signals through the boundary-aware failure handler',
);
requireMatch(
  deploy.includes('stop_current_writers_fail_closed()') &&
    deploy.includes('docker compose -f "$COMPOSE_FILE" ps -a -q "$service"') &&
    deploy.includes("docker inspect --format '{{.State.Running}}'") &&
    deploy.includes('docker container ls -a -q --no-trunc --filter "id=${container_id}"') &&
    deploy.includes('CRITICAL: application writer stop state is unresolved'),
  'Post-boundary failure handler must exact-collect, stop, and verify every current writer fail-closed',
);
const noRunningWritersFunction = deploy.slice(
  deploy.indexOf('require_no_running_writers()'),
  deploy.indexOf('\nrestore_exact_old_writers()', deploy.indexOf('require_no_running_writers()')),
);
requireMatch(
  noRunningWritersFunction.includes('collect_service_container_ids backend') &&
    noRunningWritersFunction.includes('collect_service_container_ids worker') &&
    noRunningWritersFunction.includes('verify_collected_containers_stopped') &&
    !noRunningWritersFunction.includes('|| true'),
  'Recovery writer gate must enumerate all Compose containers and prove each stopped or absent without swallowing errors',
);
requireMatch(
  !/psql[^\n]*(?:postgresql:\/\/|POSTGRES_PASSWORD|DATABASE_URL)/.test(deploy),
  'Owner psql checks must not place a database URL or password in argv',
);
requireMatch(
  deploy.includes('RUNNING_RELEASE_SHA="$(read_deployed_marker true)"') &&
    deploy.indexOf('RUNNING_RELEASE_SHA="$(read_deployed_marker true)"') < deploy.indexOf('elif [ -n "${PREVIOUS_RELEASE_SHA:-}" ]'),
  'Forward recovery must require the existing strict marker before any bootstrap fallback',
);
requireMatch(
  /if \[ "\$BOOTSTRAP_EMPTY_HOST" = false \] && \[ "\$RUNNING_RELEASE_SHA" = "\$EXPECTED_SHA" \]/.test(deploy) &&
    deploy.includes('remove_recovery_manifest') &&
    deploy.includes('Deployment state is already committed and finalized'),
  'Deploy must idempotently finish marker/manifest state after an interrupted commit',
);
const quarantineRunbook = read('docs/runbooks/email-submission-quarantine-migration-recovery.md');
requireMatch(
  (quarantineRunbook.match(/"deliveryStatus" IS DISTINCT FROM 'SUBMISSION_UNKNOWN'/g) || []).length === 2 &&
    !/(^|\s)deliveryStatus IS DISTINCT FROM 'SUBMISSION_UNKNOWN'/.test(quarantineRunbook),
  'Runbook fingerprint SQL must quote both camelCase deliveryStatus references',
);
requireMatch(deploy.includes('purge_cloudflare_service_worker_cache'), 'Deploy must purge fixed service-worker URLs from Cloudflare');
requireMatch(deploy.includes('--header "@${CLOUDFLARE_AUTH_FILE}"'), 'Cloudflare bearer credentials must be passed from an owner-only file, not process argv');
requireMatch(!/--header\s+["']Authorization: Bearer/.test(deploy), 'Cloudflare bearer credentials must not appear in process argv');
const purgeFunction = deploy.slice(deploy.indexOf('purge_cloudflare_service_worker_cache()'), deploy.indexOf('\nreconcile_cron()'));
requireMatch(purgeFunction.includes('jq -r') && !purgeFunction.includes('node -e'), 'Cloudflare purge must use host-available jq rather than Node.js');
requireMatch(purgeFunction.includes('($app + "/sw.js")'), 'Cloudflare purge must evict the unversioned legacy service worker');
requireMatch(purgeFunction.includes('local required="${CLOUDFLARE_PURGE_REQUIRED:-true}"'), 'Landing edge purge must fail closed by default');
requireMatch(purgeFunction.includes('if [ "$provider" != "cloudflare" ]') && purgeFunction.includes('[ "$required" != "true" ] || return 1'), 'Required Cloudflare purge must fail closed for non-Cloudflare providers');
requireMatch(purgeFunction.includes('.result[0].name == $domain'), 'Cloudflare purge must verify the requested zone name exactly');
for (const landingPath of [
  '/', '/landing.html', '/tr/', '/en/', '/tr/urun/', '/en/product/', '/tr/cozumler/', '/en/solutions/',
  '/tr/fiyatlandirma/', '/en/pricing/', '/tr/kaynaklar/', '/en/resources/', '/tr/hakkimizda/', '/en/about/',
  '/tr/iletisim/', '/en/contact/', '/urun.html', '/cozumler.html', '/fiyatlandirma.html', '/kaynaklar.html',
  '/hakkimizda.html', '/iletisim.html', '/en/product.html', '/en/sectors.html', '/en/pricing.html',
  '/en/resources.html', '/en/about.html', '/en/contact.html', '/tr/gizlilik/', '/tr/kullanim-kosullari/',
  '/tr/cerez-politikasi/', '/tr/guvenlik/', '/tr/dpa/', '/en/privacy/', '/en/terms/', '/en/cookies/',
  '/en/security/', '/en/dpa/', '/favicon.ico', '/favicon-192.png', '/favicon-512.png', '/site.webmanifest',
  '/robots.txt', '/sitemap.xml', '/.well-known/security.txt',
]) {
  requireMatch(purgeFunction.includes(`$landing + "${landingPath}"`), `Cloudflare purge must evict apex landing URL ${landingPath}`);
}

const backup = read('scripts/backup.sh');
const lockIndex = backup.indexOf('flock -n 8');
const trapIndex = backup.indexOf('trap cleanup_partial_backups EXIT');
requireMatch(lockIndex >= 0 && trapIndex > lockIndex, 'Backup cleanup trap must be installed only after acquiring the lock');
requireMatch(backup.includes('source "${SCRIPT_DIR}/lib/backup-retention.sh"'), 'Backup workflow must source the bounded retention library');
requireMatch(backup.includes('source "${SCRIPT_DIR}/lib/b2-lifecycle.sh"'), 'Backup workflow must source immutable B2 policy verification');
requireMatch(backup.includes('source "${SCRIPT_DIR}/lib/backup-manifest.sh"'), 'Backup workflow must source signed provenance support');
requireMatch(backup.includes('BACKUP_KIND="${BACKUP_KIND:-scheduled}"') && /scheduled\|predeploy\)/.test(backup), 'Backup kind must default to scheduled and reject unknown classes');
for (const setting of [
  'BACKUP_SCHEDULED_MAX_SETS:-7',
  'BACKUP_PREDEPLOY_MAX_SETS:-3',
  'BACKUP_LEGACY_MAX_SETS:-3',
]) {
  requireMatch(backup.includes(setting), `Backup workflow must define bounded setting ${setting}`);
}
requireMatch(backup.includes('chmod 700 "${BACKUP_DIR}"'), 'Backup directory must be owner-only even when it already exists');
requireMatch(backup.includes('find "${BACKUP_DIR}" -maxdepth 1 -type f -exec chmod 600 {} +'), 'Historical backup files must be repaired to owner-only permissions');
requireMatch(/_\$\$\.(?:dump|tar\.gz)/.test(backup), 'Backup temporary names must be process-unique');
requireMatch(backup.includes('rm -f -- "$DB_TEMP" "$UPLOADS_TEMP" "$GPG_DB_TEMP" "$GPG_UPLOADS_TEMP"'), 'Backup temp cleanup must terminate rm options before process-derived paths');
const localSetIncompleteIndex = backup.indexOf('LOCAL_SET_COMPLETE=false');
const encryptedDatabaseMoveIndex = backup.indexOf('mv "$GPG_DB_TEMP" "$DB_GPG_BACKUP"');
const encryptedUploadsMoveIndex = backup.indexOf('mv "$GPG_UPLOADS_TEMP" "$UPLOADS_GPG_BACKUP"');
const manifestMoveIndex = backup.indexOf('mv "$MANIFEST_TEMP" "$MANIFEST_BACKUP"');
const signatureMoveIndex = backup.indexOf('mv "$MANIFEST_SIGNATURE_TEMP" "$MANIFEST_SIGNATURE_BACKUP"');
const localSetCompleteIndex = backup.indexOf('LOCAL_SET_COMPLETE=true');
const partialSetCleanup = backup.slice(backup.indexOf('cleanup_partial_backups()'), backup.indexOf('\necho "📦 Starting'));
requireMatch(
  localSetIncompleteIndex >= 0 &&
    localSetIncompleteIndex < encryptedDatabaseMoveIndex &&
    encryptedDatabaseMoveIndex < encryptedUploadsMoveIndex &&
    encryptedUploadsMoveIndex < manifestMoveIndex &&
    manifestMoveIndex < signatureMoveIndex &&
    signatureMoveIndex < localSetCompleteIndex &&
    partialSetCleanup.includes('if [ "$LOCAL_SET_COMPLETE" != true ]') &&
    partialSetCleanup.includes('"$MANIFEST_BACKUP" "$MANIFEST_SIGNATURE_BACKUP"'),
  'Backup creation must remove partial ciphertext and provenance until the complete set is committed',
);
requireMatch(
  backup.includes('create_backup_manifest') &&
    backup.includes('sign_backup_manifest') &&
    backup.includes('rm -f -- "$DB_TEMP" "$UPLOADS_TEMP"'),
  'Production backup must sign ciphertext provenance and remove plaintext staging before local commit',
);
requireMatch(
  backup.includes('BACKUP_LOCAL_ENCRYPTION_REQUIRED:-true') &&
    backup.includes('BACKUP_SIGNED_MANIFEST_REQUIRED:-true') &&
    backup.includes('plaintext backups are forbidden') &&
    backup.includes('unsigned backups are forbidden') &&
    !backup.includes('mv "$DB_TEMP" "$DB_BACKUP"') &&
    !backup.includes('mv "$UPLOADS_TEMP" "$UPLOADS_BACKUP"'),
  'Local and off-site backups must always commit only encrypted signed recovery sets',
);
requireMatch(
  /BACKUP_GPG_RECIPIENT must be a pinned full GPG fingerprint/.test(backup) &&
    /BACKUP_SIGNING_FINGERPRINT must be a pinned full GPG fingerprint/.test(backup) &&
    /\{40\}.*\{64\}/.test(backup) &&
    backup.includes('resolve_backup_encryption_recipient') &&
    backup.includes('"${BACKUP_ENCRYPTION_RECIPIENT_FINGERPRINT}!"'),
  'Encryption and signing identities must use pinned full OpenPGP fingerprints',
);
requireMatch(
  backup.includes('B2_HIDDEN_VERSION_GRACE_DAYS must be at least 7'),
  'Provider hidden-version cleanup must enforce a conservative minimum grace period',
);
const localRetentionIndex = backup.indexOf('prune_local_backup_sets \\');
const rcloneContractIndex = backup.indexOf('pin_b2_rclone_contract "$B2_REMOTE_NAME" "$RCLONE_CONTRACT_CONFIG"');
const immutablePolicyIndex = backup.indexOf('if ! verify_b2_immutable_backup_policy');
const firstOffsiteCopyIndex = backup.indexOf('command rclone --config "$RCLONE_CONTRACT_CONFIG" copyto "$DB_GPG_BACKUP"');
const secondOffsiteCopyIndex = backup.indexOf('command rclone --config "$RCLONE_CONTRACT_CONFIG" copyto "$UPLOADS_GPG_BACKUP"');
const manifestOffsiteCopyIndex = backup.indexOf('command rclone --config "$RCLONE_CONTRACT_CONFIG" copyto "$MANIFEST_BACKUP"');
const signatureOffsiteCopyIndex = backup.indexOf('command rclone --config "$RCLONE_CONTRACT_CONFIG" copyto "$MANIFEST_SIGNATURE_BACKUP"');
requireMatch(
  lockIndex >= 0 &&
    lockIndex < localSetCompleteIndex &&
    localSetCompleteIndex < localRetentionIndex &&
    localRetentionIndex < rcloneContractIndex &&
    rcloneContractIndex < immutablePolicyIndex &&
    immutablePolicyIndex < firstOffsiteCopyIndex &&
    firstOffsiteCopyIndex < secondOffsiteCopyIndex &&
    secondOffsiteCopyIndex < manifestOffsiteCopyIndex &&
    manifestOffsiteCopyIndex < signatureOffsiteCopyIndex,
  'Local bounds must run before provider verification, and detached signature must be the final off-site commit marker',
);
requireMatch(
  !/\brclone\b[^\n]*(?:delete|purge|cleanup|sync|move)\b/.test(backup) &&
    !/\brclone\b[^\n]*backend\s+cleanup/.test(backup),
  'Production backup host must be append-only and contain no remote mutation beyond copyto',
);

const backupRetention = read('scripts/lib/backup-retention.sh');
requireMatch(backupRetention.includes('remove_backup_set()'), 'Retention library must delete complete backup sets through one guarded function');
requireMatch(
  backupRetention.includes('_backup_set_is_complete()') &&
    backupRetention.includes('db_${set_id}.dump.gpg') &&
    backupRetention.includes('uploads_${set_id}.tar.gz.gpg') &&
    backupRetention.includes('backup_${set_id}.manifest.json.asc') &&
    backupRetention.includes('[ -f "${backup_dir}/db_${set_id}.dump" ]'),
  'Retention quotas must recognize complete signed ciphertext sets and bounded legacy plaintext pairs',
);
const b2Lifecycle = read('scripts/lib/b2-lifecycle.sh');
requireMatch(
  b2Lifecycle.includes('require_safe_b2_rclone_environment') &&
    b2Lifecycle.includes('pin_b2_rclone_contract() (') &&
    b2Lifecycle.includes('umask 077') &&
    b2Lifecycle.includes('temporary_path=$(mktemp "${output_path}.tmp.XXXXXX")') &&
    b2Lifecycle.includes('chmod 600 "$temporary_path"') &&
    b2Lifecycle.includes('b2_authorize_account') &&
    b2Lifecycle.includes('b2_list_buckets') &&
    b2Lifecycle.includes('remote_type" != b2') &&
    b2Lifecycle.includes('hard_delete" != false') &&
    b2Lifecycle.includes('($allowed.capabilities | sort)') &&
    b2Lifecycle.includes('($allowed.capabilities | unique | length)') &&
    b2Lifecycle.includes('["listBuckets", "listFiles", "readFiles", "writeFiles", "readBucketRetentions", "readBucketEncryption"] | sort') &&
    b2Lifecycle.includes('isFileLockEnabled == true') &&
    b2Lifecycle.includes('defaultServerSideEncryption.value.mode == "SSE-B2"') &&
    b2Lifecycle.includes('def overlaps($namespace; $rule_prefix)') &&
    b2Lifecycle.includes('["db/", "uploads/", "manifests/"]'),
  'B2 verifier must require native non-destructive config, an exact capability set, encryption, Object Lock, and all lifecycle namespaces',
);
requireMatch(
  b2Lifecycle.includes('--netrc-file "$netrc_file"') &&
    b2Lifecycle.includes('--header "@${authorization_header}"') &&
    !/curl[^\n]*(?:-u|--user)\b/.test(b2Lifecycle),
  'B2 lifecycle verification must keep application credentials and authorization tokens out of process argv',
);
requireMatch(
  (b2Lifecycle.match(/command curl -q -sS/g) || []).length === 2,
  'Every B2 lifecycle verifier request must ignore user curlrc before processing any other option',
);

const existingCiphertextRetention = read('scripts/lock-existing-b2-ciphertext.sh');
const retentionEvidenceIndex = existingCiphertextRetention.indexOf('EVIDENCE_STAGING_PATH="$(mktemp');
const retentionCredentialIndex = existingCiphertextRetention.indexOf('load_credentials\n');
requireMatch(
  existingCiphertextRetention.includes('B2_RETENTION_CUTOVER_APPROVED:-false') &&
    existingCiphertextRetention.includes('Apply mode requires a durable owner-only --evidence destination.') &&
    retentionEvidenceIndex >= 0 &&
    retentionCredentialIndex >= 0 &&
    retentionEvidenceIndex < retentionCredentialIndex &&
    existingCiphertextRetention.includes('chmod 600 "$EVIDENCE_STAGING_PATH"') &&
    existingCiphertextRetention.includes('ln -- "$EVIDENCE_STAGING_PATH" "$EVIDENCE_PATH"'),
  'Existing ciphertext retention apply must require separate approval and reserve durable owner-only evidence before credentials',
);
requireMatch(
  existingCiphertextRetention.includes('b2_list_file_versions') &&
    existingCiphertextRetention.includes('api_post b2_update_file_retention') &&
    existingCiphertextRetention.includes('readFileRetentions') &&
    existingCiphertextRetention.includes('writeFileRetentions') &&
    !existingCiphertextRetention.includes('b2_delete_file_version') &&
    !existingCiphertextRetention.includes('b2_hide_file') &&
    !existingCiphertextRetention.includes('b2_copy_file') &&
    !existingCiphertextRetention.includes('b2_upload_file') &&
    !existingCiphertextRetention.includes('bypassGovernance'),
  'Existing ciphertext retention must expose only exact version inventory and non-bypass retention updates',
);
requireMatch(
  (existingCiphertextRetention.match(/curl -q /g) || []).length === 2 &&
    existingCiphertextRetention.includes('handle_signal SIGTERM 143') &&
    existingCiphertextRetention.includes('mutationMayHaveOccurred'),
  'Existing ciphertext retention must ignore curlrc and preserve partial-mutation evidence on handled signals',
);

const backupManifest = read('scripts/lib/backup-manifest.sh');
requireMatch(
  backupManifest.includes('\\"version\\":1') &&
    backupManifest.includes('sha256') &&
    backupManifest.includes('bytes') &&
    backupManifest.includes('--detach-sign') &&
    backupManifest.includes('VALIDSIG') &&
    backupManifest.includes('total == 1 && exact == 1') &&
    backupManifest.includes('cmp -s -- "$manifest_path" "$expected_manifest"'),
  'Signed backup provenance must bind canonical set metadata, hashes, bytes, and one exact signer',
);

const productionEnv = read('.env.production.example');
for (const setting of [
  'BACKUP_GPG_ENCRYPTION_SUBKEY_FINGERPRINT=',
  'BACKUP_SCHEDULED_MAX_SETS=7',
  'BACKUP_PREDEPLOY_MAX_SETS=3',
  'BACKUP_LEGACY_MAX_SETS=3',
  'BACKUP_LOCAL_ENCRYPTION_REQUIRED=true',
  'BACKUP_SIGNED_MANIFEST_REQUIRED=true',
  'B2_REMOTE_RETAIN_DAYS=90',
  'B2_HIDDEN_VERSION_GRACE_DAYS=30',
]) {
  requireMatch(productionEnv.split(/\r?\n/).includes(setting), `.env.production.example must document ${setting}`);
}

const restoreOffsite = read('scripts/restore-offsite.sh');
const legacyRestore = read('scripts/restore.sh');
requireMatch(
  legacyRestore.includes('permanently retired') &&
    legacyRestore.includes('server-switch-db-transfer.sh --restore-target') &&
    legacyRestore.includes('exit 78') &&
    !/docker\s+compose|pg_restore|tar\s+x|source\s+.*\.env/.test(legacyRestore),
  'Legacy direct restore must remain an inert fail-closed tombstone with no destructive primitives',
);
requireMatch(restoreOffsite.includes('Usage: $0 SET_ID'), 'Off-site restore help must request the full backup set ID');
requireMatch(
  restoreOffsite.includes('scheduled_20260716_030000') &&
    restoreOffsite.includes('predeploy_20260716_120000') &&
    restoreOffsite.includes('Legacy timestamp-only IDs remain accepted'),
  'Off-site restore help must document scheduled, predeploy, and legacy set ID forms',
);
requireMatch(restoreOffsite.includes('umask 077'), 'Off-site restore must create encrypted and plaintext artifacts owner-only');
requireMatch(
  restoreOffsite.includes('[ -L "${BACKUP_DIR}" ]') && restoreOffsite.includes('chmod 700 "${BACKUP_DIR}"'),
  'Off-site restore must reject a symlinked backup directory and enforce owner-only directory mode',
);
requireMatch(
  /flock is required for concurrency-safe off-site restores/.test(restoreOffsite) && restoreOffsite.includes('flock -n 8'),
  'Off-site restore must serialize artifact creation with an owner-only lock',
);
requireMatch(
  restoreOffsite.includes('ALLOW_PLAINTEXT_OFFSITE_RESTORE:-false') &&
    restoreOffsite.includes('plaintext off-site restore requires ALLOW_PLAINTEXT_OFFSITE_RESTORE=true'),
  'Legacy plaintext off-site restore must require an explicit operator override',
);
requireMatch(
  restoreOffsite.includes('source "$BACKUP_MANIFEST_LIBRARY"') &&
    restoreOffsite.includes('ALLOW_UNSIGNED_ENCRYPTED_RESTORE:-false') &&
    restoreOffsite.includes('Cannot enumerate signed backup manifests; refusing a downgrade to unsigned restore.'),
  'Encrypted restores must require signed provenance unless an explicit legacy-only override is set',
);
const manifestVerifyIndex = restoreOffsite.indexOf('verify_backup_manifest \\');
const databaseDecryptIndex = restoreOffsite.indexOf('gpg --batch --yes --output "$DB_TEMP" --decrypt');
const uploadsDecryptIndex = restoreOffsite.indexOf('gpg --batch --yes --output "$UPLOADS_TEMP" --decrypt');
requireMatch(
  manifestVerifyIndex >= 0 &&
    manifestVerifyIndex < databaseDecryptIndex &&
    manifestVerifyIndex < uploadsDecryptIndex,
  'Encrypted restore must verify the exact signed ciphertext set before decrypting either artifact',
);
requireMatch(
  restoreOffsite.includes('RESTORE_COMPLETE=false') &&
    restoreOffsite.includes('trap cleanup_restore_partials EXIT') &&
    restoreOffsite.includes('if [ "$DB_OUTPUT_CREATED" = true ]; then rm -f -- "$DB_OUTPUT"; fi') &&
    restoreOffsite.includes('if [ "$UPLOADS_GPG_OUTPUT_CREATED" = true ]; then rm -f -- "$UPLOADS_GPG_OUTPUT"; fi'),
  'Off-site restore must remove partial final and temporary artifacts on failure',
);
requireMatch(
  restoreOffsite.includes('no database or uploads volume was mutated') &&
    restoreOffsite.includes('Legacy scripts/restore.sh is retired') &&
    restoreOffsite.includes('server-switch-db-transfer.sh --restore-target'),
  'Off-site restore must identify itself as retrieval-only and direct target mutation to the signed fenced workflow',
);
requireMatch(
  restoreOffsite.includes('pg_restore --list "$DB_TEMP"') &&
    restoreOffsite.includes('tar -tzf "$archive_path"') &&
    restoreOffsite.includes('tar -tvzf "$archive_path"') &&
    restoreOffsite.includes('entry_type != "-" && entry_type != "d"') &&
    restoreOffsite.includes('index(entry, "app/uploads/") != 1') &&
    restoreOffsite.includes('mv -n -- "$source_path" "$destination_path"') &&
    restoreOffsite.indexOf('chmod 600 "$DB_TEMP" "$UPLOADS_TEMP"') < restoreOffsite.indexOf('commit_restore_artifact()') &&
    !restoreOffsite.includes('chmod 600 "$destination_path"'),
  'Off-site restore must validate database and safe uploads archive policy before the no-clobber final move',
);

const compose = read('docker-compose.prod.yml');
requireMatch((compose.match(/dockerfile:\s*Dockerfile\.backend/g) || []).length === 1, 'Production must build Dockerfile.backend exactly once');
requireMatch((compose.match(/^\s+image:\s+neryth-app\s*$/gm) || []).length === 2, 'Backend and worker must reuse the same neryth-app image');
const pinnedPg16Image = 'pgvector/pgvector:0.8.1-pg16@sha256:33198da2828a14c30348d2ccb4750833d5ed9a44c88d840a0e523d7417120337';
const failClosedPg16ComposeImage = `\${NERYTH_POSTGRES_IMAGE:-${pinnedPg16Image}}`;
const composeImageValues = [...compose.matchAll(/^\s+image:\s*(\S+)\s*$/gm)].map((match) => match[1]);
requireMatch(
  composeImageValues.filter((image) => image === failClosedPg16ComposeImage).length === 2 &&
    deploy.includes(`PG16_IMAGE='${pinnedPg16Image}'`) &&
    deploy.includes('[ "$NERYTH_POSTGRES_IMAGE" != "$PG16_IMAGE" ]') &&
    compose.includes('archive_mode=on') &&
    compose.includes('archive_command=test ! -f /var/lib/postgresql/wal-archive/%f && cp %p /var/lib/postgresql/wal-archive/%f') &&
    compose.includes('archive_timeout=3600s') &&
    compose.includes('install -d -m 0700 -o postgres -g postgres /var/lib/postgresql/wal-archive') &&
    (compose.match(/postgres_wal_archive:\/var\/lib\/postgresql\/wal-archive/g) || []).length === 2 &&
    deploy.includes('validate_postgres_wal_archive_compose_contract') &&
    deploy.includes('validate_postgres_wal_archive_runtime'),
  'Production must pin PG16 plus pgvector by immutable digest and fail closed on an owner-only shared WAL archive spool contract',
);
requireMatch(
  walArchive.includes('WITH emitted AS MATERIALIZED') &&
    walArchive.includes("pg_catalog.pg_logical_emit_message(") &&
    walArchive.includes("false, 'neryth-wal-archive', 'archive-boundary'") &&
    walArchive.indexOf('pg_catalog.pg_logical_emit_message(') <
      walArchive.indexOf('pg_catalog.pg_walfile_name(pg_catalog.pg_switch_wal())'),
  'WAL archival must create a fixed boundary record before switching so idle databases cannot leave stale evidence',
);
requireMatch(
  localPitrRotate.includes('--wal-method=fetch') &&
    localPitrRotate.includes('--manifest-checksums=SHA256') &&
    localPitrRotate.includes('pg_verifybackup') &&
    localPitrRotate.includes("pg_walfile_name(('${end_lsn}'::pg_lsn - 1))") &&
    localPitrRotate.includes('PITR_LOCAL_MAX_SETS:-2') &&
    localPitrRotate.includes('PITR_LOCAL_WAL_LIMIT_BYTES:-10737418240') &&
    localPitrRotate.indexOf('publish_no_replace "$manifest_temp" "$manifest_final"') <
      localPitrRotate.indexOf('prune_paths=()'),
  'Local PITR rotation must verify and commit a standalone base before bounded exact-name WAL pruning',
);
const directUrls = [...compose.matchAll(/^\s+DIRECT_URL:\s*(.+)$/gm)].map((match) => match[1]);
requireMatch(directUrls.length === 2, 'Backend and worker must each declare a runtime DIRECT_URL');
requireMatch(directUrls.every((line) => line.includes('APP_DB_USER') && !line.includes('POSTGRES_USER')), 'Long-running services must not receive the PostgreSQL owner credential');

const backendDockerfile = read('Dockerfile.backend');
requireMatch(!/chown -R node:node[^\n]*node_modules/.test(backendDockerfile), 'Backend image must not duplicate node_modules in a recursive chown layer');
const frontendDockerfile = read('Dockerfile.frontend');
const pinnedNode22 = 'node:22-alpine@sha256:c610fcdfb1d5b4740dd70c284ed3cb16bb857e0f7166196e36a5501df7a3aa32';
const pinnedNode2222 = 'node:22.22-alpine@sha256:e58326d0d441090181ac150dc2078d3e2cf6a0d42e809aebba3ef5880935ffdd';
const pinnedCaddyBuilder = 'caddy:2-builder@sha256:198d47eaee306d4d0c38a9960c89ff2c959aa29ad51d3e2dafa3e93ac961782a';
const pinnedCaddyRuntime = 'caddy:2-alpine@sha256:5f5c8640aae01df9654968d946d8f1a56c497f1dd5c5cda4cf95ab7c14d58648';
const pinnedCloudflareDnsModule = 'github.com/caddy-dns/cloudflare@a8737d095ad5a48ca031cea6ab704057dbc2d250';
const pinnedRedis = 'redis:7-alpine@sha256:e7723ff73d963f5cc6d9c4643ea3d989527a402a319239054e9472a7fb9219a2';
const backendBaseImages = [...backendDockerfile.matchAll(/^FROM\s+(\S+)/gm)].map((match) => match[1]);
const frontendBaseImages = [...frontendDockerfile.matchAll(/^FROM\s+(\S+)/gm)].map((match) => match[1]);
requireMatch(
  backendBaseImages.length === 2 && backendBaseImages.every((image) => image === pinnedNode22),
  'Every backend build stage must pin the approved Node image by immutable digest',
);
requireMatch(
  frontendBaseImages.join('\n') === [pinnedNode2222, pinnedCaddyBuilder, pinnedCaddyRuntime].join('\n'),
  'Every frontend build stage must pin the approved Node and Caddy images by immutable digest',
);
requireMatch(
  frontendDockerfile.includes(`--with ${pinnedCloudflareDnsModule}`) &&
    (frontendDockerfile.match(/--with\s+github\.com\/caddy-dns\/cloudflare@/g) || []).length === 1,
  'The production Caddy Cloudflare DNS module must use the approved immutable source commit',
);
requireMatch(
  composeImageValues.filter((image) => image === pinnedRedis).length === 1,
  'Production Redis must use the approved immutable image digest exactly once',
);

const redisCompose = compose.slice(compose.indexOf('  redis:'), compose.indexOf('\n  backend:'));
const frontendCompose = compose.slice(compose.indexOf('  frontend:'), compose.indexOf('\nvolumes:'));
requireMatch(
  redisCompose.includes('user: "999:1000"') &&
    redisCompose.includes('read_only: true') &&
    redisCompose.includes('no-new-privileges:true') &&
    redisCompose.includes('cap_drop:') && redisCompose.includes('- ALL') &&
    !redisCompose.includes('cap_add:') &&
    redisCompose.includes('/tmp:rw,noexec,nosuid,nodev,size=16m'),
  'Redis must run as its fixed non-root identity with a read-only root filesystem, no-new-privileges, and no capabilities',
);
requireMatch(
  frontendDockerfile.includes('USER 10001:10001') &&
    frontendCompose.includes('user: "10001:10001"') &&
    frontendCompose.includes('read_only: true') &&
    frontendCompose.includes('no-new-privileges:true') &&
    frontendCompose.includes('cap_drop:') && frontendCompose.includes('- ALL') &&
    frontendCompose.includes('- NET_BIND_SERVICE') &&
    frontendCompose.includes('/tmp:rw,noexec,nosuid,nodev,size=16m') &&
    frontendCompose.includes('- "80:80"') && frontendCompose.includes('- "443:443"') &&
    frontendCompose.includes('- caddy_data:/data') && frontendCompose.includes('- caddy_config:/config'),
  'Frontend Caddy must run as the fixed non-root identity with a read-only root filesystem and only the low-port bind capability',
);
requireMatch(
  deploy.includes('ensure_redis_volume_ownership') &&
    deploy.includes('REDIS_RUNTIME_UID=999') && deploy.includes('REDIS_RUNTIME_GID=1000') &&
    deploy.includes('--cap-drop ALL --cap-add CHOWN --cap-add DAC_OVERRIDE') &&
    deploy.includes('neryth:redis-volume-ownership') &&
    deploy.includes(`PINNED_REDIS_IMAGE='${pinnedRedis}'`) &&
    deploy.includes('neryth:redis-runtime-proof') &&
    deploy.includes('redis_probe WAITAOF 1 0 5000') &&
    deploy.includes('prepare_redis_rollback_compose_override') &&
    deploy.includes('neryth-rollback-redis:${ROLLBACK_TAG_SHA}') &&
    deploy.includes('restore_usable_old_redis') &&
    deploy.indexOf('ensure_redis_volume_ownership') < deploy.lastIndexOf('docker compose -f "$COMPOSE_FILE" up -d db redis'),
  'Deploy must migrate redis_data, prove the hardened PING/AOF runtime, and recover the immutable old Redis image on failure',
);
requireMatch(
  deploy.includes('ensure_caddy_volume_ownership') &&
    deploy.includes('CADDY_RUNTIME_UID=10001') && deploy.includes('CADDY_RUNTIME_GID=10001') &&
    deploy.includes('--cap-drop ALL --cap-drop NET_BIND_SERVICE') &&
    deploy.includes('--cap-add CHOWN --cap-add DAC_OVERRIDE') &&
    deploy.includes('restore_exact_old_frontend_before_activation') &&
    deploy.indexOf('ensure_caddy_volume_ownership') < deploy.lastIndexOf('docker compose -f "$COMPOSE_FILE" up -d --remove-orphans'),
  'Deploy must migrate and verify existing Caddy volumes before non-root activation with an exact old-frontend recovery path',
);

const rollbackHelper = read('scripts/lib/deploy-rollback.sh');
const rollbackPreparation = deploy.slice(deploy.indexOf('prepare_rollback_compose_override()'), deploy.indexOf('\nwait_for_health()'));
const rollbackFunction = deploy.slice(deploy.indexOf('deployment_failed()'), deploy.indexOf("\ntrap 'deployment_failed"));
const rollbackSnapshotStart = deploy.indexOf(
  'if [ "$BOOTSTRAP_EMPTY_HOST" = false ]; then',
  deploy.indexOf('# Preserve exact old container IDs'),
);
const rollbackSnapshot = deploy.slice(rollbackSnapshotStart, deploy.indexOf('\n# Avoid a no-cache build'));
requireMatch(
  !deploy.includes('select_shared_app_rollback_image') &&
    !deploy.includes('APP_ROLLBACK_IMAGE_ID') &&
    !deploy.includes('neryth-rollback-app') &&
    !rollbackFunction.includes('restore_image_ref'),
  'Deploy must not collapse distinct service snapshots into one shared rollback image',
);
requireMatch(
  rollbackSnapshot.includes('BACKEND_ROLLBACK_IMAGE_REF="neryth-rollback-backend:${ROLLBACK_TAG_SHA}"') &&
    rollbackSnapshot.includes('WORKER_ROLLBACK_IMAGE_REF="neryth-rollback-worker:${ROLLBACK_TAG_SHA}"') &&
    rollbackSnapshot.includes('FRONTEND_ROLLBACK_IMAGE_REF="neryth-rollback-frontend:${ROLLBACK_TAG_SHA}"') &&
    rollbackSnapshot.includes('docker image tag "$BACKEND_IMAGE_ID" "$BACKEND_ROLLBACK_IMAGE_REF"') &&
    rollbackSnapshot.includes('docker image tag "$WORKER_IMAGE_ID" "$WORKER_ROLLBACK_IMAGE_REF"') &&
    rollbackSnapshot.includes('docker image tag "$FRONTEND_IMAGE_ID" "$FRONTEND_ROLLBACK_IMAGE_REF"'),
  'Deploy must preserve each service snapshot under its own immutable rollback tag',
);
requireMatch(
  rollbackSnapshot.includes('verify_image_ref_id "$BACKEND_ROLLBACK_IMAGE_REF" "$BACKEND_IMAGE_ID"') &&
    rollbackSnapshot.includes('verify_image_ref_id "$WORKER_ROLLBACK_IMAGE_REF" "$WORKER_IMAGE_ID"') &&
    rollbackSnapshot.includes('verify_image_ref_id "$FRONTEND_ROLLBACK_IMAGE_REF" "$FRONTEND_IMAGE_ID"'),
  'Deploy must verify every immutable rollback tag against its original service snapshot ID',
);
requireMatch(
  rollbackPreparation.includes('"$BACKEND_ROLLBACK_IMAGE_REF"') &&
    rollbackPreparation.includes('"$WORKER_ROLLBACK_IMAGE_REF"') &&
    rollbackPreparation.includes('"$FRONTEND_ROLLBACK_IMAGE_REF"') &&
    !rollbackPreparation.includes('BACKEND_IMAGE_REF') &&
    !rollbackPreparation.includes('WORKER_IMAGE_REF') &&
    !rollbackPreparation.includes('FRONTEND_IMAGE_REF'),
  'Rollback override must use immutable service tags rather than mutable Config.Image references',
);
requireMatch(
  rollbackFunction.includes('-f "$COMPOSE_FILE" -f "$ROLLBACK_COMPOSE_OVERRIDE"') &&
    rollbackFunction.includes('up -d --no-build --force-recreate backend worker frontend'),
  'Rollback must recreate services from the base Compose file plus the exact-image override without building',
);
requireMatch(
  rollbackFunction.includes('[ "$backend_rollback_id" != "$BACKEND_IMAGE_ID" ]') &&
    rollbackFunction.includes('[ "$worker_rollback_id" != "$WORKER_IMAGE_ID" ]') &&
    rollbackFunction.includes('[ "$frontend_rollback_id" != "$FRONTEND_IMAGE_ID" ]'),
  'Rollback must verify each recreated service against its own original snapshot ID',
);
requireMatch(
  rollbackHelper.includes('write_rollback_compose_override()') &&
    rollbackHelper.includes('Rollback override target must be a caller-created regular file.') &&
    rollbackHelper.includes('chmod 600 "$staging_file"') &&
    rollbackHelper.includes('mv -f -- "$staging_file" "$override_file"') &&
    rollbackHelper.includes('backend: { image: $backend }') &&
    rollbackHelper.includes('worker: { image: $worker }') &&
    rollbackHelper.includes('frontend: { image: $frontend }'),
  'Rollback override must atomically replace a caller-owned path with an exact per-service image mapping',
);
requireMatch(
  deploy.includes('trap cleanup_deploy_temp_files EXIT') &&
    rollbackPreparation.indexOf('ROLLBACK_COMPOSE_OVERRIDE="') < rollbackPreparation.indexOf(': > "$ROLLBACK_COMPOSE_OVERRIDE"') &&
    !rollbackPreparation.includes('mktemp') &&
    deploy.includes('rm -f -- "$ROLLBACK_COMPOSE_OVERRIDE_STAGING"') &&
    deploy.includes('rm -f -- "$ROLLBACK_COMPOSE_OVERRIDE"') &&
    rollbackFunction.includes('cleanup_rollback_compose_override'),
  'Rollback temp paths must enter trap coverage before creation and receive best-effort cleanup',
);

const seed = read('backend/prisma/seed.ts');
const ownerSeed = seed.slice(seed.indexOf('// GOD USER'), seed.indexOf('Demo Users:'));
requireMatch(ownerSeed.includes('SEED_PLATFORM_OWNER_PASSWORD'), 'Platform-owner seed password must come from an explicit environment variable');
requireMatch(!/bcrypt\.hash\(\s*['"]/.test(ownerSeed), 'Platform-owner seed must not contain a hardcoded password');

const monitor = read('scripts/monitor.sh');
requireMatch(/"status".*"ok"/.test(monitor), 'Health monitor must validate the API JSON body, not only HTTP 200');
requireMatch(monitor.includes('SERVICE_WORKER_PATH="${SERVICE_WORKER_PATH:-/sw-network-only-v4.js}"'), 'Health monitor must probe the configured current service worker');
requireMatch(monitor.includes('check_service_worker || errors='), 'Service-worker cache policy must be a health gate');
requireMatch(monitor.includes('HIT|STALE|UPDATING'), 'Health monitor must reject Cloudflare states that prove a service worker was served from cache');
requireMatch(deploy.includes('wait_for_health "Rollback" 12 false'), 'Rollback health must not require an artifact that the previous release does not contain');
requireMatch(monitor.includes('LANDING_URL="${LANDING_URL:-https://${APP_DOMAIN}}"'), 'Health monitor must probe the apex landing host');
requireMatch(monitor.includes('check_landing()'), 'Health monitor must validate the public landing');
requireMatch(monitor.includes('expected_lang'), 'Health monitor must validate the visible TR/EN locale');
requireMatch(
  monitor.includes('/cdn-cgi/(scripts|challenge-platform)/|__CF[$]cv[$]params') &&
    monitor.includes('html_cache_lc" != *no-transform*'),
  'Health monitor must reject Cloudflare HTML runtime injection and require no-transform',
);
requireMatch(monitor.includes('/__neryth_monitor_unknown__/'), 'Health monitor must validate a real unknown-path 404');
requireMatch(monitor.includes('max-age=31536000') && monitor.includes('immutable'), 'Health monitor must validate immutable landing asset caching');
requireMatch(monitor.includes('image/') && monitor.includes('font/'), 'Health monitor must accept immutable landing image and font assets');
requireMatch(deploy.includes('wait_for_health "Rollback" 12 false false'), 'Rollback health must disable both landing and service-worker checks');

const caddy = read('Caddyfile');
const landingHtmlHandler = caddy.slice(caddy.indexOf('handle @landing_html {'), caddy.indexOf('@landing_meta path'));
requireMatch(
  landingHtmlHandler.includes('header Cache-Control "no-store, no-cache, must-revalidate, no-transform, max-age=0"'),
  'Landing HTML must prevent Cloudflare email and JavaScript-detection rewriting with no-transform',
);
const landingMetaMatcher = caddy.slice(caddy.indexOf('@landing_meta path'), caddy.indexOf('handle @landing_meta {'));
requireMatch(landingMetaMatcher.includes('/.well-known/security.txt'), 'Landing metadata handler must serve the standard security contact file');
const workerHandlerBlocks = [...caddy.matchAll(/@sw path \/sw\.js \/sw-network-only-v\*\.js \/workbox-\*\.js \/registerSW\.js[\s\S]*?handle @sw \{([\s\S]*?)\n\s*\}/g)].map((match) => match[1]);
requireMatch(workerHandlerBlocks.length === 3, 'Every app, wildcard, and custom-domain block must match versioned service workers');
requireMatch(workerHandlerBlocks.every((block) => block.includes('header Cache-Control "no-store, no-cache, must-revalidate, max-age=0"') && block.includes('header CDN-Cache-Control "no-store"')), 'Every service-worker handler must disable browser and CDN storage');

const guardedAcceptance = read('scripts/run-guarded-predeploy-acceptance.sh');
const guardedNetwork = read('scripts/guarded-loopback-connect-only.cjs');
const passwordResetDb = read('scripts/guarded-password-reset-db.cjs');
const passwordResetPhase = read('scripts/guarded-password-reset-phase.cjs');
const releaseManifest = JSON.parse(read('tests/e2e/release-suite-manifest.json'));
const hermeticGroups = releaseManifest.groups.filter((group) => (
  ['postgres-core', 'mail-state', 'password-reset'].includes(group.phase)
));
requireMatch(
  hermeticGroups.reduce((total, group) => total + group.fullTitlePaths.length, 0) === 41
    && !hermeticGroups.some((group) => group.repoRelativeFile.endsWith('system-production-smoke.test.ts')),
  'Guarded acceptance must declare exactly 41 hermetic PostgreSQL tests and exclude production smoke tests',
);
requireMatch(
  guardedAcceptance.includes('run_serial_vitest_phase postgres-core')
    && guardedAcceptance.includes('run_serial_vitest_phase mail-state')
    && guardedAcceptance.includes('run_vitest_phase password-reset')
    && guardedAcceptance.includes('NERYTH_GUARDED_LOOPBACK_PORTS="$POSTGRES_PORT"')
    && guardedAcceptance.includes('NERYTH_GUARDED_LOOPBACK_PORTS="$POSTGRES_PORT,$BACKEND_PORT"'),
  'Every new PostgreSQL acceptance phase must run serially behind the owned loopback-port guard',
);
requireMatch(
  guardedNetwork.includes("typeof first.path === 'string'")
    && guardedNetwork.includes('NERYTH_GUARDED_LOOPBACK_PORTS')
    && guardedNetwork.includes('!allowedPorts.has(port)')
    && guardedNetwork.includes('net.createConnection = guardedCreateConnection'),
  'Hermetic test networking must deny Unix sockets, non-loopback hosts, and unowned local ports',
);
requireMatch(
  passwordResetDb.includes('Password-reset ownership record must be a mode-0600 regular file.')
    && passwordResetDb.includes('Refusing to drop an unattested password-reset database.')
    && passwordResetDb.includes('PASSWORD_RESET_DB_ZERO databases=0 roles=0')
    && passwordResetDb.includes('CREATE EXTENSION IF NOT EXISTS "vector";'),
  'Password-reset sibling provisioning must remain owner-attested, migration-ready, and zero-residue',
);
requireMatch(
  passwordResetPhase.includes("[databaseHelper, 'attest', recordPath]")
    && passwordResetPhase.includes('helperEnvironment')
    && passwordResetPhase.includes('NERYTH_PASSWORD_RESET_LIFECYCLE_ONLY')
    && !/\[databaseHelper, 'attest', recordPath\], \{ env: environment \}/.test(passwordResetPhase),
  'Password-reset phase must re-attest before migration without forwarding database credentials to the helper',
);

if (failures.length) {
  console.error('Operational security contract failed:');
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}

console.log('Operational security contract passed.');
