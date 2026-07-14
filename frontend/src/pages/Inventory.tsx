import { useState, useCallback } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { inventoryAPI, suppliersAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import { useAuthStore, isAdmin } from '../store/authStore';
import {
    Package,
    Plus,
    PencilSimple as Edit,
    Trash as Trash2,
    CircleNotch as Loader2,
    ArrowsClockwise as RefreshCw,
    Warning as AlertTriangle,
} from '@phosphor-icons/react';
import toast from 'react-hot-toast';
import HintButton from '../components/HintButton';
import SearchInput from '../components/SearchInput';
import { useTerminology } from '../hooks/useTerminology';
import Modal from '../components/Modal';
import ConfirmDialog from '../components/ConfirmDialog';
import { useForm } from 'react-hook-form';
import StockLevelBar from "../components/StockLevelBar";
import { useFacilityStore } from '../store/facilityStore';
import type {
    InventoryAdjustmentCommand,
    InventoryCreateInput,
    InventoryItem,
    InventoryUpdateInput,
} from '@shared/types';

interface InventoryForm {
    name: string;
    partNumber?: string;
    description?: string;
    unit: string;
    currentStock: number;
    minimumStock: number;
    location?: string;
    supplierId?: string;
}

interface MovementForm {
    type: 'IN' | 'OUT' | 'TRANSFER' | 'ADJUSTMENT';
    quantity: number;
    reason?: string;
}

interface ApiErrorResponse {
    response?: {
        status?: number;
        data?: {
            error?: string | { message?: unknown };
        };
    };
}

function getApiErrorMessage(error: unknown, fallback: string): string {
    const payload = (error as ApiErrorResponse)?.response?.data?.error;

    if (typeof payload === 'object' && payload !== null) {
        const message = payload.message;
        if (typeof message === 'string' && message.trim()) {
            return message;
        }
    }

    if (typeof payload === 'string' && payload.trim()) {
        return payload;
    }

    return fallback;
}

export default function Inventory() {
    const user = useAuthStore((state) => state.user);
    const { t } = useTranslation();
    const terminology = useTerminology();
    const queryClient = useQueryClient();
    const canManage = isAdmin(user);
    const currentFacilityId = useFacilityStore((state) => state.currentFacilityId);

    const [isModalOpen, setIsModalOpen] = useState(false);
    const [editingItem, setEditingItem] = useState<InventoryItem | null>(null);
    const [deleteTarget, setDeleteTarget] = useState<{ id: string; version: number } | null>(null);
    const [movementModal, setMovementModal] = useState<{
        isOpen: boolean;
        itemId?: string;
        itemName?: string;
        itemVersion?: number;
    }>({ isOpen: false });
    const [searchQuery, setSearchQuery] = useState('');
    const [showLowStock, setShowLowStock] = useState(false);
    const [showShortageOnly, setShowShortageOnly] = useState(false);

    const { register, handleSubmit, reset, formState: { errors } } = useForm<InventoryForm>();
    const movementForm = useForm<MovementForm>({ defaultValues: { type: 'IN', quantity: 1 } });

    // Queries
    const inventoryListParams = {
        search: searchQuery || undefined,
        lowStock: showLowStock || undefined,
        shortageOnly: showShortageOnly || undefined,
    };
    const { data, isLoading } = useQuery({
        queryKey: queryKeys.inventory.list(inventoryListParams),
        queryFn: () => inventoryAPI.getAll(inventoryListParams),
    });

    const { data: suppliersData } = useQuery({
        queryKey: queryKeys.suppliers.all(),
        queryFn: () => suppliersAPI.getAll()
    });

    // Mutations
    const createMutation = useMutation({
        mutationFn: (data: InventoryCreateInput) => inventoryAPI.create(data),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.inventory.all() });
            toast.success(t('inventory.itemAdded'));
            closeModal();
        },
        onError: (error: unknown) => toast.error(getApiErrorMessage(error, t('common.couldNotAdd')))
    });

    const updateMutation = useMutation({
        mutationFn: ({ id, data }: { id: string; data: InventoryUpdateInput }) => inventoryAPI.update(id, data),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.inventory.all() });
            toast.success(t('common.updated'));
            closeModal();
        },
        onError: (error: unknown) => {
            if ((error as ApiErrorResponse)?.response?.status === 409) {
                toast.error(t('common.recordModified'));
                queryClient.invalidateQueries({ queryKey: queryKeys.inventory.all() });
                closeModal();
                return;
            }
            toast.error(getApiErrorMessage(error, t('common.couldNotUpdate')));
        }
    });

    const deleteMutation = useMutation({
        mutationFn: (target: { id: string; version: number }) => inventoryAPI.delete(target.id, target.version),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.inventory.all() });
            toast.success(t('common.deleted'));
            setDeleteTarget(null);
        },
        onError: (error: unknown) => toast.error(getApiErrorMessage(error, t('common.couldNotDelete')))
    });

    const movementMutation = useMutation({
        mutationFn: ({ id, command }: { id: string; command: InventoryAdjustmentCommand }) => (
            inventoryAPI.adjust(id, command)
        ),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.inventory.all() });
            toast.success(t('inventory.movementSaved'));
            setMovementModal({ isOpen: false });
            movementForm.reset({ type: 'IN', quantity: 1 });
        },
        onError: (error: unknown) => {
            if ((error as ApiErrorResponse)?.response?.status === 409) {
                toast.error(t('inventory.stockDataChanged'));
                queryClient.invalidateQueries({ queryKey: queryKeys.inventory.all() });
                setMovementModal({ isOpen: false });
                return;
            }
            toast.error(getApiErrorMessage(error, t('common.operationFailed')));
        }
    });

    const openModal = (item?: InventoryItem) => {
        if (item) {
            setEditingItem(item);
            reset({
                name: item.name,
                partNumber: item.partNumber || '',
                description: item.description || '',
                unit: item.unit,
                currentStock: item.currentStock,
                minimumStock: item.minimumStock,
                location: item.location || '',
                supplierId: item.supplierId || ''
            });
        } else {
            setEditingItem(null);
            reset({ name: '', unit: 'pcs', currentStock: 0, minimumStock: 0 });
        }
        setIsModalOpen(true);
    };

    const closeModal = useCallback(() => {
        setIsModalOpen(false);
        setEditingItem(null);
        reset();
    }, [reset]);

    const closeMovementModal = useCallback(() => {
        setMovementModal({ isOpen: false });
    }, []);

    const closeDeleteDialog = useCallback(() => {
        setDeleteTarget(null);
    }, []);

    const onSubmit = (data: InventoryForm) => {
        const catalog = {
            name: data.name,
            unit: data.unit,
            minimumStock: Number(data.minimumStock),
            partNumber: data.partNumber?.trim() || null,
            description: data.description?.trim() || null,
            location: data.location?.trim() || null,
            supplierId: data.supplierId || null,
        };
        if (editingItem) {
            updateMutation.mutate({
                id: editingItem.id,
                data: { ...catalog, expectedVersion: editingItem.version },
            });
        } else {
            if (!currentFacilityId) {
                toast.error(t('components.selectFacilityFirst'));
                return;
            }
            createMutation.mutate({ ...catalog, facilityId: currentFacilityId });
        }
    };

    const onMovementSubmit = (data: MovementForm) => {
        const { itemId, itemVersion } = movementModal;
        if (!itemId || typeof itemVersion !== 'number' || !Number.isInteger(itemVersion)) {
            toast.error(t('inventory.stockDataChanged'));
            queryClient.invalidateQueries({ queryKey: queryKeys.inventory.all() });
            closeMovementModal();
            return;
        }

        const quantity = Number(data.quantity);
        const reason = data.reason?.trim();
        const idempotencyKey = crypto.randomUUID();
        let command: InventoryAdjustmentCommand;
        if (data.type === 'IN') {
            command = {
                type: 'RESTOCK',
                quantity,
                reason,
                expectedVersion: itemVersion,
                idempotencyKey,
            };
        } else if (data.type === 'OUT' && reason) {
            command = {
                type: 'REMOVE',
                quantity,
                reason,
                expectedVersion: itemVersion,
                idempotencyKey,
            };
        } else {
            toast.error(t('common.operationFailed'));
            return;
        }

        movementMutation.mutate({ id: itemId, command });
    };

    const items = [...(data?.data || [])].sort((a, b) => {
        const aShortage = a.currentStock < 0 ? 1 : 0;
        const bShortage = b.currentStock < 0 ? 1 : 0;
        if (aShortage !== bShortage) return bShortage - aShortage;
        return String(a.name || '').localeCompare(String(b.name || ''));
    });
    const suppliers = suppliersData?.data || [];

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div>
                    <div className="flex items-center gap-2">
                        <h1 className="page-title">{t('inventory.title')}</h1>
                        <HintButton hint={t("inventory.hint", { part: terminology.part.toLowerCase(), lowStock: t("inventory.lowStock") })} />
                    </div>
                    <p className="page-subtitle">{t('inventory.subtitle')}</p>
                </div>
                {canManage && (
                    <button className="btn-primary min-h-11" onClick={() => openModal()}>
                        <Plus className="w-5 h-5 mr-2" />
                        {t('common.newItem')}
                    </button>
                )}
            </div>

            {/* Filters */}
            <div className="flex flex-wrap gap-3">
                <SearchInput value={searchQuery} onChange={setSearchQuery} placeholder={t('inventory.searchPlaceholder')} className="flex-1 min-w-[200px]" />
                <button
                    onClick={() => setShowLowStock(!showLowStock)}
                    className={`flex min-h-11 items-center gap-1.5 rounded-[var(--n-radius-btn)] border px-3.5 py-2 text-sm font-medium transition-colors duration-150 ${showLowStock ? 'bg-n-warn/10 border-n-warn/30 text-n-warn' : 'bg-n-panel-alt border-n-border text-n-text-sub'}`}
                >
                    <AlertTriangle className="w-4 h-4" />
                    {t('inventory.lowStock')}
                </button>
                <button
                    onClick={() => setShowShortageOnly(!showShortageOnly)}
                    className={`flex min-h-11 items-center gap-1.5 rounded-[var(--n-radius-btn)] border px-3.5 py-2 text-sm font-medium transition-colors duration-150 ${showShortageOnly ? 'bg-n-warn/10 border-n-warn/40 text-n-warn' : 'bg-n-panel-alt border-n-border text-n-text-sub'}`}
                >
                    <AlertTriangle className="w-4 h-4" />
                    {t('inventory.shortageOnly')}
                </button>
            </div>

            {/* Inventory Table */}
            {isLoading ? (
                <div className="card">
                    <div className="space-y-3 p-6">
                        {[1, 2, 3, 4, 5].map(i => (
                            <div key={i} className="flex items-center gap-4">
                                <div className="h-10 w-10 skeleton rounded-lg" />
                                <div className="flex-1 space-y-2">
                                    <div className="h-3.5 w-1/3 skeleton" />
                                    <div className="h-3 w-1/4 skeleton" />
                                </div>
                                <div className="h-6 w-16 skeleton rounded-lg" />
                            </div>
                        ))}
                    </div>
                </div>
            ) : items.length === 0 ? (
                <div className="card flex flex-col items-center py-16">
                    <div className="p-4 rounded-lg bg-n-panel-alt mb-4">
                        <Package size={32} className="text-n-muted" />
                    </div>
                    <p className="text-base font-semibold text-n-text">{t('common.noItemsFound')}</p>
                    <p className="text-sm text-n-muted mt-1">{t('common.startByAdding')}</p>
                </div>
            ) : (
                <div className="card overflow-hidden">
                    <div className="overflow-x-auto">
                        <table className="w-full">
                            <thead>
                                <tr className="border-b border-n-border">
                                    <th className="text-left px-5 py-3.5 text-xs font-semibold text-n-muted uppercase tracking-wider">{t('inventory.item')}</th>
                                    <th className="text-left px-5 py-3.5 text-xs font-semibold text-n-muted uppercase tracking-wider">{t('inventory.partNo')}</th>
                                    <th className="text-center px-5 py-3.5 text-xs font-semibold text-n-muted uppercase tracking-wider">{t('inventory.stock')}</th>
                                    <th className="text-center px-5 py-3.5 text-xs font-semibold text-n-muted uppercase tracking-wider">{t('inventory.min')}</th>
                                    <th className="text-left px-5 py-3.5 text-xs font-semibold text-n-muted uppercase tracking-wider">{t('inventory.unit')}</th>
                                    <th className="text-left px-5 py-3.5 text-xs font-semibold text-n-muted uppercase tracking-wider">{t('inventory.location')}</th>
                                    <th className="text-left px-5 py-3.5 text-xs font-semibold text-n-muted uppercase tracking-wider">{t('inventory.supplier')}</th>
                                    <th className="text-right px-5 py-3.5 text-xs font-semibold text-n-muted uppercase tracking-wider"></th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-n-border/50">
                                {items.map((item) => {
                                    const isLow = item.currentStock <= item.minimumStock;
                                    const isShortage = item.currentStock < 0;
                                    const movementLabel = `${t('inventory.movements')}: ${item.name}`;
                                    return (
                                        <tr key={item.id} className={`group hover:bg-n-accent/[0.09] transition-colors duration-180 ${isShortage ? 'bg-n-warn/[0.05]' : isLow ? 'bg-n-warn/[0.03]' : ''}`}>
                                            <td className="px-5 py-3.5">
                                                <div className="flex items-center gap-2">
                                                    {isShortage && (
                                                        <div className="w-[3px] h-8 rounded-full flex-shrink-0 bg-n-warn" />
                                                    )}
                                                    <div>
                                                        <span className="font-medium text-sm text-n-text">{item.name}</span>
                                                        {item.description && (
                                                            <p className="text-xs text-n-muted mt-0.5 truncate max-w-[200px]">{item.description}</p>
                                                        )}
                                                    </div>
                                                </div>
                                            </td>
                                            <td className="px-4 py-3 text-sm text-n-muted">{item.partNumber || '-'}</td>
                                            <td className="px-4 py-3 text-center">
                                                {isShortage ? (
                                                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold bg-n-warn/10 text-n-warn">
                                                        <AlertTriangle className="w-3 h-3" />
                                                        {item.currentStock}
                                                    </span>
                                                ) : (
                                                    <>
                                                        <span className={`font-semibold ${isLow ? 'text-n-warn' : 'text-n-text'}`}>
                                                            {item.currentStock}
                                                        </span>
                                                        {isLow && <AlertTriangle className="w-3 h-3 text-n-warn inline ml-1" />}
                                                    </>
                                                )}
                                            </td>
                                            <td className="px-4 py-3 text-center text-sm text-n-muted"><div className="flex items-center justify-center gap-2"><span>{item.minimumStock}</span><StockLevelBar current={item.currentStock} min={item.minimumStock} /></div></td>
                                            <td className="px-4 py-3 text-sm text-n-muted">{t(`units.${item.unit}`, item.unit) as string}</td>
                                            <td className="px-4 py-3 text-sm text-n-muted">{item.location || '-'}</td>
                                            <td className="px-4 py-3 text-sm text-n-muted">
                                                {item.supplierId && item.supplier?.name
                                                    ? item.supplier.name
                                                    : item.supplierNameSnapshot
                                                    ? <span className="text-n-muted italic">{t('inventory.supplierPreviouslyFrom', { name: item.supplierNameSnapshot })}</span>
                                                    : '-'}
                                            </td>
                                            <td className="px-4 py-3">
                                                <div className="flex justify-end gap-1">
                                                    {canManage && (
                                                        <button
                                                            onClick={() => {
                                                                setMovementModal({
                                                                    isOpen: true,
                                                                    itemId: item.id,
                                                                    itemName: item.name,
                                                                    itemVersion: item.version,
                                                                });
                                                                movementForm.reset({ type: 'IN', quantity: 1 });
                                                            }}
                                                            className="min-h-11 min-w-11 p-2 text-n-muted hover:text-n-ok transition-colors duration-200 ease-maritime"
                                                            aria-label={movementLabel}
                                                            title={movementLabel}
                                                        >
                                                            <RefreshCw className="w-4 h-4" />
                                                        </button>
                                                    )}
                                                    {canManage && (
                                                        <>
                                                            <button onClick={() => openModal(item)} className="p-2 text-n-muted hover:text-n-text-sub transition-colors duration-200 ease-maritime" title={t('common.edit')}>
                                                                <Edit className="w-4 h-4" />
                                                            </button>
                                                            <button onClick={() => setDeleteTarget({ id: item.id, version: item.version })} className="p-2 text-n-muted hover:text-n-crit transition-colors duration-200 ease-maritime" title={t('common.delete')}>
                                                                <Trash2 className="w-4 h-4" />
                                                            </button>
                                                        </>
                                                    )}
                                                </div>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}

            {/* Add/Edit Modal */}
            <Modal isOpen={isModalOpen} onClose={closeModal} title={editingItem ? t('common.editItem') : t('inventory.newItem')} size="lg">
                <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div>
                            <label className="label">{t('inventory.itemName')} *</label>
                            <input {...register('name', { required: t('common.nameRequired') })} className="input" placeholder={t('common.filter')} />
                            {errors.name && <p className="text-sm text-n-crit mt-1">{errors.name.message}</p>}
                        </div>
                        <div>
                            <label className="label">{terminology.part} {t('inventory.number')}</label>
                            <input {...register('partNumber')} className="input" placeholder="FLT-001" />
                        </div>
                    </div>
                    <div className="grid grid-cols-3 gap-4">
                        <div>
                            <label className="label">{t('inventory.unit')} *</label>
                            <select {...register('unit', { required: true })} className="select">
                                <option value="pcs">{t('common.piece')}</option>
                                <option value="kg">{t('common.kilogram')}</option>
                                <option value="lt">{t('common.litre')}</option>
                                <option value="mt">{t('common.meter')}</option>
                                <option value="box">{t('common.box')}</option>
                                <option value="set">{t('common.set')}</option>
                            </select>
                        </div>
                        <div>
                            <label className="label">{t('inventory.currentStock')} *</label>
                            {/* v7.3 B8: negative values used to be rejected silently — now validated with a visible message */}
                            <input type="number" {...register('currentStock', { required: true, valueAsNumber: true, min: { value: 0, message: t('inventory.stockMin') } })} className="input" min={0} />
                            {errors.currentStock && <p className="text-sm text-n-crit mt-1">{errors.currentStock.message || t('inventory.stockMin')}</p>}
                        </div>
                        <div>
                            <label className="label">{t('inventory.minimumStock')} *</label>
                            <input type="number" {...register('minimumStock', { required: true, valueAsNumber: true, min: { value: 0, message: t('inventory.stockMin') } })} className="input" min={0} />
                            {errors.minimumStock && <p className="text-sm text-n-crit mt-1">{errors.minimumStock.message || t('inventory.stockMin')}</p>}
                        </div>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div>
                            <label className="label">{t('inventory.location')}</label>
                            <input {...register('location')} className="input" placeholder="Warehouse A, Shelf 3" />
                        </div>
                        <div>
                            <label className="label">{t('inventory.supplier')}</label>
                            <select {...register('supplierId')} className="select">
                                <option value="">{t('common.select')}</option>
                                {suppliers.map((s: any) => (
                                    <option key={s.id} value={s.id}>{s.name}</option>
                                ))}
                            </select>
                        </div>
                    </div>
                    <div>
                        <label className="label">{t('common.description')}</label>
                        <textarea {...register('description')} className="input" rows={2} />
                    </div>
                    <div className="flex justify-end gap-3 pt-4">
                        <button type="button" onClick={closeModal} className="btn-secondary">{t('common.cancel')}</button>
                        <button type="submit" className="btn-primary" disabled={createMutation.isPending || updateMutation.isPending}>
                            {(createMutation.isPending || updateMutation.isPending) && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
                            {editingItem ? t('common.update') : t('common.add')}
                        </button>
                    </div>
                </form>
            </Modal>

            {/* Stock Movement Modal */}
            <Modal isOpen={movementModal.isOpen} onClose={closeMovementModal} title={`${t('inventory.movements')}: ${movementModal.itemName || ''}`} size="sm">
                <form onSubmit={movementForm.handleSubmit(onMovementSubmit)} className="space-y-4">
                    <div>
                        <label className="label">{t('inventory.movementType')} *</label>
                        <select {...movementForm.register('type', { required: true })} className="select">
                            <option value="IN">{t('inventory.in')}</option>
                            <option value="OUT">{t('inventory.out')}</option>
                            <option value="TRANSFER">{t('inventory.transfer')}</option>
                            <option value="ADJUSTMENT">{t('inventory.adjustment')}</option>
                        </select>
                    </div>
                    <div>
                        <label className="label">{t('inventory.quantity')} *</label>
                        <input type="number" {...movementForm.register('quantity', { required: true, valueAsNumber: true, min: 1 })} className="input" min={1} />
                    </div>
                    <div>
                        <label className="label">{t('common.description')}</label>
                        <textarea {...movementForm.register('reason')} className="input" rows={2} placeholder={t('inventory.movementReason')} />
                    </div>
                    <div className="flex justify-end gap-3 pt-4">
                        <button type="button" onClick={() => setMovementModal({ isOpen: false })} className="btn-secondary">{t('common.cancel')}</button>
                        <button type="submit" className="btn-primary" disabled={movementMutation.isPending}>
                            {movementMutation.isPending && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
                            {t('common.save')}
                        </button>
                    </div>
                </form>
            </Modal>

            {/* Delete Confirmation */}
            <ConfirmDialog
                isOpen={!!deleteTarget}
                onClose={closeDeleteDialog}
                onConfirm={() => deleteTarget && deleteMutation.mutate(deleteTarget)}
                title={t('inventory.deleteItem')}
                message={t('common.deleteConfirm')}
                confirmText={t('common.delete')}
                isDestructive
            />
        </div>
    );
}
