import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { queryRaw, logger } = vi.hoisted(() => ({
  queryRaw: vi.fn(),
  logger: { error: vi.fn() },
}));

vi.mock('../../config/logger', () => ({ default: logger }));

import {
  forecastCosts,
  type CostForecastDatabase,
} from './costForecast';

const db = { $queryRaw: queryRaw } as unknown as CostForecastDatabase;

function queryContract(call: unknown[]): { sql: string; values: unknown[] } {
  const [strings, ...values] = call as [TemplateStringsArray, ...unknown[]];
  return { sql: Array.from(strings).join('$PARAM'), values };
}

describe('forecastCosts SQL contract', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    queryRaw.mockResolvedValue([]);
  });

  it('uses the baseline camelCase columns and mandatory tenant/facility predicates', async () => {
    const result = await forecastCosts(db, 'company-a', 'facility-a', 3);

    expect(result).toMatchObject({ prediction: null, isSufficient: false });
    expect(queryRaw).toHaveBeenCalledTimes(1);

    const { sql, values } = queryContract(queryRaw.mock.calls[0]);
    expect(sql).toContain('DATE_TRUNC(\'month\', "completedDate")');
    expect(sql).toContain('SUM(COALESCE("totalCost", 0))');
    expect(sql).toContain('FROM work_orders');
    expect(sql).toMatch(/WHERE\s+"companyId"\s*=\s*\$PARAM/);
    expect(sql).toMatch(/AND\s+"facilityId"\s*=\s*\$PARAM/);
    expect(sql).toContain('AND "deletedAt" IS NULL');
    expect(sql).not.toMatch(/\b(?:company_id|facility_id|completed_date|total_cost)\b/);
    expect(values).toEqual(['company-a', 'facility-a']);
  });

  it('rethrows unexpected database failures instead of disguising them as insufficient data', async () => {
    const databaseError = new Error('column contract failure');
    queryRaw.mockRejectedValue(databaseError);

    await expect(forecastCosts(db, 'company-a', 'facility-a', 3)).rejects.toBe(databaseError);
    expect(logger.error).toHaveBeenCalledWith(
      'Cost forecast error',
      expect.objectContaining({ error: databaseError, companyId: 'company-a', facilityId: 'facility-a' })
    );
  });

  it('requires a caller-injected query client and never imports the global database client', () => {
    const source = readFileSync(resolve(__dirname, 'costForecast.ts'), 'utf8');

    expect(source).toMatch(/forecastCosts\(\s*db:\s*CostForecastDatabase/);
    expect(source).not.toMatch(/from\s+['"]\.\.\/\.\.\/config\/database['"]/);
  });
});
