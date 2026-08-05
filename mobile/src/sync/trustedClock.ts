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
    if (!Number.isFinite(monotonic) || monotonic < this.monotonicAnchorMs) return null;
    const trusted = this.serverEpochMs + (monotonic - this.monotonicAnchorMs);
    if (Math.abs(this.wallNow() - trusted) > this.maximumWallSkewMs) return null;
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
