import crypto from 'node:crypto';
import { canonicalMobileJson, mobileOperationSigningBytes } from '@neryth/shared/mobile';
import { DeviceSigningKey, computeCanonicalPayloadHash } from '@/security/deviceSigning';
import { base64UrlToBytes } from '@/security/encoding';

describe('mobile signing parity', () => {
  it('freezes Hermes/Node-sensitive unicode, negative-zero and exponent spellings', () => {
    const value = { unicode: 'İ\u2028λ', negativeZero: -0, large: 1e21, small: 1e-7, nested: { b: 2, a: 1 } };
    expect(canonicalMobileJson(value)).toBe(
      '{"large":1e+21,"negativeZero":0,"nested":{"a":1,"b":2},"small":1e-7,"unicode":"İ\u2028λ"}',
    );
    expect(computeCanonicalPayloadHash(value)).toBe('66a509f82b422079e9fca0c4ac5ad249e5ff4813f69b0142606d1113d7012724');
  });

  it('emits a raw 64-byte unpadded Ed25519 signature and SPKI public key', async () => {
    const secretStore = {
      get: jest.fn(async (_name: string, secretClass: string) =>
        secretClass === 'SIGNING_KEY' ? '01'.repeat(32) : 'neryth-signing-v1'),
      set: jest.fn(), remove: jest.fn(),
    };
    const key = await DeviceSigningKey.loadOrCreate({
      companyId: '00000000-0000-4000-8000-000000000001',
      principalId: '00000000-0000-4000-8000-000000000002',
      secretStore,
      allowCreate: false,
    });
    const operation = { z: 2, a: { y: true }, deviceSignature: 'excluded' };
    const signature = key.signOperation(operation);
    expect(signature).not.toContain('=');
    expect(base64UrlToBytes(signature)).toHaveLength(64);
    const publicKey = crypto.createPublicKey({
      key: Buffer.from(base64UrlToBytes(key.publicKeySpkiBase64Url())), format: 'der', type: 'spki',
    });
    expect(crypto.verify(null, mobileOperationSigningBytes(operation), publicKey, base64UrlToBytes(signature))).toBe(true);
    key.destroy();
    expect(() => key.signOperation(operation)).toThrow('SIGNING_KEY_LOCKED');
  });

  it('never creates or rotates a signing key outside an explicit provisioning boundary', async () => {
    const secretStore = { get: jest.fn().mockResolvedValue(null), set: jest.fn(), remove: jest.fn() };
    await expect(DeviceSigningKey.loadOrCreate({
      companyId: '00000000-0000-4000-8000-000000000001',
      principalId: '00000000-0000-4000-8000-000000000002',
      secretStore,
      allowCreate: false,
    })).rejects.toThrow('SIGNING_KEY_MISSING');
    expect(secretStore.set).not.toHaveBeenCalled();
  });

  it('treats a missing key after provisioning as invalidation and never rotates it', async () => {
    const secretStore = {
      get: jest.fn(async (_name: string, secretClass: string) =>
        secretClass === 'PROVISIONING_MARKER' ? 'neryth-signing-v1' : null),
      set: jest.fn(), remove: jest.fn(),
    };
    await expect(DeviceSigningKey.loadOrCreate({
      companyId: '00000000-0000-4000-8000-000000000001',
      principalId: '00000000-0000-4000-8000-000000000002',
      secretStore,
      allowCreate: true,
    })).rejects.toThrow('SIGNING_KEY_INVALIDATED');
    expect(secretStore.set).not.toHaveBeenCalled();
  });
});
