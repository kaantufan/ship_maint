#!/usr/bin/env node

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const script = path.join(root, 'scripts/bootstrap-host.sh');

function checkProxyContract(caddySource, composeSource) {
  const checker = path.join(root, 'scripts/check-ops-security.cjs');
  const messages = [];
  const stopped = new Error('checker exited');
  let status = 0;
  const context = {
    __dirname: path.dirname(checker),
    require(name) {
      if (name === 'path') return path;
      if (name === 'fs') return {
        readFileSync(file, encoding) {
          if (file === path.join(root, 'Caddyfile')) return caddySource;
          if (composeSource && file === path.join(root, 'docker-compose.prod.yml')) return composeSource;
          return fs.readFileSync(file, encoding);
        },
      };
      throw new Error(`Unexpected checker dependency: ${name}`);
    },
    console: { log: (message) => messages.push(message), error: (message) => messages.push(message) },
    process: { exit(code) { status = code; throw stopped; } },
  };
  try {
    vm.runInNewContext(fs.readFileSync(checker, 'utf8'), context, { filename: checker, timeout: 1000 });
  } catch (error) {
    if (error !== stopped) throw error;
  }
  return { status, messages: messages.join('\n') };
}

test('normalized backend proxy contract accepts all twelve proxies including the three mobile routes', () => {
  const result = checkProxyContract(fs.readFileSync(path.join(root, 'Caddyfile'), 'utf8'));
  assert.equal(result.status, 0, result.messages);
});

test('real-time proxy contract rejects the unserved /socket.io engine path', () => {
  const source = fs.readFileSync(path.join(root, 'Caddyfile'), 'utf8');
  const changed = source.replace(/handle \/ws\/\* \{/g, 'handle /socket.io/* {');
  assert.notEqual(changed, source);
  const result = checkProxyContract(changed);
  assert.notEqual(result.status, 0);
  assert.match(result.messages, /must share the \/ws engine path/);
  assert.match(result.messages, /exactly one \/ws\/\* backend proxy/);
});

test('normalized backend proxy contract rejects a retained client X-Forwarded-Host', () => {
  const source = fs.readFileSync(path.join(root, 'Caddyfile'), 'utf8');
  const changed = source.replace(/^[ \t]*header_up X-Forwarded-Host \{host\}\n/m, '');
  assert.notEqual(changed, source);
  const result = checkProxyContract(changed);
  assert.notEqual(result.status, 0);
  assert.match(result.messages, /X-Forwarded-Host/);
});

test('normalized backend proxy contract rejects a missing import hidden by a decoy comment', () => {
  const source = fs.readFileSync(path.join(root, 'Caddyfile'), 'utf8');
  const changed = source.replace('            import backend_proxy_headers', '            # missing normalized contract')
    + '\n# import backend_proxy_headers\n';
  assert.equal((changed.match(/import backend_proxy_headers/g) || []).length, 12);
  const result = checkProxyContract(changed);
  assert.notEqual(result.status, 0);
  assert.match(result.messages, /Every API, upload, and socket proxy/);
});

test('normalized backend proxy contract rejects duplicate imports even when the total remains twelve', () => {
  const source = fs.readFileSync(path.join(root, 'Caddyfile'), 'utf8');
  const imports = [...source.matchAll(/^[ \t]*import backend_proxy_headers$/gm)];
  assert.equal(imports.length, 12);
  const changed = source.slice(0, imports[0].index)
    + '            # missing normalized contract'
    + source.slice(imports[0].index + imports[0][0].length, imports[1].index)
    + `${imports[1][0]}\n${imports[1][0]}`
    + source.slice(imports[1].index + imports[1][0].length);
  const result = checkProxyContract(changed);
  assert.notEqual(result.status, 0);
  assert.match(result.messages, /Every API, upload, and socket proxy/);
});

test('normalized backend proxy contract rejects removal of all three private mobile routes', () => {
  const source = fs.readFileSync(path.join(root, 'Caddyfile'), 'utf8');
  const changed = source.replace(/^([ \t]*)handle \/mobile-private\/\* \{[\s\S]*?^\1\}/gm, '');
  assert.equal((changed.match(/import backend_proxy_headers/g) || []).length, 9);
  const result = checkProxyContract(changed);
  assert.notEqual(result.status, 0);
  assert.match(result.messages, /mobile-private|Every API, upload, and socket proxy/);
});

for (const [index, scope] of ['app', 'wildcard', 'custom-domain'].entries()) {
  test(`normalized backend proxy contract rejects a renamed mobile route on the ${scope} scope`, () => {
    const source = fs.readFileSync(path.join(root, 'Caddyfile'), 'utf8');
    let seen = 0;
    const changed = source.replace(/handle \/mobile-private\/\*/g, (match) => seen++ === index ? 'handle /uncommissioned-private/*' : match);
    assert.equal(seen, 3);
    assert.equal((changed.match(/import backend_proxy_headers/g) || []).length, 12);
    const result = checkProxyContract(changed);
    assert.notEqual(result.status, 0);
    assert.match(result.messages, /mobile-private/);
  });
}

test('SPA static-asset contract accepts immutable assets with real 404s on every SPA scope', () => {
  const source = fs.readFileSync(path.join(root, 'Caddyfile'), 'utf8');
  assert.equal((source.match(/^[ \t]*import spa_static_assets$/gm) || []).length, 3);
  const result = checkProxyContract(source);
  assert.equal(result.status, 0, result.messages);
});

for (const [index, scope] of ['app', 'wildcard', 'custom-domain'].entries()) {
  test(`SPA static-asset contract rejects a missing asset import on the ${scope} scope`, () => {
    const source = fs.readFileSync(path.join(root, 'Caddyfile'), 'utf8');
    let seen = 0;
    const changed = source.replace(/^([ \t]*)import spa_static_assets$/gm, (match, indent) => (
      seen++ === index ? `${indent}# import spa_static_assets` : match
    )) + '\n    import spa_static_assets\n';
    assert.equal(seen, 3);
    const result = checkProxyContract(changed);
    assert.notEqual(result.status, 0);
    assert.match(result.messages, new RegExp(`The ${scope} scope must import the SPA static-asset contract`));
  });
}

test('/api/internal contract accepts a 404 block before every /api/* proxy', () => {
  const source = fs.readFileSync(path.join(root, 'Caddyfile'), 'utf8');
  assert.equal((source.match(/^[ \t]*import block_internal_api$/gm) || []).length, 3);
  assert.match(source, /ask http:\/\/backend:3001\/api\/internal\/check-domain/);
  assert.equal(checkProxyContract(source).status, 0);
});

for (const [index, scope] of ['app', 'wildcard', 'custom-domain'].entries()) {
  test(`/api/internal contract rejects a missing 404 import on the ${scope} scope`, () => {
    const source = fs.readFileSync(path.join(root, 'Caddyfile'), 'utf8');
    let seen = 0;
    const changed = source.replace(/^([ \t]*)import block_internal_api$/gm, (match, indent) => (
      seen++ === index ? `${indent}# import block_internal_api` : match
    )) + '\n    import block_internal_api\n';
    assert.equal(seen, 3);
    const result = checkProxyContract(changed);
    assert.notEqual(result.status, 0);
    assert.match(result.messages, new RegExp(`The ${scope} scope must import the /api/internal 404 block`));
  });
}

test('/api/internal contract rejects a 404 block placed after the /api/* proxy', () => {
  const source = fs.readFileSync(path.join(root, 'Caddyfile'), 'utf8');
  const changed = source.replace(/^([ \t]*import block_internal_api\n)([ \t]*handle \/api\/\* \{[\s\S]*?^[ \t]{4}\}\n)/m, '$2$1');
  assert.notEqual(changed, source);
  const result = checkProxyContract(changed);
  assert.notEqual(result.status, 0);
  assert.match(result.messages, /The app scope must import the \/api\/internal 404 block/);
});

test('/api/internal contract rejects a snippet that no longer responds 404', () => {
  const source = fs.readFileSync(path.join(root, 'Caddyfile'), 'utf8');
  const changed = source.replace(/(handle @internal_api \{\s*)respond 404/, '$1respond 200');
  assert.notEqual(changed, source);
  const result = checkProxyContract(changed);
  assert.notEqual(result.status, 0);
  assert.match(result.messages, /answer \/api\/internal and \/api\/internal\/\* with 404/);
});

test('production compose pins 2G memory limits on backend and worker', () => {
  const compose = fs.readFileSync(path.join(root, 'docker-compose.prod.yml'), 'utf8');
  const changed = compose.replace(/(  worker:[\s\S]*?limits:\n\s+memory: )2G/, '$13G');
  assert.notEqual(changed, compose);
  const fakeCompose = checkProxyContract(fs.readFileSync(path.join(root, 'Caddyfile'), 'utf8'), changed);
  assert.notEqual(fakeCompose.status, 0);
  assert.match(fakeCompose.messages, /Production worker must keep an explicit 2G memory limit/);
});

test('landing asset contract rejects an immutable header on missing landing assets', () => {
  const source = fs.readFileSync(path.join(root, 'Caddyfile'), 'utf8');
  const changed = source.replace(/(@landing_assets \{\s*path \/assets\/\*)\s*file\s*\}/, '$1\n    }');
  assert.notEqual(changed, source);
  const result = checkProxyContract(changed);
  assert.notEqual(result.status, 0);
  assert.match(result.messages, /Missing landing \/assets\/\* files must return an uncacheable 404/);
});

test('SPA static-asset contract rejects an SPA index.html fallback for missing assets', () => {
  const source = fs.readFileSync(path.join(root, 'Caddyfile'), 'utf8');
  const changed = source.replace(
    /(handle @spa_asset_missing \{[\s\S]*?)respond 404/,
    '$1try_files {path} /index.html\n        file_server',
  );
  assert.notEqual(changed, source);
  const result = checkProxyContract(changed);
  assert.notEqual(result.status, 0);
  assert.match(result.messages, /Missing SPA \/assets\/\* files must return an uncacheable 404/);
});

test('SPA static-asset contract rejects an immutable cache header on the missing-asset 404', () => {
  const source = fs.readFileSync(path.join(root, 'Caddyfile'), 'utf8');
  const changed = source.replace(
    /(handle @spa_asset_missing \{\n[ \t]*)header Cache-Control "no-store"/,
    '$1header Cache-Control "public, max-age=31536000, immutable"',
  );
  assert.notEqual(changed, source);
  const result = checkProxyContract(changed);
  assert.notEqual(result.status, 0);
  assert.match(result.messages, /Missing SPA \/assets\/\* files/);
});

test('SPA static-asset contract rejects serving existing assets without the immutable cache', () => {
  const source = fs.readFileSync(path.join(root, 'Caddyfile'), 'utf8');
  const changed = source.replace('header Cache-Control "public, max-age=31536000, immutable"\n        header CDN-Cache-Control', 'header CDN-Cache-Control');
  assert.notEqual(changed, source);
  const result = checkProxyContract(changed);
  assert.notEqual(result.status, 0);
  assert.match(result.messages, /one-year immutable cache/);
});

test('SPA static-asset contract rejects an existing-asset matcher that no longer requires the file', () => {
  const source = fs.readFileSync(path.join(root, 'Caddyfile'), 'utf8');
  const changed = source.replace(/(@spa_asset_file \{[\s\S]*?)\n[ \t]*file\n/, '$1\n');
  assert.notEqual(changed, source);
  const result = checkProxyContract(changed);
  assert.notEqual(result.status, 0);
  assert.match(result.messages, /one-year immutable cache/);
});

test('SPA static-asset contract rejects source maps falling through to the SPA fallback', () => {
  const source = fs.readFileSync(path.join(root, 'Caddyfile'), 'utf8');
  const changed = source.replace(/^[ \t]*@source_maps path \*\.map\n/m, '');
  assert.notEqual(changed, source);
  const result = checkProxyContract(changed);
  assert.notEqual(result.status, 0);
  assert.match(result.messages, /SPA source maps must always return an uncacheable 404/);
});

test('SPA static-asset contract rejects importing the SPA asset rules into the landing block', () => {
  const source = fs.readFileSync(path.join(root, 'Caddyfile'), 'utf8');
  const changed = source.replace(
    /(\{\$APP_DOMAIN:localhost\} \{\n[ \t]*import cloudflare_origin_only\n)/,
    '$1    import spa_static_assets\n',
  );
  assert.notEqual(changed, source);
  const result = checkProxyContract(changed);
  assert.notEqual(result.status, 0);
  assert.match(result.messages, /Only the app, wildcard, and custom-domain SPA blocks/);
});

function inventory(overrides = {}) {
  return {
    schemaVersion: 1,
    hostname: 'neryth-prod-1',
    deployUser: 'nerythdeploy',
    publicInterface: 'eth0',
    sshPort: 22,
    sshAllowedCidrs: ['198.51.100.24/32'],
    deploySshPublicKeys: [
      'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIKV8l7LJmArj1BWyGgwhLRhJMnpbdsEe6+va6N2RMF64 owner-primary',
      'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIMz94P8xVp1Fy0J8xMuqziBcfx5jNoAv/eL1Q1c9xG8E owner-breakglass',
    ],
    ...overrides,
  };
}

test('dry-run validates inventory without requiring root or mutating the host', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-host-bootstrap-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'inventory.json');
  fs.writeFileSync(file, JSON.stringify(inventory()), { mode: 0o600 });
  const result = spawnSync('bash', [script, '--dry-run', '--inventory', file], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const output = JSON.parse(result.stdout);
  assert.equal(output.result, 'DRY_RUN_OK');
  assert.equal(output.scope, 'inventory');
  assert.equal(output.host, 'neryth-prod-1');
  assert.doesNotMatch(result.stdout, /AAAAC3/);
  assert.doesNotMatch(result.stdout, /ROOT_DRY_RUN_PREFLIGHT/);
});

test('dry-run does not require jq before the host package bootstrap', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-host-bootstrap-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'inventory.json');
  fs.writeFileSync(file, JSON.stringify(inventory()), { mode: 0o600 });
  const fakeBin = path.join(dir, 'bin');
  fs.mkdirSync(fakeBin);
  const python = spawnSync('/bin/sh', ['-c', 'command -v python3'], { encoding: 'utf8' }).stdout.trim();
  fs.symlinkSync(python, path.join(fakeBin, 'python3'));
  const result = spawnSync('/bin/bash', [script, '--dry-run', '--inventory', file], {
    encoding: 'utf8',
    env: { ...process.env, PATH: fakeBin },
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /DRY_RUN_OK/);
  assert.equal(result.stderr, '', 'non-root dry-run must not need host commands outside its JSON validator');
});

test('hostile inventory and unsafe paths fail before any apply action', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-host-bootstrap-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'inventory.json');
  fs.writeFileSync(file, JSON.stringify(inventory({ deployUser: 'root;touch-pwned' })), { mode: 0o600 });
  let result = spawnSync('bash', [script, '--dry-run', '--inventory', file], { encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr + result.stdout, /deployUser/);

  result = spawnSync('bash', [script, '--dry-run', '--inventory', 'relative.json'], { encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr + result.stdout, /absolute/);

  result = spawnSync('bash', [script, '--dry-run', '--inventory', file, '--confirm-ssh-access'], { encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr + result.stdout, /valid only with --apply/);
});

test('inventory requires distinct recovery paths and network sources', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-host-bootstrap-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const duplicateKey = inventory().deploySshPublicKeys[0];
  const file = path.join(dir, 'inventory.json');
  fs.writeFileSync(file, JSON.stringify(inventory({
    sshAllowedCidrs: ['198.51.100.24/32', '198.51.100.24/32'],
    deploySshPublicKeys: [duplicateKey, duplicateKey],
  })), { mode: 0o600 });
  const result = spawnSync('bash', [script, '--dry-run', '--inventory', file], { encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr + result.stdout, /inventory schema|distinct|duplicate/i);
});

test('termination exits non-zero after cleanup and never resumes bootstrap execution', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-host-bootstrap-signal-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'inventory.json');
  const fakeBin = path.join(dir, 'bin');
  const ready = path.join(dir, 'python-ready');
  fs.mkdirSync(fakeBin);
  fs.writeFileSync(file, JSON.stringify(inventory()), { mode: 0o600 });
  fs.writeFileSync(path.join(fakeBin, 'python3'), '#!/bin/sh\n: > "$SIGNAL_READY_FILE"\nexec /bin/sleep 30\n', { mode: 0o755 });
  const child = spawn('/bin/bash', [script, '--dry-run', '--inventory', file], {
    detached: true,
    env: { ...process.env, PATH: `${fakeBin}:/usr/bin:/bin`, SIGNAL_READY_FILE: ready },
  });
  let stdout = '';
  let stderr = '';
  child.stdout?.on('data', (chunk) => { stdout += chunk; });
  child.stderr?.on('data', (chunk) => { stderr += chunk; });
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already stopped */ }
    }
  });
  // The full ops suite intentionally runs several CPU-heavy crypto/provider
  // fixtures in parallel. Keep this readiness wait bounded, but large enough
  // that scheduler contention cannot turn a signal-safety assertion flaky.
  const deadline = Date.now() + 15000;
  while (!fs.existsSync(ready) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(fs.existsSync(ready), true, 'bootstrap did not reach the interruptible validator');
  process.kill(-child.pid, 'SIGTERM');
  const result = await Promise.race([
    new Promise((resolve) => child.once('close', (status, signal) => resolve({ status, signal }))),
    new Promise((_, reject) => setTimeout(() => reject(new Error('bootstrap did not exit after SIGTERM')), 5000)),
  ]);
  assert.notEqual(result.status, 0);
  assert.doesNotMatch(stdout + stderr, /DRY_RUN_OK|APPLY_OK/);
});

test('apply path contains fail-closed OS, ownership, firewall and timer contracts', () => {
  const source = fs.readFileSync(script, 'utf8');
  const runbook = fs.readFileSync(path.join(root, 'docs/runbooks/server-switch-runbook.md'), 'utf8');
  assert.match(source, /VERSION_ID.*24\.04/);
  assert.match(source, /id -u.*-ne 0/);
  assert.match(source, /PasswordAuthentication no/);
  assert.match(source, /PermitRootLogin no/);
  assert.match(source, /DisableForwarding yes/);
  assert.match(source, /AllowTcpForwarding no/);
  assert.match(source, /AllowAgentForwarding no/);
  assert.match(source, /X11Forwarding no/);
  assert.match(source, /PermitTunnel no/);
  assert.match(source, /GatewayPorts no/);
  assert.match(source, /00-neryth-hardening\.conf/);
  assert.doesNotMatch(source, /install -m 644 -o root -g root "\$TEMP_DIR\/90-neryth-hardening\.conf"/);
  assert.match(source, /-t -f "\$TEMP_DIR\/00-neryth-hardening\.conf"/);
  assert.match(source, /verify_effective_sshd_hardening/);
  assert.match(source, /rm -f -- "\$LEGACY_SSH_HARDENING_FILE"/);
  assert.match(source, /DOCKER-USER/);
  assert.match(source, /iptables/);
  assert.match(source, /ip6tables/);
  assert.match(source, /unattended-upgrades/);
  assert.match(source, /chrony/);
  assert.match(source, /log-opts/);
  assert.match(source, /neryth-host-baseline\.timer/);
  assert.match(source, /NTPSynchronized --value \| grep -Fx 'yes'/);
  assert.doesNotMatch(source, /NTPSynchronized --value \| grep -Fx true/);
  assert.match(source, /inventory\.pending\.sha256/);
  assert.match(source, /msmtp-mta/);
  assert.match(source, /bsd-mailx/);
  assert.match(source, /ca-certificates/);
  assert.match(source, /\bsudo\b/);
  assert.match(source, /SUDOERS_POLICY=.*\/etc\/sudoers\.d\//);
  assert.match(source, /SUDOERS_STAGING="\$\(mktemp \/etc\/sudoers\.d\//);
  assert.match(source, /chown root:root "\$SUDOERS_STAGING"/);
  assert.match(source, /chmod 440 "\$SUDOERS_STAGING"/);
  assert.match(source, /rm -f -- "\$SUDOERS_STAGING"/);
  assert.match(source, /visudo -cf/);
  assert.match(source, /mv -f -- "\$SUDOERS_STAGING" "\$SUDOERS_POLICY"/);
  assert.match(source, /runuser -u "\$DEPLOY_USER" -- sudo -n true/);
  assert.match(source, /sudo -n true/);
  assert.ok(source.indexOf('visudo -cf "$SUDOERS_STAGING"') < source.indexOf('mv -f -- "$SUDOERS_STAGING" "$SUDOERS_POLICY"'));
  assert.ok(source.indexOf('mv -f -- "$SUDOERS_STAGING" "$SUDOERS_POLICY"') < source.indexOf('visudo -cf "$SUDOERS_POLICY"'));
  assert.doesNotMatch(source, /passwordeval|smtp_pass|auth_password/i);
  assert.match(source, /before package installation/);
  assert.ok(source.indexOf('write_state_marker "$PENDING_STATE_FILE"') < source.indexOf('apt-get update'));
  assert.ok(source.indexOf('flock -n 9') < source.indexOf('apt-get update'));
  assert.match(source, /trap cleanup EXIT/);
  assert.doesNotMatch(source, /trap cleanup EXIT INT TERM HUP/);
  assert.match(source, /trap 'handle_signal 129' HUP/);
  assert.match(source, /trap 'handle_signal 130' INT/);
  assert.match(source, /trap 'handle_signal 143' TERM/);
  const confirmationGate = source.indexOf('if [ "$BOOTSTRAP_FINALIZED" = false ]');
  const sshHardening = source.indexOf('cat > "$TEMP_DIR/00-neryth-hardening.conf"');
  const firewallMutation = source.indexOf('ufw --force reset');
  const authorizedKeysInstall = source.indexOf('"$DEPLOY_HOME/.ssh/authorized_keys"');
  assert.ok(confirmationGate >= 0 && confirmationGate < sshHardening);
  assert.ok(authorizedKeysInstall >= 0 && authorizedKeysInstall < confirmationGate);
  assert.ok(confirmationGate < firewallMutation);
  assert.match(source.slice(confirmationGate, sshHardening), /--confirm-ssh-access|CONFIRM_SSH_ACCESS/);
  assert.match(source.slice(confirmationGate, sshHardening), /exit 10/);
  assert.match(source, /SSH_CONNECTION/);
  assert.match(source, /SSH_TTY/);
  assert.match(source, /sshd_ancestor/);
  assert.match(source, /journalctl[\s\S]*_COMM=sshd/);
  assert.match(source, /Accepted publickey for/);
  assert.match(source, /SSH connection did not use the inventory target port/);
  assert.match(source, /sshPort must already be an effective sshd port before phase one/);
  assert.ok(source.indexOf('SSHD_BINARY=') < source.indexOf('apt-get update'));
  assert.match(source, /outside inventory sshAllowedCidrs/);
  assert.match(source, /local_port=%s/);
  assert.match(source, /ssh -p %s -t %s@<host> %s/);
  assert.match(source, /ROOT_DRY_RUN_PREFLIGHT/);
  assert.ok(source.includes('printf "%.0f\\n", $2 * 1024'), 'root dry-run must emit an awk newline');
  assert.ok(!source.includes('printf "%.0f\\\\n", $2 * 1024'), 'root dry-run must not emit a literal backslash-n');
  assert.match(source, /root_disk_available_bytes/);
  assert.match(source, /effective_ssh_ports/);
  assert.match(source, /root dry-run inventory must be root-owned/);
  assert.match(source, /root dry-run inventory mode must be 0600/);
  assert.match(source, /apply inventory mode must be 0600/);
  assert.ok(source.indexOf('usermod -aG docker') > confirmationGate);
  assert.ok(source.indexOf('SUDOERS_STAGING="$(mktemp /etc/sudoers.d/') > confirmationGate);
  assert.ok(source.indexOf('DisableForwarding yes') > confirmationGate);
  const legacyRemoval = source.indexOf('rm -f -- "$LEGACY_SSH_HARDENING_FILE"');
  const sshReload = source.indexOf('systemctl reload ssh');
  assert.ok(legacyRemoval >= 0 && legacyRemoval < sshReload);
  assert.match(source.slice(legacyRemoval, sshReload), /"\$SSHD_BINARY" -t/);
  assert.match(source.slice(legacyRemoval, sshReload), /verify_effective_sshd_hardening/);
  assert.equal(
    (runbook.match(/sudo \/root\/neryth-bootstrap\/scripts\/bootstrap-host\.sh/g) || []).length,
    3,
    'runbook must invoke the verified absolute bootstrap path for dry-run and both apply phases',
  );
  assert.doesNotMatch(runbook, /sudo \.\/scripts\/bootstrap-host\.sh/);
  assert.match(runbook, /StrictHostKeyChecking=yes/);
  assert.match(runbook, /PINNED_KNOWN_HOSTS=\/absolute\/owner-only\/path\/neryth-candidate-known_hosts/);
  assert.match(runbook, /UserKnownHostsFile=\/absolute\/owner-only\/path\/neryth-candidate-known_hosts/);
  assert.match(runbook, /Hostinger hPanel\/console/);
  assert.match(runbook, /EXPECTED_ED25519_FINGERPRINT/);
  assert.match(runbook, /ssh-keyscan -p <inventory-ssh-port> -t ed25519/);
  assert.match(runbook, /ssh-keygen -lf "\$PINNED_KNOWN_HOSTS" -E sha256/);
  assert.match(runbook, /ssh -o StrictHostKeyChecking=yes -o UserKnownHostsFile=\/absolute\/owner-only\/path\/neryth-candidate-known_hosts -p <inventory-ssh-port> -t <deploy-user>@<candidate-ip>/);
  assert.ok(runbook.includes('ssh -o StrictHostKeyChecking=yes -o UserKnownHostsFile=/absolute/owner-only/path/neryth-candidate-known_hosts -p <inventory-ssh-port> <deploy-user>@<candidate-ip>'));
});
