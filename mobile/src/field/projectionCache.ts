import { sha256 } from '@noble/hashes/sha256';
import {
  MobileAssetDetailSchema,
  MobileAssetListResponseSchema,
  MobileFieldRequestListResponseSchema,
  MobileFieldRequestSchema,
  MobileInboxResponseSchema,
} from '@neryth/shared/mobile';

import { MobileTransportError } from '@/api/client';
import type { SqlDatabase } from '@/db/types';

export type FieldProjectionRole =
  | 'SUPER_ADMIN'
  | 'ADMIN'
  | 'MANAGER'
  | 'TECHNICIAN'
  | 'VIEWER'
  | 'REQUESTER';

export type FieldProjectionKind = 'REQUESTS' | 'REQUEST_DETAIL' | 'ASSETS' | 'ASSET_DETAIL' | 'INBOX';
export type FieldProjectionStatus = 'FRESH' | 'STALE' | 'NONE' | 'FORBIDDEN';

export type FieldProjectionScope = {
  companyId: string;
  principalId: string;
  authzVersion: number;
  authorizationRevision: string;
  facilityId: string;
  deviceId: string;
  role: FieldProjectionRole;
  capabilities: Readonly<Record<string, boolean>>;
};

export type FieldProjectionResult<T> =
  | { state: 'FRESH' | 'STALE'; data: T; cachedAt: string }
  | { state: 'NONE' | 'FORBIDDEN'; data: null; cachedAt: null };

export type FieldProjectionStorage = Readonly<{
  database: SqlDatabase | null;
  identity: unknown;
}>;

type ProjectionRow = {
  schema_version: number;
  payload_json: string;
  payload_hash: string;
  cached_at: string;
  invalidated_at: string | null;
};

type ResolveInput = {
  authorized: boolean;
  mode: 'ONLINE' | 'OFFLINE';
  scope: FieldProjectionScope;
  kind: FieldProjectionKind;
  query: unknown;
  fetch?: () => Promise<unknown>;
  isCurrent: (storageIdentity: unknown) => boolean;
};

const FIELD_PROJECTION_SCHEMA_VERSION = 1;

export class FieldProjectionSecurityError extends Error {
  readonly code = 'MOBILE_FIELD_PROJECTION_FORBIDDEN';

  constructor() {
    super('Field projection violated the local authorization allowlist');
    this.name = 'FieldProjectionSecurityError';
  }
}

export class FieldProjectionAuthorizationChangedError extends Error {
  readonly code = 'MOBILE_AUTHORIZATION_CHANGED';

  constructor() {
    super('Field projection authorization or vault identity changed');
    this.name = 'FieldProjectionAuthorizationChangedError';
  }
}

function utf8Sha256(value: string): string {
  return Array.from(sha256(new TextEncoder().encode(value)), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
}

export function canonicalFieldQueryHash(query: unknown): string {
  return utf8Sha256(canonicalJson(query));
}

export function canonicalFieldCapabilityFingerprint(scope: FieldProjectionScope): string {
  return utf8Sha256(canonicalJson({
    authorizationRevision: scope.authorizationRevision,
    deviceId: scope.deviceId,
    role: scope.role,
    capabilities: scope.capabilities,
  }));
}

export function fieldAuthorizationFingerprint(scope: FieldProjectionScope): string {
  return canonicalJson({
    companyId: scope.companyId,
    principalId: scope.principalId,
    authzVersion: scope.authzVersion,
    authorizationRevision: scope.authorizationRevision,
    facilityId: scope.facilityId,
    deviceId: scope.deviceId,
    role: scope.role,
    capabilityFingerprint: canonicalFieldCapabilityFingerprint(scope),
  });
}

function parseProjection(kind: FieldProjectionKind, value: unknown): unknown {
  switch (kind) {
    case 'REQUESTS': return MobileFieldRequestListResponseSchema.parse(value);
    case 'REQUEST_DETAIL': return MobileFieldRequestSchema.parse(value);
    case 'ASSETS': return MobileAssetListResponseSchema.parse(value);
    case 'ASSET_DETAIL': return MobileAssetDetailSchema.parse(value);
    case 'INBOX': return MobileInboxResponseSchema.parse(value);
  }
}

function redactProjection(kind: FieldProjectionKind, value: unknown, role: FieldProjectionRole): unknown {
  const parsed = parseProjection(kind, value);
  if (kind !== 'INBOX') return parsed;
  const inbox = parsed as ReturnType<typeof MobileInboxResponseSchema.parse>;
  if (role === 'REQUESTER' && inbox.items.some((item) => item.kind === 'WORK_ORDER')) {
    throw new FieldProjectionSecurityError();
  }
  return {
    items: inbox.items
      .map((item) => role === 'REQUESTER' || role === 'VIEWER'
        ? { ...item, allowedActions: [] }
        : item),
  };
}

function scopeParameters(scope: FieldProjectionScope, kind: FieldProjectionKind, queryHash: string) {
  return [
    scope.companyId,
    scope.principalId,
    scope.authzVersion,
    scope.facilityId,
    scope.deviceId,
    scope.role,
    canonicalFieldCapabilityFingerprint(scope),
    kind,
    queryHash,
  ] as const;
}

export class FieldProjectionCache {
  private readonly wallNow: () => number;

  constructor(private readonly dependencies: {
    captureStorage: () => FieldProjectionStorage;
    wallNow?: () => number;
    beforePersistenceCheck?: () => Promise<void>;
  }) {
    this.wallNow = dependencies.wallNow ?? Date.now;
  }

  async resolve<T = unknown>(input: ResolveInput): Promise<FieldProjectionResult<T>> {
    if (!input.authorized) return { state: 'FORBIDDEN', data: null, cachedAt: null };
    const storage = this.dependencies.captureStorage();
    this.assertCurrent(input, storage.identity);
    if (input.mode === 'OFFLINE') {
      await this.withCurrentMutation(storage.database, input, storage.identity, async (database) => {
        await this.retireStaleAuthorityPartitions(database, input, storage.identity);
      });
      return this.read<T>(storage.database, storage.identity, input);
    }
    if (!input.fetch) throw new TypeError('Online field projection requires a fetcher');
    try {
      const fetched = await input.fetch();
      const redacted = redactProjection(input.kind, fetched, input.scope.role);
      await this.dependencies.beforePersistenceCheck?.();
      this.assertCurrent(input, storage.identity);
      const cachedAt = new Date(this.wallNow()).toISOString();
      await this.withCurrentMutation(storage.database, input, storage.identity, async (database) => {
        await this.retireStaleAuthorityPartitions(database, input, storage.identity);
        await this.persist(database, storage.identity, { ...input, value: redacted, cachedAt });
      });
      this.assertCurrent(input, storage.identity);
      return { state: 'FRESH', data: redacted as T, cachedAt };
    } catch (error) {
      if (!(error instanceof MobileTransportError)) throw error;
      this.assertCurrent(input, storage.identity);
      await this.withCurrentMutation(storage.database, input, storage.identity, async (database) => {
        await this.retireStaleAuthorityPartitions(database, input, storage.identity);
      });
      return this.read<T>(storage.database, storage.identity, input);
    }
  }

  private assertCurrent(input: ResolveInput, storageIdentity: unknown): void {
    if (!input.isCurrent(storageIdentity)) throw new FieldProjectionAuthorizationChangedError();
  }

  private async withCurrentMutation(
    database: SqlDatabase | null,
    input: ResolveInput,
    storageIdentity: unknown,
    task: (transaction: SqlDatabase) => Promise<void>,
  ): Promise<void> {
    this.assertCurrent(input, storageIdentity);
    if (!database) return;
    await database.withExclusiveTransactionAsync(async (transaction) => {
      this.assertCurrent(input, storageIdentity);
      await task(transaction);
      this.assertCurrent(input, storageIdentity);
    });
    this.assertCurrent(input, storageIdentity);
  }

  private async retireStaleAuthorityPartitions(
    database: SqlDatabase,
    input: ResolveInput,
    storageIdentity: unknown,
  ): Promise<void> {
    this.assertCurrent(input, storageIdentity);
    const invalidatedAt = new Date(this.wallNow()).toISOString();
    await database.runAsync(
      `UPDATE field_projection_cache
       SET invalidated_at=?,invalidation_reason=?
       WHERE invalidated_at IS NULL AND (
         company_id<>? OR principal_id<>? OR (
           company_id=? AND principal_id=? AND (
             authz_version<>? OR device_id<>? OR role<>?
             OR (facility_id=? AND capability_fingerprint<>?)
           )
         )
       )`,
      invalidatedAt,
      'FIELD_PROJECTION_AUTHORITY_RETIRED',
      input.scope.companyId,
      input.scope.principalId,
      input.scope.companyId,
      input.scope.principalId,
      input.scope.authzVersion,
      input.scope.deviceId,
      input.scope.role,
      input.scope.facilityId,
      canonicalFieldCapabilityFingerprint(input.scope),
    );
    this.assertCurrent(input, storageIdentity);
  }

  private async persist(
    database: SqlDatabase,
    storageIdentity: unknown,
    input: ResolveInput & { value: unknown; cachedAt: string },
  ): Promise<void> {
    const queryHash = canonicalFieldQueryHash(input.query);
    const payloadJson = canonicalJson(input.value);
    const payloadHash = utf8Sha256(payloadJson);
    this.assertCurrent(input, storageIdentity);
    await database.runAsync(
      `INSERT INTO field_projection_cache(
         company_id,principal_id,authz_version,facility_id,device_id,role,
         capability_fingerprint,projection_kind,query_hash,schema_version,
         payload_json,payload_hash,cached_at,invalidated_at,invalidation_reason
       ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,NULL,NULL)
       ON CONFLICT(
         company_id,principal_id,authz_version,facility_id,device_id,role,
         capability_fingerprint,projection_kind,query_hash
       ) DO UPDATE SET schema_version=excluded.schema_version,payload_json=excluded.payload_json,
         payload_hash=excluded.payload_hash,cached_at=excluded.cached_at
       WHERE field_projection_cache.invalidated_at IS NULL`,
      ...scopeParameters(input.scope, input.kind, queryHash),
      FIELD_PROJECTION_SCHEMA_VERSION,
      payloadJson,
      payloadHash,
      input.cachedAt,
    );
    this.assertCurrent(input, storageIdentity);
  }

  private async read<T>(
    database: SqlDatabase | null,
    storageIdentity: unknown,
    input: ResolveInput,
  ): Promise<FieldProjectionResult<T>> {
    if (!database) {
      this.assertCurrent(input, storageIdentity);
      return { state: 'NONE', data: null, cachedAt: null };
    }
    const queryHash = canonicalFieldQueryHash(input.query);
    const row = await database.getFirstAsync<ProjectionRow>(
      `SELECT schema_version,payload_json,payload_hash,cached_at,invalidated_at
       FROM field_projection_cache
       WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=?
         AND device_id=? AND role=? AND capability_fingerprint=? AND projection_kind=? AND query_hash=?`,
      ...scopeParameters(input.scope, input.kind, queryHash),
    );
    if (!row || row.invalidated_at) {
      this.assertCurrent(input, storageIdentity);
      return { state: 'NONE', data: null, cachedAt: null };
    }
    let parsed: unknown;
    try {
      if (row.schema_version !== FIELD_PROJECTION_SCHEMA_VERSION
        || !Number.isFinite(Date.parse(row.cached_at))
        || utf8Sha256(row.payload_json) !== row.payload_hash) {
        throw new Error('FIELD_PROJECTION_INTEGRITY_INVALID');
      }
      parsed = redactProjection(input.kind, JSON.parse(row.payload_json), input.scope.role);
      if (canonicalJson(parsed) !== row.payload_json) throw new Error('FIELD_PROJECTION_REDACTION_INVALID');
    } catch {
      await this.withCurrentMutation(database, input, storageIdentity, async (transaction) => {
        this.assertCurrent(input, storageIdentity);
        await transaction.runAsync(
          `UPDATE field_projection_cache SET invalidated_at=?,invalidation_reason=?
           WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=?
             AND device_id=? AND role=? AND capability_fingerprint=? AND projection_kind=? AND query_hash=?
             AND invalidated_at IS NULL`,
          new Date(this.wallNow()).toISOString(),
          'FIELD_PROJECTION_CACHE_INVALID',
          ...scopeParameters(input.scope, input.kind, queryHash),
        );
        this.assertCurrent(input, storageIdentity);
      });
      this.assertCurrent(input, storageIdentity);
      return { state: 'NONE', data: null, cachedAt: null };
    }
    this.assertCurrent(input, storageIdentity);
    return { state: 'STALE', data: parsed as T, cachedAt: row.cached_at };
  }
}
