import { beforeEach, describe, expect, it, vi } from 'vitest';

const { findFirstQuery } = vi.hoisted(() => ({
  findFirstQuery: vi.fn(),
}));

vi.mock('./database', () => ({
  prisma: {
    $extends: vi.fn((extension: any) => ({
      user: {
        findFirst: (args: any) => extension.query.$allModels.findFirst({
          model: 'User',
          args,
          query: findFirstQuery,
        }),
      },
    })),
  },
}));

import { getTenantPrisma } from './tenantPrisma';

describe('tenantPrisma findFirst soft-delete escape hatch', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    findFirstQuery.mockResolvedValue({ id: 'user-a', deletedAt: new Date() });
  });

  it('removes the internal _includeDeleted sentinel before executing the tenant-scoped query', async () => {
    const originalWhere = {
      email: 'deleted@example.com',
      _includeDeleted: true,
    };
    const db = getTenantPrisma('company-a') as any;

    await db.user.findFirst({ where: originalWhere });

    expect(findFirstQuery).toHaveBeenCalledWith({
      where: {
        email: 'deleted@example.com',
        companyId: 'company-a',
      },
    });
    expect(findFirstQuery.mock.calls[0][0].where).not.toHaveProperty('_includeDeleted');
    expect(findFirstQuery.mock.calls[0][0].where).not.toHaveProperty('deletedAt');
    expect(originalWhere).toEqual({
      email: 'deleted@example.com',
      _includeDeleted: true,
    });
  });
});
