import {
  commitFacilitySelection,
  resolveFacilitySelection,
} from '@/runtime/facilitySelection';
import type { SqlDatabase } from '@/db/types';

const scope = {
  companyId: '00000000-0000-4000-8000-000000000001',
  principalId: '00000000-0000-4000-8000-000000000002',
  authzVersion: 7,
};
const facilityA = '00000000-0000-4000-8000-000000000003';
const facilityB = '00000000-0000-4000-8000-000000000004';

type SelectionRow = {
  company_id: string;
  principal_id: string;
  authz_version: number;
  facility_id: string;
  revision: number;
  updated_at: string;
};

class FacilitySelectionDatabase implements SqlDatabase {
  selection: SelectionRow | null = null;
  assignedFacilityIds = [facilityA];
  durableDrafts = new Map([[`${facilityA}:draft-a`, 'preserved']]);
  failCommit = false;
  runs: { sql: string; params: unknown[] }[] = [];

  async execAsync() {}
  async runAsync(sql: string, ...params: any[]) {
    this.runs.push({ sql, params });
    if (this.failCommit && sql.includes('facility_selection')) throw new Error('SIMULATED_CAS_FAILURE');
    if (sql.includes('INSERT INTO facility_selection')) {
      if (this.selection) return { changes: 0, lastInsertRowId: 0 };
      this.selection = {
        company_id: params[0], principal_id: params[1], authz_version: params[2],
        facility_id: params[3], revision: params[4], updated_at: params[5],
      };
      return { changes: 1, lastInsertRowId: 0 };
    }
    if (sql.includes('UPDATE facility_selection')) {
      const [authzVersion, facilityId, revision, updatedAt, companyId, principalId, expectedRevision] = params;
      if (!this.selection || this.selection.company_id !== companyId
        || this.selection.principal_id !== principalId || this.selection.revision !== expectedRevision) {
        return { changes: 0, lastInsertRowId: 0 };
      }
      this.selection = {
        ...this.selection,
        authz_version: authzVersion,
        facility_id: facilityId,
        revision,
        updated_at: updatedAt,
      };
      return { changes: 1, lastInsertRowId: 0 };
    }
    return { changes: 1, lastInsertRowId: 0 };
  }
  async getFirstAsync<T>(sql: string) {
    if (sql.includes('FROM facility_selection')) return this.selection as T | null;
    if (sql.includes('FROM authorization_snapshot')) {
      return {
        authz_version: scope.authzVersion,
        snapshot_json: JSON.stringify({
          companyId: scope.companyId,
          principalId: scope.principalId,
          authzVersion: scope.authzVersion,
          assignedFacilityIds: this.assignedFacilityIds,
        }),
      } as T;
    }
    return null;
  }
  async getAllAsync<T>() { return [] as T[]; }
  async withExclusiveTransactionAsync(task: (database: SqlDatabase) => Promise<void>) {
    const before = this.selection && { ...this.selection };
    try { await task(this); } catch (error) { this.selection = before; throw error; }
  }
  async closeAsync() {}
}

describe('durable facility selection', () => {
  it('requires explicit confirmation when current authority assigns multiple facilities', async () => {
    const database = new FacilitySelectionDatabase();

    await expect(resolveFacilitySelection({
      database,
      ...scope,
      assignedFacilityIds: [facilityA, facilityB],
      availableFacilityIds: [facilityA, facilityB],
      now: () => '2026-08-27T10:00:00.000Z',
    })).resolves.toEqual({ status: 'REQUIRED', reason: 'NOT_SELECTED', revision: null });

    expect(database.selection).toBeNull();
  });

  it('auto-selects exactly one assigned facility only after the vault database is available', async () => {
    const database = new FacilitySelectionDatabase();

    await expect(resolveFacilitySelection({
      database,
      ...scope,
      assignedFacilityIds: [facilityA],
      availableFacilityIds: [facilityA],
      now: () => '2026-08-27T10:00:00.000Z',
    })).resolves.toEqual({
      status: 'SELECTED', facilityId: facilityA, revision: 1, source: 'AUTO_SINGLE',
    });
    expect(database.selection).toMatchObject({
      authz_version: 7, facility_id: facilityA, revision: 1,
    });
  });

  it('restores an exact persisted company, principal and authz-scoped selection on relaunch', async () => {
    const database = new FacilitySelectionDatabase();
    database.selection = {
      company_id: scope.companyId, principal_id: scope.principalId, authz_version: 7,
      facility_id: facilityB, revision: 4, updated_at: '2026-08-27T09:00:00.000Z',
    };

    await expect(resolveFacilitySelection({
      database,
      ...scope,
      assignedFacilityIds: [facilityA, facilityB],
      availableFacilityIds: [facilityA, facilityB],
      now: () => '2026-08-27T10:00:00.000Z',
    })).resolves.toEqual({
      status: 'SELECTED', facilityId: facilityB, revision: 4, source: 'PERSISTED',
    });
  });

  it.each([
    ['authz mismatch', { authz_version: 6, facility_id: facilityA }],
    ['revoked facility', { authz_version: 7, facility_id: facilityB }],
  ] as const)('fails closed for a persisted %s instead of silently replacing it', async (_name, stale) => {
    const database = new FacilitySelectionDatabase();
    database.selection = {
      company_id: scope.companyId, principal_id: scope.principalId,
      authz_version: stale.authz_version, facility_id: stale.facility_id,
      revision: 2, updated_at: '2026-08-27T09:00:00.000Z',
    };

    await expect(resolveFacilitySelection({
      database,
      ...scope,
      assignedFacilityIds: [facilityA],
      availableFacilityIds: [facilityA],
      now: () => '2026-08-27T10:00:00.000Z',
    })).resolves.toEqual({ status: 'REQUIRED', reason: 'STALE_AUTHORITY', revision: 2 });
    expect(database.selection?.revision).toBe(2);
  });

  it('uses a revision CAS and never deletes another facility draft when switching', async () => {
    const database = new FacilitySelectionDatabase();
    database.assignedFacilityIds = [facilityA, facilityB];
    database.selection = {
      company_id: scope.companyId, principal_id: scope.principalId, authz_version: 7,
      facility_id: facilityA, revision: 8, updated_at: '2026-08-27T09:00:00.000Z',
    };

    await expect(commitFacilitySelection({
      database,
      ...scope,
      facilityId: facilityB,
      assignedFacilityIds: [facilityA, facilityB],
      expectedRevision: 8,
      now: () => '2026-08-27T10:00:00.000Z',
    })).resolves.toEqual({ facilityId: facilityB, revision: 9 });

    expect(database.selection).toMatchObject({ facility_id: facilityB, revision: 9 });
    expect(database.durableDrafts.get(`${facilityA}:draft-a`)).toBe('preserved');
    expect(database.runs.every(({ sql }) => !/DELETE\s+FROM/i.test(sql))).toBe(true);
  });

  it('rolls a failed selection CAS back without mutating the durable row', async () => {
    const database = new FacilitySelectionDatabase();
    database.assignedFacilityIds = [facilityA, facilityB];
    database.selection = {
      company_id: scope.companyId, principal_id: scope.principalId, authz_version: 7,
      facility_id: facilityA, revision: 3, updated_at: '2026-08-27T09:00:00.000Z',
    };
    database.failCommit = true;

    await expect(commitFacilitySelection({
      database,
      ...scope,
      facilityId: facilityB,
      assignedFacilityIds: [facilityA, facilityB],
      expectedRevision: 3,
      now: () => '2026-08-27T10:00:00.000Z',
    })).rejects.toThrow('SIMULATED_CAS_FAILURE');
    expect(database.selection).toMatchObject({ facility_id: facilityA, revision: 3 });
  });

  it('rejects a non-exact transaction-local authority set before the selection CAS', async () => {
    const database = new FacilitySelectionDatabase();
    database.assignedFacilityIds = [facilityA, facilityA];
    database.selection = {
      company_id: scope.companyId, principal_id: scope.principalId, authz_version: 7,
      facility_id: facilityA, revision: 3, updated_at: '2026-08-27T09:00:00.000Z',
    };

    await expect(commitFacilitySelection({
      database,
      ...scope,
      facilityId: facilityB,
      assignedFacilityIds: [facilityA, facilityB],
      expectedRevision: 3,
      now: () => '2026-08-27T10:00:00.000Z',
    })).rejects.toThrow('MOBILE_FACILITY_SELECTION_AUTHORITY_STALE');
    expect(database.selection).toMatchObject({ facility_id: facilityA, revision: 3 });
    expect(database.runs.some(({ sql }) => sql.includes('UPDATE facility_selection'))).toBe(false);
  });
});
