import crypto from 'crypto';
import { describe, expect, it, vi } from 'vitest';
import {
    MOBILE_CURRENT_PROTOCOL_VERSION,
    MOBILE_MINIMUM_PROTOCOL_VERSION,
    assertMatchingMobileProtocol,
    assertSupportedMobileProtocol,
    computeCanonicalPayloadHash,
    computeMobileBatchDigest,
    createMobileCursorCodec,
    fullJitterRetryDelayMs,
    mobileExpectedEntityType,
    mobileOperationSigningBytes,
    parseRetryAfterSeconds,
    sortMobileOperations,
    verifyMobileOperationDeviceSignature,
} from './mobileSyncProtocol';

const COMPANY_ID = '00000000-0000-4000-8000-000000000001';
const USER_ID = '00000000-0000-4000-8000-000000000002';
const FACILITY_ID = '00000000-0000-4000-8000-000000000003';

describe('mobile sync protocol primitives', () => {
    it('fails closed for protocol versions outside N and N-1', () => {
        expect(MOBILE_CURRENT_PROTOCOL_VERSION - MOBILE_MINIMUM_PROTOCOL_VERSION).toBe(1);
        expect(() => assertSupportedMobileProtocol(MOBILE_CURRENT_PROTOCOL_VERSION)).not.toThrow();
        expect(() => assertSupportedMobileProtocol(MOBILE_MINIMUM_PROTOCOL_VERSION)).not.toThrow();
        expect(() => assertSupportedMobileProtocol(MOBILE_MINIMUM_PROTOCOL_VERSION - 1)).toThrowError(/unsupported/i);
        expect(() => assertSupportedMobileProtocol(MOBILE_CURRENT_PROTOCOL_VERSION + 1)).toThrowError(/unsupported/i);
        expect(() => assertMatchingMobileProtocol(MOBILE_CURRENT_PROTOCOL_VERSION, MOBILE_MINIMUM_PROTOCOL_VERSION)).toThrowError(/unsupported/i);
    });

    it('hashes canonical JSON independent of object key order', () => {
        const first = computeCanonicalPayloadHash({ z: [3, { b: true, a: null }], a: 'v' });
        const second = computeCanonicalPayloadHash({ a: 'v', z: [3, { a: null, b: true }] });
        expect(first).toBe(second);
        expect(first).toMatch(/^[a-f0-9]{64}$/);
        expect(computeMobileBatchDigest({ a: 'v', z: [3] })).toEqual(expect.any(Buffer));
    });

    it('topologically orders dependencies and rejects dependency cycles', () => {
        const operations = [
            { opId: 'b', entityType: 'WorkOrder', entityId: 'wo-1', dependencyIds: [] },
            { opId: 'c', entityType: 'WorkOrder', entityId: 'wo-2', dependencyIds: ['a'] },
            { opId: 'a', entityType: 'WorkOrder', entityId: 'wo-1', dependencyIds: [] },
        ];
        expect(sortMobileOperations(operations).map((operation) => operation.opId)).toEqual(['b', 'a', 'c']);
        expect(() => sortMobileOperations([
            { opId: 'a', entityType: 'WorkOrder', entityId: '1', dependencyIds: ['b'] },
            { opId: 'b', entityType: 'WorkOrder', entityId: '2', dependencyIds: ['a'] },
        ])).toThrowError(/cycle/i);
        expect(() => sortMobileOperations([
            { opId: 'duplicate', entityType: 'WorkOrder', entityId: '1', dependencyIds: [] },
            { opId: 'duplicate', entityType: 'WorkOrder', entityId: '2', dependencyIds: [] },
        ])).toThrowError(/unique/i);
        expect(() => sortMobileOperations([
            { opId: 'a', entityType: 'WorkOrder', entityId: '1', dependencyIds: ['missing'] },
        ])).toThrowError(/outside the batch/i);
    });

    it('verifies an Ed25519 signature only over the exact unsigned envelope', () => {
        const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
        const operation: Record<string, unknown> = {
            protocolVersion: 2,
            schemaVersion: 1,
            opId: '00000000-0000-4000-8000-000000000010',
            payload: { reading: 12 },
            deviceSignature: '',
        };
        operation.deviceSignature = crypto.sign(null, mobileOperationSigningBytes(operation), privateKey).toString('base64url');
        const encodedKey = publicKey.export({ format: 'der', type: 'spki' }).toString('base64url');
        expect(() => verifyMobileOperationDeviceSignature(operation, encodedKey)).not.toThrow();
        expect(() => verifyMobileOperationDeviceSignature({ ...operation, payload: { reading: 13 } }, encodedKey)).toThrowError(/signature/i);
        expect(() => verifyMobileOperationDeviceSignature(operation, null)).toThrowError(/signing key/i);
        expect(() => verifyMobileOperationDeviceSignature({
            ...operation,
            deviceSignature: Buffer.alloc(10).toString('base64url'),
        }, encodedKey)).toThrowError(/64 bytes/i);
        expect(() => verifyMobileOperationDeviceSignature({ ...operation, deviceSignature: 'not canonical=' }, encodedKey)).toThrowError(/invalid/i);
        expect(() => verifyMobileOperationDeviceSignature(operation, 'not-a-public-key')).toThrowError(/signing key is invalid/i);
    });

    it('binds signed cursors to company, facility and principal', () => {
        const codec = createMobileCursorCodec('cursor-secret-at-least-32-characters');
        const cursor = codec.issue({ companyId: COMPANY_ID, principalId: USER_ID, facilityId: FACILITY_ID, sequence: 41n });
        expect(codec.verify(cursor, { companyId: COMPANY_ID, principalId: USER_ID, facilityId: FACILITY_ID })).toEqual({ sequence: 41n });
        expect(() => codec.verify(cursor, { companyId: COMPANY_ID, principalId: USER_ID, facilityId: '00000000-0000-4000-8000-000000000099' })).toThrowError(/cursor/i);
        expect(() => createMobileCursorCodec('short')).toThrow(/at least 32/);
        expect(() => codec.issue({ companyId: COMPANY_ID, principalId: USER_ID, facilityId: FACILITY_ID, sequence: -1n })).toThrowError(/cursor/i);
        const snapshot = codec.issue({
            companyId: COMPANY_ID,
            principalId: USER_ID,
            facilityId: FACILITY_ID,
            sequence: 42n,
            snapshotId: '00000000-0000-4000-8000-000000000010',
            lastKey: 'work-order:42',
        });
        expect(codec.verify(snapshot, { companyId: COMPANY_ID, principalId: USER_ID, facilityId: FACILITY_ID }))
            .toEqual({ sequence: 42n, snapshotId: '00000000-0000-4000-8000-000000000010', lastKey: 'work-order:42' });
        expect(() => codec.issue({
            companyId: COMPANY_ID,
            principalId: USER_ID,
            facilityId: FACILITY_ID,
            sequence: 1n,
            snapshotId: 'invalid',
            lastKey: 'key',
        })).toThrowError(/cursor/i);
        expect(() => codec.verify(`${cursor}tampered`, { companyId: COMPANY_ID, principalId: USER_ID, facilityId: FACILITY_ID }))
            .toThrowError(/cursor/i);
    });

    it('keeps retry handling bounded and identifies only supported entity operations', () => {
        const random = vi.fn().mockReturnValue(0.5);
        expect(fullJitterRetryDelayMs(0, random)).toBe(1_000);
        expect(fullJitterRetryDelayMs(30, random)).toBe(150_000);
        expect(parseRetryAfterSeconds('12', new Date('2026-08-05T00:00:00.000Z'))).toBe(12);
        expect(parseRetryAfterSeconds(null)).toBeNull();
        expect(parseRetryAfterSeconds('Wed, 05 Aug 2026 00:00:05 GMT', new Date('2026-08-05T00:00:00.000Z'))).toBe(5);
        expect(parseRetryAfterSeconds('invalid')).toBeNull();
        expect(mobileExpectedEntityType('COMMENT_APPEND')).toBe('WorkOrder');
        expect(mobileExpectedEntityType('WORK_ORDER_APPROVE')).toBeNull();
    });
});
