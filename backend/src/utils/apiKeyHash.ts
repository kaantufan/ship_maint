import crypto from 'crypto';
import bcrypt from 'bcryptjs';

// API keys are 256-bit CSPRNG output, so a fast hash is enough. bcrypt silently
// ignores input past 72 bytes, which left most of the secret unverified.
export function hashApiKey(rawKey: string): string {
  return crypto.createHash('sha256').update(rawKey).digest('hex');
}

export async function verifyApiKeyHash(rawKey: string, storedHash: string): Promise<boolean> {
  // Legacy rows: bcrypt hashes start with "$2". They stay weak until the key is rotated.
  if (storedHash.startsWith('$2')) return bcrypt.compare(rawKey, storedHash);
  const expected = Buffer.from(storedHash, 'utf8');
  const actual = Buffer.from(hashApiKey(rawKey), 'utf8');
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}
