import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { inventoryAPI, suppliersAPI } from '../services/api';
import { useAuthStore, isAdmin } from '../store/authStore';
import {
    Package,
    Plus,
    Edit,
    Trash2,
    Loader2,
    RefreshCw,
    AlertTriangle,
    Search
} from 'lucide-react';
import toast from 'react-hot-toast';
import HintButton from '../components/HintButton';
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
    const queryClient = useQueryClient();
    const canManage = isAdmin(user);

    const [isModalOpen, setIsModalOpen] = useState(false);
    const [editingItem, setEditingItem] = useState<any>(null);
    const [deleteId, setDeleteId] = useState<string | null>(null);
    const [movementModal, setMovementModal] = useState<{ isOpen: boolean; itemId?: string; itemName?: string }>({ isOpen: false });
    const [searchQuery, setSearchQuery] = useState('');
    const [showLowStock, setShowLowStock] = useState(false);

    const { register, handleSubmit, reset, formState: { errors } } = useForm<InventoryForm>();
    const movementForm = useForm<MovementForm>({ defaultValues: { type: 'IN', quantity: 1 } });

    // Queries
    const { data, isLoading } = useQuery({
        queryKey: ['inventory', searchQuery, showLowStock],
        queryFn: () => inventoryAPI.getAll({ search: searchQuery || undefined, lowStock: showLowStock || undefined })
    });

    const { data: suppliersData } = useQuery({
        queryKey: ['suppliers'],
        queryFn: () => suppliersAPI.getAll()
    });

    // Mutations
    const createMutation = useMutation({
        mutationFn: (data: InventoryForm) => inventoryAPI.create(data),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['inventory'] });
            toast.success('Envanter öğesi eklendi');
            closeModal();
        },
        onError: (error: any) => toast.error(error.response?.data?.error || 'Eklenemedi')
    });

    const updateMutation = useMutation({
        mutationFn: ({ id, data }: { id: string; data: any }) => inventoryAPI.update(id, data),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['inventory'] });
            toast.success('Güncellendi');
            closeModal();
        },
        onError: () => toast.error('Güncellenemedi')
    });

    const deleteMutation = useMutation({
        mutationFn: (id: string) => inventoryAPI.delete(id),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['inventory'] });
            toast.success('Silindi');
            setDeleteId(null);
        },
        onError: () => toast.error('Silinemedi')
    });

    const movementMutation = useMutation({
        mutationFn: ({ id, data }: { id: string; data: MovementForm }) => inventoryAPI.addMovement(id, data),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['inventory'] });
            toast.success('Stok hareketi kaydedildi');
            setMovementModal({ isOpen: false });
            movementForm.reset({ type: 'IN', quantity: 1 });
        },
        onError: (error: any) => toast.error(error.response?.data?.error || 'İşlem başarısız')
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
            reset({ name: '', unit: 'adet', currentStock: 0, minimumStock: 0 });
        }
        setIsModalOpen(true);
    };

    const closeModal = () => {
        setIsModalOpen(false);
        setEditingItem(null);
        reset();
    };

    const onSubmit = (data: InventoryForm) => {
        const payload = { ...data, currentStock: Number(data.currentStock), minimumStock: Number(data.minimumStock) };
        if (editingItem) {
            updateMutation.mutate({ id: editingItem.id, data: payload });
        } else {
            createMutation.mutate(payload);
        }
    };

    const onMovementSubmit = (data: MovementForm) => {
        if (movementModal.itemId) {
            movementMutation.mutate({ id: movementModal.itemId, data: { ...data, quantity: Number(data.quantity) } });
        }
    };

    const items = data?.data || [];
    const suppliers = suppliersData?.data || [];

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div>
                    <div className="flex items-center gap-2">
                        <h1 className="page-title">Envanter</h1>
                        <HintButton hint="Yedek parça ve sarf malzeme stoklarınızı buradan takip edin. Minimum stok seviyesinin altına düşen malzemeleri 'Düşük Stok' filtresiyle hızlca tespit edebilirsiniz. Stok giriş/çıkış/transfer hareketlerini kayıt altına alabilirsiniz." />
                    </div>
                    <p className="page-subtitle">Stok takibi ve yönetimi</p>
                </div>
                {canManage && (
                    <button className="btn-primary" onClick={() => openModal()}>
                        <Plus className="w-5 h-5 mr-2" />
                        Yeni Öğe
                    </button>
                )}
            </div>

            {/* Filters */}
            <div className="card p-4">
                <div className="flex flex-wrap gap-4">
                    <div className="flex-1 min-w-[200px] relative">
                        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-stone-400" />
                        <input
                            type="text"
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            placeholder="Ara..."
                            className="input pl-9"
                        />
                    </div>
                    <button
                        onClick={() => setShowLowStock(!showLowStock)}
                        className={`px-4 py-2 rounded-lg border text-sm font-medium transition-colors ${
                            showLowStock
                                ? 'bg-red-50 border-red-200 text-red-700'
                                : 'bg-white border-stone-200 text-stone-600 hover:bg-stone-50'
                        }`}
                    >
                        <AlertTriangle className="w-4 h-4 inline mr-1" />
                        Düşük Stok
                    </button>
                </div>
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
                                <div className="h-6 w-16 skeleton rounded-full" />
                            </div>
                        ))}
                    </div>
                </div>
            ) : items.length === 0 ? (
                <div className="card flex flex-col items-center py-16">
                    <div className="p-4 rounded-xl bg-stone-50 dark:bg-zinc-700/50 mb-4">
                        <Package size={32} className="text-stone-300 dark:text-stone-500" />
                    </div>
                    <p className="text-base font-semibold text-stone-900 dark:text-white">Envanter öğesi bulunamadı</p>
                    <p className="text-sm text-stone-400 mt-1">Yeni bir öğe ekleyerek başlayın</p>
                </div>
            ) : (
                <div className="card overflow-hidden">
                    <div className="overflow-x-auto">
                        <table className="w-full">
                            <thead>
                                <tr className="border-b border-stone-100 dark:border-zinc-700/60">
                                    <th className="text-left px-5 py-3.5 text-xs font-semibold text-stone-500 dark:text-stone-400 uppercase tracking-wider">Öğe</th>
                                    <th className="text-left px-5 py-3.5 text-xs font-semibold text-stone-500 dark:text-stone-400 uppercase tracking-wider">Parça No</th>
                                    <th className="text-center px-5 py-3.5 text-xs font-semibold text-stone-500 dark:text-stone-400 uppercase tracking-wider">Stok</th>
                                    <th className="text-center px-5 py-3.5 text-xs font-semibold text-stone-500 dark:text-stone-400 uppercase tracking-wider">Min.</th>
                                    <th className="text-left px-5 py-3.5 text-xs font-semibold text-stone-500 dark:text-stone-400 uppercase tracking-wider">Birim</th>
                                    <th className="text-left px-5 py-3.5 text-xs font-semibold text-stone-500 dark:text-stone-400 uppercase tracking-wider">Konum</th>
                                    <th className="text-left px-5 py-3.5 text-xs font-semibold text-stone-500 dark:text-stone-400 uppercase tracking-wider">Tedarikçi</th>
                                    <th className="text-right px-5 py-3.5 text-xs font-semibold text-stone-500 dark:text-stone-400 uppercase tracking-wider"></th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-stone-50 dark:divide-zinc-700/30">
                                {items.map((item: any) => {
                                    const isLow = item.currentStock <= item.minimumStock;
                                    return (
                                        <tr key={item.id} className={`group hover:bg-stone-50/80 dark:hover:bg-zinc-700/20 transition-colors ${isLow ? 'bg-red-50/30 dark:bg-red-900/5' : ''}`}>
                                            <td className="px-5 py-3.5">
                                                <span className="font-medium text-sm text-stone-900 dark:text-white">{item.name}</span>
                                                {item.description && (
                                                    <p className="text-xs text-stone-400 mt-0.5 truncate max-w-[200px]">{item.description}</p>
                                                )}
                                            </td>
                                            <td className="px-4 py-3 text-sm text-stone-500">{item.partNumber || '-'}</td>
                                            <td className="px-4 py-3 text-center">
                                                <span className={`font-semibold ${isLow ? 'text-red-600' : 'text-stone-900 dark:text-white'}`}>
                                                    {item.currentStock}
                                                </span>
                                                {isLow && <AlertTriangle className="w-3 h-3 text-red-500 inline ml-1" />}
                                            </td>
                                            <td className="px-4 py-3 text-center text-sm text-stone-500">{item.minimumStock}</td>
                                            <td className="px-4 py-3 text-sm text-stone-500">{item.unit}</td>
                                            <td className="px-4 py-3 text-sm text-stone-500">{item.location || '-'}</td>
                                            <td className="px-4 py-3 text-sm text-stone-500">{item.supplier?.name || '-'}</td>
                                            <td className="px-4 py-3">
                                                <div className="flex justify-end gap-1">
                                                    <button
                                                        onClick={() => {
                                                            setMovementModal({ isOpen: true, itemId: item.id, itemName: item.name });
                                                            movementForm.reset({ type: 'IN', quantity: 1 });
                                                        }}
                                                        className="p-2 text-stone-400 hover:text-emerald-600"
                                                        title="Stok Hareketi"
                                                    >
                                                        <RefreshCw className="w-4 h-4" />
                                                    </button>
                                                    {canManage && (
                                                        <>
                                                            <button onClick={() => openModal(item)} className="p-2 text-stone-400 hover:text-primary-700" title="Düzenle">
                                                                <Edit className="w-4 h-4" />
                                                            </button>
                                                            <button onClick={() => setDeleteId(item.id)} className="p-2 text-stone-400 hover:text-red-600" title="Sil">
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
            <Modal isOpen={isModalOpen} onClose={closeModal} title={editingItem ? 'Öğe Düzenle' : 'Yeni Envanter Öğesi'} size="lg">
                <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div>
                            <label className="label">Öğe Adı *</label>
                            <input {...register('name', { required: 'Ad zorunludur' })} className="input" placeholder="Filtre" />
                            {errors.name && <p className="text-sm text-red-500 mt-1">{errors.name.message}</p>}
                        </div>
                        <div>
                            <label className="label">Parça Numarası</label>
                            <input {...register('partNumber')} className="input" placeholder="FLT-001" />
                        </div>
                    </div>
                    <div className="grid grid-cols-3 gap-4">
                        <div>
                            <label className="label">Birim *</label>
                            <select {...register('unit', { required: true })} className="select">
                                <option value="adet">Adet</option>
                                <option value="kg">Kilogram</option>
                                <option value="lt">Litre</option>
                                <option value="mt">Metre</option>
                                <option value="kutu">Kutu</option>
                                <option value="set">Set</option>
                            </select>
                        </div>
                        <div>
                            <label className="label">Mevcut Stok *</label>
                            <input type="number" {...register('currentStock', { required: true, valueAsNumber: true })} className="input" min={0} />
                        </div>
                        <div>
                            <label className="label">Minimum Stok *</label>
                            <input type="number" {...register('minimumStock', { required: true, valueAsNumber: true })} className="input" min={0} />
                        </div>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div>
                            <label className="label">Konum</label>
                            <input {...register('location')} className="input" placeholder="Depo A, Raf 3" />
                        </div>
                        <div>
                            <label className="label">Tedarikçi</label>
                            <select {...register('supplierId')} className="select">
                                <option value="">Seçiniz...</option>
                                {suppliers.map((s: any) => (
                                    <option key={s.id} value={s.id}>{s.name}</option>
                                ))}
                            </select>
                        </div>
                    </div>
                    <div>
                        <label className="label">Açıklama</label>
                        <textarea {...register('description')} className="input" rows={2} />
                    </div>
                    <div className="flex justify-end gap-3 pt-4">
                        <button type="button" onClick={closeModal} className="btn-secondary">İptal</button>
                        <button type="submit" className="btn-primary" disabled={createMutation.isPending || updateMutation.isPending}>
                            {(createMutation.isPending || updateMutation.isPending) && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
                            {editingItem ? 'Güncelle' : 'Ekle'}
                        </button>
                    </div>
                </form>
            </Modal>

            {/* Stock Movement Modal */}
            <Modal isOpen={movementModal.isOpen} onClose={() => setMovementModal({ isOpen: false })} title={`Stok Hareketi: ${movementModal.itemName || ''}`} size="sm">
                <form onSubmit={movementForm.handleSubmit(onMovementSubmit)} className="space-y-4">
                    <div>
                        <label className="label">Hareket Tipi *</label>
                        <select {...movementForm.register('type', { required: true })} className="select">
                            <option value="IN">Giriş</option>
                            <option value="OUT">Çıkış</option>
                            <option value="TRANSFER">Transfer</option>
                            <option value="ADJUSTMENT">Düzeltme</option>
                        </select>
                    </div>
                    <div>
                        <label className="label">Miktar *</label>
                        <input type="number" {...movementForm.register('quantity', { required: true, valueAsNumber: true, min: 1 })} className="input" min={1} />
                    </div>
                    <div>
                        <label className="label">Açıklama</label>
                        <textarea {...movementForm.register('reason')} className="input" rows={2} placeholder="Hareket nedeni..." />
                    </div>
                    <div className="flex justify-end gap-3 pt-4">
                        <button type="button" onClick={() => setMovementModal({ isOpen: false })} className="btn-secondary">İptal</button>
                        <button type="submit" className="btn-primary" disabled={movementMutation.isPending}>
                            {movementMutation.isPending && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
                            Kaydet
                        </button>
                    </div>
                </form>
            </Modal>

            {/* Delete Confirmation */}
            <ConfirmDialog
                isOpen={!!deleteId}
                onClose={() => setDeleteId(null)}
                onConfirm={() => deleteId && deleteMutation.mutate(deleteId)}
                title="Envanter Öğesi Sil"
                message="Bu öğeyi silmek istediğinizden emin misiniz?"
                confirmText="Sil"
                isDestructive
            />
        </div>
    );
}
