/**
 * Platform-neutral mobile signing contract.
 *
 * Keep this module free of Node and React Native imports: both the API and the
 * native client must serialize the exact same bytes before hashing/signing.
 */
export type CanonicalJsonValue =
  | null
  | boolean
  | number
  | string
  | CanonicalJsonValue[]
  | { [key: string]: CanonicalJsonValue };

export function canonicalMobileJson(value: CanonicalJsonValue): string {
  if (value === null || typeof value !== 'object') {
    const encoded = JSON.stringify(value);
    if (encoded === undefined) throw new TypeError('Unsupported canonical JSON scalar');
    return encoded;
  }
  if (Array.isArray(value)) return `[${value.map(canonicalMobileJson).join(',')}]`;
  const entries = Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalMobileJson(value[key])}`);
  return `{${entries.join(',')}}`;
}

export function mobileOperationSigningText(operation: Record<string, unknown>): string {
  const unsigned = { ...operation };
  delete unsigned.deviceSignature;
  return canonicalMobileJson(unsigned as CanonicalJsonValue);
}

export function mobileOperationSigningBytes(operation: Record<string, unknown>): Uint8Array {
  return new TextEncoder().encode(mobileOperationSigningText(operation));
}

export function bytesToUnpaddedBase64Url(bytes: Uint8Array): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let result = '';
  for (let offset = 0; offset < bytes.length; offset += 3) {
    const first = bytes[offset] ?? 0;
    const second = bytes[offset + 1] ?? 0;
    const third = bytes[offset + 2] ?? 0;
    const combined = (first << 16) | (second << 8) | third;
    result += alphabet[(combined >>> 18) & 63];
    result += alphabet[(combined >>> 12) & 63];
    if (offset + 1 < bytes.length) result += alphabet[(combined >>> 6) & 63];
    if (offset + 2 < bytes.length) result += alphabet[combined & 63];
  }
  return result;
}

export function assertRawEd25519Signature(signature: Uint8Array): void {
  if (signature.byteLength !== 64) throw new TypeError('Ed25519 signature must contain 64 raw bytes');
}

export function isLowercaseSha256(value: string): boolean {
  return /^[a-f0-9]{64}$/.test(value);
}
