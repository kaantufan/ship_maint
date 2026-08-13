import type { OfflineAuthorizationLease } from '@neryth/shared/mobile';

export class TrustedClock {
  constructor(
    private readonly serverEpochMs: number,
    private readonly monotonicAnchorMs: number,
    private readonly monotonicNow: () => number,
    private readonly wallNow: () => number,
    private readonly maximumWallSkewMs = 5 * 60 * 1_000,
  ) {}

  trustedNowMs(): number | null {
    const monotonic = this.monotonicNow();
    const wall = this.wallNow();
    if (!Number.isFinite(this.serverEpochMs)
      || !Number.isFinite(this.monotonicAnchorMs)
      || !Number.isFinite(monotonic)
      || !Number.isFinite(wall)
      || !Number.isFinite(this.maximumWallSkewMs)
      || this.maximumWallSkewMs < 0
      || monotonic < this.monotonicAnchorMs) return null;
    const trusted = this.serverEpochMs + (monotonic - this.monotonicAnchorMs);
    if (!Number.isFinite(trusted) || Math.abs(wall - trusted) > this.maximumWallSkewMs) return null;
    return trusted;
  }

  permits(lease: OfflineAuthorizationLease, operationType: string): boolean {
    const now = this.trustedNowMs();
    return now !== null
      && now >= Date.parse(lease.issuedAt)
      && now < Date.parse(lease.expiresAt)
      && Date.parse(lease.expiresAt) - Date.parse(lease.issuedAt) <= 30 * 24 * 60 * 60 * 1_000
      && lease.allowedOperationTypes.includes(operationType);
  }
}
