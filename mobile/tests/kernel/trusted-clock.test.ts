import type { OfflineAuthorizationLease } from '@neryth/shared/mobile';

import { TrustedClock } from '@/sync/trustedClock';

const DAY_MS = 24 * 60 * 60 * 1_000;
const MAXIMUM_WALL_SKEW_MS = 5 * 60 * 1_000;
const ISSUED_AT_MS = Date.parse('2026-08-10T00:00:00.000Z');
const EXPIRES_AT_MS = ISSUED_AT_MS + 7 * DAY_MS;

function lease(overrides: Partial<OfflineAuthorizationLease> = {}): OfflineAuthorizationLease {
  return {
    protocolVersion: 2,
    schemaVersion: 1,
    leaseId: '00000000-0000-4000-8000-000000000001',
    companyId: '00000000-0000-4000-8000-000000000002',
    principalId: '00000000-0000-4000-8000-000000000003',
    facilityId: '00000000-0000-4000-8000-000000000004',
    deviceId: '00000000-0000-4000-8000-000000000005',
    authzVersion: 7,
    issuedAt: new Date(ISSUED_AT_MS).toISOString(),
    expiresAt: new Date(EXPIRES_AT_MS).toISOString(),
    allowedOperationTypes: ['WORK_ORDER_START'],
    ...overrides,
  };
}

function clock(trustedNowMs: number, options: {
  monotonicAnchorMs?: number;
  monotonicNowMs?: number;
  wallNowMs?: number;
} = {}): TrustedClock {
  const monotonicAnchorMs = options.monotonicAnchorMs ?? 10_000;
  const monotonicNowMs = options.monotonicNowMs ?? monotonicAnchorMs;
  return new TrustedClock(
    trustedNowMs - (monotonicNowMs - monotonicAnchorMs),
    monotonicAnchorMs,
    () => monotonicNowMs,
    () => options.wallNowMs ?? trustedNowMs,
  );
}

describe('TrustedClock offline lease boundaries', () => {
  it('permits at issuedAt but denies one millisecond before issuance', () => {
    expect(clock(ISSUED_AT_MS - 1).permits(lease(), 'WORK_ORDER_START')).toBe(false);
    expect(clock(ISSUED_AT_MS).permits(lease(), 'WORK_ORDER_START')).toBe(true);
  });

  it('permits at expiresAt minus one millisecond but denies at expiresAt', () => {
    expect(clock(EXPIRES_AT_MS - 1).permits(lease(), 'WORK_ORDER_START')).toBe(true);
    expect(clock(EXPIRES_AT_MS).permits(lease(), 'WORK_ORDER_START')).toBe(false);
  });

  it.each([1, -1])('accepts exactly five minutes of wall drift and rejects five minutes plus one millisecond (%i)', (direction) => {
    const trustedNowMs = ISSUED_AT_MS + 1_000;
    expect(clock(trustedNowMs, {
      wallNowMs: trustedNowMs + direction * MAXIMUM_WALL_SKEW_MS,
    }).permits(lease(), 'WORK_ORDER_START')).toBe(true);
    expect(clock(trustedNowMs, {
      wallNowMs: trustedNowMs + direction * (MAXIMUM_WALL_SKEW_MS + 1),
    }).permits(lease(), 'WORK_ORDER_START')).toBe(false);
  });

  it('fails closed when a reboot or rollback places monotonic time before its persisted anchor', () => {
    expect(clock(ISSUED_AT_MS, {
      monotonicAnchorMs: 10_000,
      monotonicNowMs: 9_999,
    }).permits(lease(), 'WORK_ORDER_START')).toBe(false);
    expect(clock(ISSUED_AT_MS, {
      monotonicAnchorMs: 10_000,
      monotonicNowMs: 10_000,
    }).permits(lease(), 'WORK_ORDER_START')).toBe(true);
  });

  it('permits an exact 30-day lease and rejects a lease longer by one millisecond', () => {
    const exactThirtyDays = lease({ expiresAt: new Date(ISSUED_AT_MS + 30 * DAY_MS).toISOString() });
    const overThirtyDays = lease({ expiresAt: new Date(ISSUED_AT_MS + 30 * DAY_MS + 1).toISOString() });
    expect(clock(ISSUED_AT_MS).permits(exactThirtyDays, 'WORK_ORDER_START')).toBe(true);
    expect(clock(ISSUED_AT_MS).permits(overThirtyDays, 'WORK_ORDER_START')).toBe(false);
  });

  it('fails closed for non-finite wall or monotonic inputs', () => {
    expect(new TrustedClock(ISSUED_AT_MS, 1, () => 1, () => Number.NaN)
      .permits(lease(), 'WORK_ORDER_START')).toBe(false);
    expect(new TrustedClock(ISSUED_AT_MS, 1, () => Number.POSITIVE_INFINITY, () => ISSUED_AT_MS)
      .permits(lease(), 'WORK_ORDER_START')).toBe(false);
  });
});
