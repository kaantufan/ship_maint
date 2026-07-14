import crypto from 'crypto';
import { PurchaseOrderStatus } from '@prisma/client';
import { TenantPrismaClient } from '../config/tenantPrisma';
import logger from '../config/logger';
import { buildReportHtml, generatePDF } from './reporting/pdfGenerator';
import { BadRequestError, ConflictError, NotFoundError } from '../utils/errors';
import { applyLinkedStockDelta, InventoryServiceError } from './inventoryService';

interface CreatePurchaseOrderInput {
  facilityId: string;
  vendorName: string;
  vendorEmail?: string;
  vendorPhone?: string;
  notes?: string;
  expectedDate?: Date;
  items: Array<{
    partId?: string;
    description: string;
    quantity: number;
    unitPrice: number;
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
    quantity: number;
    unitPrice: number;
  }>;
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
      startDate?: Date;
      endDate?: Date;
    },
    pagination: { page: number; limit: number }
  ) {
    const where: any = { companyId };
    
    if (filters.status) where.status = filters.status;
    if (filters.facilityId) where.facilityId = filters.facilityId;
    if (filters.facilityIds) where.facilityId = { in: filters.facilityIds };
    if (filters.vendorName) where.vendorName = filters.vendorName;
    if (filters.search) {
      where.OR = [
        { poNumber: { contains: filters.search, mode: 'insensitive' } },
        { vendorName: { contains: filters.search, mode: 'insensitive' } },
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
          items: { select: { id: true, description: true, quantity: true, unitPrice: true, totalPrice: true, receivedQty: true } },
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
        items: { include: { part: true } }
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

    // Calculate totals
    const itemsWithTotals = data.items.map(item => ({
      ...item,
      totalPrice: item.quantity * item.unitPrice
    }));

    const totalAmount = itemsWithTotals.reduce((sum, item) => sum + item.totalPrice, 0);

    const partIds = [...new Set(itemsWithTotals.map((item) => item.partId).filter(Boolean))] as string[];
    if (partIds.length > 0) {
      const parts = await prisma.part.findMany({
        where: { id: { in: partIds } },
        select: { id: true, system: { select: { facilityId: true } } },
      });
      if (parts.length !== partIds.length || parts.some((part) => part.system.facilityId !== data.facilityId)) {
        throw new BadRequestError('Purchase order items must belong to the selected facility');
      }
    }

    const po = await prisma.purchaseOrder.create({
      data: {
        companyId,
        facilityId: data.facilityId,
        poNumber,
        vendorName: data.vendorName,
        vendorEmail: data.vendorEmail,
        vendorPhone: data.vendorPhone,
        status: PurchaseOrderStatus.DRAFT,
        totalAmount,
        notes: data.notes,
        expectedDate: data.expectedDate,
        items: {
          create: itemsWithTotals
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
    withinTransaction = false
  ): Promise<any> {
    if (!withinTransaction) {
      return prisma.$transaction(async (tx) => purchaseOrderService.update(
        tx as unknown as TenantPrismaClient,
        companyId,
        id,
        data,
        true
      ));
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

      const itemsWithTotals = data.items.map(item => ({
        partId: item.partId,
        description: item.description,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        totalPrice: item.quantity * item.unitPrice
      }));

      updateData.items = {
        create: itemsWithTotals
      };

      // Recalculate total
      updateData.totalAmount = itemsWithTotals.reduce((sum, item) => sum + item.totalPrice, 0);
    }

    const po = await prisma.purchaseOrder.update({
      where: { id },
      data: updateData,
      include: {
        items: true
      }
    });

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
      where: { id, companyId }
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
      where: { id, companyId }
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

  async receive(
    prisma: TenantPrismaClient,
    companyId: string,
    id: string,
    userId: string,
    receivedItems: Array<{ itemId: string; receivedQty: number }>,
    withinTransaction = false
  ): Promise<any> {
    if (!withinTransaction) {
      return prisma.$transaction(async (tx) => purchaseOrderService.receive(
        tx as unknown as TenantPrismaClient,
        companyId,
        id,
        userId,
        receivedItems,
        true
      ));
    }

    if (!Array.isArray(receivedItems) || receivedItems.length === 0) {
      throw new BadRequestError('At least one purchase order item must be received');
    }

    const po = await prisma.purchaseOrder.findFirst({
      where: { id, companyId },
      include: { items: true }
    });

    if (!po) {
      throw new NotFoundError('Purchase order not found', 'PURCHASE_ORDER_NOT_FOUND');
    }

    if (po.status !== PurchaseOrderStatus.SENT && po.status !== PurchaseOrderStatus.PARTIALLY_RECEIVED) {
      throw new ConflictError('Only sent purchase orders can be received');
    }

    const facility = await prisma.facility.findFirst({
      where: { id: po.facilityId, companyId, isActive: true, deletedAt: null },
      select: { id: true },
    });
    if (!facility) throw new NotFoundError('Purchase order not found', 'PURCHASE_ORDER_NOT_FOUND');

    const actor = await prisma.user.findFirst({
      where: { id: userId, companyId, isActive: true, deletedAt: null },
      select: { id: true, name: true },
    });
    if (!actor) throw new NotFoundError('Receiving actor not found', 'RECEIVING_ACTOR_NOT_FOUND');

    const receivedIds = receivedItems.map((item) => item.itemId);
    if (new Set(receivedIds).size !== receivedIds.length) {
      throw new BadRequestError('Each purchase order item may only be received once per request');
    }

    for (const received of receivedItems) {
      const item = po.items.find((candidate) => candidate.id === received.itemId);
      if (!item) throw new BadRequestError('Purchase order item not found');
      if (!Number.isSafeInteger(received.receivedQty) || received.receivedQty <= 0) {
        throw new BadRequestError('Received quantity must be a positive whole number');
      }
      if (!Number.isSafeInteger(item.quantity) || !Number.isSafeInteger(item.receivedQty)) {
        throw new ConflictError('Purchase order item quantity is invalid', 'PURCHASE_ORDER_QUANTITY_CORRUPT');
      }
      if (item.quantity < 1 || item.receivedQty < 0 || item.receivedQty > item.quantity) {
        throw new ConflictError('Purchase order item quantity is invalid', 'PURCHASE_ORDER_QUANTITY_CORRUPT');
      }
      if (received.receivedQty > item.quantity - item.receivedQty) {
        throw new BadRequestError(`Received quantity exceeds remaining quantity for ${item.description}`);
      }
    }

    const prepared = [] as Array<{
      received: { itemId: string; receivedQty: number };
      item: typeof po.items[number];
      inventoryItem: any | null;
    }>;
    for (const received of receivedItems) {
      const item = po.items.find(i => i.id === received.itemId)!;
      let inventoryItem: any | null = null;
      if (item.partId) {
        const part = await prisma.part.findFirst({
          where: {
            id: item.partId,
            companyId,
            deletedAt: null,
            system: {
              companyId,
              facilityId: po.facilityId,
              deletedAt: null,
              facility: { companyId, isActive: true, deletedAt: null },
            },
          },
          select: { id: true },
        });
        if (!part) throw new BadRequestError('Purchase order item does not belong to the purchase order facility');

        const bomMappings = await prisma.billOfMaterial.findMany({
          where: { partId: item.partId, companyId },
          include: { inventoryItem: true },
          take: 2,
        });
        if (bomMappings.length !== 1) {
          throw new ConflictError('Part must have exactly one inventory BOM mapping before receiving');
        }
        inventoryItem = bomMappings[0].inventoryItem;
        if (!inventoryItem || inventoryItem.companyId !== companyId
          || inventoryItem.facilityId !== po.facilityId || inventoryItem.deletedAt) {
          throw new ConflictError('Inventory mapping is unavailable for the purchase order facility');
        }
      }
      prepared.push({ received, item, inventoryItem });
    }

    const rollingInventoryVersions = new Map<string, number>();
    for (const entry of prepared) {
      const { received, item, inventoryItem } = entry;

      const newReceivedQty = item.receivedQty + received.receivedQty;
      
      const itemUpdate = await prisma.purchaseOrderItem.updateMany({
        where: {
          id: received.itemId,
          purchaseOrderId: id,
          receivedQty: item.receivedQty,
        },
        data: { receivedQty: newReceivedQty }
      });
      if (itemUpdate.count !== 1) {
        throw new ConflictError('Purchase order item was changed by another request; retry receiving');
      }

      if (inventoryItem) {
        try {
          const expectedVersion = rollingInventoryVersions.get(inventoryItem.id) ?? inventoryItem.version;
          // Temporary schema boundary: StockMovement has no purchaseOrder FK.
          // The helper persists both immutable PO IDs in the reason and leaves
          // workOrderId/maintenanceRecordId empty; never manufacture a parent.
          const stock = await applyLinkedStockDelta(prisma, {
            companyId,
            facilityId: po.facilityId,
            itemId: inventoryItem.id,
            direction: 'IN',
            quantity: received.receivedQty,
            expectedVersion,
            actor,
            reason: `poNumber=${po.poNumber}`,
            parent: { purchaseOrderId: po.id, purchaseOrderItemId: item.id },
          });
          rollingInventoryVersions.set(inventoryItem.id, stock.version);
        } catch (error) {
          if (error instanceof InventoryServiceError) {
            if (error.code === 'INVENTORY_ITEM_NOT_FOUND') {
              throw new ConflictError('Inventory mapping is unavailable for the purchase order facility');
            }
            throw new ConflictError(error.message, error.code);
          }
          throw error;
        }
      }
    }

    // Check if fully received
    const updatedItems = await prisma.purchaseOrderItem.findMany({
      where: { purchaseOrderId: id }
    });

    const allReceived = updatedItems.every(item => item.receivedQty >= item.quantity);
    const someReceived = updatedItems.some(item => item.receivedQty > 0);

    let newStatus: PurchaseOrderStatus = po.status;
    if (allReceived) {
      newStatus = PurchaseOrderStatus.RECEIVED;
    } else if (someReceived) {
      newStatus = PurchaseOrderStatus.PARTIALLY_RECEIVED;
    }

    const statusUpdate = await prisma.purchaseOrder.updateMany({
      where: { id, companyId, status: po.status },
      data: { status: newStatus },
    });
    if (statusUpdate.count !== 1) {
      throw new ConflictError('Purchase order was changed by another request; retry receiving');
    }
    const updated = await prisma.purchaseOrder.findFirst({
      where: { id, companyId },
      include: { items: true },
    });
    if (!updated) throw new NotFoundError('Purchase order not found', 'PURCHASE_ORDER_NOT_FOUND');

    logger.info('Purchase order received', { 
      poId: id, 
      companyId, 
      status: newStatus,
      items: receivedItems.length 
    });
    return updated;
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

    const rows = po.items.map((item) => `
      <tr>
        <td>${escapeHtml(item.description)}</td>
        <td>${item.quantity}</td>
        <td>${item.unitPrice.toFixed(2)} ${escapeHtml(po.currency)}</td>
        <td>${Number(item.totalPrice ?? item.quantity * item.unitPrice).toFixed(2)} ${escapeHtml(po.currency)}</td>
      </tr>`).join('');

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
