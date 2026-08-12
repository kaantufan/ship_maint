import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { toASCII } from 'node:punycode';
import { parse as parseTld } from 'tldts';

export const CUSTOM_DOMAIN_STATUSES = [
  'PENDING_OWNERSHIP',
  'OWNERSHIP_VERIFIED',
  'TLS_PENDING',
  'ACTIVE',
  'FAILED',
  'REVOKED',
] as const;

export type DomainStatus = typeof CUSTOM_DOMAIN_STATUSES[number];

export class CustomDomainError extends Error {
  readonly code: string;

  constructor(code: string, message = code) {
    super(message);
    this.name = 'CustomDomainError';
    this.code = code;
  }
}

export type OwnershipChallenge = {
  token: string;
  digest: string;
  companyId: string;
  domain: string;
  expiresAt: Date;
  consumedAt?: Date;
};

const TRANSITIONS: Record<DomainStatus, readonly DomainStatus[]> = {
  PENDING_OWNERSHIP: ['OWNERSHIP_VERIFIED', 'FAILED', 'REVOKED'],
  OWNERSHIP_VERIFIED: ['TLS_PENDING', 'FAILED', 'REVOKED'],
  TLS_PENDING: ['ACTIVE', 'FAILED', 'REVOKED'],
  ACTIVE: ['FAILED', 'REVOKED'],
  FAILED: ['PENDING_OWNERSHIP', 'REVOKED'],
  REVOKED: [],
};

function assertDomainInput(value: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 253 || /[\s/@:#?%\\]/.test(trimmed) || trimmed.includes('*')) {
    throw new CustomDomainError('DOMAIN_INVALID', 'Custom domain must be a hostname.');
  }
  const withoutDot = trimmed.endsWith('.') ? trimmed.slice(0, -1) : trimmed;
  if (!withoutDot || withoutDot.endsWith('.') || withoutDot.startsWith('.') || withoutDot.includes('..')) {
    throw new CustomDomainError('DOMAIN_INVALID', 'Custom domain must be a hostname.');
  }
  return withoutDot;
}

function isPrivateAddress(host: string): boolean {
  const family = isIP(host);
  if (family === 4) {
    const octets = host.split('.').map(Number);
    const [a, b] = octets;
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && (b === 0 || b === 168)) || (a === 198 && b >= 18 && b <= 19)
      || (a === 203 && b === 0) || a >= 224;
  }
  if (family === 6) {
    const normalized = host.toLowerCase();
    return normalized === '::' || normalized === '::1' || normalized.startsWith('fc')
      || normalized.startsWith('fd') || normalized.startsWith('fe8')
      || normalized.startsWith('fe9') || normalized.startsWith('fea')
      || normalized.startsWith('feb');
  }
  return false;
}

/** Normalize and validate a customer-owned DNS hostname. */
export function normalizeCustomDomain(input: string, platformDomain?: string): string {
  const raw = assertDomainInput(input);
  const ascii = toASCII(raw).toLowerCase();
  if (!ascii || ascii.length > 253 || isPrivateAddress(ascii)) {
    throw new CustomDomainError('DOMAIN_RESERVED', 'Private, loopback, or reserved hosts are not allowed.');
  }
  const labels = ascii.split('.');
  if (labels.length < 2 || labels.some((label) => !label || label.length > 63 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label))) {
    throw new CustomDomainError('DOMAIN_INVALID', 'Custom domain must be a valid DNS hostname.');
  }
  const parsed = parseTld(ascii);
  if (!parsed.domain || !parsed.publicSuffix) {
    throw new CustomDomainError('DOMAIN_PUBLIC_SUFFIX', 'A registrable domain is required.');
  }
  const platform = platformDomain ? toASCII(assertDomainInput(platformDomain)).toLowerCase() : '';
  if (platform && (ascii === platform || ascii.endsWith(`.${platform}`))) {
    throw new CustomDomainError('DOMAIN_PLATFORM_RESERVED', 'Neryth platform hosts are reserved.');
  }
  if (labels[0] === 'localhost' || ['admin', 'api', 'app', 'www', 'mail'].includes(labels[0])) {
    throw new CustomDomainError('DOMAIN_PLATFORM_RESERVED', 'Reserved host labels are not allowed.');
  }
  return ascii;
}

function challengeMaterial(token: string, companyId: string, domain: string): string {
  return `neryth-custom-domain-v1\0${companyId}\0${domain}\0${token}`;
}

export function digestOwnershipChallenge(token: string, companyId: string, domain: string): string {
  return createHash('sha256').update(challengeMaterial(token, companyId, domain), 'utf8').digest('hex');
}

export function createOwnershipChallenge(
  companyId: string,
  domain: string,
  now = new Date(),
  ttlSeconds = 600,
  random = () => randomBytes(32),
): OwnershipChallenge {
  if (!companyId || !domain || !Number.isSafeInteger(ttlSeconds) || ttlSeconds < 60 || ttlSeconds > 3600) {
    throw new CustomDomainError('CHALLENGE_INVALID');
  }
  const token = random().toString('hex');
  if (token.length < 32) throw new CustomDomainError('CHALLENGE_RANDOMNESS');
  return {
    token,
    digest: digestOwnershipChallenge(token, companyId, domain),
    companyId,
    domain,
    expiresAt: new Date(now.getTime() + ttlSeconds * 1000),
  };
}

export function verifyOwnershipChallenge(
  challenge: OwnershipChallenge,
  token: string,
  companyId: string,
  domain: string,
  now = new Date(),
): boolean {
  if (challenge.consumedAt || now.getTime() >= challenge.expiresAt.getTime()) return false;
  if (challenge.companyId !== companyId || challenge.domain !== domain || !token) return false;
  const expected = Buffer.from(challenge.digest, 'hex');
  const actual = Buffer.from(digestOwnershipChallenge(token, companyId, domain), 'hex');
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return false;
  challenge.consumedAt = now;
  return true;
}

export function transitionDomainStatus(from: DomainStatus, to: DomainStatus): DomainStatus {
  if (!CUSTOM_DOMAIN_STATUSES.includes(from) || !CUSTOM_DOMAIN_STATUSES.includes(to) || !TRANSITIONS[from].includes(to)) {
    throw new CustomDomainError('DOMAIN_TRANSITION_INVALID', `Cannot transition ${from} to ${to}.`);
  }
  return to;
}
