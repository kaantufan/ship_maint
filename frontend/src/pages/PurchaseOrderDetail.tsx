import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router-dom';
import { inventoryAPI, purchaseOrdersAPI } from '../services/api';
import type { PurchaseOrder, PurchaseOrderAllowedAction } from '../services/api/purchaseOrders';
import { createProcurementIdempotencyKey } from '../services/api/materialRequests';
import { useNetworkStore } from '../store/networkStore';
import ConfirmDialog from '../components/ConfirmDialog';
import PurchaseOrderCreate from './PurchaseOrderCreate';
import { useCapabilities } from '../hooks/useCapabilities';
import { CAPABILITY_KEYS } from '../config/capabilityRegistry';
import { queryKeys } from '../services/queryKeys';
import {
  Card,
  CardHeader,
  CardContent,
  Button,
  Badge,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle
} from '../components/ui';
import {
  ArrowLeft,
  FileText,
  CheckCircle as CheckCircle2,
  Clock,
  Truck,
  Package,
  Printer,
  CircleNotch as Loader2,
  CaretRight as ChevronRight
} from '@phosphor-icons/react';
import { format } from 'date-fns';
import { getDateLocale } from '../lib/dateLocale';
import { formatCurrency } from '../lib/format';
import type { DecimalString } from '../lib/decimalString';
import { parseQuantityDecimalString } from '../lib/decimalString';
import Decimal from 'decimal.js';
import { offlineMutationMessage } from '../db/offlinePolicy';
import toast from 'react-hot-toast';

const STATUS_FLOW = [
  { key: 'DRAFT', label: 'Draft', icon: FileText },
  { key: 'PENDING_APPROVAL', label: 'Pending', icon: Clock },
  { key: 'APPROVED', label: 'Approved', icon: CheckCircle2 },
  { key: 'SENT', label: 'Sent', icon: Truck },
  { key: 'RECEIVED', label: 'Received', icon: Package }
];

const STATUS_COLORS = {
  DRAFT: 'default',
  PENDING_APPROVAL: 'warning',
  REJECTED: 'danger',
  APPROVED: 'success',
  SENT: 'info',
  PARTIALLY_RECEIVED: 'warning',
  RECEIVED: 'success',
  CANCELLED: 'danger'
} as const;

function orderedQuantity(item: any): string {
  return String(item.quantityDecimal ?? item.quantity ?? '0');
}

function receivedQuantity(item: any): string {
  return String(item.receivedQuantityDecimal ?? item.receivedQty ?? '0');
}

export default function PurchaseOrderDetail() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { id } = useParams<{ id: string }>();
  const queryClient = useQueryClient();
  const isOnline = useNetworkStore((state) => state.isOnline);
  const { can } = useCapabilities(null);
  const canWrite = can(CAPABILITY_KEYS.PROCUREMENT_CREATE);
  const canManage = can(CAPABILITY_KEYS.PROCUREMENT_APPROVE);
  const canSeeCommercial = canManage;

  const [isReceiveOpen, setIsReceiveOpen] = useState(false);
  const [cancelConfirmOpen, setCancelConfirmOpen] = useState(false);
  const [receivedItems, setReceivedItems] = useState<Record<string, { receivedQty: string; inventoryItemId?: string }>>({});
  const [mappingInventoryIds, setMappingInventoryIds] = useState<Record<string, string>>({});
  const [isRejectOpen, setIsRejectOpen] = useState(false);
  const [rejectionReason, setRejectionReason] = useState('');
  const [isEditing, setIsEditing] = useState(false);

  const { data: poData, isLoading, isError } = useQuery({
    queryKey: queryKeys.purchaseOrders.detail(id!),
    queryFn: () => purchaseOrdersAPI.getById(id!),
    enabled: !!id
  });

  // Receipt destinations are selected from the facility-scoped inventory
  // catalogue. The old UI only collected a quantity, which forced the API to
  // infer a destination through BOM rows and could silently stock the wrong
  // item. Loading is lazy so opening other PO states does not add a request.
  const facilityId = poData?.data?.facilityId as string | undefined;
  const { data: inventoryData, isLoading: isInventoryLoading } = useQuery({
    queryKey: queryKeys.inventory.list({ facilityId, limit: 500 }),
    queryFn: () => inventoryAPI.getAll({ facilityId, limit: 500 }),
    enabled: isReceiveOpen && !!facilityId && Boolean(poData?.data?.items?.some((item: any) => item.inventoryDisposition === 'UNRESOLVED')),
  });
  const receiptInventory = inventoryData?.data ?? [];

  const reconcilePurchaseOrderTransition = async (
    response: { data?: PurchaseOrder },
    options: { inventoryChanged?: boolean } = {},
  ) => {
    const detailKey = queryKeys.purchaseOrders.detail(id!);
    if (response.data) {
      queryClient.setQueryData<{ success?: boolean; data?: PurchaseOrder }>(detailKey, (current) => ({
        ...current,
        success: current?.success ?? true,
        data: {
          ...current?.data,
          ...response.data,
          // Transition responses do not calculate actor-specific actions.
          // Fail closed until the authoritative detail request completes.
          allowedActions: [],
        } as PurchaseOrder,
      }));
    }
    const invalidations = [
      queryClient.invalidateQueries({ queryKey: queryKeys.purchaseOrders.all }),
      queryClient.invalidateQueries({ queryKey: queryKeys.procurementInbox.all }),
    ];
    if (options.inventoryChanged) {
      invalidations.push(queryClient.invalidateQueries({ queryKey: queryKeys.inventory.all() }));
    }
    await Promise.all(invalidations);
  };

  const submitMutation = useMutation({
    mutationFn: ({ purchaseOrderId, expectedVersion, idempotencyKey }: { purchaseOrderId: string; expectedVersion: number; idempotencyKey: string }) => purchaseOrdersAPI.submit(purchaseOrderId, { expectedVersion, idempotencyKey }),
    onSuccess: (response) => reconcilePurchaseOrderTransition(response),
    onError: (error: any) => toast.error(offlineMutationMessage(error, (key, defaultValue) => t(key, defaultValue)) || t('common.operationFailed')),
  });

  const approveMutation = useMutation({
    mutationFn: ({ purchaseOrderId, expectedVersion, idempotencyKey }: { purchaseOrderId: string; expectedVersion: number; idempotencyKey: string }) => purchaseOrdersAPI.approve(purchaseOrderId, { expectedVersion, idempotencyKey }),
    onSuccess: (response) => reconcilePurchaseOrderTransition(response),
    onError: (error: any) => toast.error(offlineMutationMessage(error, (key, defaultValue) => t(key, defaultValue)) || t('common.operationFailed')),
  });

  const orderMutation = useMutation({
    mutationFn: ({ purchaseOrderId, expectedVersion, idempotencyKey }: { purchaseOrderId: string; expectedVersion: number; idempotencyKey: string }) => purchaseOrdersAPI.order(purchaseOrderId, { expectedVersion, idempotencyKey }),
    onSuccess: (response) => reconcilePurchaseOrderTransition(response),
    onError: (error: any) => toast.error(offlineMutationMessage(error, (key, defaultValue) => t(key, defaultValue)) || t('common.operationFailed')),
  });

  const receiveMutation = useMutation({
    mutationFn: ({ id: purchaseOrderId, items }: { id: string; items: Array<{ purchaseOrderItemId: string; quantity: DecimalString; expectedReceivedQuantity: DecimalString; inventoryItemId?: string; expectedInventoryVersion?: number }> }) =>
      purchaseOrdersAPI.receiveDurable(purchaseOrderId, items, { expectedVersion: Number(poData?.data?.version ?? 1), idempotencyKey: createProcurementIdempotencyKey('purchase-receipt') }),
    onSuccess: async (response) => {
      await reconcilePurchaseOrderTransition(response, { inventoryChanged: true });
      setIsReceiveOpen(false);
      setReceivedItems({});
    },
    onError: (error: any) => toast.error(offlineMutationMessage(error, (key, defaultValue) => t(key, defaultValue)) || t('common.operationFailed')),
  });

  const mappingMutation = useMutation({
    mutationFn: ({ purchaseOrderId, itemId, inventoryItemId, expectedItemVersion }: { purchaseOrderId: string; itemId: string; inventoryItemId: string; expectedItemVersion: number }) =>
      purchaseOrdersAPI.mapInventoryItem(purchaseOrderId, itemId, {
        inventoryItemId,
        expectedItemVersion,
        idempotencyKey: createProcurementIdempotencyKey('purchase-order-inventory-mapping'),
      }),
    onSuccess: async () => {
      setMappingInventoryIds({});
      // The map command advances the line version. Re-read the authoritative
      // detail before another receipt can use the newly fixed destination.
      await queryClient.invalidateQueries({ queryKey: queryKeys.purchaseOrders.detail(id!) });
    },
    onError: async (error: any) => {
      const code = error?.response?.data?.error?.code;
      if (code === 'PROCUREMENT_VERSION_CONFLICT' || code === 'INVENTORY_MAPPING_ALREADY_RESOLVED') {
        await queryClient.invalidateQueries({ queryKey: queryKeys.purchaseOrders.detail(id!) });
        toast.error(t('purchaseOrders.receive.mappingChanged'));
        return;
      }
      toast.error(offlineMutationMessage(error, (key, defaultValue) => t(key, defaultValue)) || t('common.operationFailed'));
    },
  });

  const cancelMutation = useMutation({
    mutationFn: ({ purchaseOrderId, expectedVersion, idempotencyKey }: { purchaseOrderId: string; expectedVersion: number; idempotencyKey: string }) => purchaseOrdersAPI.cancel(purchaseOrderId, { expectedVersion, idempotencyKey }),
    onSuccess: (response) => reconcilePurchaseOrderTransition(response),
    onError: (error: any) => toast.error(offlineMutationMessage(error, (key, defaultValue) => t(key, defaultValue)) || t('common.operationFailed')),
  });

  const reopenMutation = useMutation({
    mutationFn: ({ purchaseOrderId, expectedVersion, idempotencyKey }: { purchaseOrderId: string; expectedVersion: number; idempotencyKey: string }) => purchaseOrdersAPI.reopen(purchaseOrderId, { expectedVersion, idempotencyKey }),
    onSuccess: (response) => reconcilePurchaseOrderTransition(response),
    onError: (error: any) => toast.error(offlineMutationMessage(error, (key, defaultValue) => t(key, defaultValue)) || t('common.operationFailed')),
  });

  const rejectMutation = useMutation({
    mutationFn: ({ purchaseOrderId, expectedVersion, reason, idempotencyKey }: { purchaseOrderId: string; expectedVersion: number; reason: string; idempotencyKey: string }) => purchaseOrdersAPI.reject(purchaseOrderId, reason, { expectedVersion, idempotencyKey }),
    onSuccess: async (response) => {
      await reconcilePurchaseOrderTransition(response);
      setIsRejectOpen(false);
      setRejectionReason('');
    },
    onError: (error: any) => toast.error(offlineMutationMessage(error, (key, defaultValue) => t(key, defaultValue)) || t('common.operationFailed')),
  });

  // v7.3 B4: failed lookups used to fall through to the spinner branch forever
  // (isLoading=false, poData=undefined). Show a proper error state instead.
  if (isError || (!isLoading && !poData)) {
    return (
      <div className="flex flex-col items-center justify-center h-64 gap-4">
        <p className="text-sm text-n-muted">
          {t('purchaseOrders.notFound')}
        </p>
        <Button variant="secondary" onClick={() => navigate('/purchase-orders')}>
          {t('common.back')}
        </Button>
      </div>
    );
  }

  if (isLoading || !poData) {
    return (
      <div className="flex items-center justify-center h-64">
        <Loader2 className="w-8 h-8 animate-spin text-n-accent" />
      </div>
    );
  }

  const po = poData.data;
  const currentStatusIndex = STATUS_FLOW.findIndex(s => s.key === po.status);
  const expectedVersion = Number(po.version ?? 1);
  const hasServerActions = Array.isArray(po.allowedActions);
  const allows = (action: PurchaseOrderAllowedAction, fallback: boolean) => (
    hasServerActions ? po.allowedActions!.includes(action) && fallback : false
  );

  const handleSubmit = async () => {
    if (!isOnline) { toast.error(t('offline.onlineRequired', 'An internet connection is required to make changes.')); return; }
    await submitMutation.mutateAsync({ purchaseOrderId: po.id, expectedVersion, idempotencyKey: createProcurementIdempotencyKey('purchase-order-submit') });
  };

  const handleApprove = async () => {
    if (!isOnline) { toast.error(t('offline.onlineRequired', 'An internet connection is required to make changes.')); return; }
    await approveMutation.mutateAsync({ purchaseOrderId: po.id, expectedVersion, idempotencyKey: createProcurementIdempotencyKey('purchase-order-approve') });
  };

  const handleOrder = async () => {
    if (!isOnline) { toast.error(t('offline.onlineRequired', 'An internet connection is required to make changes.')); return; }
    await orderMutation.mutateAsync({ purchaseOrderId: po.id, expectedVersion, idempotencyKey: createProcurementIdempotencyKey('purchase-order-send') });
  };

  const handleReceive = async () => {
    const items: Array<{ purchaseOrderItemId: string; quantity: DecimalString; expectedReceivedQuantity: DecimalString; inventoryItemId?: string; expectedInventoryVersion?: number }> = [];
    for (const item of po.items ?? []) {
      const entry = receivedItems[item.id];
      if (!entry) continue;
      if (!entry.receivedQty.trim()) continue;
      try {
        items.push({
          purchaseOrderItemId: item.id,
          quantity: parseQuantityDecimalString(entry.receivedQty),
          expectedReceivedQuantity: parseQuantityDecimalString(String(item.receivedQuantityDecimal ?? '0'), true),
          ...(item.inventoryDisposition === 'STOCK' && item.inventoryItemId ? { inventoryItemId: item.inventoryItemId } : {}),
          ...(item.inventoryDisposition === 'STOCK' && item.inventoryItem?.version ? { expectedInventoryVersion: Number(item.inventoryItem.version) } : {}),
        });
      } catch {
        toast.error(t('procurement.invalidQuantity', 'Enter a valid quantity.'));
        return;
      }
    }
    
    if (items.length === 0) return;
    
    if (!isOnline) { toast.error(t('offline.onlineRequired', 'An internet connection is required to make changes.')); return; }
    await receiveMutation.mutateAsync({ id: po.id, items });
  };

  const hasUnresolvedReceiptLine = (po.items ?? []).some((item: any) => item.inventoryDisposition === 'UNRESOLVED');

  const handleMapInventory = (item: any) => {
    const inventoryItemId = mappingInventoryIds[item.id];
    if (!inventoryItemId || !id) return;
    mappingMutation.mutate({
      purchaseOrderId: id,
      itemId: item.id,
      inventoryItemId,
      expectedItemVersion: Number(item.version),
    });
  };

  const handleCancel = async () => {
    setCancelConfirmOpen(false);
    if (!isOnline) { toast.error(t('offline.onlineRequired', 'An internet connection is required to make changes.')); return; }
    await cancelMutation.mutateAsync({ purchaseOrderId: po.id, expectedVersion, idempotencyKey: createProcurementIdempotencyKey('purchase-order-cancel') });
  };

  const handleReject = async () => {
    if (!isOnline || !rejectionReason.trim()) return;
    await rejectMutation.mutateAsync({ purchaseOrderId: po.id, expectedVersion, reason: rejectionReason.trim(), idempotencyKey: createProcurementIdempotencyKey('purchase-order-reject') });
  };

  const handleReopen = async () => {
    if (!isOnline) { toast.error(t('offline.onlineRequired', 'An internet connection is required to make changes.')); return; }
    await reopenMutation.mutateAsync({ purchaseOrderId: po.id, expectedVersion, idempotencyKey: createProcurementIdempotencyKey('purchase-order-reopen') });
  };

  const handlePrint = async () => {
    const blob = await purchaseOrdersAPI.getPdf(po.id);
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${po.poNumber}.pdf`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const getAvailableActions = () => {
    const actions: Array<{ label: string; onClick: () => void; variant: 'default' | 'secondary' | 'ghost' | 'destructive' | 'gradient' | 'premium' }> = [];
    
    if (po.status === 'DRAFT') {
      // Managers and admins only: they see the prices the form must show (the API lets a technician edit only their own draft).
      if (canSeeCommercial) actions.push({ label: t('purchaseOrders.actions.edit'), onClick: () => setIsEditing(true), variant: 'secondary' });
      if (allows('SUBMIT', canWrite)) actions.push({ label: t('purchaseOrders.actions.submit'), onClick: handleSubmit, variant: 'premium' });
      if (allows('CANCEL', canManage)) actions.push({ label: t('purchaseOrders.actions.cancel'), onClick: () => setCancelConfirmOpen(true), variant: 'destructive' });
    } else if (po.status === 'PENDING_APPROVAL') {
      if (allows('APPROVE', canManage)) actions.push({ label: t('purchaseOrders.actions.approve'), onClick: handleApprove, variant: 'gradient' });
      if (allows('REJECT', canManage)) actions.push({ label: t('procurement.rejectRequest', 'Reject request'), onClick: () => setIsRejectOpen(true), variant: 'destructive' });
      if (allows('CANCEL', canManage)) actions.push({ label: t('purchaseOrders.actions.cancel'), onClick: () => setCancelConfirmOpen(true), variant: 'destructive' });
    } else if (po.status === 'REJECTED') {
      if (allows('REOPEN', canManage)) actions.push({ label: t('purchaseOrders.actions.reopen'), onClick: handleReopen, variant: 'premium' });
      if (allows('CANCEL', canManage)) actions.push({ label: t('purchaseOrders.actions.cancel'), onClick: () => setCancelConfirmOpen(true), variant: 'destructive' });
    } else if (po.status === 'APPROVED') {
      if (allows('ORDER', canManage)) actions.push({ label: t('purchaseOrders.actions.order'), onClick: handleOrder, variant: 'premium' });
      if (allows('CANCEL', canManage)) actions.push({ label: t('purchaseOrders.actions.cancel'), onClick: () => setCancelConfirmOpen(true), variant: 'destructive' });
    } else if (po.status === 'SENT' || po.status === 'PARTIALLY_RECEIVED') {
      if (allows('RECEIVE', canWrite)) actions.push({ label: t('purchaseOrders.actions.receive'), onClick: () => setIsReceiveOpen(true), variant: 'gradient' });
      if (allows('CANCEL', canManage)) actions.push({ label: t('purchaseOrders.actions.cancel'), onClick: () => setCancelConfirmOpen(true), variant: 'destructive' });
    }
    
    return actions;
  };

  if (isEditing && po.status === 'DRAFT') {
    return <PurchaseOrderCreate purchaseOrder={po} onClose={() => setIsEditing(false)} />;
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center gap-4">
        <Button variant="ghost" size="sm" aria-label={t('common.back')} onClick={() => navigate('/purchase-orders')}>
          <ArrowLeft className="w-4 h-4" />
        </Button>
        <div className="flex-1">
          <h1 className="text-2xl font-bold text-n-text">
            {po.poNumber}
          </h1>
          <p className="text-sm text-n-muted">
            {t('purchaseOrders.createdAt')}: {format(new Date(po.createdAt), 'dd MMM yyyy HH:mm', { locale: getDateLocale() })}
          </p>
        </div>
        <Badge
          variant={STATUS_COLORS[po.status as keyof typeof STATUS_COLORS]}
          className="text-sm px-3 py-1"
        >
          {t(`purchaseOrders.status.${po.status}`)}
        </Badge>
      </div>

      {/* Status Flow */}
      <Card variant="elevated">
        <CardContent className="p-6">
          <div className="flex items-center justify-between">
            {STATUS_FLOW.map((step, index) => {
              const Icon = step.icon;
              const isActive = index <= currentStatusIndex && po.status !== 'CANCELLED';
              const isCurrent = step.key === po.status;
              
              return (
                <div key={step.key} className="flex items-center">
                  <div className={`flex flex-col items-center ${isActive ? 'text-n-accent' : 'text-n-muted'}`}>
                    <div className={`w-10 h-10 rounded-full flex items-center justify-center ${
                      isCurrent 
                        ? 'bg-n-accent text-[rgb(var(--n-on-accent))]' 
                        : isActive 
                          ? 'bg-n-accent/20' 
                          : 'bg-n-panel-alt'
                    }`}>
                      <Icon className="w-5 h-5" />
                    </div>
                    <span className="text-xs mt-2 font-medium">{t(`purchaseOrders.status.${step.key}`)}</span>
                  </div>
                  {index < STATUS_FLOW.length - 1 && (
                    <ChevronRight className={`w-5 h-5 mx-2 ${
                      index < currentStatusIndex ? 'text-n-accent' : 'text-n-muted'
                    }`} />
                  )}
                </div>
              );
            })}
          </div>
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Main Info */}
        <div className="lg:col-span-2 space-y-6">
          {/* Supplier & Facility */}
          <Card variant="elevated">
            <CardHeader title={t('purchaseOrders.details.title')} />
            <CardContent className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <p className="text-sm text-n-muted">{t('purchaseOrders.supplier')}</p>
                  <p className="font-medium text-n-text">{canSeeCommercial ? po.vendorName : t('procurement.supplierRestricted', 'Restricted to procurement approvers')}</p>
                  {canSeeCommercial && po.vendorEmail && (
                    <p className="text-sm text-n-muted">{po.vendorEmail}</p>
                  )}
                </div>
                <div>
                  <p className="text-sm text-n-muted">{t('purchaseOrders.facility')}</p>
                  <p className="font-medium text-n-text">{po.facility?.name}</p>
                </div>
              </div>
              {po.notes && (
                <div>
                  <p className="text-sm text-n-muted">{t('purchaseOrders.notes')}</p>
                  <p className="text-sm text-n-text mt-1">{po.notes}</p>
                </div>
              )}
              {po.rejectionReason && (
                <div>
                  <p className="text-sm text-n-muted">{t('procurement.rejectionReason', 'Rejection reason')}</p>
                  <p className="mt-1 text-sm font-medium text-n-crit">{String(po.rejectionReason)}</p>
                </div>
              )}
            </CardContent>
          </Card>

          {/* Items */}
          <Card variant="elevated">
            <CardHeader title={t('purchaseOrders.items')} />
            <CardContent>
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead>
                    <tr className="border-b border-n-border">
                      <th scope="col" className="text-left py-2 px-3 text-[10px] font-semibold text-n-muted uppercase tracking-wider font-mono">
                        {t('purchaseOrders.item.description')}
                      </th>
                      <th scope="col" className="text-right py-2 px-3 text-[10px] font-semibold text-n-muted uppercase tracking-wider font-mono">
                        {t('purchaseOrders.item.quantity')}
                      </th>
                      {canSeeCommercial && <th scope="col" className="text-right py-2 px-3 text-[10px] font-semibold text-n-muted uppercase tracking-wider font-mono">
                        {t('purchaseOrders.item.unitPrice')}
                      </th>}
                      {canSeeCommercial && <th scope="col" className="text-right py-2 px-3 text-[10px] font-semibold text-n-muted uppercase tracking-wider font-mono">
                        {t('purchaseOrders.item.total')}
                      </th>}
                      <th scope="col" className="text-right py-2 px-3 text-[10px] font-semibold text-n-muted uppercase tracking-wider font-mono">
                        {t('purchaseOrders.item.received')}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {po.items?.map((item: any) => (
                      <tr key={item.id} className="border-b border-n-border/50">
                        <td className="py-3 px-3">
                          <p className="font-medium text-n-text">{item.description}</p>
                          {item.part && (
                            <p className="text-xs text-n-muted">
                              {item.part.partNumber} - {item.part.name}
                            </p>
                          )}
                        </td>
                        <td className="text-right py-3 px-3 text-n-text">
                          {orderedQuantity(item)}
                        </td>
                        {canSeeCommercial && <td className="text-right py-3 px-3 text-n-text">
                          {formatCurrency(Number(item.unitPriceDecimal ?? item.unitPrice ?? 0), po.currency)}
                        </td>}
                        {canSeeCommercial && <td className="text-right py-3 px-3 font-medium text-n-text">
                            {formatCurrency(Number(item.totalPriceDecimal ?? item.totalPrice ?? 0), po.currency)}
                        </td>}
                        <td className="text-right py-3 px-3">
                          <span className={`${new Decimal(receivedQuantity(item)).gte(new Decimal(orderedQuantity(item))) ? 'text-n-ok' : 'text-n-warn'}`}>
                            {receivedQuantity(item)} / {orderedQuantity(item)}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t border-n-border">
                      <td colSpan={canSeeCommercial ? 3 : 2} className="text-right py-3 px-3 font-medium text-n-text">
                        {t('purchaseOrders.total')}
                      </td>
                      {canSeeCommercial && <td className="text-right py-3 px-3 font-bold text-n-accent">
                            {formatCurrency(po.totalAmount ?? 0, po.currency)}
                        </td>}
                      <td></td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Sidebar */}
        <div className="space-y-6">
          {/* Actions */}
          <Card variant="elevated">
            <CardHeader title={t('purchaseOrders.actions.title')} />
            <CardContent className="space-y-2">
              {getAvailableActions().map((action, index) => (
                <Button
                  key={index}
                  variant={action.variant}
                  className="w-full justify-center"
                  onClick={action.onClick}
                  disabled={
                    submitMutation.isPending ||
                    approveMutation.isPending ||
                    orderMutation.isPending ||
                    receiveMutation.isPending ||
                    cancelMutation.isPending ||
                    reopenMutation.isPending ||
                    rejectMutation.isPending ||
                    !isOnline
                  }
                >
                  {action.label}
                </Button>
              ))}
              {canManage && <Button
                variant="secondary"
                className="w-full justify-center"
                leftIcon={<Printer className="w-4 h-4" />}
                onClick={handlePrint}
              >
                {t('purchaseOrders.actions.print')}
              </Button>}
            </CardContent>
          </Card>

          {/* Timeline */}
          <Card variant="elevated">
            <CardHeader title={t('purchaseOrders.timeline')} />
            <CardContent className="space-y-3">
              {po.createdAt && (
                <div className="flex items-start gap-3">
                  <div className="w-2 h-2 rounded-full bg-n-accent mt-2" />
                  <div>
                    <p className="text-sm font-medium text-n-text">
                      {t('purchaseOrders.events.created')}
                    </p>
                    <p className="text-xs text-n-muted">
                      {format(new Date(po.createdAt), 'dd MMM yyyy HH:mm', { locale: getDateLocale() })}
                    </p>
                  </div>
                </div>
              )}
              {po.approvedAt && (
                <div className="flex items-start gap-3">
                  <div className="w-2 h-2 rounded-full bg-n-ok mt-2" />
                  <div>
                    <p className="text-sm font-medium text-n-text">
                      {t('purchaseOrders.events.approved')}
                    </p>
                    <p className="text-xs text-n-muted">
                      {format(new Date(po.approvedAt), 'dd MMM yyyy HH:mm', { locale: getDateLocale() })}
                    </p>
                    {po.approvedBy && (
                      <p className="text-xs text-n-muted">
                        {po.approvedBy.name}
                      </p>
                    )}
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </div>

      <Dialog open={isRejectOpen} onOpenChange={setIsRejectOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('procurement.rejectRequest', 'Reject request')}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 px-6 py-3">
            <label htmlFor="purchase-order-rejection-reason" className="text-sm text-n-muted">{t('procurement.rejectionReason', 'Rejection reason')}</label>
            <textarea id="purchase-order-rejection-reason" autoFocus value={rejectionReason} onChange={(event) => setRejectionReason(event.target.value)} maxLength={1000} className="min-h-24 w-full rounded-lg border border-n-border bg-n-panel-alt p-3 text-sm text-n-text outline-none focus:ring-2 focus:ring-n-accent/30" />
          </div>
          <div className="flex justify-end gap-2 px-6 pb-6">
            <Button variant="secondary" onClick={() => setIsRejectOpen(false)}>{t('common.cancel', 'Cancel')}</Button>
            <Button variant="destructive" onClick={handleReject} disabled={!rejectionReason.trim() || rejectMutation.isPending || !isOnline}>{t('common.confirm', 'Confirm')}</Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Receive Dialog */}
      <Dialog open={isReceiveOpen} onOpenChange={setIsReceiveOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('purchaseOrders.receive.title')}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 mt-4">
            <p className="text-sm text-n-muted">
              {t('purchaseOrders.receive.description')}
            </p>
            {po.items?.map((item: any) => (
              <div key={item.id} className="flex items-center justify-between p-3 bg-n-panel-alt/30 rounded-card">
                <div>
                  <p className="font-medium text-n-text">{item.description}</p>
                  <p className="text-xs text-n-muted">
                    {t('purchaseOrders.receive.ordered')}: {orderedQuantity(item)} |
                    {t('purchaseOrders.receive.alreadyReceived')}: {receivedQuantity(item)}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {item.inventoryDisposition === 'STOCK' && (
                    <p className="max-w-48 text-xs text-n-muted" aria-label={t('purchaseOrders.receive.mappingLabel', { description: item.description })}>
                      {t('purchaseOrders.receive.fixedInventory', { name: item.inventoryItem?.name ?? item.inventoryItemId })}
                    </p>
                  )}
                  {item.inventoryDisposition === 'UNRESOLVED' && (
                    canManage ? (
                      <div className="flex items-center gap-2">
                        <select
                          aria-label={t('purchaseOrders.receive.mappingLabel', { description: item.description })}
                          value={mappingInventoryIds[item.id] ?? ''}
                          onChange={(e) => setMappingInventoryIds((previous) => ({ ...previous, [item.id]: e.target.value }))}
                          disabled={isInventoryLoading || mappingMutation.isPending}
                          className="input max-w-48"
                        >
                          <option value="">{t('purchaseOrders.receive.selectInventory')}</option>
                          {receiptInventory.map((inventoryItem: any) => (
                            <option key={inventoryItem.id} value={inventoryItem.id}>
                              {inventoryItem.name} ({inventoryItem.currentStock} {inventoryItem.unit})
                            </option>
                          ))}
                        </select>
                        <Button variant="secondary" onClick={() => handleMapInventory(item)} disabled={!mappingInventoryIds[item.id] || mappingMutation.isPending || !isOnline}>
                          {t('purchaseOrders.receive.mapInventory')}
                        </Button>
                      </div>
                    ) : <p className="max-w-48 text-xs text-n-danger">{t('purchaseOrders.receive.mappingRequired')}</p>
                  )}
                  {item.inventoryDisposition === 'NON_STOCK' && (
                    <p className="max-w-48 text-xs text-n-muted">{t('purchaseOrders.receive.nonStock')}</p>
                  )}
                  <input
                    type="text"
                    inputMode="decimal"
                    value={receivedItems[item.id]?.receivedQty ?? ''}
                    onChange={(e) => setReceivedItems(prev => ({
                      ...prev,
                      [item.id]: {
                        ...(prev[item.id] ?? { receivedQty: '' }),
                        receivedQty: e.target.value,
                      },
                    }))}
                    className="input w-20 text-right"
                    placeholder="0"
                  />
                </div>
              </div>
            ))}
            <div className="flex gap-2 pt-4">
              <Button variant="secondary" className="flex-1" onClick={() => setIsReceiveOpen(false)}>
                {t('common.cancel')}
              </Button>
              <Button 
                variant="success" 
                className="flex-1"
                onClick={handleReceive}
                disabled={receiveMutation.isPending
                  || hasUnresolvedReceiptLine
                  || !isOnline
                  || Object.values(receivedItems).every(entry => {
                    try { return parseQuantityDecimalString(entry.receivedQty).length === 0; } catch { return true; }
                  })}
              >
                {receiveMutation.isPending ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  t('purchaseOrders.receive.confirm')
                )}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        isOpen={cancelConfirmOpen}
        onClose={() => setCancelConfirmOpen(false)}
        onConfirm={() => void handleCancel()}
        title={t('purchaseOrders.confirmCancelTitle')}
        message={t('purchaseOrders.confirmCancel')}
        confirmText={t('purchaseOrders.confirmCancelAction')}
        cancelText={t('purchaseOrders.confirmCancelKeep')}
        isDestructive
      />
    </div>
  );
}
