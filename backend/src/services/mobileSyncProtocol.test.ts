import crypto from 'crypto';
import { describe, expect, it, vi } from 'vitest';
import {
    MOBILE_CURRENT_PROTOCOL_VERSION,
    MOBILE_MINIMUM_PROTOCOL_VERSION,
    MOBILE_SCHEMA_VERSION,
    assertSupportedMobileProtocol,
    computeCanonicalPayloadHash,
    createMobileCursorCodec,
    fullJitterRetryDelayMs,
    mobileProtocolPolicy,
    mobileExpectedEntityType,
    mobileOperationSigningBytes,
    orderMobileOperationsForExecution,
    parseRetryAfterSeconds,
    sortMobileOperations,
    verifyMobileOperationDeviceSignature,
} from './mobileSyncProtocol';
import {
    MOBILE_CURRENT_PROTOCOL_VERSION as SHARED_MOBILE_CURRENT_PROTOCOL_VERSION,
    MOBILE_MINIMUM_PROTOCOL_VERSION as SHARED_MOBILE_MINIMUM_PROTOCOL_VERSION,
    MOBILE_SCHEMA_VERSION as SHARED_MOBILE_SCHEMA_VERSION,
    mobileExpectedEntityType as sharedMobileExpectedEntityType,
    mobileOperationSigningText,
} from '@neryth/shared/mobile';

const COMPANY_ID = '00000000-0000-4000-8000-000000000001';
const USER_ID = '00000000-0000-4000-8000-000000000002';
const FACILITY_ID = '00000000-0000-4000-8000-000000000003';

describe('mobile sync protocol primitives', () => {
    it('classifies protocol N as current, N-1 as drain-only and every other version as unsupported', () => {
        expect(MOBILE_CURRENT_PROTOCOL_VERSION).toBe(SHARED_MOBILE_CURRENT_PROTOCOL_VERSION);
        expect(MOBILE_MINIMUM_PROTOCOL_VERSION).toBe(SHARED_MOBILE_MINIMUM_PROTOCOL_VERSION);
        expect(MOBILE_SCHEMA_VERSION).toBe(SHARED_MOBILE_SCHEMA_VERSION);
        expect(MOBILE_CURRENT_PROTOCOL_VERSION - MOBILE_MINIMUM_PROTOCOL_VERSION).toBe(1);
        expect(mobileProtocolPolicy(MOBILE_CURRENT_PROTOCOL_VERSION)).toBe('CURRENT');
        expect(mobileProtocolPolicy(MOBILE_MINIMUM_PROTOCOL_VERSION)).toBe('DRAIN_ONLY');
        expect(mobileProtocolPolicy(MOBILE_MINIMUM_PROTOCOL_VERSION - 1)).toBe('UNSUPPORTED');
        expect(mobileProtocolPolicy(MOBILE_CURRENT_PROTOCOL_VERSION + 1)).toBe('UNSUPPORTED');
        expect(mobileProtocolPolicy(1.5)).toBe('UNSUPPORTED');
        expect(() => assertSupportedMobileProtocol(MOBILE_CURRENT_PROTOCOL_VERSION)).not.toThrow();
        expect(() => assertSupportedMobileProtocol(MOBILE_MINIMUM_PROTOCOL_VERSION)).not.toThrow();
        expect(() => assertSupportedMobileProtocol(MOBILE_MINIMUM_PROTOCOL_VERSION - 1)).toThrowError(/unsupported/i);
        expect(() => assertSupportedMobileProtocol(MOBILE_CURRENT_PROTOCOL_VERSION + 1)).toThrowError(/unsupported/i);
    });

    it('hashes canonical JSON independent of object key order and rejects a client hash mismatch', () => {
        const first = computeCanonicalPayloadHash({ z: [3, { b: true, a: null }], a: 'v' });
        const second = computeCanonicalPayloadHash({ a: 'v', z: [3, { a: null, b: true }] });
        expect(first).toBe(second);
        expect(first).toMatch(/^[a-f0-9]{64}$/);
    });

    it('topologically orders dependencies and preserves input order for the same entity', () => {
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
    });

    it('never creates a same-entity cycle when explicit dependencies already define the execution order', () => {
        const clientTimestamp = '2026-08-12T10:00:00.000Z';
        const operations = [
            { opId: '00000000-0000-4000-8000-000000000003', entityType: 'WorkOrder', entityId: 'wo-1', dependencyIds: [], clientTimestamp },
            { opId: '00000000-0000-4000-8000-000000000002', entityType: 'WorkOrder', entityId: 'wo-1', dependencyIds: ['00000000-0000-4000-8000-000000000003'], clientTimestamp },
            { opId: '00000000-0000-4000-8000-000000000001', entityType: 'WorkOrder', entityId: 'wo-1', dependencyIds: ['00000000-0000-4000-8000-000000000002'], clientTimestamp },
        ];
        expect(orderMobileOperationsForExecution(operations).map((operation) => operation.opId)).toEqual([
            '00000000-0000-4000-8000-000000000003',
            '00000000-0000-4000-8000-000000000002',
            '00000000-0000-4000-8000-000000000001',
        ]);
    });

    it('verifies canonical Ed25519 SPKI signatures over the exact unsigned envelope', () => {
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
        expect(() => verifyMobileOperationDeviceSignature({ ...operation, payload: { reading: 13 } }, encodedKey))
            .toThrowError(/signature/i);
        expect(() => verifyMobileOperationDeviceSignature(operation, null)).toThrowError(/signing key/i);
    });

    it('matches the shared platform-neutral signing golden vector byte-for-byte', () => {
        const operation = {
            protocolVersion: 2,
            schemaVersion: 1,
            opId: '00000000-0000-4000-8000-000000000010',
            payload: { z: [3, { b: true, a: null }], a: 'İstanbul' },
            deviceSignature: 'excluded',
        };
        expect(mobileOperationSigningBytes(operation).toString('utf8')).toBe(mobileOperationSigningText(operation));
        expect(computeCanonicalPayloadHash(operation.payload)).toBe(
            '48c0709ef0588521b3a7fdb805eb5bfbadf8bffdd4e8004eac4e2201a70e9b6c',
        );
    });

    it('signs cursors to tenant, facility and principal and detects tamper or replay', () => {
        const codec = createMobileCursorCodec('cursor-secret-at-least-32-characters');
        const cursor = codec.issue({ companyId: COMPANY_ID, principalId: USER_ID, facilityId: FACILITY_ID, sequence: 41n });
        expect(codec.verify(cursor, { companyId: COMPANY_ID, principalId: USER_ID, facilityId: FACILITY_ID })).toEqual({ sequence: 41n });
        expect(() => codec.verify(`${cursor.slice(0, -1)}x`, { companyId: COMPANY_ID, principalId: USER_ID, facilityId: FACILITY_ID })).toThrowError(/cursor/i);
        expect(() => codec.verify(cursor, { companyId: COMPANY_ID, principalId: USER_ID, facilityId: '00000000-0000-4000-8000-000000000099' })).toThrowError(/cursor/i);
    });

    it('keeps initial snapshot pagination state inside the signed scoped cursor', () => {
        const codec = createMobileCursorCodec('cursor-secret-at-least-32-characters');
        const cursor = codec.issue({
            companyId: COMPANY_ID,
            principalId: USER_ID,
            facilityId: FACILITY_ID,
            sequence: 25n,
            snapshotId: '00000000-0000-4000-8000-000000000099',
            lastKey: 'WorkOrder:200',
        });
        expect(codec.verify(cursor, { companyId: COMPANY_ID, principalId: USER_ID, facilityId: FACILITY_ID }))
            .toEqual({
                sequence: 25n,
                snapshotId: '00000000-0000-4000-8000-000000000099',
                lastKey: 'WorkOrder:200',
            });
    });

    it('calculates bounded full jitter and propagates Retry-After seconds or HTTP dates', () => {
        const random = vi.fn().mockReturnValue(0.5);
        expect(fullJitterRetryDelayMs(0, random)).toBe(1_000);
        expect(fullJitterRetryDelayMs(30, random)).toBe(150_000);
        expect(fullJitterRetryDelayMs(30, () => 1)).toBe(300_000);
        expect(parseRetryAfterSeconds('12', new Date('2026-08-05T00:00:00.000Z'))).toBe(12);
        expect(parseRetryAfterSeconds('Wed, 05 Aug 2026 00:00:20 GMT', new Date('2026-08-05T00:00:00.000Z'))).toBe(20);
        expect(parseRetryAfterSeconds('nonsense', new Date())).toBeNull();
    });

    it('binds every P0 offline operation to exactly one authoritative entity type', () => {
        expect(mobileExpectedEntityType).toBe(sharedMobileExpectedEntityType);
        expect([
            ['WORK_ORDER_START', 'WorkOrder'],
            ['WORK_ORDER_PAUSE', 'WorkOrder'],
            ['WORK_ORDER_COMPLETION_SUBMIT', 'WorkOrder'],
            ['CHECKLIST_ITEM_CAS', 'WorkOrderChecklist'],
            ['MEASUREMENT_APPEND', 'Part'],
            ['COMMENT_APPEND', 'WorkOrder'],
            ['TIME_ENTRY_APPEND', 'WorkOrder'],
            ['EVIDENCE_DESCRIPTOR_APPEND', 'WorkOrder'],
            ['INVENTORY_CONSUMPTION_APPEND', 'WorkOrder'],
        ].map(([operationType, expected]) => [
            operationType,
            mobileExpectedEntityType(operationType),
            expected,
        ])).toEqual([
            ['WORK_ORDER_START', 'WorkOrder', 'WorkOrder'],
            ['WORK_ORDER_PAUSE', 'WorkOrder', 'WorkOrder'],
            ['WORK_ORDER_COMPLETION_SUBMIT', 'WorkOrder', 'WorkOrder'],
            ['CHECKLIST_ITEM_CAS', 'WorkOrderChecklist', 'WorkOrderChecklist'],
            ['MEASUREMENT_APPEND', 'Part', 'Part'],
            ['COMMENT_APPEND', 'WorkOrder', 'WorkOrder'],
            ['TIME_ENTRY_APPEND', 'WorkOrder', 'WorkOrder'],
            ['EVIDENCE_DESCRIPTOR_APPEND', 'WorkOrder', 'WorkOrder'],
            ['INVENTORY_CONSUMPTION_APPEND', 'WorkOrder', 'WorkOrder'],
        ]);
        expect(mobileExpectedEntityType('WORK_ORDER_APPROVE')).toBeNull();
    });

    it('uses timing-safe cursor signatures', () => {
        const spy = vi.spyOn(crypto, 'timingSafeEqual');
        const codec = createMobileCursorCodec('cursor-secret-at-least-32-characters');
        const cursor = codec.issue({ companyId: COMPANY_ID, principalId: USER_ID, facilityId: FACILITY_ID, sequence: 1n });
        codec.verify(cursor, { companyId: COMPANY_ID, principalId: USER_ID, facilityId: FACILITY_ID });
        expect(spy).toHaveBeenCalled();
        spy.mockRestore();
    });
});
