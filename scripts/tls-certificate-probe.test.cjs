const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const library = path.join(root, 'scripts', 'lib', 'tls-certificate-probe.sh');

function writeExecutable(file, source) {
  fs.writeFileSync(file, source, { mode: 0o755 });
}

function harness(t, mode) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-tls-probe-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const output = path.join(dir, 'certificate.pem');

  writeExecutable(path.join(dir, 'openssl'), `#!/bin/bash
if [ "\${1:-}" = s_client ]; then
  ${mode === 'handshake-hang' ? 'exec sleep 60' : "printf '%s\\n' 'CERTIFICATE-BYTES'"}
elif [ "\${1:-}" = x509 ]; then
  ${mode === 'parser-hang' ? 'exec sleep 60' : 'cat'}
else
  exit 2
fi
`);

  const result = spawnSync('bash', ['-c',
    'set -euo pipefail; source "$1"; retrieve_tls_certificate_bounded example.com "$2" 1 1',
    'tls-probe-test', library, output], {
    cwd: root,
    env: { PATH: `${dir}:/usr/bin:/bin` },
    encoding: 'utf8',
    timeout: 3000,
  });
  return { result, output };
}

test('bounded TLS probe returns certificate bytes on success', (t) => {
  const { result, output } = harness(t, 'success');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(output, 'utf8'), 'CERTIFICATE-BYTES\n');
});

test('bounded TLS probe terminates a black-holed handshake', (t) => {
  const started = Date.now();
  const { result } = harness(t, 'handshake-hang');
  assert.notEqual(result.status, 0);
  assert.ok(Date.now() - started < 4500, 'probe must respect its external deadline');
});

test('bounded TLS probe terminates a hung certificate parser too', (t) => {
  const started = Date.now();
  const { result } = harness(t, 'parser-hang');
  assert.notEqual(result.status, 0);
  assert.ok(Date.now() - started < 4500, 'the whole TLS pipeline must share one deadline');
});

test('monitor validates and uses the TLS timeout contract', () => {
  const source = fs.readFileSync(path.join(root, 'scripts', 'monitor.sh'), 'utf8');
  assert.match(source, /TLS_CONNECT_TIMEOUT_SECONDS/);
  assert.match(source, /retrieve_tls_certificate_bounded/);
  assert.match(fs.readFileSync(library, 'utf8'), /run-bounded-command\.sh/);
  assert.doesNotMatch(source, /openssl s_client -servername/);
});
