import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import { useFacilityStore, type FacilityInfo } from '../store/facilityStore';
import { useAuthStore } from '../store/authStore';
import { useNetworkStore } from '../store/networkStore';
import { useCapabilities } from '../hooks/useCapabilities';
import { facilitiesAPI, inventoryAPI, materialRequestsAPI, procurementInboxAPI, createProcurementIdempotencyKey } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import { Card, CardContent, Button, Badge, Select, Input, Textarea } from '../components/ui';
import { Plus, Package, Clock, FileText, ArrowRight } from '@phosphor-icons/react';
import toast from 'react-hot-toast';
import Decimal from 'decimal.js';
import { normalizeDecimalString, parseQuantityDecimalString, type DecimalString } from '../lib/decimalString';
import { offlineMutationMessage } from '../db/offlinePolicy';
import { useTerminology } from '../hooks/useTerminology';
import { resolveIdentityLabel } from '../config/routeLabelRegistry';

const statusVariant: Record<string, 'default' | 'warning' | 'success' | 'danger' | 'info'> = {
    DRAFT: 'default', PENDING_APPROVAL: 'warning', APPROVED: 'success', REJECTED: 'danger', CANCELLED: 'default', CONVERTED: 'info',
};

type RequestView = 'my-requests' | 'pending-approvals';

function facilitiesFromResponse(value: any): FacilityInfo[] {
    if (Array.isArray(value)) return value;
    if (Array.isArray(value?.data)) return value.data;
    if (Array.isArray(value?.facilities)) return value.facilities;
    if (Array.isArray(value?.data?.facilities)) return value.data.facilities;
    return [];
}

function errorMessage(error: unknown, translate: (key: string, defaultValue: string) => string): string {
    return offlineMutationMessage(error, translate)
        || (error as any)?.response?.data?.error?.message
        || (error as any)?.response?.data?.error
        || translate('common.operationFailed', 'Operation failed');
}

export default function MaterialRequests() {
    const { t } = useTranslation();
    const terminology = useTerminology();
    const pageHeading = resolveIdentityLabel(
        'material-requests',
        'heading',
        terminology,
        t,
    ) || t('purchaseOrders.materialRequests');
    const currentFacility = useFacilityStore((state) => state.currentFacility);
    const user = useAuthStore((state) => state.user);
    const isOnline = useNetworkStore((state) => state.isOnline);
    const { can } = useCapabilities(null);
    const queryClient = useQueryClient();
    const [searchParams, setSearchParams] = useSearchParams();
    const [requestedView, setView] = useState<RequestView>(searchParams.get('view') === 'pending-approvals' ? 'pending-approvals' : 'my-requests');
    const [facilityFilter, setFacilityFilter] = useState(currentFacility?.id ?? '');
    const [showCreate, setShowCreate] = useState(false);
    const [reason, setReason] = useState('');
    const [selectedItemId, setSelectedItemId] = useState('');
    const [quantity, setQuantity] = useState('1');
    const [draftItems, setDraftItems] = useState<Array<{ inventoryItemId: string; quantity: DecimalString; name: string; unit: string }>>([]);

    const facilitiesQuery = useQuery({
        queryKey: queryKeys.facilities.all(),
        queryFn: facilitiesAPI.getAll,
        staleTime: 2 * 60 * 1000,
    });
    const facilities = useMemo(() => facilitiesFromResponse(facilitiesQuery.data), [facilitiesQuery.data]);
    const selectedFacilityId = facilityFilter || currentFacility?.id;
    const canApprove = can('procurement.approve') && user?.role !== 'REQUESTER' && user?.role !== 'VIEWER';
    // A pending-approvals deep link must not strand non-approvers on a hidden, always-empty tab.
    const view: RequestView = canApprove ? requestedView : 'my-requests';
    const canCreate = can('material-requests.create');
    const changeView = (next: RequestView) => {
        setView(next);
        setSearchParams(next === 'pending-approvals' ? { view: next } : {});
    };

    const requestsQuery = useQuery({
        queryKey: view === 'pending-approvals'
            ? queryKeys.procurementInbox.list({ view, facilityId: selectedFacilityId })
            : queryKeys.materialRequests.list({ facilityId: selectedFacilityId }),
        queryFn: () => view === 'pending-approvals'
            ? procurementInboxAPI.list({ view, facilityId: selectedFacilityId })
            : materialRequestsAPI.list({ facilityId: selectedFacilityId }),
        enabled: Boolean(selectedFacilityId),
    });
    const inventoryQuery = useQuery({
        queryKey: queryKeys.inventory.list({ facilityId: selectedFacilityId, limit: 500 }),
        queryFn: () => inventoryAPI.getAll({ facilityId: selectedFacilityId, limit: 500 }),
        enabled: Boolean(selectedFacilityId && showCreate && canCreate),
    });
    const inventory = useMemo(() => {
        const data = inventoryQuery.data as any;
        return Array.isArray(data?.data) ? data.data : Array.isArray(data?.data?.items) ? data.data.items : [];
    }, [inventoryQuery.data]);
    const selectedItem = useMemo(() => inventory.find((item: any) => item.id === selectedItemId), [inventory, selectedItemId]);

    const invalidate = () => {
        void queryClient.invalidateQueries({ queryKey: queryKeys.materialRequests.all });
        void queryClient.invalidateQueries({ queryKey: queryKeys.procurementInbox.all });
        void queryClient.invalidateQueries({ queryKey: queryKeys.purchaseOrders.all });
        void queryClient.invalidateQueries({ queryKey: queryKeys.notifications.all() });
    };
    const createMutation = useMutation({
        mutationFn: () => materialRequestsAPI.create({
            facilityId: selectedFacilityId!,
            reason: reason.trim(),
            items: draftItems.map(({ inventoryItemId, quantity: itemQuantity }) => ({ inventoryItemId, quantity: itemQuantity })),
            idempotencyKey: createProcurementIdempotencyKey('material-request-create'),
        }),
        onSuccess: () => {
            toast.success(t('procurement.requestCreated', 'Material request created'));
            setShowCreate(false);
            setReason('');
            setDraftItems([]);
            setSelectedItemId('');
            setQuantity('1');
            invalidate();
        },
        onError: (error) => toast.error(errorMessage(error, (key, defaultValue) => String(t(key, defaultValue)))),
    });

    const addDraftItem = () => {
        if (!selectedItem) return;
        let parsedQuantity: DecimalString;
        try {
            parsedQuantity = parseQuantityDecimalString(quantity);
        } catch {
            toast.error(t('procurement.invalidQuantity', 'Enter a valid quantity.'));
            return;
        }
        setDraftItems((current) => {
            const existing = current.find((item) => item.inventoryItemId === selectedItem.id);
            if (existing) {
                const combined = normalizeDecimalString(new Decimal(existing.quantity).plus(new Decimal(parsedQuantity)));
                return current.map((item) => item.inventoryItemId === selectedItem.id ? { ...item, quantity: combined } : item);
            }
            return [...current, { inventoryItemId: selectedItem.id, quantity: parsedQuantity, name: selectedItem.name, unit: selectedItem.unit }];
        });
        setSelectedItemId('');
        setQuantity('1');
    };

    const rawItems = view === 'pending-approvals'
        ? (requestsQuery.data as any)?.data?.items ?? []
        : (requestsQuery.data as any)?.data ?? [];
    const requests = (rawItems as any[]).filter((item) => item.kind === undefined || item.kind === 'material-request');

    return (
        <div className="space-y-6">
            <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
                <div>
                    <h1 className="text-2xl font-bold text-n-text">{pageHeading}</h1>
                    <p className="text-sm text-n-muted">{t('procurement.materialRequestsSubtitle', 'Technicians request parts here; eligible managers approve them.')}</p>
                </div>
                {canCreate && (
                    <Button variant="premium" leftIcon={<Plus className="w-4 h-4" />} onClick={() => setShowCreate((visible) => !visible)} disabled={!selectedFacilityId || !isOnline}>
                        {t('procurement.newRequest', 'New material request')}
                    </Button>
                )}
            </div>

            <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                <div className="inline-flex rounded-btn border border-n-border p-1" role="tablist" aria-label={t('procurement.requestViews', 'Material request views')}>
                    <button type="button" role="tab" aria-selected={view === 'my-requests'} className={`min-h-11 rounded-btn px-4 text-sm ${view === 'my-requests' ? 'bg-n-accent text-[rgb(var(--n-on-accent))]' : 'text-n-muted hover:bg-n-panel-alt'}`} onClick={() => changeView('my-requests')}>
                        {t('procurement.myRequests', 'My requests')}
                    </button>
                    {canApprove && (
                        <button type="button" role="tab" aria-selected={view === 'pending-approvals'} className={`min-h-11 rounded-btn px-4 text-sm ${view === 'pending-approvals' ? 'bg-n-accent text-[rgb(var(--n-on-accent))]' : 'text-n-muted hover:bg-n-panel-alt'}`} onClick={() => changeView('pending-approvals')}>
                            {t('procurement.pendingApprovals', 'Pending approvals')}
                        </button>
                    )}
                </div>
                <label className="flex min-h-11 items-center gap-2 text-sm text-n-muted">
                    <span>{t('procurement.facilityFilter', 'Facility')}</span>
                    <Select aria-label={t('procurement.facilityFilter', 'Facility')} value={facilityFilter} onChange={(event) => setFacilityFilter(event.target.value)} className="min-w-[200px]">
                        <option value="">{t('procurement.currentFacility', 'Current facility')}</option>
                        {facilities.map((facility) => <option key={facility.id} value={facility.id}>{facility.name}</option>)}
                    </Select>
                </label>
            </div>

            {!isOnline && <p className="rounded-btn border border-n-warn/30 bg-n-warn/10 px-4 py-3 text-sm text-n-warn" role="status">{t('offline.onlineRequired', 'An internet connection is required to make changes.')}</p>}

            {showCreate && (
                <Card variant="elevated"><CardContent className="space-y-4 p-4">
                    <div>
                        <label htmlFor="material-request-reason" className="text-xs text-n-muted">{t('procurement.requestReason', 'Reason')}</label>
                        <Textarea id="material-request-reason" className="mt-1" value={reason} onChange={(event) => setReason(event.target.value)} maxLength={2000} />
                    </div>
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-[1fr_auto_auto] md:items-end">
                        <label className="text-xs text-n-muted">{t('procurement.inventoryItem', 'Inventory item')}
                            <Select className="mt-1 w-full" value={selectedItemId} onChange={(event) => setSelectedItemId(event.target.value)} aria-label={t('procurement.inventoryItem', 'Inventory item')}>
                                <option value="">{t('common.select', 'Select')}</option>
                                {inventory.map((item: any) => <option key={item.id} value={item.id}>{item.name} ({item.currentStock} {item.unit})</option>)}
                            </Select>
                        </label>
                        <label className="text-xs text-n-muted">{t('procurement.quantity', 'Quantity')}
                            <Input className="mt-1 w-32" type="text" inputMode="decimal" value={quantity} onChange={(event) => setQuantity(event.target.value)} aria-label={t('procurement.quantity', 'Quantity')} />
                        </label>
                        <Button variant="secondary" onClick={addDraftItem} disabled={!selectedItem}>{t('common.add', 'Add')}</Button>
                    </div>
                    {draftItems.length > 0 && <ul className="space-y-1" aria-label={t('procurement.requestItems', 'Requested items')}>{draftItems.map((item) => <li key={item.inventoryItemId} className="text-sm text-n-text-sub">{item.name}: {item.quantity} {item.unit}</li>)}</ul>}
                    <div className="flex justify-end gap-2"><Button variant="secondary" onClick={() => setShowCreate(false)}>{t('common.cancel', 'Cancel')}</Button><Button variant="premium" onClick={() => createMutation.mutate()} disabled={!reason.trim() || draftItems.length === 0 || createMutation.isPending || !isOnline}>{t('common.submit', 'Submit')}</Button></div>
                </CardContent></Card>
            )}

            {!selectedFacilityId && <Card variant="elevated" className="p-8 text-center"><p className="text-sm text-n-muted">{t('procurement.selectFacilityToContinue', 'Select a facility to continue.')}</p></Card>}
            {requestsQuery.isLoading && <div className="flex justify-center py-12"><Clock className="h-8 w-8 animate-spin text-n-accent" aria-label={t('common.loading', 'Loading')} /></div>}
            {requestsQuery.isError && <Card variant="elevated" className="p-8 text-center"><p className="text-sm text-n-crit">{t('procurement.loadFailed', 'Material requests could not be loaded.')}</p></Card>}
            {!requestsQuery.isLoading && requests.length === 0 && selectedFacilityId && <Card variant="elevated" className="p-12 text-center"><Package className="mx-auto mb-4 h-12 w-12 text-n-muted" aria-hidden="true" /><p className="text-lg font-medium text-n-text">{view === 'pending-approvals' ? t('procurement.noPendingApprovals', 'No pending approvals') : t('procurement.noRequests', 'No material requests')}</p></Card>}
            <div className="space-y-3">
                {requests.map((request: any) => (
                    <Card key={request.id} variant="elevated">
                        <CardContent className="p-4">
                            <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
                                <div className="min-w-0">
                                    <div className="flex flex-wrap items-center gap-2"><FileText className="h-4 w-4 text-n-accent" aria-hidden="true" /><span className="font-semibold text-n-text">{request.reason || t('procurement.materialRequestFallback', 'Material request')}</span><Badge variant={statusVariant[request.status] || 'default'}>{String(t(`purchaseOrders.status.${request.status}`, request.status))}</Badge></div>
                                    <p className="mt-1 text-xs text-n-muted">{request.facility?.name} · {request.requestedBy?.name || t('procurement.requester', 'Requester')}</p>
                                    {request.itemCount !== undefined && <p className="mt-2 text-sm text-n-text-sub">{request.itemCount} {t('procurement.itemsRequested', 'item(s) requested')}</p>}
                                </div>
                                <Link className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-btn border border-n-border px-4 text-sm font-semibold text-n-accent hover:border-n-accent" to={`/material-requests/${request.id}`}>
                                    {t('procurement.openRequest', 'Open request')} <ArrowRight className="h-4 w-4" aria-hidden="true" />
                                </Link>
                            </div>
                        </CardContent>
                    </Card>
                ))}
            </div>
        </div>
    );
}
