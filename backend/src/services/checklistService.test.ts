import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UserRole } from '@prisma/client';

const mocks = vi.hoisted(() => ({ getTenantPrisma: vi.fn() }));

vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: mocks.getTenantPrisma }));
vi.mock('../config/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import {
  cloneTemplate,
  createTemplate,
  listTemplates,
  submitResponse,
  updateTemplate,
} from './checklistService';

const actor = {
  id: 'technician-1',
  companyId: 'company-1',
  role: UserRole.TECHNICIAN,
};

function createDb() {
  const db = {
    facility: {
      findMany: vi.fn().mockResolvedValue([{ id: 'facility-assigned' }]),
      findFirst: vi.fn().mockResolvedValue({ id: 'facility-assigned' }),
    },
    facilityAssignment: {
      findMany: vi.fn().mockResolvedValue([{ facilityId: 'facility-assigned' }]),
      findFirst: vi.fn().mockResolvedValue({ id: 'assignment-1' }),
    },
    checklistTemplate: {
      findMany: vi.fn().mockResolvedValue([{ id: 'foreign-template', facilityId: 'facility-foreign' }]),
      findFirst: vi.fn().mockResolvedValue({
        id: 'template-1',
        facilityId: 'facility-assigned',
        fields: [{ id: 'photo', type: 'PHOTO', label: 'Proof', required: true }],
      }),
      create: vi.fn().mockResolvedValue({ id: 'template-created' }),
      update: vi.fn().mockResolvedValue({ id: 'template-updated' }),
    },
    checklistResponse: {
      create: vi.fn().mockResolvedValue({ id: 'response-1' }),
      findFirst: vi.fn().mockResolvedValue(null),
    },
    workOrder: {
      findFirst: vi.fn().mockResolvedValue({
        id: 'work-order-1',
        facilityId: 'facility-assigned',
        status: 'IN_PROGRESS',
      }),
    },
    user: {
      findFirst: vi.fn().mockResolvedValue({ ...actor, isActive: true, deletedAt: null }),
    },
    $queryRaw: vi.fn().mockResolvedValue([]),
    $transaction: vi.fn(),
  };
  db.$transaction.mockImplementation(async (callback: (tx: typeof db) => unknown) => callback(db));
  return db;
}

describe('checklist service facility and completion contract', () => {
  let db: ReturnType<typeof createDb>;

  beforeEach(() => {
    vi.clearAllMocks();
    db = createDb();
    mocks.getTenantPrisma.mockReturnValue(db);
  });

  it('never lists templates from a foreign or inactive facility', async () => {
    await listTemplates(actor);

    expect(db.checklistTemplate.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        OR: [
          { facilityId: null },
          { facilityId: { in: ['facility-assigned'] } },
        ],
      },
    }));
  });

  it('rejects a required photo response with no evidence before mutation', async () => {
    await expect(submitResponse(actor, {
      templateId: 'template-1',
      workOrderId: 'work-order-1',
      values: {},
      submittedById: actor.id,
    })).rejects.toMatchObject({ code: 'CHECKLIST_REQUIRED_FIELD_MISSING' });

    expect(db.checklistResponse.create).not.toHaveBeenCalled();
  });

  it('replays an identical checklist response and rejects a changed duplicate', async () => {
    const existing = {
      id: 'response-existing',
      templateId: 'template-1',
      workOrderId: 'work-order-1',
      submittedById: actor.id,
      values: { photo: 'proof.jpg' },
    };
    db.checklistResponse.findFirst.mockResolvedValue(existing);

    await expect(submitResponse(actor, {
      templateId: 'template-1',
      workOrderId: 'work-order-1',
      values: { photo: 'proof.jpg' },
      submittedById: actor.id,
    })).resolves.toEqual(existing);
    await expect(submitResponse(actor, {
      templateId: 'template-1',
      workOrderId: 'work-order-1',
      values: { photo: 'different.jpg' },
      submittedById: actor.id,
    })).rejects.toMatchObject({ code: 'CHECKLIST_RESPONSE_CONFLICT' });

    expect(db.checklistResponse.create).not.toHaveBeenCalled();
  });

  it('creates a tenant-owned global template only after re-reading the live admin role', async () => {
    const manager = { ...actor, role: UserRole.ADMIN };
    db.user.findFirst.mockResolvedValue(manager);

    await expect(createTemplate(manager, {
      name: 'Departure checks',
      fields: [{ id: 'ready', type: 'YES_NO', label: 'Ready', required: true }],
    })).resolves.toEqual({ id: 'template-created' });

    expect(db.checklistTemplate.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        name: 'Departure checks', facilityId: null, companyId: 'company-1',
      }),
    });
  });

  it('updates and clones only a template resolved through current facility scope', async () => {
    const manager = { ...actor, role: UserRole.MANAGER };
    db.user.findFirst.mockResolvedValue(manager);
    db.checklistTemplate.findFirst.mockResolvedValue({
      id: 'template-1', description: 'Safe startup', facilityId: 'facility-assigned', fields: [],
    });

    await expect(updateTemplate(manager, 'template-1', { name: 'Updated' }))
      .resolves.toEqual({ id: 'template-updated' });
    await expect(cloneTemplate(manager, 'template-1', 'Copy'))
      .resolves.toEqual({ id: 'template-created' });

    expect(db.checklistTemplate.update).toHaveBeenCalledWith({
      where: { id: 'template-1' }, data: { name: 'Updated' },
    });
    expect(db.checklistTemplate.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        name: 'Copy', facilityId: 'facility-assigned', companyId: 'company-1',
      }),
    });
  });

  describe('org-wide templates are ADMIN-only', () => {
    const manager = { ...actor, role: UserRole.MANAGER };
    const fields = [{ id: 'ready', type: 'YES_NO', label: 'Ready', required: true }] as never;

    beforeEach(() => db.user.findFirst.mockResolvedValue(manager));

    it('refuses MANAGER creating an org-wide template but allows a facility-scoped one', async () => {
      await expect(createTemplate(manager, { name: 'Org', fields }))
        .rejects.toMatchObject({ status: 403, code: 'CHECKLIST_ORG_TEMPLATE_ADMIN_ONLY' });
      expect(db.checklistTemplate.create).not.toHaveBeenCalled();
      await expect(createTemplate(manager, { name: 'Local', fields, facilityId: 'facility-assigned' }))
        .resolves.toEqual({ id: 'template-created' });
    });

    it('refuses MANAGER editing or cloning an org-wide template', async () => {
      db.checklistTemplate.findFirst.mockResolvedValue({ id: 'template-1', facilityId: null, fields: [] });
      await expect(updateTemplate(manager, 'template-1', { name: 'X' }))
        .rejects.toMatchObject({ code: 'CHECKLIST_ORG_TEMPLATE_ADMIN_ONLY' });
      await expect(cloneTemplate(manager, 'template-1', 'Copy'))
        .rejects.toMatchObject({ code: 'CHECKLIST_ORG_TEMPLATE_ADMIN_ONLY' });
      expect(db.checklistTemplate.update).not.toHaveBeenCalled();
      expect(db.checklistTemplate.create).not.toHaveBeenCalled();
    });

    it('refuses MANAGER re-scoping a facility template to org-wide', async () => {
      db.checklistTemplate.findFirst.mockResolvedValue({ id: 'template-1', facilityId: 'facility-assigned', fields: [] });
      await expect(updateTemplate(manager, 'template-1', { facilityId: null as never }))
        .rejects.toMatchObject({ code: 'CHECKLIST_ORG_TEMPLATE_ADMIN_ONLY' });
    });

    it('lets ADMIN edit and clone an org-wide template', async () => {
      const admin = { ...actor, role: UserRole.ADMIN };
      db.user.findFirst.mockResolvedValue(admin);
      db.checklistTemplate.findFirst.mockResolvedValue({ id: 'template-1', facilityId: null, fields: [] });
      await expect(updateTemplate(admin, 'template-1', { name: 'X' })).resolves.toEqual({ id: 'template-updated' });
      await expect(cloneTemplate(admin, 'template-1', 'Copy')).resolves.toEqual({ id: 'template-created' });
    });
  });
});
