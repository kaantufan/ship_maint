import crypto from 'crypto';
import { NotificationType, Prisma, PurchaseOrderStatus } from '@prisma/client';
import { TenantPrismaClient } from '../config/tenantPrisma';
import logger from '../config/logger';
import { buildReportHtml, generatePDF } from './reporting/pdfGenerator';
import { BadRequestError, ConflictError, NotFoundError } from '../utils/errors';
import {
  parseMoneyDecimalString,
  parseQuantityDecimalString,
  toPrismaDecimal,
  type DecimalString,
} from '../lib/decimalString';

type DecimalInput = DecimalString | string | number;

interface CreatePurchaseOrderInput {
  /** Internal durable-command identity. Never accepted from the HTTP body. */
  id?: string;
  facilityId: string;
  vendorName: string;
  vendorEmail?: string;
  vendorPhone?: string;
  notes?: string;
  expectedDate?: Date;
  /** Internal actor snapshot used by the durable draft-create command. */
  createdById?: string;
  createdByName?: string;
  items: Array<{
    partId?: string;
    description: string;
    quantity: DecimalInput;
    unitPrice: DecimalInput;
  }>;
}

interface UpdatePurchaseOrderInput {
  notes?: string;
  vendorName?: string;
  vendorEmail?: string;
  vendorPhone?: string;
  expectedDate?: Date;
  items?: Array<{
    id?: string;
    partId?: string;
    description: string;
    quantity: DecimalInput;
    unitPrice: DecimalInput;
  }>;
}

function parseQuantityInput(value: unknown, field: string): DecimalString {
  // Number input is accepted only for old in-process callers.  The route
  // validates the canonical string wire; converting a finite number to text
  // here keeps compatibility without doing binary floating-point arithmetic.
  const candidate = typeof value === 'number' && Number.isFinite(value) ? String(value) : value;
  try {
    return parseQuantityDecimalString(candidate);
  } catch {
    throw new BadRequestError(`${field} must be a positive canonical decimal quantity`, 'INVALID_DECIMAL');
  }
}

function parseMoneyInput(value: unknown, field: string): DecimalString {
  const candidate = typeof value === 'number' && Number.isFinite(value) ? String(value) : value;
  try {
    return parseMoneyDecimalString(candidate);
  } catch {
    throw new BadRequestError(`${field} must be a canonical decimal amount`, 'INVALID_DECIMAL');
  }
}

function legacyIntegerOrNull(value: Prisma.Decimal): number | null {
  if (!value.isInteger() || value.greaterThan(2_147_483_647)) return null;
  return value.toNumber();
}

function prepareItems(
  items: Array<{ partId?: string; description: string; quantity: DecimalInput; unitPrice: DecimalInput }>,
  companyId: string,
  facilityId: string,
) {
  const prepared = items.map((item) => {
    const quantityText = parseQuantityInput(item.quantity, 'quantity');
    const unitPriceText = parseMoneyInput(item.unitPrice, 'unitPrice');
    const quantityDecimal = toPrismaDecimal(quantityText);
    const unitPriceDecimal = toPrismaDecimal(unitPriceText);
    // Money is stored at four decimal places.  Rounding is explicit and
    // deterministic; the ordered quantity itself is never rounded.
    const totalPriceDecimal = quantityDecimal.mul(unitPriceDecimal).toDecimalPlaces(4);
    try {
      // Keep the value inside Decimal(19,4) before Prisma sees it.  This also
      // turns an otherwise opaque database overflow into a stable 400 error.
      parseMoneyDecimalString(totalPriceDecimal.toString());
    } catch {
      throw new BadRequestError('Line total exceeds the supported decimal range', 'INVALID_DECIMAL');
    }
    return {
      partId: item.partId,
      description: item.description,
      // Legacy mirrors are compatibility-only.  Fractional quantities become
      // NULL rather than being coerced to an integer.
      quantity: legacyIntegerOrNull(quantityDecimal),
      unitPrice: Number(unitPriceDecimal.toString()),
      totalPrice: Number(totalPriceDecimal.toString()),
      receivedQty: 0,
      companyId,
      facilityId,
      quantityDecimal,
      unitPriceDecimal,
      totalPriceDecimal,
      receivedQuantityDecimal: new Prisma.Decimal(0),
      inventoryDisposition: 'UNRESOLVED' as const,
    };
  });
  const totalAmount = prepared.reduce(
    (sum, item) => sum.plus(item.totalPriceDecimal),
    new Prisma.Decimal(0),
  );
  return { prepared, totalAmount };
}

/**
 * Nested writes use Prisma's checked input because the parent relation already
 * owns purchaseOrderId/companyId. Explicitly connect the two remaining
 * tenant-scoped relations instead of passing companyId/facilityId as unknown
 * unchecked fields; the latter only appears to work in mocks and fails at
 * runtime with Prisma's checked relation validator.
 */
export function buildNestedPurchaseOrderItems(
  items: Array<Record<string, any>>,
  companyId: string,
  facilityId: string,
): any[] {
  return items.map((item) => {
    const commercialFields = { ...item };
    const partId = commercialFields.partId;
    const inventoryItemId = commercialFields.inventoryItemId;
    delete commercialFields.partId;
    delete commercialFields.inventoryItemId;
    delete commercialFields.companyId;
    delete commercialFields.facilityId;
    return {
      ...commercialFields,
      ...(partId ? { part: { connect: { id_companyId: { id: partId, companyId } } } } : {}),
      ...(inventoryItemId ? { inventoryItem: { connect: { id_companyId: { id: inventoryItemId, companyId } } } } : {}),
      company: { connect: { id: companyId } },
      facility: { connect: { id_companyId: { id: facilityId, companyId } } },
    };
  });
}

export const purchaseOrderService = {
  async getAll(
    prisma: TenantPrismaClient,
    companyId: string,
    filters: {
      status?: PurchaseOrderStatus;
      facilityId?: string;
      facilityIds?: string[];
      vendorName?: string;
      search?: string;
      canSeeCommercial?: boolean;
      startDate?: Date;
      endDate?: Date;
    },
    pagination: { page: number; limit: number }
  ) {
    const where: any = { companyId };
    
    if (filters.status) where.status = filters.status;
    if (filters.facilityId) where.facilityId = filters.facilityId;
    if (filters.facilityIds) where.facilityId = { in: filters.facilityIds };
    // The HTTP route always sets this actor-derived flag. Existing internal
    // callers predate it, so only an explicit low-role value disables a
    // supplier filter rather than silently changing their manager workflows.
    if (filters.vendorName && filters.canSeeCommercial !== false) where.vendorName = filters.vendorName;
    if (filters.search) {
      where.OR = [
        { poNumber: { contains: filters.search, mode: 'insensitive' } },
        ...(filters.canSeeCommercial ? [{ vendorName: { contains: filters.search, mode: 'insensitive' } }] : []),
      ];
    }
    if (filters.startDate || filters.endDate) {
      where.createdAt = {};
      if (filters.startDate) where.createdAt.gte = filters.startDate;
      if (filters.endDate) where.createdAt.lte = filters.endDate;
    }

    const [items, total] = await Promise.all([
      prisma.purchaseOrder.findMany({
        where,
        include: {
          items: {
            select: {
              id: true,
              partId: true,
              description: true,
              // Decimal columns are the authoritative read contract.  The
              // nullable legacy mirrors are included only for old clients.
              quantity: true,
              quantityDecimal: true,
              unitPrice: true,
              unitPriceDecimal: true,
              totalPrice: true,
              totalPriceDecimal: true,
              receivedQty: true,
              receivedQuantityDecimal: true,
              inventoryDisposition: true,
              inventoryItemId: true,
              version: true,
              createdAt: true,
              updatedAt: true,
            },
          },
          _count: { select: { items: true } }
        },
        orderBy: { createdAt: 'desc' },
        skip: (pagination.page - 1) * pagination.limit,
        take: pagination.limit
      }),
      prisma.purchaseOrder.count({ where })
    ]);

    const facilityIds = [...new Set(items.map((item) => item.facilityId))];
    const facilities = await prisma.facility.findMany({
      where: { id: { in: facilityIds } },
      select: { id: true, name: true },
    });
    const facilityById = new Map(facilities.map((facility) => [facility.id, facility]));

    return {
      items: items.map((item) => ({ ...item, facility: facilityById.get(item.facilityId) ?? null })),
      total,
      page: pagination.page,
      limit: pagination.limit,
    };
  },

  async getById(prisma: TenantPrismaClient, companyId: string, id: string) {
    const po = await prisma.purchaseOrder.findFirst({
      where: { id, companyId },
      include: {
        items: {
          include: {
            part: true,
            inventoryItem: { select: { id: true, name: true, unit: true, version: true } },
          },
        },
        approvedByUser: { select: { id: true, name: true } },
        materialRequest: { select: { id: true, requestedById: true } },
      }
    });

    if (!po) {
      throw new NotFoundError('Purchase order not found', 'PURCHASE_ORDER_NOT_FOUND');
    }

    const facility = await prisma.facility.findFirst({
      where: { id: po.facilityId },
      select: { id: true, name: true },
    });

    return { ...po, facility };
  },

  async getStats(
    prisma: TenantPrismaClient,
    companyId: string,
    facilityId?: string,
    facilityIds?: string[]
  ) {
    const where: any = { companyId };
    if (facilityId) where.facilityId = facilityId;
    if (facilityIds) where.facilityId = { in: facilityIds };

    const [byStatus, totals] = await Promise.all([
      prisma.purchaseOrder.groupBy({
        by: ['status'],
        where,
        _count: { _all: true },
        _sum: { totalAmount: true },
      }),
      prisma.purchaseOrder.aggregate({
        where,
        _count: { _all: true },
        _sum: { totalAmount: true },
      }),
    ]);

    return {
      totalOrders: totals._count._all,
      totalAmount: totals._sum.totalAmount ?? 0,
      byStatus: Object.fromEntries(byStatus.map((row) => [row.status, {
        count: row._count._all,
        totalAmount: row._sum.totalAmount ?? 0,
      }])),
    };
  },

  async create(
    prisma: TenantPrismaClient,
    companyId: string,
    userId: string,
    data: CreatePurchaseOrderInput
  ) {
    // SECURITY: non-sequential PO number to prevent volume enumeration.
    // `PO-2026-0042` told a competitor "this tenant placed 42 POs in 2026"
    // (and within-tenant TECHNICIAN/REQUESTER could probe to find documents).
    // Year segment kept for human chronology; trailing 6 hex chars are random
    // (~16.7M combinations/year, no enumeration). Caller catches P2002 retry.
    const year = new Date().getFullYear();
    const random = crypto.randomBytes(3).toString('hex').toUpperCase();
    const poNumber = `PO-${year}-${random}`;

    // Calculate all commercial values with Decimal.  The legacy numeric
    // mirrors are populated only when they can represent the exact value.
    const { prepared: itemsWithTotals, totalAmount } = prepareItems(data.items, companyId, data.facilityId);

    const partIds = [...new Set(itemsWithTotals.map((item) => item.partId).filter(Boolean))] as string[];
    if (partIds.length > 0) {
      const parts = await prisma.part.findMany({
        where: { id: { in: partIds }, companyId },
        select: { id: true, system: { select: { facilityId: true } } },
      });
      if (parts.length !== partIds.length || parts.some((part) => part.system.facilityId !== data.facilityId)) {
        throw new BadRequestError('Purchase order items must belong to the selected facility');
      }
    }

    const po = await prisma.purchaseOrder.create({
      data: {
        ...(data.id ? { id: data.id } : {}),
        companyId,
        facilityId: data.facilityId,
        poNumber,
        vendorName: data.vendorName,
        vendorEmail: data.vendorEmail,
        vendorPhone: data.vendorPhone,
        status: PurchaseOrderStatus.DRAFT,
        // `totalAmount` is a legacy Float column; line Decimal fields remain
        // authoritative.  Keep this compatibility aggregate populated for
        // existing readers without using it for quantity arithmetic.
        totalAmount: Number(totalAmount.toString()),
        notes: data.notes,
        expectedDate: data.expectedDate,
        ...(data.createdById ? {
          createdById: data.createdById,
          createdByNameSnapshot: data.createdByName ?? undefined,
        } : {}),
        items: {
          create: buildNestedPurchaseOrderItems(itemsWithTotals, companyId, data.facilityId)
        }
      },
      include: {
        items: true
      }
    });

    logger.info('Purchase order created', { poId: po.id, poNumber, companyId, userId });
    return po;
  },

  async update(
    prisma: TenantPrismaClient,
    companyId: string,
    id: string,
    data: UpdatePurchaseOrderInput,
    withinTransaction = false,
    expectedVersion?: number,
  ): Promise<any> {
    if (!withinTransaction) {
      return prisma.$transaction(async (tx) => purchaseOrderService.update(
        tx as unknown as TenantPrismaClient,
        companyId,
        id,
        data,
        true,
        expectedVersion,
      ));
    }

    if (expectedVersion !== undefined
      && (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1)) {
      throw new BadRequestError('expectedVersion must be a positive integer', 'PROCUREMENT_INVALID_VERSION');
    }

    const existing = await prisma.purchaseOrder.findFirst({
      where: { id, companyId }
    });

    if (!existing) {
      throw new NotFoundError('Purchase order not found', 'PURCHASE_ORDER_NOT_FOUND');
    }

    // Only DRAFT can be edited
    if (existing.status !== PurchaseOrderStatus.DRAFT) {
      throw new ConflictError('Only draft purchase orders can be edited');
    }

    const updateData: any = {};
    
    if (data.notes !== undefined) updateData.notes = data.notes;
    if (data.vendorName !== undefined) updateData.vendorName = data.vendorName;
    if (data.vendorEmail !== undefined) updateData.vendorEmail = data.vendorEmail;
    if (data.vendorPhone !== undefined) updateData.vendorPhone = data.vendorPhone;
    if (data.expectedDate !== undefined) updateData.expectedDate = data.expectedDate;

    // Update items if provided
    if (data.items && data.items.length > 0) {
      const partIds = [...new Set(data.items.map((item) => item.partId).filter(Boolean))] as string[];
      if (partIds.length > 0) {
        const parts = await prisma.part.findMany({
          where: { id: { in: partIds }, companyId },
          select: { id: true, system: { select: { facilityId: true } } },
        });
        if (parts.length !== partIds.length || parts.some((part) => part.system.facilityId !== existing.facilityId)) {
          throw new BadRequestError('Purchase order items must belong to the purchase order facility');
        }
      }

      // Delete existing items and recreate
      await prisma.purchaseOrderItem.deleteMany({
        where: { purchaseOrderId: id }
      });

      const { prepared: itemsWithTotals, totalAmount } = prepareItems(data.items, companyId, existing.facilityId);

      updateData.items = {
        create: buildNestedPurchaseOrderItems(itemsWithTotals, companyId, existing.facilityId)
      };

      // Recalculate total
      updateData.totalAmount = Number(totalAmount.toString());
    }

    let po: any;
    if (expectedVersion === undefined) {
      // Compatibility path for internal legacy callers. HTTP mutations use
      // the durable command wrapper below and therefore always take the CAS
      // branch. Keep this path unchanged for old scripts/tests.
      po = await prisma.purchaseOrder.update({
        where: { id },
        data: updateData,
        include: {
          items: true
        }
      });
    } else {
      // A draft edit must advance the aggregate version atomically. The
      // updateMany predicate is the optimistic-lock boundary; the row lock it
      // acquires is held until the surrounding transaction commits, so the
      // delete/recreate item replacement cannot interleave with another edit.
      const scalarUpdate = { ...updateData };
      delete scalarUpdate.items;
      scalarUpdate.version = { increment: 1 };
      const changed = await prisma.purchaseOrder.updateMany({
        where: {
          id,
          companyId,
          status: PurchaseOrderStatus.DRAFT,
          version: expectedVersion,
        },
        data: scalarUpdate,
      });
      if (changed.count !== 1) {
        throw new ConflictError('Purchase order was modified; refresh and retry', 'PROCUREMENT_VERSION_CONFLICT');
      }
      po = await prisma.purchaseOrder.update({
        where: { id },
        data: updateData.items ? { items: updateData.items } : {},
        include: { items: true },
      });
    }

    logger.info('Purchase order updated', { poId: id, companyId });
    return po;
  },

  async delete(prisma: TenantPrismaClient, companyId: string, id: string) {
    const existing = await prisma.purchaseOrder.findFirst({
      where: { id, companyId }
    });

    if (!existing) {
      throw new NotFoundError('Purchase order not found', 'PURCHASE_ORDER_NOT_FOUND');
    }

    // Only DRAFT can be deleted
    if (existing.status !== PurchaseOrderStatus.DRAFT) {
      throw new ConflictError('Only draft purchase orders can be deleted');
    }

    await prisma.purchaseOrder.delete({ where: { id } });

    logger.info('Purchase order deleted', { poId: id, companyId });
    return { success: true };
  },

  async submit(prisma: TenantPrismaClient, companyId: string, id: string) {
    const po = await prisma.purchaseOrder.findFirst({
      where: { id, companyId },
      include: {
        materialRequest: { select: { id: true, requestedById: true, facilityId: true } },
      },
    });

    if (!po) {
      throw new NotFoundError('Purchase order not found', 'PURCHASE_ORDER_NOT_FOUND');
    }

    if (po.status !== PurchaseOrderStatus.DRAFT) {
      throw new ConflictError('Only draft purchase orders can be submitted');
    }

    const updated = await prisma.purchaseOrder.update({
      where: { id },
      data: { status: PurchaseOrderStatus.PENDING_APPROVAL },
      include: {
        items: true
      }
    });

    logger.info('Purchase order submitted for approval', { poId: id, companyId });
    return updated;
  },

  async approve(
    prisma: TenantPrismaClient,
    companyId: string,
    id: string,
    userId: string
  ) {
    const po = await prisma.purchaseOrder.findFirst({
      where: { id, companyId },
      include: {
        materialRequest: { select: { id: true, requestedById: true, facilityId: true } },
      },
    });

    if (!po) {
      throw new NotFoundError('Purchase order not found', 'PURCHASE_ORDER_NOT_FOUND');
    }

    if (po.status !== PurchaseOrderStatus.PENDING_APPROVAL) {
      throw new ConflictError('Only pending purchase orders can be approved');
    }

    const updated = await prisma.purchaseOrder.update({
      where: { id },
      data: {
        status: PurchaseOrderStatus.APPROVED,
        approvedBy: userId,
        approvedAt: new Date()
      },
      include: {
        items: true
      }
    });

    // Material-request conversions carry the requester through to the PO. Keep
    // the requester informed when the final PO approval happens; the manager's
    // approval inbox is already notified when the PO enters PENDING_APPROVAL.
    if (po.materialRequest?.requestedById) {
      try {
        await prisma.notification.create({
          data: {
            type: NotificationType.PURCHASE_ORDER_APPROVED,
            title: 'Purchase order approved',
            message: `Purchase order ${updated.poNumber} was approved`,
            metadata: { purchaseOrderId: id, materialRequestId: po.materialRequest.id, facilityId: po.materialRequest.facilityId },
            userId: po.materialRequest.requestedById,
            companyId,
          },
        });
      } catch (error) {
        logger.error('Purchase order approved but requester notification failed', { error, poId: id, companyId });
      }
    }

    logger.info('Purchase order approved', { poId: id, companyId, approvedBy: userId });
    return updated;
  },

  async order(prisma: TenantPrismaClient, companyId: string, id: string) {
    const po = await prisma.purchaseOrder.findFirst({
      where: { id, companyId }
    });

    if (!po) {
      throw new NotFoundError('Purchase order not found', 'PURCHASE_ORDER_NOT_FOUND');
    }

    if (po.status !== PurchaseOrderStatus.APPROVED) {
      throw new ConflictError('Only approved purchase orders can be ordered');
    }

    const updated = await prisma.purchaseOrder.update({
      where: { id },
      data: {
        status: PurchaseOrderStatus.SENT
      },
      include: {
        items: true
      }
    });

    logger.info('Purchase order sent to supplier', { poId: id, companyId });
    return updated;
  },

  /**
   * The pre-CP3 receipt API is retired. Receipt writes must go through
   * purchaseReceiptService's durable command endpoint so the idempotency
   * key, audit, outbox, PO/item CAS and stock movement share one transaction.
   */
  async receive(..._args: unknown[]): Promise<never> {
    throw new ConflictError(
      'Legacy purchase-order receipt API is retired; use the durable receipt command endpoint',
      'LEGACY_RECEIPT_UNSUPPORTED',
    );
  },

  async cancel(prisma: TenantPrismaClient, companyId: string, id: string) {
    const po = await prisma.purchaseOrder.findFirst({
      where: { id, companyId }
    });

    if (!po) {
      throw new NotFoundError('Purchase order not found', 'PURCHASE_ORDER_NOT_FOUND');
    }

    // Can only cancel DRAFT, PENDING, or APPROVED
    if (po.status === PurchaseOrderStatus.SENT || 
        po.status === PurchaseOrderStatus.RECEIVED || 
        po.status === PurchaseOrderStatus.CANCELLED) {
      throw new ConflictError('Cannot cancel purchase orders that are already sent or received');
    }

    const updated = await prisma.purchaseOrder.update({
      where: { id },
      data: { status: PurchaseOrderStatus.CANCELLED },
      include: {
        items: true
      }
    });

    logger.info('Purchase order cancelled', { poId: id, companyId });
    return updated;
  },

  async generatePdf(prisma: TenantPrismaClient, companyId: string, id: string) {
    const po = await this.getById(prisma, companyId, id);

    const escapeHtml = (value: unknown) => String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');

    const rows = po.items.map((item) => {
      const quantity = item.quantityDecimal ?? item.quantity ?? 0;
      const unitPrice = item.unitPriceDecimal ?? item.unitPrice ?? 0;
      const totalPrice = item.totalPriceDecimal ?? item.totalPrice ?? 0;
      return `
      <tr>
        <td>${escapeHtml(item.description)}</td>
        <td>${escapeHtml(String(quantity))}</td>
        <td>${Number(unitPrice).toFixed(2)} ${escapeHtml(po.currency)}</td>
        <td>${Number(totalPrice).toFixed(2)} ${escapeHtml(po.currency)}</td>
      </tr>`;
    }).join('');

    const content = `
      <p><strong>Vendor:</strong> ${escapeHtml(po.vendorName)}</p>
      <p><strong>Status:</strong> ${escapeHtml(po.status)}</p>
      <p><strong>Facility:</strong> ${escapeHtml(po.facility?.name ?? po.facilityId)}</p>
      <table>
        <thead><tr><th>Description</th><th>Quantity</th><th>Unit price</th><th>Total</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <p><strong>Total:</strong> ${Number(po.totalAmount ?? 0).toFixed(2)} ${escapeHtml(po.currency)}</p>`;

    return generatePDF(buildReportHtml({
      title: `Purchase Order ${po.poNumber}`,
      summary: {},
      content,
    }), {
      headerText: po.poNumber,
    });
  }
};
