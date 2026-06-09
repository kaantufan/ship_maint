import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router-dom';
import { purchaseOrdersAPI } from '../services/api';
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
import { enUS } from 'date-fns/locale';

const STATUS_FLOW = [
  { key: 'DRAFT', label: 'Draft', icon: FileText },
  { key: 'PENDING_APPROVAL', label: 'Pending', icon: Clock },
  { key: 'APPROVED', label: 'Approved', icon: CheckCircle2 },
  { key: 'ORDERED', label: 'Ordered', icon: Truck },
  { key: 'RECEIVED', label: 'Received', icon: Package }
];

const STATUS_COLORS = {
  DRAFT: 'default',
  PENDING_APPROVAL: 'warning',
  APPROVED: 'success',
  ORDERED: 'info',
  PARTIALLY_RECEIVED: 'warning',
  RECEIVED: 'success',
  CANCELLED: 'danger'
} as const;

export default function PurchaseOrderDetail() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { id } = useParams<{ id: string }>();
  const queryClient = useQueryClient();

  const [isReceiveOpen, setIsReceiveOpen] = useState(false);
  const [receivedItems, setReceivedItems] = useState<Record<string, number>>({});

  const { data: poData, isLoading, isError } = useQuery({
    queryKey: queryKeys.purchaseOrders.detail(id!),
    queryFn: () => purchaseOrdersAPI.getById(id!),
    enabled: !!id
  });

  const submitMutation = useMutation({
    mutationFn: purchaseOrdersAPI.submit,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.purchaseOrders.all() })
  });

  const approveMutation = useMutation({
    mutationFn: purchaseOrdersAPI.approve,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.purchaseOrders.all() })
  });

  const orderMutation = useMutation({
    mutationFn: purchaseOrdersAPI.order,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.purchaseOrders.all() })
  });

  const receiveMutation = useMutation({
    mutationFn: ({ id, items }: { id: string; items: Array<{ itemId: string; receivedQty: number }> }) =>
      purchaseOrdersAPI.receive(id, items),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.purchaseOrders.all() });
      setIsReceiveOpen(false);
      setReceivedItems({});
    }
  });

  const cancelMutation = useMutation({
    mutationFn: purchaseOrdersAPI.cancel,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.purchaseOrders.all() })
  });

  // v7.3 B4: failed lookups used to fall through to the spinner branch forever
  // (isLoading=false, poData=undefined). Show a proper error state instead.
  if (isError || (!isLoading && !poData)) {
    return (
      <div className="flex flex-col items-center justify-center h-64 gap-4">
        <p className="text-sm text-[rgb(var(--n-muted))]">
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
        <Loader2 className="w-8 h-8 animate-spin text-[rgb(var(--n-accent))]" />
      </div>
    );
  }

  const po = poData.data;
  const currentStatusIndex = STATUS_FLOW.findIndex(s => s.key === po.status);

  const handleSubmit = async () => {
    await submitMutation.mutateAsync(po.id);
  };

  const handleApprove = async () => {
    await approveMutation.mutateAsync(po.id);
  };

  const handleOrder = async () => {
    await orderMutation.mutateAsync(po.id);
  };

  const handleReceive = async () => {
    const items = Object.entries(receivedItems)
      .filter(([, qty]) => qty > 0)
      .map(([itemId, receivedQty]) => ({ itemId, receivedQty }));
    
    if (items.length === 0) return;
    
    await receiveMutation.mutateAsync({ id: po.id, items });
  };

  const handleCancel = async () => {
    if (!window.confirm(t('purchaseOrders.confirmCancel'))) return;
    await cancelMutation.mutateAsync(po.id);
  };

  const getAvailableActions = () => {
    const actions: Array<{ label: string; onClick: () => void; variant: 'default' | 'secondary' | 'ghost' | 'destructive' | 'gradient' | 'premium' }> = [];
    
    if (po.status === 'DRAFT') {
      actions.push(
        { label: t('purchaseOrders.actions.submit'), onClick: handleSubmit, variant: 'premium' },
        { label: t('purchaseOrders.actions.edit'), onClick: () => navigate(`/purchase-orders/${po.id}/edit`), variant: 'secondary' },
        { label: t('purchaseOrders.actions.cancel'), onClick: handleCancel, variant: 'destructive' }
      );
    } else if (po.status === 'PENDING_APPROVAL') {
      actions.push(
        { label: t('purchaseOrders.actions.approve'), onClick: handleApprove, variant: 'gradient' },
        { label: t('purchaseOrders.actions.cancel'), onClick: handleCancel, variant: 'destructive' }
      );
    } else if (po.status === 'APPROVED') {
      actions.push(
        { label: t('purchaseOrders.actions.order'), onClick: handleOrder, variant: 'premium' },
        { label: t('purchaseOrders.actions.cancel'), onClick: handleCancel, variant: 'destructive' }
      );
    } else if (po.status === 'ORDERED' || po.status === 'PARTIALLY_RECEIVED') {
      actions.push(
        { label: t('purchaseOrders.actions.receive'), onClick: () => setIsReceiveOpen(true), variant: 'gradient' }
      );
    }
    
    return actions;
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center gap-4">
        <Button variant="ghost" size="sm" onClick={() => navigate('/purchase-orders')}>
          <ArrowLeft className="w-4 h-4" />
        </Button>
        <div className="flex-1">
          <h1 className="text-2xl font-bold text-[rgb(var(--n-text-0))]">
            {po.orderNumber}
          </h1>
          <p className="text-sm text-[rgb(var(--n-muted))]">
            {t('purchaseOrders.createdAt')}: {format(new Date(po.createdAt), 'dd MMM yyyy HH:mm', { locale: enUS })}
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
                  <div className={`flex flex-col items-center ${isActive ? 'text-[rgb(var(--n-accent))]' : 'text-[rgb(var(--n-muted))]'}`}>
                    <div className={`w-10 h-10 rounded-full flex items-center justify-center ${
                      isCurrent 
                        ? 'bg-[rgb(var(--n-accent))] text-white' 
                        : isActive 
                          ? 'bg-[rgb(var(--n-accent))]/20' 
                          : 'bg-[rgb(var(--n-panel-alt))]'
                    }`}>
                      <Icon className="w-5 h-5" />
                    </div>
                    <span className="text-xs mt-2 font-medium">{t(`purchaseOrders.status.${step.key}`)}</span>
                  </div>
                  {index < STATUS_FLOW.length - 1 && (
                    <ChevronRight className={`w-5 h-5 mx-2 ${
                      index < currentStatusIndex ? 'text-[rgb(var(--n-accent))]' : 'text-[rgb(var(--n-border))]'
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
                  <p className="text-sm text-[rgb(var(--n-muted))]">{t('purchaseOrders.supplier')}</p>
                  <p className="font-medium text-[rgb(var(--n-text-0))]">{po.supplier?.name}</p>
                  {po.supplier?.email && (
                    <p className="text-sm text-[rgb(var(--n-muted))]">{po.supplier.email}</p>
                  )}
                </div>
                <div>
                  <p className="text-sm text-[rgb(var(--n-muted))]">{t('purchaseOrders.facility')}</p>
                  <p className="font-medium text-[rgb(var(--n-text-0))]">{po.facility?.name}</p>
                </div>
              </div>
              {po.notes && (
                <div>
                  <p className="text-sm text-[rgb(var(--n-muted))]">{t('purchaseOrders.notes')}</p>
                  <p className="text-sm text-[rgb(var(--n-text-0))] mt-1">{po.notes}</p>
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
                    <tr className="border-b border-[rgb(var(--n-border))]">
                      <th className="text-left py-2 px-3 text-sm font-medium text-[rgb(var(--n-muted))]">
                        {t('purchaseOrders.item.description')}
                      </th>
                      <th className="text-right py-2 px-3 text-sm font-medium text-[rgb(var(--n-muted))]">
                        {t('purchaseOrders.item.quantity')}
                      </th>
                      <th className="text-right py-2 px-3 text-sm font-medium text-[rgb(var(--n-muted))]">
                        {t('purchaseOrders.item.unitPrice')}
                      </th>
                      <th className="text-right py-2 px-3 text-sm font-medium text-[rgb(var(--n-muted))]">
                        {t('purchaseOrders.item.total')}
                      </th>
                      <th className="text-right py-2 px-3 text-sm font-medium text-[rgb(var(--n-muted))]">
                        {t('purchaseOrders.item.received')}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {po.items?.map((item: any) => (
                      <tr key={item.id} className="border-b border-[rgb(var(--n-border))]/50">
                        <td className="py-3 px-3">
                          <p className="font-medium text-[rgb(var(--n-text-0))]">{item.description}</p>
                          {item.part && (
                            <p className="text-xs text-[rgb(var(--n-muted))]">
                              {item.part.partNumber} - {item.part.name}
                            </p>
                          )}
                        </td>
                        <td className="text-right py-3 px-3 text-[rgb(var(--n-text-0))]">
                          {item.quantity}
                        </td>
                        <td className="text-right py-3 px-3 text-[rgb(var(--n-text-0))]">
                          ${item.unitPrice?.toLocaleString()}
                        </td>
                        <td className="text-right py-3 px-3 font-medium text-[rgb(var(--n-text-0))]">
                          ${item.totalPrice?.toLocaleString()}
                        </td>
                        <td className="text-right py-3 px-3">
                          <span className={`${item.receivedQty >= item.quantity ? 'text-[rgb(var(--n-ok))]' : 'text-[rgb(var(--n-warn))]'}`}>
                            {item.receivedQty} / {item.quantity}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t border-[rgb(var(--n-border))]">
                      <td colSpan={3} className="text-right py-3 px-3 font-medium text-[rgb(var(--n-text-0))]">
                        {t('purchaseOrders.total')}
                      </td>
                      <td className="text-right py-3 px-3 font-bold text-[rgb(var(--n-accent))]">
                        ${po.totalCost?.toLocaleString()}
                      </td>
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
                    cancelMutation.isPending
                  }
                >
                  {action.label}
                </Button>
              ))}
              <Button
                variant="secondary"
                className="w-full justify-center"
                leftIcon={<Printer className="w-4 h-4" />}
                onClick={() => purchaseOrdersAPI.getPdf(po.id)}
              >
                {t('purchaseOrders.actions.print')}
              </Button>
            </CardContent>
          </Card>

          {/* Timeline */}
          <Card variant="elevated">
            <CardHeader title={t('purchaseOrders.timeline')} />
            <CardContent className="space-y-3">
              {po.createdAt && (
                <div className="flex items-start gap-3">
                  <div className="w-2 h-2 rounded-full bg-[rgb(var(--n-accent))] mt-2" />
                  <div>
                    <p className="text-sm font-medium text-[rgb(var(--n-text-0))]">
                      {t('purchaseOrders.events.created')}
                    </p>
                    <p className="text-xs text-[rgb(var(--n-muted))]">
                      {format(new Date(po.createdAt), 'dd MMM yyyy HH:mm', { locale: enUS })}
                    </p>
                  </div>
                </div>
              )}
              {po.approvedAt && (
                <div className="flex items-start gap-3">
                  <div className="w-2 h-2 rounded-full bg-[rgb(var(--n-ok))] mt-2" />
                  <div>
                    <p className="text-sm font-medium text-[rgb(var(--n-text-0))]">
                      {t('purchaseOrders.events.approved')}
                    </p>
                    <p className="text-xs text-[rgb(var(--n-muted))]">
                      {format(new Date(po.approvedAt), 'dd MMM yyyy HH:mm', { locale: enUS })}
                    </p>
                    {po.approvedBy && (
                      <p className="text-xs text-[rgb(var(--n-muted))]">
                        {po.approvedBy.name}
                      </p>
                    )}
                  </div>
                </div>
              )}
              {po.orderedAt && (
                <div className="flex items-start gap-3">
                  <div className="w-2 h-2 rounded-full bg-[rgb(var(--n-info))] mt-2" />
                  <div>
                    <p className="text-sm font-medium text-[rgb(var(--n-text-0))]">
                      {t('purchaseOrders.events.ordered')}
                    </p>
                    <p className="text-xs text-[rgb(var(--n-muted))]">
                      {format(new Date(po.orderedAt), 'dd MMM yyyy HH:mm', { locale: enUS })}
                    </p>
                  </div>
                </div>
              )}
              {po.receivedAt && (
                <div className="flex items-start gap-3">
                  <div className="w-2 h-2 rounded-full bg-[rgb(var(--n-ok))] mt-2" />
                  <div>
                    <p className="text-sm font-medium text-[rgb(var(--n-text-0))]">
                      {t('purchaseOrders.events.received')}
                    </p>
                    <p className="text-xs text-[rgb(var(--n-muted))]">
                      {format(new Date(po.receivedAt), 'dd MMM yyyy HH:mm', { locale: enUS })}
                    </p>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </div>

      {/* Receive Dialog */}
      <Dialog open={isReceiveOpen} onOpenChange={setIsReceiveOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('purchaseOrders.receive.title')}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 mt-4">
            <p className="text-sm text-[rgb(var(--n-muted))]">
              {t('purchaseOrders.receive.description')}
            </p>
            {po.items?.map((item: any) => (
              <div key={item.id} className="flex items-center justify-between p-3 bg-[rgb(var(--n-panel-alt))]/30 rounded-lg">
                <div>
                  <p className="font-medium text-[rgb(var(--n-text-0))]">{item.description}</p>
                  <p className="text-xs text-[rgb(var(--n-muted))]">
                    {t('purchaseOrders.receive.ordered')}: {item.quantity} | 
                    {t('purchaseOrders.receive.alreadyReceived')}: {item.receivedQty}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min="0"
                    max={item.quantity - item.receivedQty}
                    value={receivedItems[item.id] || ''}
                    onChange={(e) => setReceivedItems(prev => ({
                      ...prev,
                      [item.id]: parseInt(e.target.value) || 0
                    }))}
                    className="w-20 px-2 py-1 text-right rounded border border-[rgb(var(--n-border))] bg-[rgb(var(--n-panel))] text-[rgb(var(--n-text-0))]"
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
                disabled={receiveMutation.isPending || Object.values(receivedItems).every(qty => qty <= 0)}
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
    </div>
  );
}
