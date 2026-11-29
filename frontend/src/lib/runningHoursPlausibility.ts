const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * A running-hours counter cannot rise by more than 24 hours per calendar day since the previous
 * reading (at least one day is allowed). Used to ask before saving a likely typo (10120 for 1012);
 * the server does not reject it. Without a previous reading date there is nothing to compare.
 */
export function isImplausibleRise(
    previous: number,
    next: number,
    lastReadingAt: string | Date | null | undefined,
    now: Date = new Date(),
): boolean {
    if (!lastReadingAt) return false;
    const last = new Date(lastReadingAt).getTime();
    if (!Number.isFinite(last)) return false;
    const days = Math.max(1, Math.ceil((now.getTime() - last) / DAY_MS));
    return next - previous > 24 * days;
}
