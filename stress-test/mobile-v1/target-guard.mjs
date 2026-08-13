const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const FORBIDDEN_TARGETS = /(^|\.)(?:neryth\.com|shipmaint\.com|86-105-4-3\.datahost\.net\.tr)$/iu;
const FORBIDDEN_IPV4 = new Set(['86.105.4.3']);
const DNS_RECEIPT_REQUIREMENTS = Object.freeze([
  'DNS_AND_CNAME_RESOLVED_EXTERNALLY',
  'RESOLVED_ADDRESSES_MATCH_ISOLATED_ENVIRONMENT',
  'PRODUCTION_DOMAINS_AND_ADDRESSES_DENIED',
  'TARGET_OWNERSHIP_VERIFIED',
  'INDEPENDENT_REVIEW_COMPLETED',
]);

function guard(message) {
  throw new Error(`LOAD_GUARD: ${message}`);
}

function parseIpv4Number(value) {
  let radix = 10;
  let digits = value;
  if (/^0x[0-9a-f]+$/iu.test(value)) {
    radix = 16;
    digits = value.slice(2);
  } else if (/^0[0-9]+$/u.test(value)) {
    radix = 8;
    digits = value.slice(1);
    if (!/^[0-7]+$/u.test(digits)) guard('ambiguous or invalid IPv4 literal is forbidden');
  } else if (!/^[0-9]+$/u.test(value)) {
    return null;
  }
  let number = 0;
  for (const character of digits || '0') {
    const digit = Number.parseInt(character, radix);
    number = number * radix + digit;
  }
  return number;
}

function ipv4Candidate(hostname) {
  const parts = hostname.split('.');
  return parts.length <= 4
    && parts.length > 0
    && parts.every((part) => /^(?:0x[0-9a-f]+|[0-9]+)$/iu.test(part));
}

function normalizeIpv4(hostname) {
  if (!ipv4Candidate(hostname)) return null;
  const parts = hostname.split('.').map(parseIpv4Number);
  if (parts.some((part) => part === null)) guard('invalid IPv4 literal is forbidden');
  for (const part of parts.slice(0, -1)) {
    if (part > 255) guard('IPv4 literal component is out of range');
  }
  const lastMaximum = (256 ** (5 - parts.length)) - 1;
  if (parts.at(-1) > lastMaximum) guard('IPv4 literal component is out of range');
  let numeric = parts.at(-1);
  for (const [index, part] of parts.slice(0, -1).entries()) {
    numeric += part * (256 ** (3 - index));
  }
  if (numeric > 0xffffffff) guard('IPv4 literal is out of range');
  return [24, 16, 8, 0]
    .map((shift) => Math.floor(numeric / (2 ** shift)) % 256)
    .join('.');
}

function parseIpv6Part(part) {
  if (!/^[0-9a-f]{1,4}$/iu.test(part)) guard('invalid IPv6 literal is forbidden');
  return Number.parseInt(part, 16);
}

function ipv4ToIpv6Parts(value) {
  const normalized = normalizeIpv4(value);
  if (!normalized) guard('invalid embedded IPv4 literal is forbidden');
  const bytes = normalized.split('.').map(Number);
  return [(bytes[0] << 8) | bytes[1], (bytes[2] << 8) | bytes[3]];
}

function normalizeIpv6(hostname) {
  if (!hostname.includes(':')) return null;
  if (hostname.includes('%') || (hostname.match(/::/gu) ?? []).length > 1) guard('invalid IPv6 literal is forbidden');
  const sides = hostname.toLowerCase().split('::');
  const parseSide = (side) => {
    if (side === '') return [];
    const values = side.split(':');
    const result = [];
    for (const [index, value] of values.entries()) {
      if (value.includes('.')) {
        if (index !== values.length - 1) guard('embedded IPv4 must terminate an IPv6 literal');
        result.push(...ipv4ToIpv6Parts(value));
      } else {
        result.push(parseIpv6Part(value));
      }
    }
    return result;
  };
  const left = parseSide(sides[0]);
  const right = parseSide(sides[1] ?? '');
  let groups;
  if (sides.length === 2) {
    const omitted = 8 - left.length - right.length;
    if (omitted < 1) guard('compressed IPv6 literal does not omit a group');
    groups = [...left, ...Array.from({ length: omitted }, () => 0), ...right];
  } else {
    groups = left;
  }
  if (groups.length !== 8) guard('IPv6 literal must contain exactly eight groups after expansion');

  let bestStart = -1;
  let bestLength = 0;
  for (let index = 0; index < groups.length;) {
    if (groups[index] !== 0) {
      index += 1;
      continue;
    }
    let end = index;
    while (end < groups.length && groups[end] === 0) end += 1;
    if (end - index > bestLength && end - index >= 2) {
      bestStart = index;
      bestLength = end - index;
    }
    index = end;
  }
  const rendered = groups.map((group) => group.toString(16));
  if (bestStart < 0) return rendered.join(':');
  const before = rendered.slice(0, bestStart).join(':');
  const after = rendered.slice(bestStart + bestLength).join(':');
  return `${before}::${after}`;
}

export function normalizeIpLiteral(hostname) {
  if (typeof hostname !== 'string' || hostname.length === 0) guard('IP literal must be a nonempty string');
  const ipv6 = normalizeIpv6(hostname);
  if (ipv6) return { family: 6, address: ipv6 };
  const ipv4 = normalizeIpv4(hostname);
  if (ipv4) return { family: 4, address: ipv4 };
  const numericDottedCandidate = hostname.includes('.')
    && hostname.split('.').every((part) => /^(?:0x[0-9a-f]+|[0-9]+)$/iu.test(part));
  if (hostname.includes(':') || numericDottedCandidate || /^(?:0x[0-9a-f]+|[0-9]+)$/iu.test(hostname)) {
    guard('ambiguous or invalid textual IP literal is forbidden');
  }
  return null;
}

export function normalizeDnsName(hostname) {
  if (typeof hostname !== 'string' || hostname.length === 0) guard('DNS hostname must be a nonempty string');
  if (hostname.endsWith('..')) guard('DNS hostname may contain at most one terminal root dot');
  const withoutRootDot = hostname.toLowerCase().replace(/\.$/u, '');
  if (withoutRootDot.length === 0 || withoutRootDot.length > 253) guard('DNS hostname length is invalid');
  const labels = withoutRootDot.split('.');
  if (labels.some((label) => !DNS_LABEL.test(label))) guard('DNS hostname contains an invalid label');
  return withoutRootDot;
}

export function parseCanonicalOrigin(value) {
  const match = typeof value === 'string'
    ? value.match(/^(https?):\/\/(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9.-]+)(?::([1-9][0-9]{0,4}))?$/u)
    : null;
  if (!match) guard('target origin must contain only scheme, host, and optional port');
  const port = match[3] ? Number(match[3]) : null;
  if (port !== null && port > 65535) guard('target origin port is invalid');
  const bracketed = match[2].startsWith('[');
  const rawHostname = bracketed ? match[2].slice(1, -1) : match[2];
  const ip = normalizeIpLiteral(rawHostname);
  const hostname = ip?.address ?? normalizeDnsName(rawHostname);
  const host = `${ip?.family === 6 ? `[${hostname}]` : hostname}${port === null ? '' : `:${port}`}`;
  return {
    protocol: `${match[1]}:`,
    hostname,
    host,
    origin: `${match[1]}://${host}`,
    ipFamily: ip?.family ?? null,
  };
}

export function isLocalTarget(target) {
  return target.hostname === 'localhost'
    || target.hostname === '127.0.0.1'
    || target.hostname === '::1';
}

function isForbiddenAddress(ip) {
  if (ip.family === 4) return FORBIDDEN_IPV4.has(ip.address);
  const mapped = ip.address.match(/^(?:::ffff:|0:0:0:0:0:ffff:)([0-9a-f]+):([0-9a-f]+)$/iu);
  if (!mapped) return false;
  const numeric = (Number.parseInt(mapped[1], 16) << 16) | Number.parseInt(mapped[2], 16);
  const address = [24, 16, 8, 0].map((shift) => (numeric >>> shift) & 255).join('.');
  return FORBIDDEN_IPV4.has(address);
}

export function assertNotProductionTarget(target) {
  if (FORBIDDEN_TARGETS.test(target.hostname)) guard('known production DNS target is always forbidden');
  const ip = normalizeIpLiteral(target.hostname);
  if (ip && isForbiddenAddress(ip)) guard('known production IP target is always forbidden');
}

function exactKeys(value, expected, label) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) guard(`${label} must be an object`);
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  if (actual.length !== wanted.length || actual.some((key, index) => key !== wanted[index])) guard(`${label} contains missing or unknown fields`);
}

export function validateDnsResolutionReceipt(receipt, target, nowMs = Date.now()) {
  exactKeys(receipt, [
    'schemaVersion', 'decision', 'owner', 'reviewedAt', 'expiresAt', 'targetOrigin',
    'hostname', 'cnameChain', 'resolvedAddresses', 'reviewedRequirements',
  ], 'DNS resolution receipt');
  if (receipt.schemaVersion !== 1 || receipt.decision !== 'APPROVED_SYNTHETIC_NON_PRODUCTION_TARGET') guard('DNS resolution receipt decision is not approved');
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$/u.test(receipt.owner ?? '') || /T(?:ODO)|T(?:BD)|EXAMPLE|REPLACE/iu.test(receipt.owner ?? '')) guard('DNS resolution receipt owner is invalid');
  const reviewedAt = Date.parse(receipt.reviewedAt ?? '');
  const expiresAt = Date.parse(receipt.expiresAt ?? '');
  if (!Number.isFinite(reviewedAt) || !Number.isFinite(expiresAt) || expiresAt <= reviewedAt || expiresAt - reviewedAt > 24 * 60 * 60 * 1000) guard('DNS resolution receipt must have a valid review and at most 24-hour expiry');
  if (nowMs < reviewedAt || nowMs >= expiresAt) guard('DNS resolution receipt is not currently valid');
  const receiptTarget = parseCanonicalOrigin(receipt.targetOrigin);
  if (receiptTarget.origin !== receipt.targetOrigin || receiptTarget.origin !== target.origin || receipt.hostname !== target.hostname) guard('DNS resolution receipt must bind the exact canonical target origin and hostname');
  if (target.ipFamily !== null) guard('literal IP targets do not use a DNS resolution receipt');
  if (!Array.isArray(receipt.cnameChain) || receipt.cnameChain.length < 1) guard('DNS resolution receipt requires a nonempty CNAME chain');
  const canonicalCnames = receipt.cnameChain.map(normalizeDnsName);
  if (canonicalCnames.some((name, index) => name !== receipt.cnameChain[index])) guard('DNS resolution receipt CNAME names must be canonical');
  if (canonicalCnames[0] !== target.hostname) guard('DNS resolution receipt CNAME chain must start with the target hostname');
  if (canonicalCnames.some((name) => FORBIDDEN_TARGETS.test(name))) guard('DNS resolution receipt reaches a known production DNS name');
  if (!Array.isArray(receipt.resolvedAddresses) || receipt.resolvedAddresses.length < 1) guard('DNS resolution receipt requires at least one resolved address');
  const normalizedAddresses = receipt.resolvedAddresses.map((value) => normalizeIpLiteral(value));
  if (normalizedAddresses.some((value) => value === null)) guard('DNS resolution receipt contains a non-IP resolved address');
  if (normalizedAddresses.some((value, index) => value.address !== receipt.resolvedAddresses[index])) guard('DNS resolution receipt addresses must use canonical textual IP form');
  if (new Set(normalizedAddresses.map((value) => `${value.family}:${value.address}`)).size !== normalizedAddresses.length) guard('DNS resolution receipt addresses must be unique after normalization');
  if (normalizedAddresses.some(isForbiddenAddress)) guard('DNS resolution receipt reaches a known production IP address');
  if (!Array.isArray(receipt.reviewedRequirements)
    || receipt.reviewedRequirements.length !== DNS_RECEIPT_REQUIREMENTS.length
    || DNS_RECEIPT_REQUIREMENTS.some((value, index) => receipt.reviewedRequirements[index] !== value)) guard('DNS resolution receipt must retain every ordered external-manual requirement');
  return { addresses: normalizedAddresses.length, cnameDepth: canonicalCnames.length };
}

export { DNS_RECEIPT_REQUIREMENTS };
