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
  ]) assert.match(markdown, new RegExp(required.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));
  assert.doesNotMatch(markdown, /her an tamamen temiz|yalnız yazma yetkili|kullanıcı tarafı kesinti \| saniyeler/i);
});

test('identity and mail commissioning coverage is explicit', () => {
  for (const required of [
    'Login', 'Forgot/reset/change password', 'Email verification', 'Kayıt olma',
    'Kullanıcı oluşturma', 'Personel kaydı', '/api/tenant-access',
    'REGISTRATION_DISABLED', 'PASSWORD_REUSE_NOT_ALLOWED', 'SPF', 'DKIM', 'DMARC',
    'SendGrid Event Webhook', 'callback horizon', 'Message-ID',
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
    'install-production-schedules.sh', 'record-monitor-alert-evidence.sh',
    'verify-app-storage.sh --dry-run', 'verify-app-storage.sh --verify',
    'run-server-switch-candidate-gate.sh --dry-run', 'verify-server-switch-candidate-receipt.sh',
    'CONFIRM_MONITOR_ALERT_DELIVERED', 'server-switch-db-transfer.sh', 'support.neryth@gmail.com',
    'açık onay', 'İlk write sonrası', 'restore-target', 'capture-source',
    'set-cutover-write-mode.sh --dry-run', '--approval-token',
  ]) assert.match(runbook, new RegExp(required.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));
  assert.match(runbook, /--state-dir \/home\/nerythdeploy\/\.local\/state\/neryth/);
  assert.doesNotMatch(runbook, /--state-dir \/var\/lib\/neryth/);
});

test('owner-Mac policy names the WAL and PITR external source gap without implying B2-free PITR', () => {
  for (const required of [
    'NEEDS_CONTEXT — owner-Mac WAL + PITR',
    'external/source gap',
    'PITR provider backup is disabled unless BACKUP_OFFSITE_MODE=b2',
    'logical backup is not WAL/PITR recovery',
    'owner-Mac cutover is NO-GO',
  ]) assert.match(runbook, new RegExp(required.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));
  assert.doesNotMatch(runbook, /Local backup\/PITR onayı sonrası ilk setler \(B2\/başka provider çağrısı yok\)/i);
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
