const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const markdownPath = path.join(root, 'neryth_server_switch_plan.md');
const htmlPath = path.join(root, 'neryth_server_switch_plan.html');
const runbookPath = path.join(root, 'docs', 'runbooks', 'server-switch-runbook.md');
const markdown = fs.readFileSync(markdownPath, 'utf8');
const html = fs.readFileSync(htmlPath, 'utf8');
const runbook = fs.readFileSync(runbookPath, 'utf8');

test('authoritative plan contains every approved cutover decision and honest rollback boundary', () => {
  for (const required of [
    'server_switch', 'Hostinger KVM 4', 'Almanya', 'Ubuntu 24.04', 'PostgreSQL 16',
    'Pazar 02:00–04:00', 'İlk 60 dakika', 'RPO ≤ 1 saat', 'RTO: en fazla 4 saat',
    'release-overlay', 'live-base', 'CUTOVER_WRITE_MODE=blocked', 'rollback boundary',
    'Yedi günlük', 'NO-GO', 'support.neryth@gmail.com',
    'listBuckets', 'readFiles', 'readBucketRetentions', 'readBucketEncryption',
    'verify-app-storage.sh --verify', 'allPrivate', 'SSE-B2 AES-256',
    '08-server-switch-candidate-100vu.js', 'verify-server-switch-candidate-receipt.sh',
    'server-switch-db-transfer.sh --reset-target', 'target evidence v4',
    'revoke-server-switch-recovery-keys.sh', 'candidate-origin-revocation',
    'cloudflare-server-switch-dns.sh', 'attest-server-switch-target-blocked.sh',
    'reactivate-server-switch-source.sh', 'targetWriteBoundary=not-crossed',
    'server-switch-write-boundary-crossed.json', 'targetBlockedBindings',
    'pre-DNS attestation A', 'post-DNS attestation B',
    'deploy.sh --prepare-server-switch-target', 'attest-server-switch-post-dns-soak.sh',
    'attest-server-switch-write-activation.sh', 'server-switch-write-activation-evidence',
    'server-switch-write-activation-consumed-<nonce>', 'fresh-run-id',
    '--post-dns-soak-attestation', '--post-dns-soak-signature',
  ]) assert.match(markdown, new RegExp(required.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));
  assert.doesNotMatch(markdown, /her an tamamen temiz|yalnız yazma yetkili|kullanıcı tarafı kesinti \| saniyeler|evidence v3/i);
});

test('identity and mail commissioning coverage is explicit', () => {
  for (const required of [
    'Login', 'Forgot/reset/change password', 'Email verification', 'Kayıt olma',
    'Kullanıcı oluşturma', 'Personel kaydı', '/api/tenant-access',
    'REGISTRATION_DISABLED', 'PASSWORD_REUSE_NOT_ALLOWED', 'SPF', 'DKIM', 'DMARC',
    'SendGrid Event Webhook', 'callback horizon', 'Message-ID',
    '--commission-only', '--commission-identity-email-phase',
    'RUN_SERVER_SWITCH_COMMISSIONING:<sha>:<phase>', 'exact SHA-256',
  ]) assert.match(markdown, new RegExp(required.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));
});

test('HTML summary preserves branch, window, RPO/RTO, write block, and rollback boundary', () => {
  for (const required of [
    'server_switch', 'Pazar 02:00–04:00', 'İlk 60 dk blocked', 'RPO ≤ 1 saat',
    'RTO &lt; 4 saat', 'CUTOVER_WRITE_MODE=blocked', 'Rollback sınırı', 'NO-GO',
  ]) assert.match(html, new RegExp(required.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));
  assert.match(html, /<html lang="tr">/);
  assert.match(html, /<meta name="viewport"/);
});

test('operator runbook uses implemented commands and explicit external approval stops', () => {
  for (const required of [
    'bootstrap-host.sh --dry-run', 'deploy.sh --bootstrap-empty-host',
    'SSH_ACCESS_CONFIRMATION_REQUIRED', '--confirm-ssh-access',
    'set-cutover-write-mode.sh', 'bootstrap:platform-admin', 'wal-archive.sh',
    'pitr-base-backup.sh', 'pitr-drill.sh', 'commission-identity-email.mjs',
    '--commission-only', '--commission-identity-email-phase provision',
    '--commission-identity-email-phase activate', '--commission-identity-email-phase reset',
    'commission-origin-revocation-<phase>-<sha>.json',
    'install-production-schedules.sh', 'record-monitor-alert-evidence.sh',
    'verify-app-storage.sh --dry-run', 'verify-app-storage.sh --verify',
    'run-server-switch-candidate-gate.sh --dry-run', 'verify-server-switch-candidate-receipt.sh',
    'deploy.sh --prepare-server-switch-target', 'PREPARE_SERVER_SWITCH_TARGET:<full-40hex>',
    'CONFIRM_NO_REAL_USER_DATA_SKIP_BACKUP:<full-40hex>',
    '--commissioning-evidence-dir /absolute/private/candidate-evidence',
    'attest-server-switch-post-dns-soak.sh', '--post-dns-soak-attestation',
    '--post-dns-soak-signature', 'sample gap 120 saniye',
    'attest-server-switch-write-activation.sh', '--post-dns-soak-signature',
    'server-switch-write-activation-evidence', 'server-switch-write-activation-consumed-<nonce>',
    'fresh-run-id', '60 saniye dolmadan', 'Cloudflare tokenı', 'RELEASE_EVIDENCE',
    'CONFIRM_MONITOR_ALERT_DELIVERED', 'server-switch-db-transfer.sh', 'support.neryth@gmail.com',
    'açık onay', 'İlk write sonrası', 'restore-target', 'capture-source',
    'set-cutover-write-mode.sh --dry-run', '--approval-token',
    '<source-full-40hex>', '<target-full-40hex>', 'source_release_sha',
    'server-switch-db-transfer.sh', '--reset-target', 'evidence v4',
    'evidence_signing_requirement', 'exactly one', 'VALIDSIG',
    'revoke-server-switch-recovery-keys.sh --dry-run',
    'SERVER_SWITCH_RECOVERY_KEY_REVOCATION_APPROVAL',
    'server-switch-recovery-key-revocation-<set-id>.json',
    'source_backup_secret_components_before',
    'source_backup_secret_components_remaining: 0',
    'unix:///var/run/docker.sock', 'SkipTLSVerify=false',
    '--recovery-key-revocation-receipt', 'candidate-origin-revocation',
    '--revocation-evidence', '--revocation-signature',
    'cloudflare-server-switch-dns.sh --dry-run --direction cutover',
    'cloudflare-server-switch-dns.sh --dry-run --direction rollback',
    'target-blocked-pre-dns.json', 'target-blocked-post-dns.json',
    'server-switch-prewrite-rollback-reservation.json',
    'owner-only `0400`',
    'server-switch-write-boundary-crossed.json', 'targetBlockedBindings',
    '--candidate-revocation-evidence', '--candidate-revocation-signature',
    '--cloudflare-dns-receipt', '--cloudflare-dns-signature',
    'attest-server-switch-target-blocked.sh',
    'reactivate-server-switch-source.sh --prepare',
    'reactivate-server-switch-source.sh --dry-run',
    'reactivate-server-switch-source.sh --apply',
    'server-switch-source-reactivation-<source-full-40hex>.json',
  ]) assert.match(runbook, new RegExp(required.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));
  assert.match(runbook, /--state-dir \/home\/nerythdeploy\/\.local\/state\/neryth/);
  assert.doesNotMatch(runbook, /--state-dir \/var\/lib\/neryth/);
  assert.doesNotMatch(runbook, /Sonra kaynak checkout exact release SHA'ya fast-forward edilir/i);
  assert.doesNotMatch(runbook, /evidence v3|signed target restore evidence|BACKUP_SIGNING_FINGERPRINT[^\n]*target-restore/i);
});

test('cutover evidence chain is exact, external-signed, and rollback-directional', () => {
  for (const hostname of ['neryth.com', 'www.neryth.com', 'app.neryth.com', 'admin.neryth.com']) {
    assert.match(runbook, new RegExp(hostname.replaceAll('.', '\\.'), 'i'));
  }
  for (const required of [
    'imzasız', '.sha256', 'local RELEASE', 'compare-and-swap',
    '86.105.4.3', 'T0–T0+60', 'DNS-only rollback yasaktır',
    'Source ile target hiçbir anda', 'one-way marker',
  ]) assert.match(runbook, new RegExp(required.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));

  const cutoverCommand = /cloudflare-server-switch-dns\.sh --dry-run --direction cutover[\s\S]*?--candidate-receipt[\s\S]*?--candidate-signature[\s\S]*?--candidate-revocation-evidence[\s\S]*?--candidate-revocation-signature/;
  const rollbackCommand = /cloudflare-server-switch-dns\.sh --dry-run --direction rollback[\s\S]*?--target-blocked-attestation \/absolute\/private\/prewrite-rollback\/target-blocked-pre-dns\.json[\s\S]*?--target-blocked-signature \/absolute\/private\/prewrite-rollback\/target-blocked-pre-dns\.json\.asc/;
  const enableCommand = /set-cutover-write-mode\.sh --dry-run[\s\S]*?--mode enabled[\s\S]*?--target-restore-evidence[\s\S]*?--target-restore-signature[\s\S]*?--candidate-receipt[\s\S]*?--candidate-signature[\s\S]*?--candidate-revocation-evidence[\s\S]*?--candidate-revocation-signature[\s\S]*?--cloudflare-dns-receipt[\s\S]*?--cloudflare-dns-signature[\s\S]*?--post-dns-soak-attestation[\s\S]*?--post-dns-soak-signature/;
  const activationCommand = /attest-server-switch-write-activation\.sh[\s\S]*?--expected-sha[\s\S]*?--target-ip[\s\S]*?--ssh-alias neryth-candidate[\s\S]*?--post-dns-soak[\s\S]*?--post-dns-soak-signature[\s\S]*?--token-env-file[\s\S]*?--output/;
  assert.match(runbook, cutoverCommand);
  assert.match(runbook, rollbackCommand);
  assert.match(runbook, activationCommand);
  assert.match(runbook, enableCommand);
  assert.ok(runbook.indexOf('./scripts/attest-server-switch-write-activation.sh') < runbook.lastIndexOf('./scripts/set-cutover-write-mode.sh --dry-run'));
  assert.match(runbook, /nonce'unu tek kullanımlık[\s\S]*server-switch-write-activation-consumed-<nonce>/i);
  assert.match(runbook, /Enable tamamlanır tamamlanmaz[\s\S]*proxied=true[\s\S]*ttl=1/i);
  assert.doesNotMatch(runbook, /(?:rm -rf|sil)[^\n]*server-switch-write-activation-consumed/i);
  assert.ok(runbook.indexOf('target-blocked-pre-dns.json') < runbook.indexOf('cloudflare-server-switch-dns.sh --dry-run --direction rollback'));
  assert.ok(runbook.indexOf('rollback-receipt.json.asc') < runbook.indexOf('target-blocked-post-dns.json'));
  assert.match(runbook, /--mode blocked[^\n]*(?:\n[^\n]*){0,3}bu marker'ı silmez/i);
});

test('local Markdown and HTML links resolve inside the repository', () => {
  const sources = [
    [markdownPath, markdown],
    [runbookPath, runbook],
    [htmlPath, html],
  ];
  for (const [sourcePath, source] of sources) {
    const links = [
      ...source.matchAll(/\]\(([^)#]+)(?:#[^)]+)?\)/g),
      ...source.matchAll(/href="([^"#]+)(?:#[^"]+)?"/g),
    ].map((match) => match[1]).filter((target) => !/^[a-z]+:/i.test(target));
    for (const target of links) {
      const resolved = path.resolve(path.dirname(sourcePath), target);
      assert.equal(fs.existsSync(resolved), true, `${path.relative(root, sourcePath)} -> ${target}`);
    }
  }
});
