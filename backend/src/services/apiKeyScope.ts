import crypto from 'crypto';

const FACILITY_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// Company.id is a String with a UUID default, but existing/imported tenants and
// the disposable release fixture may use bounded slug identifiers. The tenant
// token is authenticated by the per-tenant stored key hash; decoding it never
// grants access by itself.
const COMPANY_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const RAW_KEY_PATTERN = /^gemi_([A-Za-z0-9_-]+)_([0-9a-f]{64})$/;

export interface ApiKeyScopeDocument {
  version: 1;
  permissions: string[];
  facilityIds: string[];
}

export function normalizeApiKeyScope(value: unknown): ApiKeyScopeDocument {
  if (Array.isArray(value)) {
    return {
      version: 1,
      permissions: value.filter((item): item is string => typeof item === 'string'),
      // Legacy array-only keys predate facility scope. Fail closed until an
      // administrator assigns facilities or rotates the key.
      facilityIds: [],
    };
  }
  if (!value || typeof value !== 'object') return { version: 1, permissions: [], facilityIds: [] };
  const record = value as Record<string, unknown>;
  return {
    version: 1,
    permissions: Array.isArray(record.permissions)
      ? [...new Set(record.permissions.filter((item): item is string => typeof item === 'string'))]
      : [],
    facilityIds: Array.isArray(record.facilityIds)
      ? [...new Set(record.facilityIds.filter((item): item is string => typeof item === 'string' && FACILITY_ID_PATTERN.test(item)))]
      : [],
  };
}

export function createApiKeyMaterial(companyId: string): { rawKey: string; prefix: string } {
  if (!COMPANY_ID_PATTERN.test(companyId)) throw new Error('API key company scope is invalid');
  const tenantToken = Buffer.from(companyId, 'utf8').toString('base64url');
  const secret = crypto.randomBytes(32).toString('hex');
  const rawKey = `gemi_${tenantToken}_${secret}`;
  return { rawKey, prefix: `gemi_${tenantToken}_${secret.slice(0, 12)}` };
}

export function companyIdFromApiKey(rawKey: string): string | null {
  const match = RAW_KEY_PATTERN.exec(rawKey);
  if (!match) return null;
  try {
    const companyId = Buffer.from(match[1], 'base64url').toString('utf8');
    const canonical = Buffer.from(companyId, 'utf8').toString('base64url');
    return COMPANY_ID_PATTERN.test(companyId) && canonical === match[1] ? companyId : null;
  } catch {
    return null;
  }
}

export function prefixFromApiKey(rawKey: string): string | null {
  const match = RAW_KEY_PATTERN.exec(rawKey);
  return match ? `gemi_${match[1]}_${match[2].slice(0, 12)}` : null;
}
