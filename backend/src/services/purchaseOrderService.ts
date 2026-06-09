import crypto from 'crypto';
import { PurchaseOrderStatus } from '@prisma/client';
import { TenantPrismaClient } from '../config/tenantPrisma';
import logger from '../config/logger';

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
      startDate?: Date;
      endDate?: Date;
    },
    pagination: { page: number; limit: number }
  ) {
    const where: any = { companyId };
    
    if (filters.status) where.status = filters.status;
    if (filters.facilityId) where.facilityId = filters.facilityId;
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

    return { items, total, page: pagination.page, limit: pagination.limit };
  },

  async getById(prisma: TenantPrismaClient, companyId: string, id: string) {
    const po = await prisma.purchaseOrder.findFirst({
      where: { id, companyId },
      include: {
        items: true
      }
    });

    if (!po) {
      throw new Error('Purchase order not found');
    }

    return po;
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
    data: UpdatePurchaseOrderInput
  ) {
    const existing = await prisma.purchaseOrder.findFirst({
      where: { id, companyId }
    });

    if (!existing) {
      throw new Error('Purchase order not found');
    }

    // Only DRAFT can be edited
    if (existing.status !== PurchaseOrderStatus.DRAFT) {
      throw new Error('Only draft purchase orders can be edited');
    }

    const updateData: any = {};
    
    if (data.notes !== undefined) updateData.notes = data.notes;
    if (data.vendorName !== undefined) updateData.vendorName = data.vendorName;
    if (data.vendorEmail !== undefined) updateData.vendorEmail = data.vendorEmail;
    if (data.vendorPhone !== undefined) updateData.vendorPhone = data.vendorPhone;
    if (data.expectedDate !== undefined) updateData.expectedDate = data.expectedDate;

    // Update items if provided
    if (data.items && data.items.length > 0) {
      // Delete existing items and recreate
      await prisma.purchaseOrderItem.deleteMany({
        where: { purchaseOrderId: id }
      });

      const itemsWithTotals = data.items.map(item => ({
        ...item,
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
      throw new Error('Purchase order not found');
    }

    // Only DRAFT can be deleted
    if (existing.status !== PurchaseOrderStatus.DRAFT) {
      throw new Error('Only draft purchase orders can be deleted');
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
      throw new Error('Purchase order not found');
    }

    if (po.status !== PurchaseOrderStatus.DRAFT) {
      throw new Error('Only draft purchase orders can be submitted');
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
      throw new Error('Purchase order not found');
    }

    if (po.status !== PurchaseOrderStatus.PENDING_APPROVAL) {
      throw new Error('Only pending purchase orders can be approved');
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
      throw new Error('Purchase order not found');
    }

    if (po.status !== PurchaseOrderStatus.APPROVED) {
      throw new Error('Only approved purchase orders can be ordered');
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
    receivedItems: Array<{ itemId: string; receivedQty: number }>
  ) {
    const po = await prisma.purchaseOrder.findFirst({
      where: { id, companyId },
      include: { items: true }
    });

    if (!po) {
      throw new Error('Purchase order not found');
    }

    if (po.status !== PurchaseOrderStatus.SENT && po.status !== PurchaseOrderStatus.PARTIALLY_RECEIVED) {
      throw new Error('Only sent purchase orders can be received');
    }

    // Update received quantities
    for (const received of receivedItems) {
      const item = po.items.find(i => i.id === received.itemId);
      if (!item) continue;

      const newReceivedQty = item.receivedQty + received.receivedQty;
      
      await prisma.purchaseOrderItem.update({
        where: { id: received.itemId },
        data: { receivedQty: newReceivedQty }
      });

      // Update inventory if partId exists
      if (item.partId) {
        // Find the inventory item for this part
        const inventoryItem = await prisma.inventoryItem.findFirst({
          where: { companyId, id: item.partId }
        });

        if (inventoryItem) {
          const previousStock = inventoryItem.currentStock;
          const newStock = previousStock + received.receivedQty;

          await prisma.inventoryItem.update({
            where: { id: inventoryItem.id },
            data: { currentStock: newStock }
          });

          // Create stock movement record
          await prisma.stockMovement.create({
            data: {
              inventoryItemId: inventoryItem.id,
              type: 'IN',
              quantity: received.receivedQty,
              previousStock,
              newStock,
              reason: `Received from PO ${po.poNumber}`,
              performedById: userId,
              companyId
            }
          });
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

    const updated = await prisma.purchaseOrder.update({
      where: { id },
      data: { status: newStatus },
      include: {
        items: true
      }
    });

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
      throw new Error('Purchase order not found');
    }

    // Can only cancel DRAFT, PENDING, or APPROVED
    if (po.status === PurchaseOrderStatus.SENT || 
        po.status === PurchaseOrderStatus.RECEIVED || 
        po.status === PurchaseOrderStatus.CANCELLED) {
      throw new Error('Cannot cancel purchase orders that are already sent or received');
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
    
    // PDF generation logic would go here
    // For now, return the PO data that would be used to generate PDF
    return {
      ...po,
      pdfUrl: null // Placeholder for actual PDF URL
    };
  }
};
