import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockNext, createMockReq, createMockRes } from '../__tests__/helpers';

const mocks = vi.hoisted(() => ({
  db: {
    apiKey: { findFirst: vi.fn(), update: vi.fn().mockResolvedValue({}), count: vi.fn(), create: vi.fn() },
    facility: { findMany: vi.fn() },
  },
  canUseFeature: vi.fn().mockResolvedValue(true),
}));

vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: () => mocks.db }));
vi.mock('../services/planService', () => ({ planService: { canUseFeature: mocks.canUseFeature } }));
vi.mock('./auth', () => ({ authenticate: (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock('./requireRole', () => ({ requireRole: () => (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock('../config/logger', () => ({ default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));

import { authenticateApiKey } from './apiKeyAuth';
import { createApiKeyMaterial } from '../services/apiKeyScope';
import apiKeysRouter from '../routes/apiKeys';

const companyId = '11111111-1111-4111-8111-111111111111';
const company = {
  id: companyId, name: 'TestCo', isActive: true, status: 'active',
  subscriptionEndDate: null, trialEndsAt: null, plan: 'enterprise', features: {},
};

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

async function authenticate(rawKey: string, keyHash: string, id: string) {
  mocks.db.apiKey.findFirst.mockResolvedValue({
    id, prefix: 'ignored', keyHash, companyId, name: 'Key', rateLimit: 1000, expiresAt: null,
    permissions: { version: 1, permissions: ['read:facilities'], facilityIds: [] }, company,
  });
  const req = createMockReq({ headers: { authorization: `Bearer ${rawKey}` } });
  const res = createMockRes();
  const { next } = createMockNext();
  await authenticateApiKey(req, res as never, next);
  return { req, res, next };
}

type CreateHandler = (req: unknown, res: { status: (c: number) => unknown; json: (b: unknown) => unknown }) => Promise<void>;

/** Runs the real POST /api-keys handler and returns the raw key plus the hash it would persist. */
async function createKeyViaRoute(): Promise<{ rawKey: string; keyHash: string }> {
  const facilityId = '22222222-2222-4222-8222-222222222222';
  mocks.db.apiKey.count.mockResolvedValue(0);
  mocks.db.facility.findMany.mockResolvedValue([{ id: facilityId }]);
  mocks.db.apiKey.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    id: 'created', name: data.name, prefix: data.prefix, permissions: data.permissions,
    expiresAt: null, rateLimit: 1000, createdAt: new Date(),
  }));
  const layer = (apiKeysRouter as unknown as { stack: Array<{ route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: CreateHandler }> } }> })
    .stack.find((l) => l.route?.path === '/' && l.route.methods.post);
  const handler = layer!.route!.stack.at(-1)!.handle;
  let body: { data: { key: string } } | undefined;
  const res = { status: () => res, json: (b: unknown) => { body = b as typeof body; return res; } };
  await handler({ user: { companyId }, body: { name: 'K', permissions: ['read:facilities'], facilityIds: [facilityId], expiresAt: '2099-01-01T00:00:00Z' } }, res);
  if (!body?.data) throw new Error(`create failed: ${JSON.stringify(body)}`);
  return { rawKey: body!.data.key, keyHash: mocks.db.apiKey.create.mock.calls[0][0].data.keyHash };
}

describe('API key verification', () => {
  beforeEach(() => vi.clearAllMocks());

  it('authenticates a new-format (sha256) key', async () => {
    const { rawKey } = createApiKeyMaterial(companyId);
    const { next } = await authenticate(rawKey, sha256Hex(rawKey), 'ak-new-ok');
    expect(next).toHaveBeenCalled();
  });

  it('rejects a new-format key that differs only after byte 72 (bcrypt truncation window)', async () => {
    const { rawKey } = createApiKeyMaterial(companyId);
    const tampered = rawKey.slice(0, -1) + (rawKey.endsWith('0') ? '1' : '0');
    expect(tampered.slice(0, 72)).toBe(rawKey.slice(0, 72));
    const { res, next } = await authenticate(tampered, sha256Hex(rawKey), 'ak-new-tail');
    expect(res.statusCode).toBe(401);
    expect(res.body.error.code).toBe('API_KEY_INVALID');
    expect(next).not.toHaveBeenCalled();
  });

  it('a key created through POST /api-keys is rejected when it differs only after byte 72', async () => {
    const { rawKey, keyHash } = await createKeyViaRoute();
    const ok = await authenticate(rawKey, keyHash, 'ak-created-ok');
    expect(ok.next).toHaveBeenCalled();
    const tampered = rawKey.slice(0, -1) + (rawKey.endsWith('0') ? '1' : '0');
    const bad = await authenticate(tampered, keyHash, 'ak-created-tail');
    expect(bad.res.statusCode).toBe(401);
    expect(bad.next).not.toHaveBeenCalled();
    expect(keyHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('still authenticates a legacy bcrypt-hashed key', async () => {
    const { rawKey } = createApiKeyMaterial(companyId);
    const legacyHash = await bcrypt.hash(rawKey, 4);
    expect(legacyHash.startsWith('$2')).toBe(true);
    const { next } = await authenticate(rawKey, legacyHash, 'ak-legacy-ok');
    expect(next).toHaveBeenCalled();
  });

  it('rejects a wrong key against a legacy bcrypt hash', async () => {
    const { rawKey } = createApiKeyMaterial(companyId);
    const other = createApiKeyMaterial(companyId).rawKey;
    const { res, next } = await authenticate(other, await bcrypt.hash(rawKey, 4), 'ak-legacy-bad');
    expect(res.statusCode).toBe(401);
    expect(next).not.toHaveBeenCalled();
  });
});
