'use strict';

const net = require('node:net');

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '::ffff:127.0.0.1']);

function isLoopbackHost(host) {
  return typeof host === 'string' && LOOPBACK_HOSTS.has(host.toLowerCase());
}

function requestedHost(args) {
  const first = args[0];
  if (first && typeof first === 'object') {
    if (typeof first.path === 'string') return null;
    return first.host ?? 'localhost';
  }
  if (typeof first === 'number') return typeof args[1] === 'string' ? args[1] : 'localhost';
  return null;
}

function requestedPort(args) {
  const first = args[0];
  const candidate = first && typeof first === 'object' ? first.port : first;
  const port = typeof candidate === 'string' && /^[1-9]\d{0,4}$/.test(candidate)
    ? Number(candidate)
    : candidate;
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null;
}

if (process.env.NERYTH_GUARDED_TEST_NETWORK !== 'NERYTH_DISPOSABLE_RELEASE') {
  throw new Error('The loopback-only test preload is restricted to guarded disposable acceptance.');
}
const rawAllowedPorts = process.env.NERYTH_GUARDED_LOOPBACK_PORTS ?? '';
const allowedPortValues = rawAllowedPorts.split(',').filter(Boolean);
if (allowedPortValues.length === 0 || allowedPortValues.some((value) => !/^\d+$/.test(value))) {
  throw new Error('The loopback-only test preload requires an explicit guarded port allowlist.');
}
const allowedPorts = new Set(allowedPortValues.map(Number));
if ([...allowedPorts].some((port) => port < 1 || port > 65535)) {
  throw new Error('The loopback-only test preload received an invalid guarded port.');
}

function assertAllowedConnection(args) {
  const host = requestedHost(args);
  const port = requestedPort(args);
  if (!isLoopbackHost(host) || port === null || !allowedPorts.has(port)) {
    throw new Error('Guarded test attempted a non-loopback or unowned-port network connection.');
  }
}

const originalConnect = net.Socket.prototype.connect;
let createConnectionAlreadyGuarded = false;
net.Socket.prototype.connect = function guardedLoopbackConnect(...args) {
  if (!createConnectionAlreadyGuarded) assertAllowedConnection(args);
  return originalConnect.apply(this, args);
};
const originalCreateConnection = net.createConnection;
function guardedCreateConnection(...args) {
  assertAllowedConnection(args);
  createConnectionAlreadyGuarded = true;
  try {
    return originalCreateConnection.apply(net, args);
  } finally {
    createConnectionAlreadyGuarded = false;
  }
}
net.createConnection = guardedCreateConnection;
net.connect = guardedCreateConnection;

const originalFetch = globalThis.fetch;
if (typeof originalFetch === 'function') {
  globalThis.fetch = async (input, init) => {
    const requestedUrl = new URL(
      typeof input === 'string' || input instanceof URL ? String(input) : input.url,
    );
    const port = requestedUrl.port ? Number(requestedUrl.port) : null;
    if (!isLoopbackHost(requestedUrl.hostname) || port === null || !allowedPorts.has(port)) {
      throw new Error('Guarded test attempted a non-loopback or unowned-port fetch.');
    }
    return originalFetch(input, init);
  };
}

module.exports = { isLoopbackHost, requestedHost, requestedPort };
