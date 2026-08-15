#!/usr/bin/env node
'use strict';

const dns = require('node:dns');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { createHash } = require('node:crypto');

const CONFIG_PATH = process.env.NERYTH_FAULT_PROXY_CONFIG || '/etc/neryth-fault-proxy/config.json';
const STATE_PATH = '/run/neryth-fault-proxy/state.json';
const SOURCE_PATH = '/opt/neryth/fault-proxy.cjs';

function canonicalBytes(value) { return Buffer.from(`${JSON.stringify(value)}\n`); }
function sha256(bytes) { return createHash('sha256').update(bytes).digest('hex'); }
function invariant(condition, message) { if (!condition) throw new Error(message); }
function exactKeys(value, keys) { return value && Object.keys(value).join('\0') === keys.join('\0'); }

function readConfig() {
  const bytes = fs.readFileSync(CONFIG_PATH);
  const value = JSON.parse(bytes.toString('utf8'));
  invariant(bytes.equals(canonicalBytes(value)), 'fault proxy config is not canonical');
  invariant(exactKeys(value, ['schemaVersion', 'interface', 'adminPort', 'upstreamResolver', 'routes'])
    && value.schemaVersion === 1 && value.interface === 'neryth-fault-proxy-v1'
    && value.adminPort === 8474
    && exactKeys(value.upstreamResolver, ['protocol', 'host', 'port'])
    && value.upstreamResolver.protocol === 'udp' && value.upstreamResolver.host === '1.1.1.1'
    && value.upstreamResolver.port === 53
    && exactKeys(value.routes, ['mail', 'ai', 'storage', 'scanner']),
  'fault proxy config schema is invalid');
  const routes = Object.values(value.routes);
  for (const route of routes) invariant(exactKeys(route, [
    'route', 'protocol', 'listenPort', 'upstreamHost', 'upstreamPort', 'sni',
  ]) && /^neryth-staging-[a-z0-9][a-z0-9_-]{2,95}$/.test(route.route)
    && ['tcp', 'tls-sni'].includes(route.protocol)
    && Number.isSafeInteger(route.listenPort) && Number.isSafeInteger(route.upstreamPort)
    && /^[a-z0-9.-]+$/.test(route.upstreamHost)
    && (route.sni === null || route.sni === route.upstreamHost),
  'fault proxy route schema is invalid');
  invariant(routes.filter(({ listenPort }) => listenPort === 443).length === 2
    && new Set(routes.filter(({ listenPort }) => listenPort === 443).map(({ sni }) => sni)).size === 2,
  'fault proxy requires one two-route SNI listener');
  return Object.freeze({ ...value, routes: Object.freeze(value.routes) });
}

function initialState(config) {
  return Object.freeze(Object.fromEntries(Object.values(config.routes).map(({ route }) => [route, 'clear'])));
}

function writeState(state) {
  const bytes = canonicalBytes(state);
  const temporary = `${STATE_PATH}.${process.pid}.tmp`;
  const fd = fs.openSync(temporary, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(temporary, STATE_PATH);
}

function readState(config) {
  const bytes = fs.readFileSync(STATE_PATH);
  const state = JSON.parse(bytes.toString('utf8'));
  invariant(bytes.equals(canonicalBytes(state))
    && exactKeys(state, Object.values(config.routes).map(({ route }) => route))
    && Object.values(state).every((value) => ['clear', 'unavailable'].includes(value)),
  'fault proxy state is invalid');
  return state;
}

function parseSni(bytes) {
  if (bytes.length < 5 || bytes[0] !== 0x16) return null;
  const recordLength = bytes.readUInt16BE(3);
  if (bytes.length < 5 + recordLength || bytes[5] !== 0x01) return null;
  let offset = 9 + 2 + 32;
  if (offset >= bytes.length) return null;
  offset += 1 + bytes[offset];
  if (offset + 2 > bytes.length) return null;
  offset += 2 + bytes.readUInt16BE(offset);
  if (offset >= bytes.length) return null;
  offset += 1 + bytes[offset];
  if (offset + 2 > bytes.length) return null;
  const extensionsEnd = offset + 2 + bytes.readUInt16BE(offset);
  offset += 2;
  while (offset + 4 <= extensionsEnd && offset + 4 <= bytes.length) {
    const type = bytes.readUInt16BE(offset);
    const length = bytes.readUInt16BE(offset + 2);
    offset += 4;
    if (type === 0 && offset + length <= bytes.length) {
      let nameOffset = offset + 2;
      while (nameOffset + 3 <= offset + length) {
        const nameType = bytes[nameOffset];
        const nameLength = bytes.readUInt16BE(nameOffset + 1);
        nameOffset += 3;
        if (nameType === 0 && nameOffset + nameLength <= offset + length) {
          return bytes.subarray(nameOffset, nameOffset + nameLength).toString('ascii').toLowerCase();
        }
        nameOffset += nameLength;
      }
    }
    offset += length;
  }
  return null;
}

function tlsRecordLength(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 5) return null;
  invariant(bytes[0] === 0x16 && bytes[1] === 0x03,
    'fault proxy expected an exact TLS ClientHello record');
  const length = 5 + bytes.readUInt16BE(3);
  invariant(length >= 9 && length <= 64 * 1024,
    'fault proxy TLS ClientHello length is outside the bound');
  return length;
}

function isPublicIpv4(address) {
  if (net.isIP(address) !== 4) return false;
  const [a, b] = address.split('.').map(Number);
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  return true;
}

function resolveUpstream(config, route) {
  if (route.upstreamHost === 'clamav') {
    return new Promise((resolve, reject) => dns.lookup(route.upstreamHost, { family: 4 }, (error, address) => (
      error ? reject(error) : resolve(address)
    )));
  }
  const resolver = new dns.Resolver();
  resolver.setServers([`${config.upstreamResolver.host}:${config.upstreamResolver.port}`]);
  return new Promise((resolve, reject) => resolver.resolve4(route.upstreamHost, (error, addresses) => {
    if (error || !Array.isArray(addresses) || addresses.length === 0) reject(error || new Error('empty DNS response'));
    else {
      const sorted = [...new Set(addresses)].sort();
      if (!sorted.every(isPublicIpv4)) reject(new Error('external DNS returned a non-public IPv4 address'));
      else resolve(sorted[0]);
    }
  }));
}

function createConnectionRegistry(config) {
  return new Map(Object.values(config.routes).map(({ route }) => [route, new Set()]));
}

function destroyRouteConnections(registry, routeName) {
  const pairs = registry?.get(routeName);
  invariant(pairs instanceof Set, 'fault proxy route connection registry is unavailable');
  const snapshot = [...pairs];
  pairs.clear();
  for (const pair of snapshot) {
    pair.client?.destroy();
    pair.upstream?.destroy();
  }
  return snapshot.length;
}

function destroyAllConnections(registry) {
  for (const routeName of registry.keys()) destroyRouteConnections(registry, routeName);
}

function proxySocket(config, route, client, initial = null, registry = createConnectionRegistry(config)) {
  let state;
  try { state = readState(config); } catch { client.destroy(); return; }
  if (state[route.route] !== 'clear') { client.destroy(); return; }
  client.pause();
  const pair = { client, upstream: null };
  const pairs = registry.get(route.route);
  invariant(pairs instanceof Set, 'fault proxy route connection registry is unavailable');
  pairs.add(pair);
  const retire = () => pairs.delete(pair);
  client.once('close', retire);
  resolveUpstream(config, route).then((address) => {
    let current;
    try { current = readState(config); } catch { client.destroy(); return; }
    if (current[route.route] !== 'clear' || !pairs.has(pair)) { client.destroy(); return; }
    const upstream = net.connect({ host: address, port: route.upstreamPort });
    pair.upstream = upstream;
    upstream.setTimeout(30_000, () => upstream.destroy());
    client.setTimeout(30_000, () => client.destroy());
    upstream.once('connect', () => {
      let connectedState;
      try { connectedState = readState(config); } catch { upstream.destroy(); client.destroy(); return; }
      if (connectedState[route.route] !== 'clear' || !pairs.has(pair)) {
        upstream.destroy(); client.destroy(); return;
      }
      if (initial) upstream.write(initial);
      client.pipe(upstream); upstream.pipe(client); client.resume();
    });
    upstream.once('close', () => { retire(); client.destroy(); });
    upstream.once('error', () => client.destroy());
    client.once('error', () => upstream.destroy());
  }).catch(() => { retire(); client.destroy(); });
}

function routeSniClient(config, routes, client, connect = proxySocket) {
  const chunks = [];
  let byteLength = 0;
  let expectedLength = null;
  const reject = () => {
    client.removeListener('data', onData);
    client.destroy();
  };
  const timeout = setTimeout(reject, 5_000);
  timeout.unref?.();
  function onData(chunk) {
    if (!Buffer.isBuffer(chunk) || chunk.length === 0) return reject();
    chunks.push(chunk); byteLength += chunk.length;
    if (byteLength > 64 * 1024) return reject();
    const buffered = Buffer.concat(chunks, byteLength);
    try { expectedLength = expectedLength ?? tlsRecordLength(buffered); } catch { return reject(); }
    if (expectedLength === null || byteLength < expectedLength) return;
    clearTimeout(timeout);
    client.removeListener('data', onData);
    client.pause();
    const initial = buffered.subarray(0, expectedLength);
    const trailing = buffered.subarray(expectedLength);
    const sni = parseSni(initial);
    const matches = routes.filter((route) => route.sni === sni);
    if (matches.length !== 1) return client.destroy();
    connect(config, matches[0], client, trailing.length ? Buffer.concat([initial, trailing]) : initial);
  }
  client.on('data', onData);
}

function listenRoute(config, port, routes, registry) {
  const server = net.createServer((client) => {
    if (routes.length === 1) return proxySocket(config, routes[0], client, null, registry);
    routeSniClient(config, routes, client,
      (boundConfig, route, boundClient, initial) => proxySocket(
        boundConfig, route, boundClient, initial, registry,
      ));
  });
  server.listen(port, '0.0.0.0');
  return server;
}

async function probeRoute(config, route) {
  try {
    const address = await resolveUpstream(config, route);
    return await new Promise((resolve) => {
      const socket = net.connect({ host: address, port: route.upstreamPort });
      const done = (value) => { socket.destroy(); resolve(value); };
      socket.setTimeout(5_000, () => done(false));
      socket.once('connect', () => done(true));
      socket.once('error', () => done(false));
    });
  } catch { return false; }
}

function status(config, registry = createConnectionRegistry(config)) {
  const state = readState(config);
  return {
    schemaVersion: 1, interface: config.interface, adminPort: config.adminPort,
    upstreamResolver: config.upstreamResolver,
    listenerCount: new Set(Object.values(config.routes).map(({ listenPort }) => listenPort)).size,
    routes: Object.values(config.routes).map((route) => ({
      ...route, state: state[route.route], activeCount: registry.get(route.route)?.size ?? 0,
    })),
  };
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = []; let length = 0;
    request.on('data', (chunk) => {
      length += chunk.length;
      if (length > 16 * 1024) reject(new Error('body too large')); else chunks.push(chunk);
    });
    request.once('end', () => resolve(Buffer.concat(chunks)));
    request.once('error', reject);
  });
}

function adminServer(config, registry) {
  const routes = new Map(Object.values(config.routes).map((route) => [route.route, route]));
  let mutation = Promise.resolve();
  return http.createServer(async (request, response) => {
    try {
      if (request.method === 'GET' && request.url === '/status') {
        response.writeHead(200, { 'content-type': 'application/json' }); response.end(canonicalBytes(status(config, registry))); return;
      }
      if (request.method === 'POST' && request.url === '/transition') {
        const body = JSON.parse((await readBody(request)).toString('utf8'));
        invariant(exactKeys(body, ['route', 'action', 'state']) && routes.has(body.route)
          && ['set', 'clear'].includes(body.action)
          && body.state === (body.action === 'set' ? 'unavailable' : 'clear'), 'transition is invalid');
        mutation = mutation.catch(() => {}).then(() => {
          const state = readState(config); state[body.route] = body.state; writeState(state);
          if (body.action === 'set') destroyRouteConnections(registry, body.route);
          invariant(registry.get(body.route).size === 0 || body.action === 'clear',
            'fault proxy outage transition retained active connections');
        });
        await mutation;
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(canonicalBytes({ schemaVersion: 1, route: body.route, action: body.action, state: body.state })); return;
      }
      if (request.method === 'POST' && request.url === '/probe') {
        const results = [];
        for (const route of Object.values(config.routes)) results.push({ route: route.route, reachable: await probeRoute(config, route) });
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(canonicalBytes({ schemaVersion: 1, results })); return;
      }
      response.writeHead(404); response.end();
    } catch { response.writeHead(400); response.end(); }
  }).listen(config.adminPort, '127.0.0.1');
}

function requestAdmin(method, endpoint, body = null) {
  return new Promise((resolve, reject) => {
    const bytes = body ? canonicalBytes(body) : null;
    const request = http.request({ host: '127.0.0.1', port: 8474, method, path: endpoint,
      headers: bytes ? { 'content-type': 'application/json', 'content-length': String(bytes.length) } : {} }, (response) => {
      const chunks = []; response.on('data', (chunk) => chunks.push(chunk));
      response.once('end', () => response.statusCode === 200 ? resolve(Buffer.concat(chunks)) : reject(new Error(`admin HTTP ${response.statusCode}`)));
    });
    request.once('error', reject); if (bytes) request.write(bytes); request.end();
  });
}

async function cli(argv) {
  if (argv.length === 2 && argv[0] === 'status' && argv[1] === '--json') return requestAdmin('GET', '/status');
  if (argv.length === 2 && argv[0] === 'probe' && argv[1] === '--all') throw new Error('probe requires --json');
  if (argv.length === 3 && argv[0] === 'probe' && argv[1] === '--all' && argv[2] === '--json') return requestAdmin('POST', '/probe', {});
  if (argv.length === 3 && argv[0] === 'set' && argv[2] === 'unavailable') {
    return requestAdmin('POST', '/transition', { route: argv[1], action: 'set', state: 'unavailable' });
  }
  if (argv.length === 2 && argv[0] === 'clear') {
    return requestAdmin('POST', '/transition', { route: argv[1], action: 'clear', state: 'clear' });
  }
  throw new Error('faultctl argv is invalid');
}

async function daemon() {
  const expected = process.env.NERYTH_FAULT_PROXY_SOURCE_SHA256;
  invariant(/^[0-9a-f]{64}$/.test(expected) && sha256(fs.readFileSync(SOURCE_PATH)) === expected,
    'fault proxy source attestation failed');
  const config = readConfig();
  fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true, mode: 0o700 });
  writeState(initialState(config));
  const registry = createConnectionRegistry(config);
  const groups = new Map();
  for (const route of Object.values(config.routes)) {
    const routes = groups.get(route.listenPort) || []; routes.push(route); groups.set(route.listenPort, routes);
  }
  const servers = [...groups.entries()].map(([port, routes]) => listenRoute(config, port, routes, registry));
  servers.push(adminServer(config, registry));
  const stop = () => { destroyAllConnections(registry); for (const server of servers) server.close(); };
  process.once('SIGTERM', stop); process.once('SIGINT', stop);
}

if (require.main === module) {
  if (path.basename(process.argv[1]) === 'neryth-faultctl') {
    cli(process.argv.slice(2)).then((bytes) => process.stdout.write(bytes)).catch((error) => {
      process.stderr.write(`FAULTCTL_FAILED: ${error.message}\n`); process.exitCode = 1;
    });
  } else daemon().catch((error) => {
    process.stderr.write(`FAULT_PROXY_FAILED: ${error.message}\n`); process.exitCode = 1;
  });
}

module.exports = {
  cli, createConnectionRegistry, destroyAllConnections, destroyRouteConnections,
  isPublicIpv4, parseSni, proxySocket, readConfig, routeSniClient, status, tlsRecordLength,
};
