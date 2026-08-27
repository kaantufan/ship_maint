import type { OfflineAuthorizationLease } from '@neryth/shared/mobile';

import type { TrustedClock } from '@/sync/trustedClock';

const DEFAULT_MAXIMUM_TIMER_DELAY_MS = 5 * 60_000;
const MAXIMUM_LEASE_DURATION_MS = 30 * 24 * 60 * 60_000;

export type DeviceLeaseScope = Readonly<{
  companyId: string;
  principalId: string;
  authzVersion: number;
  facilityId: string;
  deviceId: string;
}>;

export type DevicePrincipalScope = Readonly<Omit<DeviceLeaseScope, 'facilityId'>>;

export type DeviceLeaseEvaluation = 'VALID' | 'EXPIRED' | 'AMBIGUOUS' | 'SCOPE_MISMATCH';

type LeaseAuthorization = Readonly<{
  lease: OfflineAuthorizationLease;
  clock: TrustedClock;
}>;

type TimerHandle = ReturnType<typeof setTimeout>;

function scopeFingerprint(scope: DeviceLeaseScope | DevicePrincipalScope): string {
  return JSON.stringify([
    scope.companyId,
    scope.principalId,
    scope.authzVersion,
    'facilityId' in scope ? scope.facilityId : null,
    scope.deviceId,
  ]);
}

function sameLeaseScope(scope: DeviceLeaseScope, lease: OfflineAuthorizationLease): boolean {
  return scope.companyId === lease.companyId
    && scope.principalId === lease.principalId
    && scope.authzVersion === lease.authzVersion
    && scope.facilityId === lease.facilityId
    && scope.deviceId === lease.deviceId;
}

export class DeviceLeaseManager {
  private readonly flights = new Map<string, Readonly<{
    requestIdentity: string;
    promise: Promise<unknown>;
  }>>();
  private timer: TimerHandle | null = null;
  private timerEpoch = 0;
  private readonly invalidLatches = new Map<string, DeviceLeaseEvaluation>();
  private readonly maximumTimerDelayMs: number;
  private readonly setTimer: (callback: () => void, delayMs: number) => TimerHandle;
  private readonly clearTimer: (handle: TimerHandle) => void;

  constructor(private readonly dependencies: Readonly<{
    maximumTimerDelayMs?: number;
    onInvalidLease?: (reason: Exclude<DeviceLeaseEvaluation, 'VALID'>) => void;
    setTimer?: (callback: () => void, delayMs: number) => TimerHandle;
    clearTimer?: (handle: TimerHandle) => void;
  }> = {}) {
    this.maximumTimerDelayMs = dependencies.maximumTimerDelayMs ?? DEFAULT_MAXIMUM_TIMER_DELAY_MS;
    if (!Number.isFinite(this.maximumTimerDelayMs) || this.maximumTimerDelayMs <= 0) {
      throw new TypeError('Mobile lease timer delay must be positive');
    }
    this.setTimer = dependencies.setTimer ?? ((callback, delayMs) => setTimeout(callback, delayMs));
    this.clearTimer = dependencies.clearTimer ?? ((handle) => clearTimeout(handle));
  }

  evaluate(scope: DeviceLeaseScope, authorization: LeaseAuthorization): DeviceLeaseEvaluation {
    const fingerprint = scopeFingerprint(scope);
    const result = this.status(scope, authorization);
    if (result === 'VALID') {
      this.invalidLatches.delete(fingerprint);
    } else if (this.invalidLatches.get(fingerprint) !== result) {
      this.invalidLatches.set(fingerprint, result);
      this.dependencies.onInvalidLease?.(result);
    }
    return result;
  }

  status(scope: DeviceLeaseScope, authorization: LeaseAuthorization): DeviceLeaseEvaluation {
    return this.classify(scope, authorization);
  }

  assertOperationAllowed(
    scope: DeviceLeaseScope,
    authorization: LeaseAuthorization,
    operationType: string,
  ): void {
    if (this.evaluate(scope, authorization) !== 'VALID'
      || !authorization.lease.allowedOperationTypes.includes(operationType)) {
      throw new Error('OFFLINE_AUTHORIZATION_STALE');
    }
  }

  arm(input: Readonly<{
    scope: DeviceLeaseScope;
    authorization: LeaseAuthorization;
    isCurrent: () => boolean;
    online: () => boolean;
    refresh: () => void | Promise<void>;
  }>): void {
    this.disarm();
    if (!input.isCurrent()) return;
    const status = this.evaluate(input.scope, input.authorization);
    if (status !== 'VALID') return;
    const trustedNow = input.authorization.clock.trustedNowMs();
    const expiresAt = Date.parse(input.authorization.lease.expiresAt);
    if (trustedNow === null || !Number.isFinite(expiresAt)) {
      this.evaluate(input.scope, input.authorization);
      return;
    }
    const remaining = expiresAt - trustedNow;
    const delay = Math.min(this.maximumTimerDelayMs, Math.max(1, remaining));
    const epoch = this.timerEpoch;
    const timer = this.setTimer(() => {
      if (this.timer !== timer || epoch !== this.timerEpoch) return;
      this.timer = null;
      if (!input.isCurrent()) return;
      if (this.evaluate(input.scope, input.authorization) !== 'VALID') {
        if (input.online()) void Promise.resolve().then(input.refresh).catch(() => undefined);
        return;
      }
      this.arm(input);
    }, delay);
    this.timer = timer;
    if (typeof timer === 'object' && 'unref' in timer && typeof timer.unref === 'function') timer.unref();
  }

  disarm(): void {
    this.timerEpoch += 1;
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
  }

  runScoped<T>(input: Readonly<{
    scope: DevicePrincipalScope | DeviceLeaseScope;
    kind: 'LIST_DEVICES' | 'REVOKE_DEVICE';
    targetId?: string;
    requestIdentity: string;
    isCurrent: () => boolean;
    validateCurrentAfter?: boolean;
    operation: () => T | Promise<T>;
  }>): Promise<T> {
    const key = JSON.stringify([
      scopeFingerprint(input.scope),
      input.kind,
      input.targetId ?? null,
    ]);
    const active = this.flights.get(key);
    if (active) {
      return active.requestIdentity === input.requestIdentity
        ? active.promise as Promise<T>
        : Promise.reject(new Error('MOBILE_DEVICE_OPERATION_IN_FLIGHT'));
    }
    if (!input.isCurrent()) return Promise.reject(new Error('MOBILE_RUNTIME_GENERATION_STALE'));
    let operation: Promise<T>;
    try { operation = Promise.resolve(input.operation()); } catch (error) { operation = Promise.reject(error); }
    const promise = operation.then((result) => {
      if (input.validateCurrentAfter !== false && !input.isCurrent()) {
        throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
      }
      return result;
    });
    const tracked = Object.freeze({ requestIdentity: input.requestIdentity, promise });
    this.flights.set(key, tracked);
    const cleanup = () => {
      if (this.flights.get(key) === tracked) this.flights.delete(key);
    };
    void promise.then(cleanup, cleanup);
    return promise;
  }

  private classify(scope: DeviceLeaseScope, authorization: LeaseAuthorization): DeviceLeaseEvaluation {
    const { lease, clock } = authorization;
    if (!sameLeaseScope(scope, lease)) return 'SCOPE_MISMATCH';
    const issuedAt = Date.parse(lease.issuedAt);
    const expiresAt = Date.parse(lease.expiresAt);
    const trustedNow = clock.trustedNowMs();
    if (!Number.isFinite(issuedAt) || !Number.isFinite(expiresAt)
      || expiresAt <= issuedAt || expiresAt - issuedAt > MAXIMUM_LEASE_DURATION_MS
      || trustedNow === null || trustedNow < issuedAt) return 'AMBIGUOUS';
    return trustedNow >= expiresAt ? 'EXPIRED' : 'VALID';
  }
}
