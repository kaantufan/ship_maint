import { useEffect, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router-dom';
import { useFacilityStore } from '../store/facilityStore';
import { useNetworkStore } from '../store/networkStore';
import { useCapabilities } from '../hooks/useCapabilities';
import { usePageClamp } from '../hooks/usePageClamp';
import ConfirmDialog from '../components/ConfirmDialog';
import { CAPABILITY_KEYS } from '../config/capabilityRegistry';
import { createProcurementIdempotencyKey, purchaseOrdersAPI, suppliersAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import {
  Card,
  CardContent,
  Button,
  Badge,
  Select,
  Input
} from '../components/ui';
import {
  Plus,
  MagnifyingGlass as Search,
  FileText,
  CheckCircle as CheckCircle2,
  Clock,
  XCircle,
  Truck,
  Package,
  CircleNotch as Loader2
} from '@phosphor-icons/react';
import { format } from 'date-fns';
import { getDateLocale } from '../lib/dateLocale';
import { formatCurrency } from '../lib/format';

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

const STATUS_ICONS = {
  DRAFT: FileText,
  PENDING_APPROVAL: Clock,
  REJECTED: XCircle,
  APPROVED: CheckCircle2,
  SENT: Truck,
  PARTIALLY_RECEIVED: Package,
  RECEIVED: CheckCircle2,
  CANCELLED: XCircle
};

export default function PurchaseOrders() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const currentFacility = useFacilityStore((s) => s.currentFacility);
  const isOnline = useNetworkStore((s) => s.isOnline);
  const { can } = useCapabilities(null);
  const canWrite = can(CAPABILITY_KEYS.PROCUREMENT_CREATE);
  const canManage = can(CAPABILITY_KEYS.PROCUREMENT_APPROVE);
  const canSeeCommercial = canManage;

  const [page, setPage] = useState(1);
  const [limit] = useState(20);
  const [statusFilter, setStatusFilter] = useState('');
  const [supplierFilter, setSupplierFilter] = useState('');
  const [searchQuery, setSearchQuery] = useState('');

  // A new filter set (or facility) starts from its first page.
  useEffect(() => {
    setPage(1);
  }, [statusFilter, supplierFilter, searchQuery, currentFacility?.id]);

  const { data: poData, isLoading } = useQuery({
    queryKey: queryKeys.purchaseOrders.list({
      page,
      limit,
      status: statusFilter,
      vendorName: supplierFilter,
      search: searchQuery,
      facilityId: currentFacility?.id,
    }),
    queryFn: () => purchaseOrdersAPI.getAll({
      page,
      limit,
      status: statusFilter || undefined,
      vendorName: supplierFilter || undefined,
      search: searchQuery.trim() || undefined,
      facilityId: currentFacility?.id
    })
  });

  const { data: suppliersData } = useQuery({
    queryKey: queryKeys.suppliers.all(),
    queryFn: () => suppliersAPI.getAll()
  });

  const cancelMutation = useMutation({
    mutationFn: ({ purchaseOrderId, expectedVersion, idempotencyKey }: { purchaseOrderId: string; expectedVersion: number; idempotencyKey: string }) => purchaseOrdersAPI.cancel(purchaseOrderId, { expectedVersion, idempotencyKey }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.purchaseOrders.all }),
  });

  const pos = poData?.data?.items || [];
  const total = poData?.data?.total || 0;
  usePageClamp(page, setPage, poData ? total : undefined, limit);
  const suppliers = suppliersData?.data || [];

  const [cancelTarget, setCancelTarget] = useState<{ id: string; version: number } | null>(null);
  const handleCancel = async () => {
    if (!cancelTarget) return;
    const { id, version } = cancelTarget;
    setCancelTarget(null);
    if (!isOnline) return;
    await cancelMutation.mutateAsync({ purchaseOrderId: id, expectedVersion: version, idempotencyKey: createProcurementIdempotencyKey('purchase-order-cancel') });
  };

  const getStatusIcon = (status: string) => {
    const Icon = STATUS_ICONS[status as keyof typeof STATUS_ICONS] || FileText;
    return <Icon className="w-4 h-4" />;
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-64">
        <Loader2 className="w-8 h-8 animate-spin text-n-accent" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <h1 className="page-title">
            {t('purchaseOrders.title')}
          </h1>
          <p className="text-sm text-n-muted">
            {t('purchaseOrders.subtitle', { count: total })}
          </p>
        </div>
        {canWrite && <Button
          variant="premium"
          leftIcon={<Plus className="w-4 h-4" />}
          onClick={() => navigate('/purchase-orders/new')}
        >
          {t('purchaseOrders.createNew')}
        </Button>}
      </div>

      {/* Filters */}
      <Card variant="elevated">
        <CardContent className="p-4">
          <div className="flex flex-col md:flex-row gap-4">
            <div className="flex-1 relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-n-muted" />
              <Input
                placeholder={t('purchaseOrders.searchPlaceholder')}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pl-10"
              />
            </div>
            {/* S0-T4: flex-wrap + min-w on Selects → fix "Tüm Tedarikçile" overflow truncate */}
            <div className="flex flex-wrap gap-2">
              <Select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="min-w-[180px]"
              >
                <option value="">{t('purchaseOrders.allStatuses')}</option>
                <option value="DRAFT">{t('purchaseOrders.status.DRAFT')}</option>
                <option value="PENDING_APPROVAL">{t('purchaseOrders.status.PENDING_APPROVAL')}</option>
                <option value="REJECTED">{t('purchaseOrders.status.REJECTED')}</option>
                <option value="APPROVED">{t('purchaseOrders.status.APPROVED')}</option>
                <option value="SENT">{t('purchaseOrders.status.SENT')}</option>
                <option value="PARTIALLY_RECEIVED">{t('purchaseOrders.status.PARTIALLY_RECEIVED')}</option>
                <option value="RECEIVED">{t('purchaseOrders.status.RECEIVED')}</option>
                <option value="CANCELLED">{t('purchaseOrders.status.CANCELLED')}</option>
              </Select>
              {canSeeCommercial && <Select
                value={supplierFilter}
                onChange={(e) => setSupplierFilter(e.target.value)}
                className="min-w-[200px]"
              >
                <option value="">{t('purchaseOrders.allSuppliers')}</option>
                {suppliers.map((supplier: any) => (
                  <option key={supplier.id} value={supplier.name}>
                    {supplier.name}
                  </option>
                ))}
              </Select>}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* PO List */}
      <div className="space-y-4">
        {pos.length === 0 ? (
          <Card variant="elevated" className="p-12 text-center">
            <FileText className="w-12 h-12 text-n-muted mx-auto mb-4" />
            <p className="text-lg font-medium text-n-text">
              {t('purchaseOrders.emptyTitle')}
            </p>
            <p className="text-sm text-n-muted mt-2">
              {t('purchaseOrders.emptyDescription')}
            </p>
            {canWrite && <Button
              variant="secondary"
              className="mt-4"
              leftIcon={<Plus className="w-4 h-4" />}
              onClick={() => navigate('/purchase-orders/new')}
            >
              {t('purchaseOrders.createFirst')}
            </Button>}
          </Card>
        ) : (
          pos.map((po: any) => (
            <Card
              key={po.id}
              variant="elevated"
              className="transition-colors hover:border-n-accent"
            >
              <CardContent className="p-4">
                <div className="flex items-start justify-between gap-4">
                  <Link to={`/purchase-orders/${po.id}`} className="block min-w-0 flex-1 rounded-btn focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-n-accent/30">
                    <div className="flex items-center gap-3 mb-2">
                      <h3 className="font-semibold text-n-text">
                        {po.poNumber}
                      </h3>
                      <div className="flex items-center gap-2">
                        {getStatusIcon(po.status)}
                        <Badge variant={STATUS_COLORS[po.status as keyof typeof STATUS_COLORS]}>
                          {t(`purchaseOrders.status.${po.status}`)}
                        </Badge>
                      </div>
                    </div>
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
                      <div>
                        <p className="text-n-muted">
                          {t('purchaseOrders.supplier')}
                        </p>
                        <p className="font-medium text-n-text">
                          {canSeeCommercial ? po.vendorName : t('procurement.supplierRestricted', 'Restricted to procurement approvers')}
                        </p>
                      </div>
                      <div>
                        <p className="text-n-muted">
                          {t('purchaseOrders.facility')}
                        </p>
                        <p className="font-medium text-n-text">
                          {po.facility?.name}
                        </p>
                      </div>
                      <div>
                        <p className="text-n-muted">
                          {t('purchaseOrders.items')}
                        </p>
                        <p className="font-medium text-n-text">
                          {po._count?.items || po.items?.length || 0}
                        </p>
                      </div>
                      {canSeeCommercial && <div>
                        <p className="text-n-muted">
                          {t('purchaseOrders.total')}
                        </p>
                        <p className="font-medium text-n-text">
                          {formatCurrency(po.totalAmount ?? 0, po.currency)}
                        </p>
                      </div>}
                    </div>
                    <p className="text-xs text-n-muted mt-3">
                      {t('purchaseOrders.createdAt')}: {format(new Date(po.createdAt), 'dd MMM yyyy', { locale: getDateLocale() })}
                    </p>
                  </Link>
                  <div className="flex items-center gap-2">
                    {po.status === 'DRAFT' && canManage && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-n-crit"
                        onClick={(e) => {
                          e.stopPropagation();
                          setCancelTarget({ id: po.id, version: Number(po.version ?? 1) });
                        }}
                        disabled={!isOnline || cancelMutation.isPending}
                        aria-label={`${t('purchaseOrders.actions.cancel')}: ${po.poNumber}`}
                      >
                        <XCircle className="w-4 h-4" />
                      </Button>
                    )}
                  </div>
                </div>
              </CardContent>
            </Card>
          ))
        )}
      </div>

      {/* Pagination */}
      {total > limit && (
        <div className="flex items-center justify-between">
          <p className="text-sm text-n-muted">
            {t('common.showing')} {(page - 1) * limit + 1} - {Math.min(page * limit, total)} {t('common.of')} {total}
          </p>
          <div className="flex gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={page === 1}
              onClick={() => setPage(p => p - 1)}
            >
              {t('common.previous')}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={page * limit >= total}
              onClick={() => setPage(p => p + 1)}
            >
              {t('common.next')}
            </Button>
          </div>
        </div>
      )}

      <ConfirmDialog
        isOpen={cancelTarget !== null}
        onClose={() => setCancelTarget(null)}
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
