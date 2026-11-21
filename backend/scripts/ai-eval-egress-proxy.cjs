#!/usr/bin/env node
'use strict';

const dns = require('node:dns').promises;
const http = require('node:http');
const net = require('node:net');

const ALLOWED_HOST = 'api.openai.com';
const ALLOWED_PORT = 443;
const LISTEN_PORT = 3128;
const MAX_CONNECTIONS = 8;
const CONNECT_TIMEOUT_MS = 5_000;
const IDLE_TIMEOUT_MS = 35_000;

function ipv4ToInteger(address) {
  const octets = address.split('.').map(Number);
  if (octets.length !== 4 || octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return null;
  return (((octets[0] * 0x1000000) + (octets[1] << 16) + (octets[2] << 8) + octets[3]) >>> 0);
}

function ipv4InCidr(address, network, prefix) {
  const value = ipv4ToInteger(address);
  const base = ipv4ToInteger(network);
  if (value === null || base === null) return false;
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return ((value & mask) >>> 0) === ((base & mask) >>> 0);
}

const SPECIAL_IPV4_CIDRS = Object.freeze([
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24],
  ['192.0.2.0', 24], ['192.31.196.0', 24], ['192.52.193.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['192.175.48.0', 24],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
  ['224.0.0.0', 4], ['240.0.0.0', 4],
]);

function isPublicIpv4(address) {
  return ipv4ToInteger(address) !== null
    && !SPECIAL_IPV4_CIDRS.some(([network, prefix]) => ipv4InCidr(address, network, prefix));
}

function ipv6ToInteger(address) {
  if (net.isIP(address) !== 6 || address.includes('%')) return null;
  let normalized = address.toLowerCase();
  const ipv4Tail = /(?:^|:)([0-9]+(?:\.[0-9]+){3})$/u.exec(normalized);
  if (ipv4Tail) {
    const ipv4 = ipv4ToInteger(ipv4Tail[1]);
    if (ipv4 === null) return null;
    normalized = normalized.slice(0, -ipv4Tail[1].length)
      + `${((ipv4 >>> 16) & 0xffff).toString(16)}:${(ipv4 & 0xffff).toString(16)}`;
  }
  const halves = normalized.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - left.length - right.length;
  if ((halves.length === 1 && missing !== 0) || (halves.length === 2 && missing < 1)) return null;
  const parts = [...left, ...Array(missing).fill('0'), ...right];
  if (parts.length !== 8 || parts.some(part => !/^[0-9a-f]{1,4}$/u.test(part))) return null;
  return parts.reduce((value, part) => (value << 16n) | BigInt(`0x${part}`), 0n);
}

function ipv6InCidr(address, network, prefix) {
  const value = ipv6ToInteger(address);
  const base = ipv6ToInteger(network);
  if (value === null || base === null) return false;
  const shift = 128n - BigInt(prefix);
  return (value >> shift) === (base >> shift);
}

const SPECIAL_IPV6_CIDRS = Object.freeze([
  ['::', 128], ['::1', 128], ['::ffff:0:0', 96], ['64:ff9b::', 96],
  ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 23], ['2001:db8::', 32],
  ['2002::', 16], ['2620:4f:8000::', 48], ['3fff::', 20], ['5f00::', 16],
  ['fc00::', 7], ['fe80::', 10], ['ff00::', 8],
]);

function isPublicIpv6(address) {
  return ipv6ToInteger(address) !== null
    && !SPECIAL_IPV6_CIDRS.some(([network, prefix]) => ipv6InCidr(address, network, prefix));
}

function isPublicAddress(address) {
  const family = net.isIP(address);
  return family === 4 ? isPublicIpv4(address) : family === 6 && isPublicIpv6(address);
}

async function resolveAllowedHost(lookup = dns.lookup) {
  const records = await lookup(ALLOWED_HOST, { all: true, verbatim: true });
  const publicRecords = records.filter((record) => isPublicAddress(record.address));
  if (records.length === 0 || publicRecords.length !== records.length) {
    throw new Error('OpenAI authority resolved to a non-public address');
  }
  return publicRecords[0];
}

function startProxy() {
  let activeConnections = 0;
  const sockets = new Set();
  const server = http.createServer((_request, response) => {
    response.writeHead(405, { Connection: 'close' });
    response.end();
  });

  server.on('connect', async (request, clientSocket, head) => {
  sockets.add(clientSocket);
  clientSocket.once('close', () => sockets.delete(clientSocket));
  const authority = request.url ?? '';
  if (authority !== `${ALLOWED_HOST}:${ALLOWED_PORT}` || activeConnections >= MAX_CONNECTIONS) {
    clientSocket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    return;
  }
  activeConnections += 1;
  let upstream;
  const release = () => {
    if (activeConnections > 0) activeConnections -= 1;
  };
  try {
    const resolved = await resolveAllowedHost();
    upstream = net.connect({ host: resolved.address, port: ALLOWED_PORT, family: resolved.family });
    sockets.add(upstream);
    upstream.once('close', () => sockets.delete(upstream));
    upstream.setTimeout(IDLE_TIMEOUT_MS);
    clientSocket.setTimeout(IDLE_TIMEOUT_MS);
    const timer = setTimeout(() => upstream.destroy(new Error('OpenAI connect timeout')), CONNECT_TIMEOUT_MS);
    timer.unref();
    upstream.once('connect', () => {
      clearTimeout(timer);
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length > 0) upstream.write(head);
      clientSocket.pipe(upstream);
      upstream.pipe(clientSocket);
    });
    const closeBoth = () => {
      clientSocket.destroy();
      upstream.destroy();
    };
    upstream.once('timeout', closeBoth);
    clientSocket.once('timeout', closeBoth);
    upstream.once('error', closeBoth);
    clientSocket.once('error', closeBoth);
    upstream.once('close', release);
  } catch {
    release();
    clientSocket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
  }
  });

  server.maxHeadersCount = 16;
  server.headersTimeout = 5_000;
  server.requestTimeout = 5_000;
  server.listen(LISTEN_PORT, '0.0.0.0');
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => {
      for (const socket of sockets) socket.destroy();
      server.close(() => process.exit(0));
      const deadline = setTimeout(() => process.exit(1), 1_000);
      deadline.unref();
    });
  }
  return server;
}

if (require.main === module) startProxy();

module.exports = Object.freeze({ isPublicAddress, resolveAllowedHost, startProxy });
