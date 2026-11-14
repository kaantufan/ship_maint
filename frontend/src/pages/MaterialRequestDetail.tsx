import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, CheckCircle, Clock, Package, XCircle } from '@phosphor-icons/react';
import { Card, CardContent, Badge, Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input, Textarea } from '../components/ui';
import { materialRequestsAPI, createProcurementIdempotencyKey, type MaterialRequest } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import { useCapabilities } from '../hooks/useCapabilities';
import { useAuthStore } from '../store/authStore';
import { useNetworkStore } from '../store/networkStore';
import { offlineMutationMessage } from '../db/offlinePolicy';
import ConfirmDialog from '../components/ConfirmDialog';
import toast from 'react-hot-toast';

const statusVariant: Record<string, 'default' | 'warning' | 'success' | 'danger' | 'info'> = {
    DRAFT: 'default', PENDING_APPROVAL: 'warning', APPROVED: 'success', REJECTED: 'danger', CANCELLED: 'default', CONVERTED: 'info',
};

type Action = 'submit' | 'approve' | 'reject' | 'reopen' | 'cancel' | 'convert';

function errorMessage(error: unknown, translate: (key: string, defaultValue: string) => string): string {
    return offlineMutationMessage(error, translate)
        || (error as any)?.response?.data?.error?.message
        || (error as any)?.response?.data?.error
        || translate('common.operationFailed', 'Operation failed');
}

function allows(request: MaterialRequest, action: string): boolean {
    return Array.isArray(request.allowedActions) && request.allowedActions.includes(action as never);
}

export default function MaterialRequestDetail() {
    const { t } = useTranslation();
    const { id } = useParams<{ id: string }>();
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const user = useAuthStore((state) => state.user);
    const isOnline = useNetworkStore((state) => state.isOnline);
    const { can } = useCapabilities(null);
    const [dialog, setDialog] = useState<'reject' | 'convert' | null>(null);
    const [cancelConfirmOpen, setCancelConfirmOpen] = useState(false);
    const [reason, setReason] = useState('');
    const [vendorName, setVendorName] = useState('');
    const [vendorEmail, setVendorEmail] = useState('');
    const [vendorPhone, setVendorPhone] = useState('');
    const [notes, setNotes] = useState('');

    const requestQuery = useQuery({
        queryKey: queryKeys.materialRequests.detail(id ?? ''),
        queryFn: () => materialRequestsAPI.get(id!),
        enabled: Boolean(id),
    });
    const request = requestQuery.data?.data as MaterialRequest | undefined;
    const transition = useMutation({
        mutationFn: ({ action, request: target, rejectionReason, idempotencyKey }: { action: Action; request: MaterialRequest; rejectionReason?: string; idempotencyKey: string }) => {
            if (action === 'submit') return materialRequestsAPI.submit(target.id, target.version, idempotencyKey);
            if (action === 'approve') return materialRequestsAPI.approve(target.id, target.version, idempotencyKey);
            if (action === 'reject') return materialRequestsAPI.reject(target.id, target.version, rejectionReason!, idempotencyKey);
            if (action === 'reopen') return materialRequestsAPI.reopen(target.id, target.version, idempotencyKey);
            if (action === 'cancel') return materialRequestsAPI.cancel(target.id, target.version, idempotencyKey);
            return materialRequestsAPI.convertToPurchaseOrder(target.id, {
                expectedVersion: target.version,
                vendorName: vendorName.trim(),
                vendorEmail: vendorEmail.trim() || null,
                vendorPhone: vendorPhone.trim() || null,
                notes: notes.trim() || null,
                idempotencyKey,
            });
        },
        onSuccess: async (result: any, variables) => {
            const detailKey = queryKeys.materialRequests.detail(id ?? '');
            if (result?.data) {
                queryClient.setQueryData<{ success?: boolean; data?: MaterialRequest }>(
                    detailKey,
                    (current) => {
                        const purchaseOrder = variables.action === 'convert'
                            ? result.data.purchaseOrder ?? (
                                result.data.id
                                    ? {
                                        id: result.data.id,
                                        poNumber: result.data.poNumber,
                                        status: result.data.status,
                                    }
                                    : undefined
                            )
                            : undefined;
                        return {
                            ...current,
                            success: current?.success ?? true,
                            data: {
                                ...current?.data,
                                ...(variables.action === 'convert'
                                    ? {
                                        status: 'CONVERTED',
                                        version: Number(current?.data?.version ?? variables.request.version) + 1,
                                        ...(purchaseOrder ? { purchaseOrder } : {}),
                                    }
                                    : result.data),
                                // Transition responses are not actor-action projections.
                                // Keep the screen fail closed until the detail refetch resolves.
                                allowedActions: [],
                            } as MaterialRequest,
                        };
                    },
                );
            }
            await Promise.all([
                queryClient.invalidateQueries({ queryKey: queryKeys.materialRequests.all }),
                queryClient.invalidateQueries({ queryKey: queryKeys.procurementInbox.all }),
                queryClient.invalidateQueries({ queryKey: queryKeys.purchaseOrders.all }),
            ]);
            toast.success(t('procurement.actionCompleted', 'Request updated'));
            setDialog(null);
            setReason('');
            if (variables.action === 'convert') {
                const purchaseOrderId = result?.data?.purchaseOrder?.id || result?.data?.id || result?.purchaseOrder?.id;
                if (purchaseOrderId) navigate(`/purchase-orders/${purchaseOrderId}`);
            }
        },
        onError: (error) => toast.error(errorMessage(error, (key, defaultValue) => String(t(key, defaultValue)))),
    });

    if (requestQuery.isLoading) return <div className="flex justify-center py-16"><Clock className="h-8 w-8 animate-spin text-n-accent" aria-label={t('common.loading', 'Loading')} /></div>;
    if (requestQuery.isError || !request) return <div className="space-y-4"><p className="text-sm text-n-crit">{t('procurement.requestNotFound', 'Material request could not be loaded.')}</p><Button variant="secondary" onClick={() => navigate('/material-requests')}>{t('common.back', 'Back')}</Button></div>;

    const isRequester = request.requestedBy?.id === user?.id;
    const canApprove = can('procurement.approve') && !isRequester;
    const canSubmit = request.status === 'DRAFT' && (isRequester || canApprove) && allows(request, 'SUBMIT');
    const canApproveRequest = request.status === 'PENDING_APPROVAL' && canApprove && allows(request, 'APPROVE');
    const canRejectRequest = request.status === 'PENDING_APPROVAL' && canApprove && allows(request, 'REJECT');
    const canReopen = request.status === 'REJECTED' && allows(request, 'REOPEN');
    const canCancel = (request.status === 'DRAFT' || request.status === 'PENDING_APPROVAL') && allows(request, 'CANCEL');
    const canConvert = request.status === 'APPROVED' && canApprove && allows(request, 'CONVERT');

    const run = (action: Action) => {
        if (!isOnline) {
            toast.error(t('offline.onlineRequired', 'An internet connection is required to make changes.'));
            return;
        }
        if (action === 'reject' || action === 'convert') {
            setDialog(action);
            return;
        }
        if (action === 'cancel' && !cancelConfirmOpen) {
            setCancelConfirmOpen(true);
            return;
        }
        setCancelConfirmOpen(false);
        transition.mutate({ action, request, idempotencyKey: createProcurementIdempotencyKey(`material-request-${action}`) });
    };

    const submitDialog = () => {
        if (dialog === 'reject') {
            const normalized = reason.trim();
            if (!normalized) return;
            transition.mutate({ action: 'reject', request, rejectionReason: normalized, idempotencyKey: createProcurementIdempotencyKey('material-request-reject') });
        } else if (dialog === 'convert') {
            if (!vendorName.trim()) return;
            transition.mutate({ action: 'convert', request, idempotencyKey: createProcurementIdempotencyKey('material-request-convert') });
        }
    };

    return (
        <div className="space-y-6">
            <div className="flex items-center gap-3">
                <Button variant="ghost" size="icon" aria-label={t('common.back', 'Back')} onClick={() => navigate('/material-requests')}><ArrowLeft className="h-5 w-5" aria-hidden="true" /></Button>
                <div className="min-w-0 flex-1"><h1 className="truncate text-2xl font-bold text-n-text">{request.reason}</h1><p className="text-sm text-n-muted">{request.facility?.name} · {request.requestedBy?.name}</p></div>
                <Badge variant={statusVariant[request.status] || 'default'}>{t(`purchaseOrders.status.${request.status}`, request.status)}</Badge>
            </div>

            <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
                <Card variant="elevated"><CardContent className="space-y-6 p-6">
                    <section aria-labelledby="material-request-items-heading">
                        <h2 id="material-request-items-heading" className="mb-3 text-sm font-semibold uppercase tracking-wide text-n-muted">{t('procurement.requestItems', 'Requested items')}</h2>
                        <ul className="divide-y divide-n-border rounded-btn border border-n-border">
                            {request.items.map((item) => <li key={item.id} className="flex items-center justify-between gap-3 px-4 py-3"><span className="flex min-w-0 items-center gap-2 text-sm text-n-text"><Package className="h-4 w-4 shrink-0 text-n-accent" aria-hidden="true" /><span className="truncate">{item.itemNameSnapshot}</span></span><span className="shrink-0 text-sm font-semibold text-n-text">{item.quantity} {item.unitSnapshot}</span></li>)}
                        </ul>
                    </section>
                    <dl className="grid grid-cols-1 gap-4 text-sm sm:grid-cols-2">
                        <div><dt className="text-n-muted">{t('procurement.requester', 'Requester')}</dt><dd className="font-medium text-n-text">{request.requestedBy?.name ?? '—'}</dd></div>
                        <div><dt className="text-n-muted">{t('procurement.approver', 'Approver')}</dt><dd className="font-medium text-n-text">{request.approvedBy?.name ?? t('procurement.notYetApproved', 'Not approved yet')}</dd></div>
                        {request.rejectionReason && <div className="sm:col-span-2"><dt className="text-n-muted">{t('procurement.rejectionReason', 'Rejection reason')}</dt><dd className="font-medium text-n-crit">{request.rejectionReason}</dd></div>}
                    </dl>
                    {request.purchaseOrder && <div className="rounded-btn border border-n-accent/30 bg-n-accent/5 p-4"><p className="text-sm text-n-muted">{t('procurement.convertedToPurchaseOrder', 'Converted to purchase order')}</p><Link className="mt-1 inline-flex min-h-11 items-center text-sm font-semibold text-n-accent underline" to={`/purchase-orders/${request.purchaseOrder.id}`}>{request.purchaseOrder.poNumber} · {t(`purchaseOrders.status.${request.purchaseOrder.status}`, request.purchaseOrder.status)}</Link></div>}
                </CardContent></Card>

                <Card variant="elevated"><CardContent className="space-y-3 p-4"><h2 className="text-sm font-semibold text-n-text">{t('procurement.actions', 'Actions')}</h2>
                    {canSubmit && <Button variant="premium" fullWidth onClick={() => run('submit')} disabled={transition.isPending || !isOnline} leftIcon={<Clock className="h-4 w-4" aria-hidden="true" />}>{t('procurement.submitForApproval', 'Submit for approval')}</Button>}
                    {canApproveRequest && <Button variant="success" fullWidth onClick={() => run('approve')} disabled={transition.isPending || !isOnline} leftIcon={<CheckCircle className="h-4 w-4" aria-hidden="true" />}>{t('procurement.approveRequest', 'Approve request')}</Button>}
                    {canRejectRequest && <Button variant="destructive" fullWidth onClick={() => run('reject')} disabled={transition.isPending || !isOnline} leftIcon={<XCircle className="h-4 w-4" aria-hidden="true" />}>{t('procurement.rejectRequest', 'Reject request')}</Button>}
                    {canReopen && <Button variant="premium" fullWidth onClick={() => run('reopen')} disabled={transition.isPending || !isOnline}>{t('procurement.reopenRequest', 'Reopen as draft')}</Button>}
                    {canCancel && <Button variant="destructive" fullWidth onClick={() => run('cancel')} disabled={transition.isPending || !isOnline} leftIcon={<XCircle className="h-4 w-4" aria-hidden="true" />}>{t('procurement.cancelRequest', 'Cancel request')}</Button>}
                    {canConvert && <Button variant="premium" fullWidth onClick={() => run('convert')} disabled={transition.isPending || !isOnline}>{t('procurement.convertToPurchaseOrder', 'Create purchase order')}</Button>}
                    {!canSubmit && !canApproveRequest && !canRejectRequest && !canReopen && !canCancel && !canConvert && <p className="text-sm text-n-muted">{t('procurement.noActionsAvailable', 'No actions are available for your account.')}</p>}
                </CardContent></Card>
            </div>

            <Dialog open={dialog !== null} onOpenChange={(open) => { if (!open) setDialog(null); }}>
                <DialogContent>
                    <DialogHeader><DialogTitle>{dialog === 'reject' ? t('procurement.rejectRequest', 'Reject request') : t('procurement.convertToPurchaseOrder', 'Create purchase order')}</DialogTitle><DialogDescription>{dialog === 'reject' ? t('procurement.rejectionReasonRequired', 'Explain why this request cannot be approved.') : t('procurement.convertDescription', 'The approved request will become one purchase order. Supplier details are visible only to procurement approvers.')}</DialogDescription></DialogHeader>
                    <div className="space-y-4 px-6 py-3">
                        {dialog === 'reject' ? <label className="text-sm text-n-muted">{t('procurement.rejectionReason', 'Rejection reason')}<Textarea autoFocus className="mt-1" value={reason} onChange={(event) => setReason(event.target.value)} maxLength={1000} /></label> : <>
                            <label className="text-sm text-n-muted">{t('purchaseOrders.supplier', 'Supplier')}<Input autoFocus className="mt-1" value={vendorName} onChange={(event) => setVendorName(event.target.value)} required /></label>
                            <label className="text-sm text-n-muted">{t('procurement.supplierEmail', 'Supplier email')}<Input type="email" className="mt-1" value={vendorEmail} onChange={(event) => setVendorEmail(event.target.value)} /></label>
                            <label className="text-sm text-n-muted">{t('procurement.supplierPhone', 'Supplier phone')}<Input className="mt-1" value={vendorPhone} onChange={(event) => setVendorPhone(event.target.value)} /></label>
                            <label className="text-sm text-n-muted">{t('purchaseOrders.notes', 'Notes')}<Textarea className="mt-1" value={notes} onChange={(event) => setNotes(event.target.value)} /></label>
                        </>}
                    </div>
                    <DialogFooter><Button variant="secondary" onClick={() => setDialog(null)}>{t('common.cancel', 'Cancel')}</Button><Button variant={dialog === 'reject' ? 'destructive' : 'premium'} onClick={submitDialog} disabled={transition.isPending || !isOnline || (dialog === 'reject' ? !reason.trim() : !vendorName.trim())}>{t('common.confirm', 'Confirm')}</Button></DialogFooter>
                </DialogContent>
            </Dialog>

            <ConfirmDialog
                isOpen={cancelConfirmOpen}
                onClose={() => setCancelConfirmOpen(false)}
                onConfirm={() => run('cancel')}
                title={t('procurement.confirmCancelRequestTitle')}
                message={t('procurement.confirmCancelRequest', 'Cancel this material request?')}
                confirmText={t('procurement.cancelRequest', 'Cancel request')}
                cancelText={t('procurement.confirmCancelRequestKeep')}
                isDestructive
            />
        </div>
    );
}
