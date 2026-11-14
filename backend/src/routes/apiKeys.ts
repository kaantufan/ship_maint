import { Router, Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import { createRateLimitStore } from '../middleware/redisRateLimitStore';
import { validationResult } from 'express-validator';
import type { ApiKey } from '@prisma/client';
import { getTenantPrisma, type TenantPrismaClient } from '../config/tenantPrisma';
import { authenticate } from '../middleware/auth';
import { requireRole } from '../middleware/requireRole';
import { planService } from '../services/planService';
import { API_PERMISSIONS } from '../middleware/apiKeyAuth';
import { hashApiKey } from '../utils/apiKeyHash';
import { createApiKeyMaterial, normalizeApiKeyScope, type ApiKeyScopeDocument } from '../services/apiKeyScope';
import logger from '../config/logger';
import { validateApiKeyCreate } from '../middleware/validators';

const router = Router();
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type FacilityLookupDb = Pick<TenantPrismaClient, 'facility'>;
type PublicApiKeyRecord = Pick<ApiKey, 'permissions'>;

const apiKeyLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  store: createRateLimitStore('api-keys'),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: { code: 'RATE_LIMIT_EXCEEDED', message: 'Too many API key operations. Please try again later.' } },
});

function reject(res: Response, status: number, code: string, message: string): void {
  res.status(status).json({ error: { code, message } });
}

function expiration(value: unknown): Date | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const parsed = new Date(String(value));
  return Number.isFinite(parsed.getTime()) ? parsed : undefined;
}

function validatedPermissions(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const permissions = value.filter((permission): permission is string => typeof permission === 'string');
  if (permissions.length !== value.length) return null;
  const unique = [...new Set(permissions)];
  if (unique.some((permission) => !API_PERMISSIONS.some((allowed) => allowed === permission))) return null;
  return unique;
}

async function validatedFacilityIds(db: FacilityLookupDb, value: unknown): Promise<string[] | null> {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100) return null;
  const validIds = value.filter((id): id is string => typeof id === 'string' && UUID_PATTERN.test(id));
  if (validIds.length !== value.length) return null;
  const ids = [...new Set(validIds)];
  const facilities = await db.facility.findMany({
    where: { id: { in: ids }, isActive: true, deletedAt: null },
    select: { id: true },
  });
  return facilities.length === ids.length ? ids : null;
}

function publicKey<T extends PublicApiKeyRecord>(key: T) {
  const { permissions, ...rest } = key;
  const scope = normalizeApiKeyScope(permissions);
  return { ...rest, permissions: scope.permissions, facilityIds: scope.facilityIds };
}

router.use(authenticate, requireRole('ADMIN'));
router.use(async (req: Request, res: Response, next) => {
  try {
    if (!(await planService.canUseFeature(req.user!.companyId, 'apiAccess'))) {
      reject(res, 403, 'API_ACCESS_UNAVAILABLE', 'API access is not available in your current plan');
      return;
    }
    next();
  } catch (error) {
    next(error);
  }
});

router.get('/', async (req: Request, res: Response) => {
  try {
    const db = getTenantPrisma(req.user!.companyId);
    const keys = await db.apiKey.findMany({
      select: {
        id: true, name: true, prefix: true, permissions: true, lastUsedAt: true,
        expiresAt: true, isActive: true, rateLimit: true, createdAt: true, updatedAt: true,
      },
      orderBy: { createdAt: 'desc' },
    });
    res.json({ success: true, data: keys.map(publicKey) });
  } catch (error) {
    logger.error('Failed to list API keys', { error });
    reject(res, 500, 'API_KEY_LIST_FAILED', 'Could not list API keys');
  }
});

router.post('/', apiKeyLimiter, ...validateApiKeyCreate, async (req: Request, res: Response) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      reject(res, 400, 'API_KEY_INPUT_INVALID', errors.array()[0].msg);
      return;
    }
    const db = getTenantPrisma(req.user!.companyId);
    const permissions = validatedPermissions(req.body.permissions);
    const facilityIds = await validatedFacilityIds(db, req.body.facilityIds);
    const expiresAt = expiration(req.body.expiresAt);
    if (!permissions) return reject(res, 400, 'API_KEY_SCOPE_INVALID', 'At least one valid permission is required');
    if (!facilityIds) return reject(res, 400, 'API_KEY_FACILITY_SCOPE_INVALID', 'At least one active tenant facility is required');
    if (expiresAt === undefined || (expiresAt && expiresAt.getTime() <= Date.now())) {
      return reject(res, 400, 'API_KEY_EXPIRATION_INVALID', 'expiresAt must be a future ISO date');
    }
    if (await db.apiKey.count({ where: { isActive: true } }) >= 10) {
      return reject(res, 409, 'API_KEY_LIMIT_REACHED', 'Maximum 10 active API keys can be created');
    }

    const { rawKey, prefix } = createApiKeyMaterial(req.user!.companyId);
    const keyHash = hashApiKey(rawKey);
    const scope: ApiKeyScopeDocument = { version: 1, permissions, facilityIds };
    const created = await db.apiKey.create({
      data: {
        name: String(req.body.name).trim(), keyHash, prefix, permissions: scope,
        expiresAt, rateLimit: Math.max(1, Math.min(10_000, Number(req.body.rateLimit) || 1000)),
        companyId: req.user!.companyId,
      },
      select: { id: true, name: true, prefix: true, permissions: true, expiresAt: true, rateLimit: true, createdAt: true },
    });
    logger.info('API key created', { keyId: created.id, companyId: req.user!.companyId, permissionCount: permissions.length, facilityCount: facilityIds.length });
    res.status(201).json({
      success: true,
      data: { ...publicKey(created), key: rawKey },
      warning: 'This API key will not be shown again. Store it in a safe place.',
    });
  } catch (error) {
    logger.error('Failed to create API key', { error });
    reject(res, 500, 'API_KEY_CREATE_FAILED', 'Could not create API key');
  }
});

router.put('/:id', async (req: Request, res: Response) => {
  try {
    const db = getTenantPrisma(req.user!.companyId);
    const existing = await db.apiKey.findFirst({ where: { id: req.params.id } });
    if (!existing) return reject(res, 404, 'API_KEY_NOT_FOUND', 'API key not found');
    const current = normalizeApiKeyScope(existing.permissions);
    const updateData: Record<string, unknown> = {};
    if (req.body.name !== undefined) {
      const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';
      if (!name || name.length > 100) return reject(res, 400, 'API_KEY_INPUT_INVALID', 'name must be between 1 and 100 characters');
      updateData.name = name;
    }
    const permissions = req.body.permissions === undefined ? current.permissions : validatedPermissions(req.body.permissions);
    const facilityIds = req.body.facilityIds === undefined ? current.facilityIds : await validatedFacilityIds(db, req.body.facilityIds);
    if (!permissions) return reject(res, 400, 'API_KEY_SCOPE_INVALID', 'At least one valid permission is required');
    if (!facilityIds) return reject(res, 400, 'API_KEY_FACILITY_SCOPE_INVALID', 'At least one active tenant facility is required');
    if (req.body.permissions !== undefined || req.body.facilityIds !== undefined) updateData.permissions = { version: 1, permissions, facilityIds };
    if (req.body.rateLimit !== undefined) {
      const rate = Number(req.body.rateLimit);
      if (!Number.isInteger(rate) || rate < 1 || rate > 10_000) return reject(res, 400, 'API_KEY_RATE_LIMIT_INVALID', 'rateLimit must be between 1 and 10000');
      updateData.rateLimit = rate;
    }
    if (req.body.expiresAt !== undefined) {
      const expiresAt = expiration(req.body.expiresAt);
      if (expiresAt === undefined || (expiresAt && expiresAt.getTime() <= Date.now())) return reject(res, 400, 'API_KEY_EXPIRATION_INVALID', 'expiresAt must be null or a future ISO date');
      updateData.expiresAt = expiresAt;
    }
    const updated = await db.apiKey.update({
      where: { id: req.params.id }, data: updateData,
      select: { id: true, name: true, prefix: true, permissions: true, expiresAt: true, rateLimit: true, isActive: true, lastUsedAt: true, updatedAt: true },
    });
    res.json({ success: true, data: publicKey(updated) });
  } catch (error) {
    logger.error('Failed to update API key', { error });
    reject(res, 500, 'API_KEY_UPDATE_FAILED', 'Could not update API key');
  }
});

router.post('/:id/rotate', apiKeyLimiter, async (req: Request, res: Response) => {
  try {
    const db = getTenantPrisma(req.user!.companyId);
    const existing = await db.apiKey.findFirst({ where: { id: req.params.id, isActive: true } });
    if (!existing) return reject(res, 404, 'API_KEY_NOT_FOUND', 'Active API key not found');
    const scope = normalizeApiKeyScope(existing.permissions);
    if (scope.permissions.length === 0 || scope.facilityIds.length === 0) {
      return reject(res, 409, 'API_KEY_SCOPE_MIGRATION_REQUIRED', 'Assign permissions and facilities before rotating this legacy key');
    }
    const { rawKey, prefix } = createApiKeyMaterial(req.user!.companyId);
    const keyHash = hashApiKey(rawKey);
    const updated = await db.apiKey.update({
      where: { id: req.params.id },
      data: { keyHash, prefix, lastUsedAt: null },
      select: { id: true, name: true, prefix: true, permissions: true, expiresAt: true, rateLimit: true, isActive: true, updatedAt: true },
    });
    logger.info('API key rotated', { keyId: updated.id, companyId: req.user!.companyId });
    res.json({ success: true, data: { ...publicKey(updated), key: rawKey }, warning: 'This replacement API key will not be shown again.' });
  } catch (error) {
    logger.error('Failed to rotate API key', { error });
    reject(res, 500, 'API_KEY_ROTATE_FAILED', 'Could not rotate API key');
  }
});

router.delete('/:id', async (req: Request, res: Response) => {
  try {
    const db = getTenantPrisma(req.user!.companyId);
    const existing = await db.apiKey.findFirst({ where: { id: req.params.id } });
    if (!existing) return reject(res, 404, 'API_KEY_NOT_FOUND', 'API key not found');
    await db.apiKey.update({ where: { id: req.params.id }, data: { isActive: false } });
    logger.info('API key revoked', { keyId: req.params.id, companyId: req.user!.companyId });
    res.json({ success: true, message: 'API key revoked' });
  } catch (error) {
    logger.error('Failed to revoke API key', { error });
    reject(res, 500, 'API_KEY_REVOKE_FAILED', 'Could not revoke API key');
  }
});

router.get('/:id/usage', async (req: Request, res: Response) => {
  try {
    const db = getTenantPrisma(req.user!.companyId);
    const key = await db.apiKey.findFirst({
      where: { id: req.params.id },
      select: { id: true, name: true, prefix: true, lastUsedAt: true, rateLimit: true, createdAt: true },
    });
    if (!key) return reject(res, 404, 'API_KEY_NOT_FOUND', 'API key not found');
    res.json({ success: true, data: { key, usage: [], totalRequests: null }, warning: 'Durable API usage analytics are not enabled.' });
  } catch (error) {
    logger.error('Failed to get API key usage', { error });
    reject(res, 500, 'API_KEY_USAGE_FAILED', 'Could not retrieve usage data');
  }
});

export default router;
