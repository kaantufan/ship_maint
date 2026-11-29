import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Package, Plus, CheckCircle } from '@phosphor-icons/react';
import toast from 'react-hot-toast';
import Decimal from 'decimal.js';
import { inventoryAPI, workOrderMaterialsAPI } from '../../services/api';
import { queryKeys } from '../../services/queryKeys';
import type { WorkOrderMaterialLine } from '../../services/api/workOrderMaterials';
import { parseQuantityDecimalString } from '../../lib/decimalString';
import { offlineMutationMessage } from '../../db/offlinePolicy';

interface WorkOrderMaterialsProps {
    workOrderId: string;
    facilityId: string;
    partId?: string | null;
    canEdit: boolean;
    isFinished: boolean;
    /** Returns stay possible after a cancel (unused parts go back to stock); defaults to !isFinished. */
    canReturn?: boolean;
}

function newIdempotencyKey(prefix: string): string {
    const uuid = globalThis.crypto?.randomUUID?.();
    return `${prefix}-${uuid || `${Date.now()}-${Math.random().toString(36).slice(2)}`}`.slice(0, 128);
}

function safeDecimal(value: unknown, fallback = '0'): Decimal {
    try {
        return new Decimal(String(value));
    } catch {
        return new Decimal(fallback);
    }
}

function isPositiveDecimal(value: unknown): boolean {
    try {
        return new Decimal(String(value || '0')).greaterThan(0);
    } catch {
        return false;
    }
}

export default function WorkOrderMaterials({ workOrderId, facilityId, partId, canEdit, isFinished, canReturn = !isFinished }: WorkOrderMaterialsProps) {
    const { t } = useTranslation();
    const queryClient = useQueryClient();
    const [showConsume, setShowConsume] = useState(false);
    const [selectedItemId, setSelectedItemId] = useState('');
    const [consumeQuantity, setConsumeQuantity] = useState('1');
    const [consumeReason, setConsumeReason] = useState('');
    const [consumeKey, setConsumeKey] = useState(() => newIdempotencyKey('wo-consume'));
    const [returnLineId, setReturnLineId] = useState<string | null>(null);
    const [returnQuantity, setReturnQuantity] = useState('1');
    const [returnReason, setReturnReason] = useState('');
    const [returnKey, setReturnKey] = useState(() => newIdempotencyKey('wo-return'));
    const [bomKey, setBomKey] = useState(() => newIdempotencyKey('wo-bom'));
    const [bomAlreadyApplied, setBomAlreadyApplied] = useState(false);
    const bomRequestLocked = useRef(false);

    // A detail view can keep this component mounted while routing from one
    // work order to another.  BOM idempotency is scoped to the work order;
    // carrying the previous lock/key across that transition would hide the
    // new order's action or replay the old request against the wrong record.
    useEffect(() => {
        bomRequestLocked.current = false;
        setBomAlreadyApplied(false);
        setBomKey(newIdempotencyKey('wo-bom'));
    }, [facilityId, partId, workOrderId]);

    const materialsQuery = useQuery({
        queryKey: queryKeys.workOrders.materials(workOrderId),
        queryFn: async () => (await workOrderMaterialsAPI.get(workOrderId)).data,
        enabled: Boolean(workOrderId),
    });
    useEffect(() => {
        if (materialsQuery.data?.bomApplied === true) setBomAlreadyApplied(true);
    }, [materialsQuery.data?.bomApplied]);
    const inventoryQuery = useQuery({
        queryKey: queryKeys.inventory.list({ facilityId, limit: 500 }),
        queryFn: async () => (await inventoryAPI.getAll({ facilityId, limit: 500 })).data ?? [],
        enabled: Boolean(facilityId && canEdit && !isFinished),
    });

    const lines = materialsQuery.data?.lines ?? [];
    const inventoryItems = useMemo(() => inventoryQuery.data ?? [], [inventoryQuery.data]);
    const availableInventoryItems = useMemo(
        () => inventoryItems.filter((item: any) => {
            try {
                return new Decimal(item.currentStock).greaterThan(0);
            } catch {
                return false;
            }
        }),
        [inventoryItems],
    );
    const selectedItem = useMemo(() => inventoryItems.find((item: any) => item.id === selectedItemId), [inventoryItems, selectedItemId]);

    const invalidate = () => Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.workOrders.all() }),
        queryClient.invalidateQueries({ queryKey: queryKeys.inventory.all() }),
    ]);

    const consumeMutation = useMutation({
        mutationFn: () => workOrderMaterialsAPI.consume(workOrderId, {
            items: [{ inventoryItemId: selectedItemId, quantity: parseQuantityDecimalString(consumeQuantity), expectedVersion: selectedItem?.version ?? 0 }],
            idempotencyKey: consumeKey,
            reason: consumeReason.trim() || undefined,
        }),
        onSuccess: async () => {
            toast.success(t('common.success', 'Saved'));
            setShowConsume(false);
            setSelectedItemId('');
            setConsumeQuantity('1');
            setConsumeReason('');
            setConsumeKey(newIdempotencyKey('wo-consume'));
            await invalidate();
        },
        onError: (error: any) => {
            if (error.response?.status === 409) void invalidate();
            toast.error(offlineMutationMessage(error, (key, defaultValue) => t(key, defaultValue)) || error.response?.data?.error?.message || error.response?.data?.error || t('common.operationFailed', 'Operation failed'));
        },
    });

    const applyBomMutation = useMutation({
        mutationFn: () => workOrderMaterialsAPI.applyBom(workOrderId, { idempotencyKey: bomKey }),
        onSuccess: async () => {
            toast.success(t('workOrders.bomApplied', 'BOM materials consumed'));
            setBomAlreadyApplied(true);
            bomRequestLocked.current = false;
            await invalidate();
        },
        onError: (error: any) => {
            bomRequestLocked.current = false;
            if (error.response?.data?.error?.code === 'BOM_ALREADY_APPLIED') {
                setBomAlreadyApplied(true);
            }
            if (error.response?.status === 409) void invalidate();
            toast.error(offlineMutationMessage(error, (key, defaultValue) => t(key, defaultValue)) || error.response?.data?.error?.message || error.response?.data?.error || t('workOrders.applyBomFailed', 'Could not apply BOM materials'));
        },
    });

    const returnMutation = useMutation({
        mutationFn: () => {
            const line = lines.find((candidate) => candidate.id === returnLineId);
            if (!line?.inventoryItem) throw new Error(t('common.noData', 'Material line is unavailable'));
            return workOrderMaterialsAPI.return(workOrderId, {
                inventoryItemId: line.inventoryItemId,
                quantity: parseQuantityDecimalString(returnQuantity),
                lineExpectedVersion: line.version,
                inventoryExpectedVersion: line.inventoryItem.version,
                idempotencyKey: returnKey,
                reason: returnReason.trim(),
            });
        },
        onSuccess: async () => {
            toast.success(t('common.success', 'Saved'));
            setReturnLineId(null);
            setReturnQuantity('1');
            setReturnReason('');
            setReturnKey(newIdempotencyKey('wo-return'));
            await invalidate();
        },
        onError: (error: any) => {
            if (error.response?.status === 409) void invalidate();
            toast.error(offlineMutationMessage(error, (key, defaultValue) => t(key, defaultValue)) || error.response?.data?.error?.message || error.response?.data?.error || t('common.operationFailed', 'Operation failed'));
        },
    });

    const startReturn = (line: WorkOrderMaterialLine) => {
        setReturnLineId(line.id);
        setReturnQuantity('1');
        setReturnReason('');
        setReturnKey(newIdempotencyKey('wo-return'));
    };

    return (
        <section className="bg-n-panel rounded-lg border border-n-border p-5 shadow-panel" aria-labelledby="work-order-materials-title">
            <div className="flex items-center justify-between gap-3 mb-3">
                <h3 id="work-order-materials-title" className="text-sm font-semibold text-n-text flex items-center gap-2">
                    <Package size={16} /> {t('workOrders.materialsUsed', 'Materials Used')}
                </h3>
                {canEdit && !isFinished && (
                    <div className="flex items-center gap-2">
                        {partId && (
                            <button
                                type="button"
                                onClick={() => {
                                    if (bomRequestLocked.current || bomAlreadyApplied) return;
                                    bomRequestLocked.current = true;
                                    applyBomMutation.mutate();
                                }}
                                disabled={applyBomMutation.isPending || bomAlreadyApplied}
                                className="btn-primary btn-sm flex items-center gap-1.5"
                            >
                                <Package size={14} />
                                {bomAlreadyApplied
                                    ? t('workOrders.bomAlreadyApplied', 'BOM already applied')
                                    : applyBomMutation.isPending
                                    ? t('workOrders.applyingBom', 'Applying BOM...')
                                    : t('workOrders.applyBom', 'Apply BOM')}
                            </button>
                        )}
                        <button type="button" onClick={() => setShowConsume((visible) => !visible)} className="btn-secondary btn-sm flex items-center gap-1.5">
                            <Plus size={14} /> {t('common.add', 'Add')}
                        </button>
                    </div>
                )}
            </div>

            {materialsQuery.isLoading && <p className="text-sm text-n-muted">{t('common.loading', 'Loading...')}</p>}
            {materialsQuery.isError && <p className="text-sm text-n-crit">{t('common.loadingError', 'Could not load materials')}</p>}

            {showConsume && canEdit && !isFinished && (
                <div className="mb-4 rounded-lg border border-n-border bg-n-panel-alt p-3 space-y-3">
                    {inventoryQuery.isLoading && (
                        <p className="text-sm text-n-muted" role="status" aria-busy="true">
                            {t('inventory.loading')}
                        </p>
                    )}
                    {inventoryQuery.isError && (
                        <div className="rounded border border-n-crit/30 bg-n-crit/10 p-3 text-sm text-n-crit" role="alert">
                            <p>{t('inventory.loadFailed')}</p>
                            <button
                                type="button"
                                className="btn-secondary btn-sm mt-2"
                                onClick={() => void inventoryQuery.refetch()}
                            >
                                {t('common.retry')}
                            </button>
                        </div>
                    )}
                    {inventoryQuery.isSuccess && availableInventoryItems.length === 0 && (
                        <p className="text-sm text-n-muted" role="status">
                            {t('inventory.emptyForFilters')}
                        </p>
                    )}
                    <label className="block text-xs text-n-muted" htmlFor="material-item">{t('common.label', 'Item')}</label>
                    <select
                        id="material-item"
                        className="input w-full"
                        value={selectedItemId}
                        disabled={inventoryQuery.isLoading || inventoryQuery.isError || availableInventoryItems.length === 0}
                        onChange={(event) => setSelectedItemId(event.target.value)}
                    >
                        <option value="">{t('common.select', 'Select')}</option>
                        {availableInventoryItems.map((item: any) => (
                            <option key={item.id} value={item.id}>{item.name} ({item.currentStock} {item.unit})</option>
                        ))}
                    </select>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <label className="block text-xs text-n-muted">{t('common.piece', 'Quantity')}
                            <input className="input mt-1 w-full" type="number" min={0.001} step={0.001} value={consumeQuantity} onChange={(event) => setConsumeQuantity(event.target.value)} />
                        </label>
                        <label className="block text-xs text-n-muted">{t('workOrders.reason', 'Reason')}
                            <input className="input mt-1 w-full" value={consumeReason} onChange={(event) => setConsumeReason(event.target.value)} placeholder={t('common.optional', 'Optional')} />
                        </label>
                    </div>
                    <div className="flex justify-end gap-2">
                        <button type="button" className="btn-secondary btn-sm" onClick={() => setShowConsume(false)}>{t('common.cancel', 'Cancel')}</button>
                        <button type="button" className="btn-primary btn-sm" disabled={inventoryQuery.isLoading || inventoryQuery.isError || !selectedItemId || !isPositiveDecimal(consumeQuantity) || consumeMutation.isPending} onClick={() => consumeMutation.mutate()}>
                            {consumeMutation.isPending ? t('common.saving', 'Saving...') : t('common.save', 'Save')}
                        </button>
                    </div>
                </div>
            )}

            {lines.length === 0 && !materialsQuery.isLoading && !materialsQuery.isError && !showConsume ? (
                <p className="text-sm text-n-muted text-center py-4">{t('common.noData', 'No materials recorded')}</p>
            ) : (
                <div className="space-y-2">
                    {lines.map((line) => {
                        const outstanding = safeDecimal(line.issuedQuantity).minus(safeDecimal(line.returnedQuantity));
                        return (
                            <div key={line.id} className="rounded-lg bg-n-panel-alt p-3">
                                <div className="flex items-center justify-between gap-3 text-sm">
                                    <div className="min-w-0">
                                        <p className="text-n-text-sub truncate">{line.itemNameSnapshot}</p>
                                        <p className="text-xs text-n-muted">{line.issuedQuantity} {line.unitSnapshot} · {line.returnedQuantity} {t('common.returned', 'returned')} · {outstanding.toString()} {t('common.remaining', 'remaining')}</p>
                                    </div>
                                    {canEdit && outstanding.greaterThan(0) && canReturn && (
                                        <button type="button" className="btn-secondary btn-sm" onClick={() => startReturn(line)}>{t('common.update', 'Return')}</button>
                                    )}
                                </div>
                                {returnLineId === line.id && (
                                    <div className="mt-3 border-t border-n-border pt-3 space-y-2">
                                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                            <label className="block text-xs text-n-muted">{t('common.piece', 'Quantity')}
                                                <input className="input mt-1 w-full" type="number" min={0.001} max={outstanding.toString()} step={0.001} value={returnQuantity} onChange={(event) => setReturnQuantity(event.target.value)} />
                                            </label>
                                            <label className="block text-xs text-n-muted">{t('workOrders.reason', 'Reason')}
                                                <input className="input mt-1 w-full" value={returnReason} onChange={(event) => setReturnReason(event.target.value)} />
                                            </label>
                                        </div>
                                        <div className="flex justify-end gap-2">
                                            <button type="button" className="btn-secondary btn-sm" onClick={() => setReturnLineId(null)}>{t('common.cancel', 'Cancel')}</button>
                                            <button type="button" className="btn-primary btn-sm" disabled={!returnReason.trim() || !isPositiveDecimal(returnQuantity) || safeDecimal(returnQuantity).greaterThan(outstanding) || returnMutation.isPending} onClick={() => returnMutation.mutate()}>
                                                {returnMutation.isPending ? t('common.saving', 'Saving...') : t('common.save', 'Save')}
                                            </button>
                                        </div>
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </div>
            )}

            {materialsQuery.data?.movements?.length ? (
                <div className="mt-4 border-t border-n-border pt-3 space-y-1">
                    {materialsQuery.data.movements.map((movement) => (
                        <p key={movement.id} className="text-xs text-n-muted flex items-center gap-2">
                            <CheckCircle size={12} className="text-n-ok" />
                            {movement.type === 'OUT' ? '-' : '+'}{movement.quantity} {movement.inventoryItem?.unit} · {movement.inventoryItem?.name}
                        </p>
                    ))}
                </div>
            ) : null}
        </section>
    );
}
