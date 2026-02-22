import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { inventoryAPI, suppliersAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import { useAuthStore, isAdmin } from '../store/authStore';
import {
    Package,
    Plus,
    Edit,
    Trash2,
    Loader2,
    RefreshCw,
    AlertTriangle,
} from 'lucide-react';
import toast from 'react-hot-toast';
import HintButton from '../components/HintButton';
import SearchInput from '../components/SearchInput';
import { useTerminology } from '../hooks/useTerminology';
import Modal from '../components/Modal';
import ConfirmDialog from '../components/ConfirmDialog';
import { useForm } from 'react-hook-form';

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

export default function Inventory() {
    const user = useAuthStore((state) => state.user);
    const t = useTerminology();
    const queryClient = useQueryClient();
    const canManage = isAdmin(user);

    const [isModalOpen, setIsModalOpen] = useState(false);
    const [editingItem, setEditingItem] = useState<any>(null);
    const [deleteId, setDeleteId] = useState<string | null>(null);
    const [movementModal, setMovementModal] = useState<{ isOpen: boolean; itemId?: string; itemName?: string }>({ isOpen: false });
    const [searchQuery, setSearchQuery] = useState('');
    const [showLowStock, setShowLowStock] = useState(false);
    const [showShortageOnly, setShowShortageOnly] = useState(false);

    const { register, handleSubmit, reset, formState: { errors } } = useForm<InventoryForm>();
    const movementForm = useForm<MovementForm>({ defaultValues: { type: 'IN', quantity: 1 } });

    // Queries
    const { data, isLoading } = useQuery({
        queryKey: queryKeys.inventory.all(searchQuery, showLowStock, showShortageOnly),
        queryFn: () => inventoryAPI.getAll({
            search: searchQuery || undefined,
            lowStock: showLowStock || undefined,
            shortageOnly: showShortageOnly || undefined
        })
    });

    const { data: suppliersData } = useQuery({
        queryKey: queryKeys.suppliers.all(),
        queryFn: () => suppliersAPI.getAll()
    });

    // Mutations
    const createMutation = useMutation({
        mutationFn: (data: InventoryForm) => inventoryAPI.create(data),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.inventory.all() });
            toast.success('Inventory item added');
            closeModal();
        },
        onError: (error: any) => toast.error(error.response?.data?.error || 'Could not add')
    });

    const updateMutation = useMutation({
        mutationFn: ({ id, data }: { id: string; data: any }) => inventoryAPI.update(id, data),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.inventory.all() });
            toast.success('Updated');
            closeModal();
        },
        onError: (error: any) => {
            if (error.response?.status === 409) {
                toast.error('This record has been modified by another user. Refreshing page...');
                queryClient.invalidateQueries({ queryKey: queryKeys.inventory.all() });
                closeModal();
                return;
            }
            toast.error(error.response?.data?.error || 'Could not update');
        }
    });

    const deleteMutation = useMutation({
        mutationFn: (id: string) => inventoryAPI.delete(id),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.inventory.all() });
            toast.success('Deleted');
            setDeleteId(null);
        },
        onError: (error: any) => toast.error(error.response?.data?.error || 'Could not delete')
    });

    const movementMutation = useMutation({
        mutationFn: ({ id, data }: { id: string; data: MovementForm }) => inventoryAPI.addMovement(id, data),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.inventory.all() });
            toast.success('Stock movement saved');
            setMovementModal({ isOpen: false });
            movementForm.reset({ type: 'IN', quantity: 1 });
        },
        onError: (error: any) => {
            if (error.response?.status === 409) {
                toast.error('Stock data has changed. Please try again.');
                queryClient.invalidateQueries({ queryKey: queryKeys.inventory.all() });
                setMovementModal({ isOpen: false });
                return;
            }
            toast.error(error.response?.data?.error || 'Operation failed');
        }
    });

    const openModal = (item?: any) => {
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

    const closeModal = () => {
        setIsModalOpen(false);
        setEditingItem(null);
        reset();
    };

    const onSubmit = (data: InventoryForm) => {
        const payload = {
            ...data,
            currentStock: Number(data.currentStock),
            minimumStock: Number(data.minimumStock),
            partNumber: data.partNumber?.trim() || undefined,
            description: data.description?.trim() || undefined,
            location: data.location?.trim() || undefined,
            supplierId: data.supplierId || undefined,
        };
        if (editingItem) {
            updateMutation.mutate({ id: editingItem.id, data: { ...payload, version: editingItem.version } });
        } else {
            createMutation.mutate(payload as InventoryForm);
        }
    };

    const onMovementSubmit = (data: MovementForm) => {
        if (movementModal.itemId) {
            movementMutation.mutate({ id: movementModal.itemId, data: { ...data, quantity: Number(data.quantity) } });
        }
    };

    const items = [...(data?.data || [])].sort((a: any, b: any) => {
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
                        <h1 className="page-title">Envanter</h1>
                        <HintButton hint={`Track your spare ${t.part.toLowerCase()} and consumable stocks here. Quickly identify materials below minimum stock level with the 'Low Stock' filter. You can record stock in/out/transfer movements.`} />
                    </div>
                    <p className="page-subtitle">Stock tracking and management</p>
                </div>
                {canManage && (
                    <button className="btn-primary" onClick={() => openModal()}>
                        <Plus className="w-5 h-5 mr-2" />
                        New Item
                    </button>
                )}
            </div>

            {/* Filters */}
            <div className="flex flex-wrap gap-3">
                <SearchInput value={searchQuery} onChange={setSearchQuery} placeholder="Search inventory..." className="flex-1 min-w-[200px]" />
                <button
                    onClick={() => setShowLowStock(!showLowStock)}
                    className="px-3.5 py-2 rounded-xl text-sm font-medium transition-all duration-180 flex items-center gap-1.5"
                    style={{
                        background: showLowStock ? 'rgba(195,138,44,0.12)' : 'rgba(255,255,255,0.04)',
                        border: showLowStock ? '1px solid rgba(195,138,44,0.3)' : '1px solid rgba(255,255,255,0.07)',
                        color: showLowStock ? 'rgb(195,138,44)' : 'rgb(var(--n-text-1))',
                    }}
                >
                    <AlertTriangle className="w-4 h-4" />
                    Low Stock
                </button>
                <button
                    onClick={() => setShowShortageOnly(!showShortageOnly)}
                    className="px-3.5 py-2 rounded-xl text-sm font-medium transition-all duration-180 flex items-center gap-1.5"
                    style={{
                        background: showShortageOnly ? 'rgba(195,138,44,0.15)' : 'rgba(255,255,255,0.04)',
                        border: showShortageOnly ? '1px solid rgba(195,138,44,0.4)' : '1px solid rgba(255,255,255,0.07)',
                        color: showShortageOnly ? 'rgb(195,138,44)' : 'rgb(var(--n-text-1))',
                    }}
                >
                    <AlertTriangle className="w-4 h-4" />
                    Shortage Only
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
                    <p className="text-base font-semibold text-n-text">No inventory items found</p>
                    <p className="text-sm text-n-muted mt-1">Start by adding a new item</p>
                </div>
            ) : (
                <div className="card overflow-hidden">
                    <div className="overflow-x-auto">
                        <table className="w-full">
                            <thead>
                                <tr className="border-b border-n-border">
                                    <th className="text-left px-5 py-3.5 text-xs font-semibold text-n-muted uppercase tracking-wider">Item</th>
                                    <th className="text-left px-5 py-3.5 text-xs font-semibold text-n-muted uppercase tracking-wider">{t.part} No</th>
                                    <th className="text-center px-5 py-3.5 text-xs font-semibold text-n-muted uppercase tracking-wider">Stock</th>
                                    <th className="text-center px-5 py-3.5 text-xs font-semibold text-n-muted uppercase tracking-wider">Min.</th>
                                    <th className="text-left px-5 py-3.5 text-xs font-semibold text-n-muted uppercase tracking-wider">Unit</th>
                                    <th className="text-left px-5 py-3.5 text-xs font-semibold text-n-muted uppercase tracking-wider">Location</th>
                                    <th className="text-left px-5 py-3.5 text-xs font-semibold text-n-muted uppercase tracking-wider">Supplier</th>
                                    <th className="text-right px-5 py-3.5 text-xs font-semibold text-n-muted uppercase tracking-wider"></th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-n-border/50">
                                {items.map((item: any) => {
                                    const isLow = item.currentStock <= item.minimumStock;
                                    const isShortage = item.currentStock < 0;
                                    return (
                                        <tr key={item.id} className={`group hover:bg-n-panel-alt transition-colors duration-180 ${isShortage ? 'bg-n-warn/[0.05]' : isLow ? 'bg-n-warn/[0.03]' : ''}`}>
                                            <td className="px-5 py-3.5">
                                                <div className="flex items-center gap-2">
                                                    {isShortage && (
                                                        <div className="w-[3px] h-8 rounded-full flex-shrink-0"
                                                             style={{ background: 'linear-gradient(180deg, #E9B04A, rgb(195,138,44))', boxShadow: '0 0 6px rgba(195,138,44,0.4)' }} />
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
                                                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold" style={{ background: 'rgba(195,138,44,0.12)', color: 'rgb(195,138,44)' }}>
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
                                            <td className="px-4 py-3 text-center text-sm text-n-muted">{item.minimumStock}</td>
                                            <td className="px-4 py-3 text-sm text-n-muted">{item.unit}</td>
                                            <td className="px-4 py-3 text-sm text-n-muted">{item.location || '-'}</td>
                                            <td className="px-4 py-3 text-sm text-n-muted">{item.supplier?.name || '-'}</td>
                                            <td className="px-4 py-3">
                                                <div className="flex justify-end gap-1">
                                                    <button
                                                        onClick={() => {
                                                            setMovementModal({ isOpen: true, itemId: item.id, itemName: item.name });
                                                            movementForm.reset({ type: 'IN', quantity: 1 });
                                                        }}
                                                        className="p-2 text-n-muted hover:text-n-ok transition-colors duration-200 ease-maritime"
                                                        title="Stock Movement"
                                                    >
                                                        <RefreshCw className="w-4 h-4" />
                                                    </button>
                                                    {canManage && (
                                                        <>
                                                            <button onClick={() => openModal(item)} className="p-2 text-n-muted hover:text-n-text-sub transition-colors duration-200 ease-maritime" title="Edit">
                                                                <Edit className="w-4 h-4" />
                                                            </button>
                                                            <button onClick={() => setDeleteId(item.id)} className="p-2 text-n-muted hover:text-n-crit transition-colors duration-200 ease-maritime" title="Delete">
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
            <Modal isOpen={isModalOpen} onClose={closeModal} title={editingItem ? 'Edit Item' : 'New Inventory Item'} size="lg">
                <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div>
                            <label className="label">Item Name *</label>
                            <input {...register('name', { required: 'Name is required' })} className="input" placeholder="Filter" />
                            {errors.name && <p className="text-sm text-n-crit mt-1">{errors.name.message}</p>}
                        </div>
                        <div>
                            <label className="label">{t.part} Number</label>
                            <input {...register('partNumber')} className="input" placeholder="FLT-001" />
                        </div>
                    </div>
                    <div className="grid grid-cols-3 gap-4">
                        <div>
                            <label className="label">Unit *</label>
                            <select {...register('unit', { required: true })} className="select">
                                <option value="pcs">Piece</option>
                                <option value="kg">Kilogram</option>
                                <option value="lt">Litre</option>
                                <option value="mt">Meter</option>
                                <option value="box">Box</option>
                                <option value="set">Set</option>
                            </select>
                        </div>
                        <div>
                            <label className="label">Current Stock *</label>
                            <input type="number" {...register('currentStock', { required: true, valueAsNumber: true })} className="input" min={0} />
                        </div>
                        <div>
                            <label className="label">Minimum Stock *</label>
                            <input type="number" {...register('minimumStock', { required: true, valueAsNumber: true })} className="input" min={0} />
                        </div>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div>
                            <label className="label">Location</label>
                            <input {...register('location')} className="input" placeholder="Warehouse A, Shelf 3" />
                        </div>
                        <div>
                            <label className="label">Supplier</label>
                            <select {...register('supplierId')} className="select">
                                <option value="">Select...</option>
                                {suppliers.map((s: any) => (
                                    <option key={s.id} value={s.id}>{s.name}</option>
                                ))}
                            </select>
                        </div>
                    </div>
                    <div>
                        <label className="label">Description</label>
                        <textarea {...register('description')} className="input" rows={2} />
                    </div>
                    <div className="flex justify-end gap-3 pt-4">
                        <button type="button" onClick={closeModal} className="btn-secondary">Cancel</button>
                        <button type="submit" className="btn-primary" disabled={createMutation.isPending || updateMutation.isPending}>
                            {(createMutation.isPending || updateMutation.isPending) && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
                            {editingItem ? 'Update' : 'Add'}
                        </button>
                    </div>
                </form>
            </Modal>

            {/* Stock Movement Modal */}
            <Modal isOpen={movementModal.isOpen} onClose={() => setMovementModal({ isOpen: false })} title={`Stock Movement: ${movementModal.itemName || ''}`} size="sm">
                <form onSubmit={movementForm.handleSubmit(onMovementSubmit)} className="space-y-4">
                    <div>
                        <label className="label">Movement Type *</label>
                        <select {...movementForm.register('type', { required: true })} className="select">
                            <option value="IN">In</option>
                            <option value="OUT">Out</option>
                            <option value="TRANSFER">Transfer</option>
                            <option value="ADJUSTMENT">Adjustment</option>
                        </select>
                    </div>
                    <div>
                        <label className="label">Quantity *</label>
                        <input type="number" {...movementForm.register('quantity', { required: true, valueAsNumber: true, min: 1 })} className="input" min={1} />
                    </div>
                    <div>
                        <label className="label">Description</label>
                        <textarea {...movementForm.register('reason')} className="input" rows={2} placeholder="Movement reason..." />
                    </div>
                    <div className="flex justify-end gap-3 pt-4">
                        <button type="button" onClick={() => setMovementModal({ isOpen: false })} className="btn-secondary">Cancel</button>
                        <button type="submit" className="btn-primary" disabled={movementMutation.isPending}>
                            {movementMutation.isPending && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
                            Save
                        </button>
                    </div>
                </form>
            </Modal>

            {/* Delete Confirmation */}
            <ConfirmDialog
                isOpen={!!deleteId}
                onClose={() => setDeleteId(null)}
                onConfirm={() => deleteId && deleteMutation.mutate(deleteId)}
                title="Delete Inventory Item"
                message="Are you sure you want to delete this item?"
                confirmText="Delete"
                isDestructive
            />
        </div>
    );
}
