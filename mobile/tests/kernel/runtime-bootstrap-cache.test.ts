import type { MobileBootstrapV2Response } from '@neryth/shared/mobile';
import type { SqlDatabase } from '@/db/types';
import {
  loadBootstrapCache,
  persistBootstrapCache,
  quarantineBootstrapCache,
} from '@/runtime/bootstrapCache';

const ids = {
  companyId: '00000000-0000-4000-8000-000000000001',
  principalId: '00000000-0000-4000-8000-000000000002',
  facilityId: '00000000-0000-4000-8000-000000000003',
  deviceId: '00000000-0000-4000-8000-000000000004',
  leaseId: '00000000-0000-4000-8000-000000000005',
};
const ACCESS_REVISION = 'a'.repeat(64);
const fullAccess = {
  state: 'ACTIVE' as const,
  mode: 'FULL' as const,
  dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
  support: { email: null, url: null },
  checkoutEnabled: false as const,
};
const readOnlyAccess = {
  ...fullAccess,
  state: 'READ_ONLY_GRACE' as const,
  mode: 'READ_ONLY' as const,
  dates: { ...fullAccess.dates, readOnlyEndsAt: '2026-08-12T00:00:00.000Z' },
};

function bootstrap(
  accountAccess: typeof fullAccess | typeof readOnlyAccess = fullAccess,
): MobileBootstrapV2Response {
  const principal = {
    protocolVersion: 2,
    schemaVersion: 1,
    companyId: ids.companyId,
    principalId: ids.principalId,
    email: 'tech@example.com',
    displayName: 'Tech',
    role: 'TECHNICIAN' as const,
    assignedFacilityIds: [ids.facilityId],
    authzVersion: 7,
    issuedAt: '2026-08-05T00:00:00.000Z',
  };
  const base = {
    principal,
    facilities: [{
      id: ids.facilityId,
      name: 'Vessel A',
      manifest: {
        protocolVersion: 2,
        schemaVersion: 1,
        companyId: ids.companyId,
        facilityId: ids.facilityId,
        sector: 'MARITIME',
        capabilities: { WORK_ORDERS_READ: true },
        terminology: { asset: 'Equipment' },
        authzVersion: 7,
        issuedAt: '2026-08-05T00:00:00.000Z',
      },
    }],
    authorizationRevision: 'fingerprint',
    protocolSupport: { current: 2, minimum: 1, supported: [1, 2] },
    killSwitches: {
      mobileAccessDisabled: false,
      offlineWritesDisabled: accountAccess.mode !== 'FULL',
      pushRegistrationDisabled: false,
      pushDeliveryDisabled: false,
      fieldOperationsDisabled: false,
      realtimeDisabled: false,
    },
    deliveryReadiness: { pushProviderVerified: false, integrityProviderVerified: false },
    offlineLeasePolicy: { defaultDays: 7, maximumDays: 30, requiresCurrentAuthorization: true },
    accountAccess,
    accountAccessRevision: ACCESS_REVISION,
  };
  if (accountAccess.mode !== 'FULL') return { ...base, leases: [] };
  const lease = {
    protocolVersion: 2,
    schemaVersion: 1,
    leaseId: ids.leaseId,
    companyId: ids.companyId,
    principalId: ids.principalId,
    facilityId: ids.facilityId,
    deviceId: ids.deviceId,
    authzVersion: 7,
    issuedAt: '2026-08-05T00:00:00.000Z',
    expiresAt: '2026-08-12T00:00:00.000Z',
    allowedOperationTypes: ['WORK_ORDER_START'],
  };
  return {
    ...base,
    leases: [{
      lease,
      leaseToken: 'signed-lease',
      authorizationRevision: base.authorizationRevision,
      accountAccess,
      accountAccessRevision: ACCESS_REVISION,
    }],
  };
}

class BootstrapDatabase implements SqlDatabase {
  runs: { sql: string; params: unknown[]; transaction: boolean }[] = [];
  transactions = 0;
  failCacheWrite = false;
  row: unknown = null;

  constructor(private readonly transaction = false) {}

  async execAsync() {}
  async runAsync(sql: string, ...params: any[]) {
    if (this.failCacheWrite && sql.includes('INSERT INTO runtime_bootstrap_cache')) throw new Error('PROCESS_KILLED');
    this.runs.push({ sql, params, transaction: this.transaction });
    return { changes: 1, lastInsertRowId: 0 };
  }
  async getFirstAsync<T>() { return this.row as T | null; }
  async getAllAsync<T>() { return [] as T[]; }
  async withExclusiveTransactionAsync(task: (database: SqlDatabase) => Promise<void>) {
    this.transactions += 1;
    const child = new BootstrapDatabase(true);
    child.row = this.row;
    child.failCacheWrite = this.failCacheWrite;
    await task(child);
    this.runs.push(...child.runs);
  }
  async closeAsync() {}
}

describe('runtime bootstrap authority cache', () => {
  it('commits snapshot, leases and bootstrap cache in one exclusive transaction', async () => {
    const database = new BootstrapDatabase();
    await persistBootstrapCache({ database, bootstrap: bootstrap(), receivedMonotonicMs: 100 });
    expect(database.transactions).toBe(1);
    expect(database.runs.some(({ sql }) => sql.includes('INSERT INTO authorization_snapshot'))).toBe(true);
    expect(database.runs.some(({ sql }) => sql.includes('INSERT INTO runtime_bootstrap_cache'))).toBe(true);
    expect(database.runs.every(({ transaction }) => transaction)).toBe(true);
  });

  it('rolls the entire authority graph back when the cache write crashes', async () => {
    const database = new BootstrapDatabase();
    database.failCacheWrite = true;
    await expect(persistBootstrapCache({ database, bootstrap: bootstrap(), receivedMonotonicMs: 100 }))
      .rejects.toThrow('PROCESS_KILLED');
    expect(database.transactions).toBe(1);
    expect(database.runs).toHaveLength(0);
  });

  it.each([fullAccess, readOnlyAccess])('loads a coherent strict v2 %s cache after relaunch', async (access) => {
    const value = bootstrap(access);
    const database = new BootstrapDatabase();
    database.row = {
      bootstrap_json: JSON.stringify(value),
      received_monotonic_ms: 100,
      cached_at: '2026-08-05T00:00:00.100Z',
      quarantined_at: null,
      account_access_mode: access.mode,
      account_access_revision: ACCESS_REVISION,
    };
    await expect(loadBootstrapCache({
      database,
      companyId: ids.companyId,
      principalId: ids.principalId,
      wallNow: () => Date.parse('2026-08-05T00:00:00.100Z'),
    })).resolves.toMatchObject({ bootstrap: { accountAccess: access, accountAccessRevision: ACCESS_REVISION } });
  });

  it('quarantines a cache whose durable authority revision disagrees with its body', async () => {
    const value = bootstrap();
    const database = new BootstrapDatabase();
    database.row = {
      bootstrap_json: JSON.stringify(value),
      received_monotonic_ms: 100,
      cached_at: '2026-08-05T00:00:00.100Z',
      quarantined_at: null,
      account_access_mode: 'FULL',
      account_access_revision: 'b'.repeat(64),
    };
    await expect(loadBootstrapCache({
      database,
      companyId: ids.companyId,
      principalId: ids.principalId,
      wallNow: () => Date.parse('2026-08-05T00:00:00.100Z'),
    })).resolves.toBeNull();
    expect(database.runs.some(({ sql, params }) => sql.includes('runtime_bootstrap_cache SET quarantined_at=')
      && params.includes('BOOTSTRAP_CACHE_AUTHORITY_MISMATCH'))).toBe(true);
  });

  it('quarantines writable state without deleting cached read projections', async () => {
    const database = new BootstrapDatabase();
    await quarantineBootstrapCache(database, ids.companyId, ids.principalId, 'AUTHORITY_INVALID');
    const sql = database.runs.map((entry) => entry.sql).join('\n');
    expect(sql).toContain("work_item SET sync_state='FROZEN'");
    expect(sql).toContain("sync_state<>'CACHED'");
    expect(sql).toContain('evidence_upload_attempt SET quarantined_at=');
    expect(sql).not.toContain('DELETE FROM');
  });
});
