/**
 * Return the only email representation used by identity lookups.
 *
 * We intentionally do not apply provider-specific rules (for example Gmail
 * dot folding or plus-tag removal). A plus tag is part of the mailbox the
 * user supplied and must remain intact. Unicode local parts are accepted by
 * policy; control/format characters are rejected to avoid invisible aliases.
 */
export function canonicalizeEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 320) return null;
  if (/\p{Cc}|\p{Cf}/u.test(trimmed)) return null;

  const normalized = trimmed.normalize('NFC').toLowerCase();
  const at = normalized.lastIndexOf('@');
  if (at <= 0 || at !== normalized.indexOf('@')) return null;
  const local = normalized.slice(0, at);
  const domain = normalized.slice(at + 1);
  if (local.length > 64 || local.startsWith('.') || local.endsWith('.') || local.includes('..')) return null;
  if (!/^[\p{L}\p{N}\p{M}!#$%&'*+/=?^_`{|}~.-]+$/u.test(local)) return null;
  const labels = domain.split('.');
  if (labels.length < 2 || labels.some((label) => (
    label.length === 0
      || label.length > 63
      || label.startsWith('-')
      || label.endsWith('-')
      || !/^[\p{L}\p{N}\p{M}](?:[\p{L}\p{N}\p{M}-]*[\p{L}\p{N}\p{M}])?$/u.test(label)
  ))) return null;
  return normalized;
}

export function isCanonicalEmail(value: unknown): value is string {
  return typeof value === 'string' && canonicalizeEmail(value) === value;
}
