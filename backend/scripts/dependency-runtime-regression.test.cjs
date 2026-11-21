const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');

function runIsolated(source, timeout, maxBuffer = 65_536) {
  const result = spawnSync(process.execPath, ['--max-old-space-size=64', '-e', source], {
    cwd: root,
    env: { PATH: process.env.PATH || '', NODE_ENV: 'test' },
    timeout,
    maxBuffer,
    encoding: 'utf8',
  });
  assert.equal(result.error, undefined, String(result.error));
  assert.equal(result.signal, null, result.stderr);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout.trim());
}

test('real address subnet checks keep IPv4 and IPv6 families separate with same-family controls', () => {
  const { Address4, Address6 } = require('ip-address');
  for (const method of ['isInSubnet', 'isHostInSubnet']) {
    assert.equal(new Address6('a00::1')[method](new Address4('10.0.0.0/8')), false);
    assert.equal(new Address4('32.0.0.1')[method](new Address6('2000::/3')), false);
    assert.equal(new Address4('10.0.0.1')[method](new Address4('10.0.0.0/8')), true);
    assert.equal(new Address4('192.0.2.1')[method](new Address4('10.0.0.0/8')), false);
    assert.equal(new Address6('2001:db8::1')[method](new Address6('2001:db8::/32')), true);
    assert.equal(new Address6('2001:db9::1')[method](new Address6('2001:db8::/32')), false);
  }
});

test('oversized IPv6 input is rejected with a bounded diagnostic in an isolated process', { timeout: 4_000 }, () => {
  assert.deepEqual(runIsolated(String.raw`
    const assert = require('node:assert/strict');
    const { Address6, AddressError } = require('ip-address');
    const oversized = '!'.repeat(16_384);
    assert.throws(() => new Address6(oversized), error => (
      error instanceof AddressError
      && error.message.length < 512
      && String(error.parseMessage || '').length < 512
    ));
    assert.equal(Address6.isValid(oversized), false);
    assert.equal(new Address6('2001:db8::1').correctForm(), '2001:db8::1');
    console.log(JSON.stringify({ rejected: true, validControl: true }));
  `, 2_000), { rejected: true, validControl: true });
});

test('IPv6 zone identifiers are located in linear time (GHSA-rxp7-6hxx-x8q5)', { timeout: 4_000 }, () => {
  // ip-address <= 10.7.3 retried RE_ZONE_STRING from every '%' that a trailing line terminator
  // disqualified: 32 KiB of '%' took several seconds there and stays in single milliseconds on 10.7.4.
  assert.deepEqual(runIsolated(String.raw`
    const assert = require('node:assert/strict');
    const { Address6, AddressError } = require('ip-address');
    for (const hostile of ['%'.repeat(32_768) + '\n', 'fe80::1' + '%'.repeat(32_768) + '\n']) {
      assert.throws(() => new Address6(hostile), AddressError);
      assert.equal(Address6.isValid(hostile), false);
    }
    const zoned = new Address6('fe80::1%eth0');
    assert.equal(zoned.zone, '%eth0');
    assert.equal(zoned.correctForm(), 'fe80::1');
    console.log(JSON.stringify({ linear: true, zoneControl: true }));
  `, 2_000), { linear: true, zoneControl: true });
});

test('Engine.IO rejects mismatched upgrade revisions and preserves a real EIO4 upgrade and heartbeat', { timeout: 7_000 }, () => {
  assert.deepEqual(runIsolated(String.raw`
    const assert = require('node:assert/strict');
    const http = require('node:http');
    const { once } = require('node:events');
    const { Server } = require('engine.io');
    const WebSocket = require('ws');
    const engine = new Server({ pingInterval: 50, pingTimeout: 1_000 });
    const server = http.createServer((_req, res) => { res.writeHead(404); res.end(); });
    const sockets = new Set();
    engine.attach(server);
    async function handshake(port) {
      const response = await new Promise((resolve, reject) => {
        http.get('http://127.0.0.1:' + port + '/engine.io/?EIO=4&transport=polling', res => {
          let body = '';
          res.setEncoding('utf8');
          res.on('data', chunk => { body += chunk; });
          res.on('end', () => resolve({ status: res.statusCode, body }));
          res.on('error', reject);
        }).on('error', reject);
      });
      assert.equal(response.status, 200);
      assert.equal(response.body[0], '0');
      const packet = JSON.parse(response.body.slice(1));
      assert.ok(packet.sid);
      assert.ok(packet.upgrades.includes('websocket'));
      return packet.sid;
    }
    async function malformedUpgrade(port, sid, revision) {
      return new Promise((resolve, reject) => {
        const query = new URLSearchParams({ transport: 'websocket', sid });
        if (revision !== null) query.set('EIO', revision);
        const ws = new WebSocket('ws://127.0.0.1:' + port + '/engine.io/?' + query);
        sockets.add(ws);
        ws.on('error', reject);
        ws.once('unexpected-response', (_req, res) => {
          res.resume();
          const status = res.statusCode;
          ws.removeListener('error', reject);
          ws.once('error', error => {
            assert.equal(error.message, 'WebSocket was closed before the connection was established');
            resolve(status);
          });
          ws.terminate();
        });
        ws.once('open', () => {
          ws.terminate();
          reject(new Error('Mismatched Engine.IO protocol revision upgraded successfully'));
        });
      });
    }
    async function main() {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      assert.equal(address.address, '127.0.0.1');
      const port = address.port;
      try {
        for (const revision of [null, '3', '2']) {
          const sid = await handshake(port);
          assert.equal(await malformedUpgrade(port, sid, revision), 400);
          assert.equal(engine.clients[sid].protocol, 4);
          assert.equal(engine.clients[sid].transport.name, 'polling');
        }
        const sid = await handshake(port);
        const session = engine.clients[sid];
        const upgraded = once(session, 'upgrade');
        const pong = new Promise(resolve => session.on('packet', packet => {
          if (packet.type === 'pong') resolve();
        }));
        const ws = new WebSocket('ws://127.0.0.1:' + port + '/engine.io/?EIO=4&transport=websocket&sid=' + sid);
        sockets.add(ws);
        const probe = new Promise(resolve => ws.on('message', data => {
          if (String(data) === '3probe') resolve();
          if (String(data) === '2') ws.send('3');
        }));
        await once(ws, 'open');
        ws.send('2probe');
        await probe;
        ws.send('5');
        await upgraded;
        await pong;
        assert.equal(session.protocol, 4);
        assert.equal(session.transport.name, 'websocket');
        // A new polling handshake also proves the server survived all rejected requests.
        await handshake(port);
        console.log(JSON.stringify({ rejectedUpgrades: 3, validUpgrade: true, heartbeat: true }));
      } finally {
        for (const ws of sockets) ws.terminate();
        engine.close();
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
      }
    }
    main().catch(error => { console.error(error); process.exitCode = 1; });
  `, 5_000), { rejectedUpgrades: 3, validUpgrade: true, heartbeat: true });
});
