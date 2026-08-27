import { describe, expect, it } from 'vitest';
import {
  bytesToUnpaddedBase64Url,
  canonicalMobileJson,
  mobileOperationSigningText,
} from './signing.js';

const GOLDEN_OPERATION = {
  protocolVersion: 2,
  schemaVersion: 1,
  opId: '00000000-0000-4000-8000-000000000010',
  payload: { z: [3, { b: true, a: null }], a: 'İstanbul' },
  deviceSignature: 'excluded',
};

describe('mobile signing golden vectors', () => {
  it('sorts object keys recursively without changing array/scalar spellings', () => {
    expect(canonicalMobileJson({ z: [3, { b: true, a: null }], a: 'İstanbul' })).toBe(
      '{"a":"İstanbul","z":[3,{"a":null,"b":true}]}',
    );
  });

  it('excludes only deviceSignature from the exact signable operation', () => {
    expect(mobileOperationSigningText(GOLDEN_OPERATION)).toBe(
      '{"opId":"00000000-0000-4000-8000-000000000010","payload":{"a":"İstanbul","z":[3,{"a":null,"b":true}]},"protocolVersion":2,"schemaVersion":1}',
    );
  });

  it('keeps correction lineage inside the canonical signed scope', () => {
    expect(mobileOperationSigningText({
      ...GOLDEN_OPERATION,
      correctionForOperationId: '99999999-9999-4999-8999-999999999999',
    })).toContain('"correctionForOperationId":"99999999-9999-4999-8999-999999999999"');
  });

  it('encodes raw bytes as canonical unpadded base64url', () => {
    expect(bytesToUnpaddedBase64Url(Uint8Array.from([0xfb, 0xff, 0xef, 0x01]))).toBe('-__vAQ');
  });
});
