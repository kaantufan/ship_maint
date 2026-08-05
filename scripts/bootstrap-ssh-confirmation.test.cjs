#!/usr/bin/env node

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const contract = path.join(root, 'scripts/lib/bootstrap-ssh-confirmation.sh');
const inventorySha = 'a'.repeat(64);
const challenge = 'b'.repeat(64);
const connectionSha = 'c'.repeat(64);

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-ssh-confirmation-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const state = path.join(dir, 'state');
  const deploy = path.join(dir, 'deploy');
  const challengeFile = path.join(state, 'ssh-access-challenge');
  const confirmationFile = path.join(deploy, 'ssh-access-confirmation');
  fs.mkdirSync(state, { mode: 0o700 });
  fs.mkdirSync(deploy, { mode: 0o700 });
  const uid = process.getuid();
  const write = ({ issuedAt = 1000, expiresAt = 2800, confirmedAt = 1100, sha = inventorySha } = {}) => {
    fs.writeFileSync(challengeFile, [
      'schema_version=1',
      `inventory_sha=${sha}`,
      'deploy_user=nerythdeploy',
      `challenge=${challenge}`,
      `issued_at=${issuedAt}`,
      `expires_at=${expiresAt}`,
      '',
    ].join('\n'), { mode: 0o600 });
    fs.writeFileSync(confirmationFile, [
      'schema_version=1',
      `inventory_sha=${sha}`,
      'deploy_user=nerythdeploy',
      `challenge=${challenge}`,
      `confirmed_at=${confirmedAt}`,
      `ssh_connection_sha256=${connectionSha}`,
      'remote_ip=198.51.100.24',
      'remote_port=54321',
      '',
    ].join('\n'), { mode: 0o600 });
  };
  write();
  return { state, deploy, challengeFile, confirmationFile, uid, write };
}

function validate(item, now = 1200, sha = inventorySha) {
  const command = [
    `source ${JSON.stringify(contract)};`,
    'bootstrap_validate_ssh_confirmation',
    JSON.stringify(item.challengeFile),
    JSON.stringify(item.confirmationFile),
    JSON.stringify(sha),
    'nerythdeploy',
    String(item.uid),
    String(item.uid),
    String(now),
  ].join(' ');
  return spawnSync('/bin/bash', ['-c', command], { encoding: 'utf8' });
}

test('accepts one owner-controlled fresh confirmation bound to the exact inventory', (t) => {
  const item = fixture(t);
  const result = validate(item);
  assert.equal(result.status, 0, result.stderr || result.stdout);
});

test('rejects stale and different-inventory confirmation contracts', (t) => {
  const item = fixture(t);
  assert.notEqual(validate(item, 2801).status, 0);
  assert.notEqual(validate(item, 1200, 'd'.repeat(64)).status, 0);
});

test('rejects unsafe mode, symlink, duplicate fields, and a forged future timestamp', (t) => {
  const item = fixture(t);
  assert.notEqual(validate({ ...item, uid: item.uid + 1 }).status, 0);

  fs.chmodSync(item.confirmationFile, 0o644);
  assert.notEqual(validate(item).status, 0);

  item.write();
  const realConfirmation = `${item.confirmationFile}.real`;
  fs.renameSync(item.confirmationFile, realConfirmation);
  fs.symlinkSync(realConfirmation, item.confirmationFile);
  assert.notEqual(validate(item).status, 0);

  fs.rmSync(item.confirmationFile);
  fs.renameSync(realConfirmation, item.confirmationFile);
  fs.appendFileSync(item.confirmationFile, 'challenge=eeee\n');
  assert.notEqual(validate(item).status, 0);

  item.write({ confirmedAt: 1300 });
  assert.notEqual(validate(item, 1200).status, 0);
});
