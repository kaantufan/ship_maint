import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import * as schemas from './index.js';
import {
  buildCases,
  computeVerdicts,
  schemaResolver,
  type DifferentialSeed,
  type DifferentialVerdicts,
} from './__fixtures__/zod-differential/corpus.mjs';
import seedsJson from './__fixtures__/zod-differential/seeds.json';
import expectedJson from './__fixtures__/zod-differential/zod3-verdicts.json';

const seeds = seedsJson as DifferentialSeed[];
const expected = expectedJson as DifferentialVerdicts & { recordedWith: string };
const resolveSchema = schemaResolver(schemas);

const IDS = {
  companyId: '22222222-2222-4222-8222-222222222222',
  facilityId: '44444444-4444-4444-8444-444444444444',
  deviceId: '55555555-5555-4555-8555-555555555555',
  opId: '77777777-7777-4777-8777-777777777777',
};
const TIMESTAMP = '2026-08-04T12:30:45.123Z';

function withOwnProto<T extends object>(value: T, protoValue: unknown): T {
  const copy = { ...value };
  Object.defineProperty(copy, '__proto__', { value: protoValue, enumerable: true, writable: true, configurable: true });
  return copy;
}

describe('zod 4 migration differential contract', () => {
  it('reproduces every verdict and output the zod 3 contract produced for the recorded corpus', () => {
    const cases = buildCases(seeds);
    expect(cases).toHaveLength(expected.cases);

    const actual = computeVerdicts(cases, resolveSchema);
    if (process.env.UPDATE_MOBILE_CONTRACT_VERDICTS === '1') {
      // Only for an intentional, reviewed contract change; the diff is the review artifact.
      const target = fileURLToPath(new URL('./__fixtures__/zod-differential/zod3-verdicts.json', import.meta.url));
      writeFileSync(target, `${JSON.stringify({ recordedWith: expected.recordedWith, ...actual })}\n`);
      return;
    }

    const mismatches: string[] = [];
    for (let index = 0; index < cases.length && mismatches.length < 25; index += 1) {
      const want = expected.verdicts[index];
      const got = actual.verdicts[index];
      if (want !== got || expected.outputs[index] !== actual.outputs[index]) {
        mismatches.push(`${cases[index].schema} ${cases[index].label}: expected ${want}${expected.outputs[index] ?? ''}, got ${got}${actual.outputs[index] ?? ''}`);
      }
    }
    expect(mismatches).toEqual([]);
    expect(actual.verdicts).toBe(expected.verdicts);
    expect(actual.outputs).toEqual(expected.outputs);
  });

  it('exercises accepted and rejected inputs for every seeded schema', () => {
    const cases = buildCases(seeds);
    const seen = new Map<string, Set<string>>();
    cases.forEach((testCase, index) => {
      const verdicts = seen.get(testCase.schema) ?? new Set<string>();
      verdicts.add(expected.verdicts[index]);
      seen.set(testCase.schema, verdicts);
    });
    for (const [name, verdicts] of seen) {
      expect(resolveSchema(name), name).toBeDefined();
      expect(verdicts.has('0'), `${name} has rejected cases`).toBe(true);
      expect(verdicts.has('1') || verdicts.has('2'), `${name} has accepted cases`).toBe(true);
    }
    const exported = Object.entries(schemas)
      .filter(([, value]) => typeof (value as { safeParse?: unknown })?.safeParse === 'function')
      .map(([name]) => name);
    expect(exported.filter((name) => !seen.has(name))).toEqual([]);
  });
});

describe('zod 4 migration preserves legacy wire-format rules', () => {
  const push = {
    protocolVersion: 2,
    eventId: IDS.opId,
    eventType: 'RECORD_CHANGED',
  };

  it('keeps the any-hex 8-4-4-4-12 UUID rule instead of RFC 9562 version/variant checks', () => {
    for (const eventId of ['11111111-1111-1111-1111-111111111111', 'ABCDEF01-2345-6789-ABCD-EF0123456789']) {
      expect(schemas.MobilePushPayloadSchema.safeParse({ ...push, eventId }).success).toBe(true);
    }
    for (const eventId of ['11111111-1111-4111-8111-11111111111', '{11111111-1111-4111-8111-111111111111}', ` ${IDS.opId}`]) {
      expect(schemas.MobilePushPayloadSchema.safeParse({ ...push, eventId }).success).toBe(false);
    }
  });

  it('keeps the zod 3 email pattern for principal and support emails', () => {
    const email = schemas.MobileAccountSupportSchema.shape.email;
    for (const value of ['support@example.com', "o'neil@example.com", 'a+b@example.co']) {
      expect(email.safeParse(value).success).toBe(true);
    }
    for (const value of ['.a@example.com', 'a..b@example.com', 'a.@example.com', 'a@b', 'Support@example.com', ' support@example.com']) {
      expect(email.safeParse(value).success).toBe(false);
    }
  });

  it('validates URLs without trimming or rewriting the value', () => {
    const url = schemas.MobileAccountSupportSchema.shape.url;
    expect(url.parse('https://support.example.com/help')).toBe('https://support.example.com/help');
    for (const value of [' https://support.example.com/', 'https://support.example.com/\n', 'https://exa\tmple.com/', 'http:example.com']) {
      expect(url.safeParse(value).success).toBe(false);
    }

    const intent = {
      uploadId: 'upload-1',
      expiresAt: '2026-08-04T12:30:45Z',
      parts: [{ partNumber: 1, url: 'https://uploads.example.com/1' }],
    };
    expect(schemas.MobileMultipartIntentSchema.safeParse(intent).success).toBe(true);
    for (const partUrl of [' https://uploads.example.com/1', 'http://uploads.example.com/1', 'not a url']) {
      expect(schemas.MobileMultipartIntentSchema.safeParse({ ...intent, parts: [{ partNumber: 1, url: partUrl }] }).success).toBe(false);
    }
    const tabbed = schemas.MobileMultipartIntentSchema.parse({ ...intent, parts: [{ partNumber: 1, url: 'https://uploads.example.com/\t1' }] });
    expect(tabbed.parts[0].url).toBe('https://uploads.example.com/\t1');
  });

  it('keeps the zod 3 offset datetime rule for multipart expiry', () => {
    const intent = (expiresAt: string) => ({ uploadId: 'upload-1', expiresAt, parts: [{ partNumber: 1, url: 'https://uploads.example.com/1' }] });
    for (const value of ['2026-08-04T12:30Z', '2026-08-04T12:30:45+0300', '2026-08-04T12:30:45+99:99', '2024-02-29T00:00:00.123456789Z']) {
      expect(schemas.MobileMultipartIntentSchema.safeParse(intent(value)).success, value).toBe(true);
    }
    for (const value of ['2026-08-04T12:30:45', '2026-02-29T00:00:00Z', '2026-08-04 12:30:45Z', '2026-08-04T24:00:00Z', '2026-08-04']) {
      expect(schemas.MobileMultipartIntentSchema.safeParse(intent(value)).success, value).toBe(false);
    }
  });

  it('accepts integral values beyond the safe-integer range only where the contract never bounded them', () => {
    const token = { accessToken: 'access', refreshToken: 'refresh', tokenType: 'Bearer', expiresInSeconds: 1e21 };
    expect(schemas.MobileTokenResponseSchema.safeParse(token).success).toBe(true);
    expect(schemas.MobileTokenResponseSchema.safeParse({ ...token, expiresInSeconds: 1.5 }).success).toBe(false);
    expect(schemas.MobileTokenResponseSchema.safeParse({ ...token, expiresInSeconds: Infinity }).success).toBe(false);
    expect(schemas.MobileTokenResponseSchema.safeParse({ ...token, expiresInSeconds: Number.NaN }).success).toBe(false);
    expect(schemas.MobilePushPayloadSchema.safeParse({ ...push, protocolVersion: 2 ** 31 }).success).toBe(false);
  });

  it('still validates an own __proto__ record entry before dropping it', () => {
    const manifest = {
      protocolVersion: 2,
      schemaVersion: 1,
      companyId: IDS.companyId,
      facilityId: IDS.facilityId,
      sector: 'DEFAULT',
      capabilities: { workOrders: true },
      terminology: { asset: 'Asset' },
      authzVersion: 1,
      issuedAt: TIMESTAMP,
    };
    const hostile = { ...manifest, capabilities: withOwnProto(manifest.capabilities, { polluted: true }) };
    const hostileResult = schemas.FacilityCapabilityManifestSchema.safeParse(hostile);
    expect(hostileResult.success).toBe(false);
    if (!hostileResult.success) {
      expect(hostileResult.error.issues.map((issue) => issue.path)).toEqual([['capabilities', '__proto__']]);
    }

    const benign = schemas.FacilityCapabilityManifestSchema.parse({ ...manifest, capabilities: withOwnProto(manifest.capabilities, true) });
    expect(Object.keys(benign.capabilities)).toEqual(['workOrders']);
    expect(Object.getPrototypeOf(benign.capabilities)).toBe(Object.prototype);

    const payloadEnvelope = schemas.CanonicalApiErrorSchema.parse({
      error: { code: 'VALIDATION_ERROR', message: 'Invalid input', details: withOwnProto({ field: 'x' }, { polluted: true }) },
    });
    expect(Object.keys(payloadEnvelope.error.details ?? {})).toEqual(['field']);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('keeps unknown-key rejection and the issue codes and paths consumers rely on', () => {
    const unknown = schemas.MobileRealtimeRevocationEnvelopeSchema.safeParse({ cause: 'DEVICE_REVOKED', extra: true });
    expect(unknown.success).toBe(false);
    if (!unknown.success) {
      expect(unknown.error.issues).toEqual([expect.objectContaining({ code: 'unrecognized_keys', keys: ['extra'], path: [] })]);
    }

    const nested = schemas.MobilePushPayloadSchema.safeParse({ ...push, deepLinkHint: { target: 'WORK_ORDER', recordId: IDS.opId, extra: 1 } });
    expect(nested.success).toBe(false);
    if (!nested.success) {
      expect(nested.error.issues).toEqual([expect.objectContaining({ code: 'unrecognized_keys', path: ['deepLinkHint'] })]);
    }

    const subscription = schemas.MobileRealtimeSubscriptionSchema.safeParse({ facilityId: IDS.facilityId, topic: 'WORK_ORDER' });
    expect(subscription.success).toBe(false);
    if (!subscription.success) {
      expect(subscription.error.issues).toEqual([expect.objectContaining({
        code: 'custom',
        path: ['recordId'],
        message: 'Work-order subscriptions require a record ID',
      })]);
    }

    // Strict-key failures are non-aborting, so object refinements still report alongside them as under zod 3.
    const both = schemas.MobileRealtimeSubscriptionSchema.safeParse({ facilityId: IDS.facilityId, topic: 'WORK_ORDER', extra: true });
    expect(both.success).toBe(false);
    if (!both.success) {
      expect(both.error.issues.map((issue) => [issue.code, issue.path])).toEqual([
        ['unrecognized_keys', []],
        ['custom', ['recordId']],
      ]);
    }
  });

  it('keeps query coercion and defaults', () => {
    expect(schemas.MobileFieldListQuerySchema.parse({ facilityId: IDS.facilityId })).toEqual({ facilityId: IDS.facilityId, limit: 20 });
    expect(schemas.MobileFieldListQuerySchema.parse({ facilityId: IDS.facilityId, limit: '50' }).limit).toBe(50);
    expect(schemas.MobileFieldListQuerySchema.safeParse({ facilityId: IDS.facilityId, limit: '051' }).success).toBe(false);
    expect(schemas.MobileAssetSearchQuerySchema.parse({ facilityId: IDS.facilityId, query: '  pump ' }))
      .toEqual({ facilityId: IDS.facilityId, query: 'pump', limit: 20 });
    expect(schemas.MobileSyncChangesRequestSchema.parse({ limit: '200' })).toEqual({ limit: 200 });
    expect(schemas.MobileSyncChangesRequestSchema.parse({})).toEqual({});
    expect(schemas.MobileSyncChangesRequestSchema.safeParse({ limit: '201' }).success).toBe(false);
  });
});
