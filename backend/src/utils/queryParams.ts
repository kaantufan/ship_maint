/** Parse a query-string integer; invalid or non-positive values fall back, large ones are capped. */
export function parsePositiveInteger(value: unknown, fallback: number, maximum: number): number {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) return fallback;
  return Math.min(parsed, maximum);
}
