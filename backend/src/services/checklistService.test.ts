import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UserRole } from '@prisma/client';
import type { TenantPrismaClient } from '../config/tenantPrisma';

const { logger } = vi.hoisted(() => ({
  logger: { info: vi.fn(), error: vi.fn() },
}));

vi.mock('../config/logger', () => ({ default: logger }));

import {
  cloneTemplate,
  createTemplate,
  getResponses,
  getTemplate,
  listTemplates,
  submitResponse,
  updateTemplate,
} from './checklistService';

type MockFunction = ReturnType<typeof vi.fn>;
type ChecklistDbMock = TenantPrismaClient & {
  facilityAssignment: { findMany: MockFunction };
  facility: { findFirst: MockFunction; findMany: MockFunction };
  checklistTemplate: {
    findFirst: MockFunction;
    findMany: MockFunction;
    create: MockFunction;
    update: MockFunction;
  };
  checklistResponse: { create: MockFunction; findMany: MockFunction };
  workOrder: { findFirst: MockFunction };
  $transaction: MockFunction;
};

type ChecklistTransactionCallback = (tx: ChecklistDbMock) => unknown;

const actor = {
  id: 'manager-1',
  companyId: 'company-1',
  role: UserRole.MANAGER,
};

const adminActor = {
  ...actor,
  id: 'admin-1',
  role: UserRole.ADMIN,
};

function database(): ChecklistDbMock {
  const db = {
    facilityAssignment: { findMany: vi.fn().mockResolvedValue([{ facilityId: 'facility-a' }]) },
    facility: { findFirst: vi.fn(), findMany: vi.fn() },
    checklistTemplate: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    checklistResponse: { create: vi.fn(), findMany: vi.fn() },
    workOrder: { findFirst: vi.fn() },
    $transaction: vi.fn(),
  } as unknown as ChecklistDbMock;
  db.$transaction.mockImplementation(async (callback: ChecklistTransactionCallback) => callback(db));
  return db;
}

describe('checklistService facility and parent binding', () => {
  beforeEach(() => vi.clearAllMocks());

  it('lists only global and currently assigned facility templates for a non-admin', async () => {
    const db = database();
    db.checklistTemplate.findMany.mockResolvedValue([]);

    await listTemplates(db, actor);

    expect(db.checklistTemplate.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        companyId: actor.companyId,
        OR: [
          { facilityId: null },
          { facilityId: { in: ['facility-a'] } },
        ],
      },
    }));
  });

  it('lists global and every active tenant facility template for an admin', async () => {
    const db = database();
    db.facility.findMany.mockResolvedValue([
      { id: 'facility-a' },
      { id: 'facility-b' },
    ]);
    db.checklistTemplate.findMany.mockResolvedValue([]);

    await listTemplates(db, adminActor);

    expect(db.facilityAssignment.findMany).not.toHaveBeenCalled();
    expect(db.facility.findMany).toHaveBeenCalledWith({
      where: { deletedAt: null, isActive: true },
      select: { id: true },
    });
    expect(db.checklistTemplate.findMany).toHaveBeenCalledWith({
      where: {
        companyId: adminActor.companyId,
        OR: [
          { facilityId: null },
          { facilityId: { in: ['facility-a', 'facility-b'] } },
        ],
      },
      orderBy: { createdAt: 'desc' },
    });
  });

  it('validates an explicit facility selector and includes global templates', async () => {
    const db = database();
    db.checklistTemplate.findMany.mockResolvedValue([]);

    await listTemplates(db, actor, 'facility-a');

    expect(db.checklistTemplate.findMany).toHaveBeenCalledWith({
      where: {
        companyId: actor.companyId,
        OR: [
          { facilityId: 'facility-a' },
          { facilityId: null },
        ],
      },
      orderBy: { createdAt: 'desc' },
    });
  });

  it('preserves list failures and records tenant-scoped diagnostics', async () => {
    const db = database();
    const failure = new Error('list failed');
    db.checklistTemplate.findMany.mockRejectedValue(failure);

    await expect(listTemplates(db, actor)).rejects.toBe(failure);
    expect(logger.error).toHaveBeenCalledWith('Failed to list checklist templates', {
      error: failure,
      companyId: actor.companyId,
      facilityId: undefined,
    });
  });

  it('rejects creating a template in an unassigned facility', async () => {
    const db = database();

    await expect(createTemplate(db, actor, {
      name: 'Engine room',
      facilityId: 'facility-b',
      fields: [],
    })).rejects.toMatchObject({ code: 'FACILITY_ACCESS_DENIED' });
    expect(db.checklistTemplate.create).not.toHaveBeenCalled();
    expect(db.$transaction).toHaveBeenCalledWith(
      expect.any(Function),
      { isolationLevel: 'Serializable' },
    );
  });

  it('preserves assigned-facility template creation', async () => {
    const db = database();
    db.checklistTemplate.create.mockResolvedValue({ id: 'template-a' });

    await expect(createTemplate(db, actor, {
      name: 'Engine room',
      facilityId: 'facility-a',
      fields: [],
    })).resolves.toEqual({ id: 'template-a' });
    expect(db.checklistTemplate.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        companyId: actor.companyId,
        facilityId: 'facility-a',
      }),
    });
  });

  it('retries P2034 and returns a typed conflict after bounded exhaustion', async () => {
    const retryDb = database();
    retryDb.checklistTemplate.create.mockResolvedValue({ id: 'template-a' });
    retryDb.$transaction
      .mockRejectedValueOnce({ code: 'P2034' })
      .mockRejectedValueOnce({ code: 'P2034' })
      .mockImplementationOnce(async (callback: ChecklistTransactionCallback) => callback(retryDb));

    await expect(createTemplate(retryDb, actor, {
      name: 'Retry-safe',
      facilityId: 'facility-a',
      fields: [],
    })).resolves.toEqual({ id: 'template-a' });
    expect(retryDb.$transaction).toHaveBeenCalledTimes(3);

    const conflictDb = database();
    conflictDb.$transaction.mockRejectedValue({ code: 'P2034' });
    await expect(createTemplate(conflictDb, actor, {
      name: 'Contended',
      facilityId: 'facility-a',
      fields: [],
    })).rejects.toMatchObject({
      status: 409,
      code: 'CHECKLIST_TRANSACTION_CONFLICT',
    });
    expect(conflictDb.$transaction).toHaveBeenCalledTimes(3);
  });

  it('does not reinterpret non-serialization transaction failures', async () => {
    const db = database();
    const failure = new Error('database unavailable');
    db.$transaction.mockRejectedValue(failure);

    await expect(createTemplate(db, actor, {
      name: 'Unavailable',
      fields: [],
    })).rejects.toBe(failure);
    expect(db.$transaction).toHaveBeenCalledTimes(1);
  });

  it('returns null without writing when the update target is absent', async () => {
    const db = database();
    db.checklistTemplate.findFirst.mockResolvedValue(null);

    await expect(updateTemplate(db, actor, 'missing-template', {
      name: 'Ignored',
    })).resolves.toBeNull();

    expect(db.checklistTemplate.findFirst).toHaveBeenCalledWith({
      where: { id: 'missing-template', companyId: actor.companyId },
    });
    expect(db.checklistTemplate.update).not.toHaveBeenCalled();
  });

  it('updates an assigned-facility template inside the serializable transaction', async () => {
    const db = database();
    db.checklistTemplate.findFirst.mockResolvedValue({
      id: 'template-a',
      companyId: actor.companyId,
      facilityId: 'facility-a',
    });
    db.checklistTemplate.update.mockResolvedValue({ id: 'template-a', name: 'Updated' });
    const fields = [{ id: 'pressure', type: 'NUMBER' as const, label: 'Pressure', required: true }];

    await expect(updateTemplate(db, actor, 'template-a', {
      name: 'Updated',
      description: 'Current readings',
      facilityId: 'facility-a',
      fields,
    })).resolves.toEqual({ id: 'template-a', name: 'Updated' });

    expect(db.checklistTemplate.update).toHaveBeenCalledWith({
      where: { id: 'template-a', companyId: actor.companyId },
      data: {
        name: 'Updated',
        description: 'Current readings',
        facilityId: 'facility-a',
        fields,
      },
    });
    expect(db.$transaction).toHaveBeenCalledWith(
      expect.any(Function),
      { isolationLevel: 'Serializable' },
    );
  });

  it('rejects moving a template into an unassigned facility', async () => {
    const db = database();
    db.checklistTemplate.findFirst.mockResolvedValue({
      id: 'template-a',
      companyId: actor.companyId,
      facilityId: 'facility-a',
    });

    await expect(updateTemplate(db, actor, 'template-a', {
      facilityId: 'facility-b',
    })).rejects.toMatchObject({ code: 'FACILITY_ACCESS_DENIED' });
    expect(db.checklistTemplate.update).not.toHaveBeenCalled();
  });

  it('clones an accessible template without changing its tenant or facility parent', async () => {
    const db = database();
    const source = {
      id: 'template-a',
      companyId: actor.companyId,
      facilityId: 'facility-a',
      description: 'Engine room round',
      fields: [{ id: 'pressure', type: 'NUMBER' }],
    };
    db.checklistTemplate.findFirst.mockResolvedValue(source);
    db.checklistTemplate.create.mockResolvedValue({ id: 'template-copy' });

    await expect(cloneTemplate(db, actor, source.id, 'Engine room copy'))
      .resolves.toEqual({ id: 'template-copy' });

    expect(db.checklistTemplate.create).toHaveBeenCalledWith({
      data: {
        name: 'Engine room copy',
        description: source.description,
        facilityId: source.facilityId,
        fields: source.fields,
        companyId: actor.companyId,
      },
    });
  });

  it('returns null instead of cloning an absent or cross-tenant template', async () => {
    const db = database();
    db.checklistTemplate.findFirst.mockResolvedValue(null);

    await expect(cloneTemplate(db, actor, 'missing-template', 'No copy'))
      .resolves.toBeNull();
    expect(db.checklistTemplate.create).not.toHaveBeenCalled();
  });

  it('preserves clone lookup failures and records the scoped template context', async () => {
    const db = database();
    const failure = new Error('clone lookup failed');
    db.checklistTemplate.findFirst.mockRejectedValue(failure);

    await expect(cloneTemplate(db, actor, 'template-a', 'No copy'))
      .rejects.toBe(failure);
    expect(logger.error).toHaveBeenCalledWith('Failed to clone checklist template', {
      error: failure,
      templateId: 'template-a',
      companyId: actor.companyId,
    });
    expect(db.checklistTemplate.create).not.toHaveBeenCalled();
  });

  it('loads an accessible template through a tenant-scoped predicate', async () => {
    const db = database();
    const template = {
      id: 'template-a',
      companyId: actor.companyId,
      facilityId: 'facility-a',
    };
    db.checklistTemplate.findFirst.mockResolvedValue(template);

    await expect(getTemplate(db, actor, template.id)).resolves.toBe(template);
    expect(db.checklistTemplate.findFirst).toHaveBeenCalledWith({
      where: { id: template.id, companyId: actor.companyId },
    });
  });

  it('rejects cross-facility template and work-order response binding', async () => {
    const db = database();
    db.checklistTemplate.findFirst.mockResolvedValue({
      id: 'template-a',
      companyId: 'company-1',
      facilityId: 'facility-a',
    });
    db.workOrder.findFirst.mockResolvedValue({
      id: 'wo-b',
      assignedToId: actor.id,
      facilityId: 'facility-b',
    });
    db.facilityAssignment.findMany.mockResolvedValue([
      { facilityId: 'facility-a' },
      { facilityId: 'facility-b' },
    ]);

    await expect(submitResponse(db, actor, {
      templateId: 'template-a',
      workOrderId: 'wo-b',
      values: {},
      submittedById: actor.id,
    })).rejects.toMatchObject({ code: 'CHECKLIST_FACILITY_MISMATCH' });
    expect(db.checklistResponse.create).not.toHaveBeenCalled();
  });

  it('rejects submitting a response as another user before resolving parents', async () => {
    const db = database();

    await expect(submitResponse(db, actor, {
      templateId: 'template-a',
      workOrderId: 'wo-a',
      values: {},
      submittedById: 'technician-2',
    })).rejects.toMatchObject({
      status: 403,
      code: 'CHECKLIST_SUBMITTER_MISMATCH',
    });
    expect(db.checklistTemplate.findFirst).not.toHaveBeenCalled();
    expect(db.workOrder.findFirst).not.toHaveBeenCalled();
    expect(db.checklistResponse.create).not.toHaveBeenCalled();
  });

  it('returns a typed not-found error when the scoped template is absent', async () => {
    const db = database();
    db.checklistTemplate.findFirst.mockResolvedValue(null);
    db.workOrder.findFirst.mockResolvedValue({
      id: 'wo-a',
      assignedToId: actor.id,
      facilityId: 'facility-a',
      status: 'IN_PROGRESS',
    });

    await expect(submitResponse(db, actor, {
      templateId: 'missing-template',
      workOrderId: 'wo-a',
      values: {},
      submittedById: actor.id,
    })).rejects.toMatchObject({
      status: 404,
      code: 'CHECKLIST_TEMPLATE_NOT_FOUND',
    });
    expect(db.checklistResponse.create).not.toHaveBeenCalled();
  });

  it('uses commit-time parent state from the serializable transaction', async () => {
    const db = database();
    const commitDb = database();
    commitDb.facilityAssignment.findMany.mockResolvedValue([
      { facilityId: 'facility-a' },
      { facilityId: 'facility-b' },
    ]);
    commitDb.checklistTemplate.findFirst.mockResolvedValue({
      id: 'template-a',
      companyId: 'company-1',
      facilityId: 'facility-a',
    });
    commitDb.workOrder.findFirst.mockResolvedValue({
      id: 'wo-1',
      assignedToId: actor.id,
      facilityId: 'facility-b',
      status: 'IN_PROGRESS',
    });
    db.$transaction.mockImplementation(
      async (callback: ChecklistTransactionCallback) => callback(commitDb),
    );

    await expect(submitResponse(db, actor, {
      templateId: 'template-a',
      workOrderId: 'wo-1',
      values: {},
      submittedById: actor.id,
    })).rejects.toMatchObject({ code: 'CHECKLIST_FACILITY_MISMATCH' });
    expect(db.checklistTemplate.findFirst).not.toHaveBeenCalled();
    expect(commitDb.checklistResponse.create).not.toHaveBeenCalled();
    expect(db.$transaction).toHaveBeenCalledWith(
      expect.any(Function),
      { isolationLevel: 'Serializable' },
    );
  });

  it('preserves same-facility response submission by the authenticated actor', async () => {
    const db = database();
    db.checklistTemplate.findFirst.mockResolvedValue({
      id: 'template-a',
      companyId: 'company-1',
      facilityId: 'facility-a',
    });
    db.workOrder.findFirst.mockResolvedValue({
      id: 'wo-a',
      assignedToId: actor.id,
      facilityId: 'facility-a',
      status: 'IN_PROGRESS',
    });
    db.checklistResponse.create.mockResolvedValue({ id: 'response-a' });

    await expect(submitResponse(db, actor, {
      templateId: 'template-a',
      workOrderId: 'wo-a',
      values: { pressure: 2.4 },
      submittedById: actor.id,
    })).resolves.toEqual({ id: 'response-a' });
  });

  it('reads responses only after resolving the work order through current facility access', async () => {
    const db = database();
    db.workOrder.findFirst.mockResolvedValue(null);

    await expect(getResponses(db, actor, 'wo-b'))
      .rejects.toMatchObject({ code: 'WORK_ORDER_NOT_FOUND' });
    expect(db.checklistResponse.findMany).not.toHaveBeenCalled();
  });

  it('returns tenant-bound responses after the work-order facility check succeeds', async () => {
    const db = database();
    db.workOrder.findFirst.mockResolvedValue({
      id: 'wo-a',
      assignedToId: actor.id,
      facilityId: 'facility-a',
      status: 'IN_PROGRESS',
    });
    const responses = [{ id: 'response-a' }];
    db.checklistResponse.findMany.mockResolvedValue(responses);

    await expect(getResponses(db, actor, 'wo-a')).resolves.toBe(responses);
    expect(db.checklistResponse.findMany).toHaveBeenCalledWith({
      where: {
        companyId: actor.companyId,
        workOrderId: 'wo-a',
        workOrder: { companyId: actor.companyId },
        template: { companyId: actor.companyId },
      },
      include: { template: true },
      orderBy: { submittedAt: 'desc' },
    });
  });
});
