import type { OfflineAuthorizationLease } from '@neryth/shared/mobile';

import {
  DeviceLeaseManager,
  type DeviceLeaseScope,
} from '@/runtime/deviceLeaseManager';
import { TrustedClock } from '@/sync/trustedClock';

const ISSUED_AT = Date.parse('2026-08-27T10:00:00.000Z');
const EXPIRES_AT = ISSUED_AT + 60_000;

const scope: DeviceLeaseScope = Object.freeze({
  companyId: '00000000-0000-4000-8000-000000000001',
  principalId: '00000000-0000-4000-8000-000000000002',
  authzVersion: 7,
  facilityId: '00000000-0000-4000-8000-000000000003',
  deviceId: '00000000-0000-4000-8000-000000000004',
});

function lease(overrides: Partial<OfflineAuthorizationLease> = {}): OfflineAuthorizationLease {
  return {
    protocolVersion: 2,
    schemaVersion: 1,
    leaseId: '00000000-0000-4000-8000-000000000005',
    ...scope,
    issuedAt: new Date(ISSUED_AT).toISOString(),
    expiresAt: new Date(EXPIRES_AT).toISOString(),
    allowedOperationTypes: ['WORK_ORDER_START'],
    ...overrides,
  };
}

describe('device lease lifecycle manager', () => {
  it.each([
    ['expired', EXPIRES_AT, EXPIRES_AT],
    ['wall rollback', ISSUED_AT + 1_000, ISSUED_AT - 5 * 60_000 - 1],
    ['monotonic rollback', ISSUED_AT + 1_000, ISSUED_AT + 1_000, 999],
  ] as const)('freezes immediately on an %s lease boundary', (
    _label,
    trustedNow,
    wallNow,
    monotonicNow: number = 1_000,
  ) => {
    const frozen: string[] = [];
    const manager = new DeviceLeaseManager({
      onInvalidLease: (reason) => frozen.push(reason),
    });
    const authorization = {
      lease: lease(),
      clock: new TrustedClock(trustedNow, 1_000, () => monotonicNow, () => wallNow),
    };

    expect(manager.evaluate(scope, authorization)).not.toBe('VALID');
    expect(frozen).toHaveLength(1);
  });

  it('returns the exact same promise for a same-scope flight and rejects a changed request identity', async () => {
    const manager = new DeviceLeaseManager();
    let release!: () => void;
    const operation = jest.fn(() => new Promise<string>((resolve) => { release = () => resolve('ok'); }));
    const isCurrent = jest.fn(() => true);

    const first = manager.runScoped({
      scope, kind: 'REVOKE_DEVICE', targetId: 'device-b', requestIdentity: 'body-a', isCurrent, operation,
    });
    const duplicate = manager.runScoped({
      scope, kind: 'REVOKE_DEVICE', targetId: 'device-b', requestIdentity: 'body-a', isCurrent, operation,
    });
    const mismatch = manager.runScoped({
      scope, kind: 'REVOKE_DEVICE', targetId: 'device-b', requestIdentity: 'body-b', isCurrent, operation,
    });

    expect(duplicate).toBe(first);
    await expect(mismatch).rejects.toThrow('MOBILE_DEVICE_OPERATION_IN_FLIGHT');
    expect(operation).toHaveBeenCalledTimes(1);
    release();
    await expect(first).resolves.toBe('ok');
  });

  it('allows different full scopes to proceed and rejects late generation effects', async () => {
    const manager = new DeviceLeaseManager();
    let currentA = true;
    const first = manager.runScoped({
      scope, kind: 'LIST_DEVICES', requestIdentity: 'list', isCurrent: () => currentA,
      operation: async () => { currentA = false; return 'stale'; },
    });
    const second = manager.runScoped({
      scope: { ...scope, facilityId: '00000000-0000-4000-8000-000000000099' },
      kind: 'LIST_DEVICES', requestIdentity: 'list', isCurrent: () => true,
      operation: async () => 'current',
    });

    await expect(first).rejects.toThrow('MOBILE_RUNTIME_GENERATION_STALE');
    await expect(second).resolves.toBe('current');
  });

  it('uses bounded timer chunks without refreshing a valid long lease, then refreshes once at expiry', async () => {
    let monotonic = 1_000;
    let wall = ISSUED_AT;
    let scheduled: (() => void) | null = null;
    const refresh = jest.fn(async () => { throw new Error('bounded refresh failure'); });
    const frozen: string[] = [];
    let current = true;
    const manager = new DeviceLeaseManager({
      maximumTimerDelayMs: 10_000,
      onInvalidLease: (reason) => frozen.push(reason),
      setTimer: (callback, delay) => {
        expect(delay).toBeGreaterThan(0);
        expect(delay).toBeLessThanOrEqual(10_000);
        scheduled = callback;
        return 1 as never;
      },
      clearTimer: jest.fn(),
    });
    const authorization = {
      lease: lease(),
      clock: new TrustedClock(ISSUED_AT, 1_000, () => monotonic, () => wall),
    };

    manager.arm({ scope, authorization, isCurrent: () => current, online: () => true, refresh });
    expect(scheduled).not.toBeNull();
    for (let chunk = 0; chunk < 3; chunk += 1) {
      monotonic += 10_000;
      wall += 10_000;
      const callback = scheduled!;
      callback();
    }
    expect(refresh).not.toHaveBeenCalled();
    expect(frozen).toEqual([]);

    monotonic = 1_000 + 60_000;
    wall = EXPIRES_AT;
    scheduled!();
    await Promise.resolve();
    await Promise.resolve();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(frozen).toEqual(['EXPIRED']);

    current = false;
    scheduled!();
    await Promise.resolve();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('keeps offline permission exact to the lease operation allowlist', () => {
    const manager = new DeviceLeaseManager();
    const authorization = {
      lease: lease(),
      clock: new TrustedClock(ISSUED_AT, 1_000, () => 1_000, () => ISSUED_AT),
    };

    expect(() => manager.assertOperationAllowed(scope, authorization, 'WORK_ORDER_START')).not.toThrow();
    expect(() => manager.assertOperationAllowed(scope, authorization, 'WORK_ORDER_COMPLETE'))
      .toThrow('OFFLINE_AUTHORIZATION_STALE');
  });
});
