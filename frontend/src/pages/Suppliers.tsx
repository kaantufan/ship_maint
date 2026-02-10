import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { suppliersAPI } from '../services/api';
import { useAuthStore, isAdmin } from '../store/authStore';
import {
    Truck,
    Plus,
    Edit,
    Trash2,
    Loader2,
    Mail,
    Phone,
    MapPin
} from 'lucide-react';
import toast from 'react-hot-toast';
import Modal from '../components/Modal';
import ConfirmDialog from '../components/ConfirmDialog';
import { useForm } from 'react-hook-form';
import HintButton from '../components/HintButton';

interface SupplierForm {
    name: string;
    contactInfo?: string;
    email?: string;
    phone?: string;
    address?: string;
}

export default function Suppliers() {
    const user = useAuthStore((state) => state.user);
    const queryClient = useQueryClient();
    const canManage = isAdmin(user);

    const [isModalOpen, setIsModalOpen] = useState(false);
    const [editingSupplier, setEditingSupplier] = useState<any>(null);
    const [deleteId, setDeleteId] = useState<string | null>(null);

    const { register, handleSubmit, reset, formState: { errors } } = useForm<SupplierForm>();

    const { data, isLoading } = useQuery({
        queryKey: ['suppliers'],
        queryFn: () => suppliersAPI.getAll()
    });

    const createMutation = useMutation({
        mutationFn: (data: SupplierForm) => suppliersAPI.create(data),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['suppliers'] });
            toast.success('Tedarikçi eklendi');
            closeModal();
        },
        onError: (error: any) => toast.error(error.response?.data?.error || 'Eklenemedi')
    });

    const updateMutation = useMutation({
        mutationFn: ({ id, data }: { id: string; data: any }) => suppliersAPI.update(id, data),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['suppliers'] });
            toast.success('Güncellendi');
            closeModal();
        },
        onError: () => toast.error('Güncellenemedi')
    });

    const deleteMutation = useMutation({
        mutationFn: (id: string) => suppliersAPI.delete(id),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['suppliers'] });
            toast.success('Silindi');
            setDeleteId(null);
        },
        onError: () => toast.error('Silinemedi')
    });

    const openModal = (supplier?: any) => {
        if (supplier) {
            setEditingSupplier(supplier);
            reset({
                name: supplier.name,
                contactInfo: supplier.contactInfo || '',
                email: supplier.email || '',
                phone: supplier.phone || '',
                address: supplier.address || ''
            });
        } else {
            setEditingSupplier(null);
            reset({ name: '', contactInfo: '', email: '', phone: '', address: '' });
        }
        setIsModalOpen(true);
    };

    const closeModal = () => {
        setIsModalOpen(false);
        setEditingSupplier(null);
        reset();
    };

    const onSubmit = (data: SupplierForm) => {
        if (editingSupplier) {
            updateMutation.mutate({ id: editingSupplier.id, data });
        } else {
            createMutation.mutate(data);
        }
    };

    const suppliers = data?.data || [];

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div>
                    <div className="flex items-center gap-2">
                        <h1 className="page-title">Tedarikçiler</h1>
                        <HintButton hint="Yedek parça ve malzeme tedarikçilerinizi buradan yönetirsiniz. Tedarikçi bilgilerini kaydederek envanter öğeleriyle ilişkilendirebilirsiniz." />
                    </div>
                    <p className="page-subtitle">{suppliers.length} tedarikçi kayıtlı</p>
                </div>
                {canManage && (
                    <button className="btn-primary" onClick={() => openModal()}>
                        <Plus className="w-5 h-5 mr-2" />
                        Yeni Tedarikçi
                    </button>
                )}
            </div>

            {/* List */}
            {isLoading ? (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {[1, 2, 3].map(i => (
                        <div key={i} className="h-40 skeleton rounded-xl" />
                    ))}
                </div>
            ) : suppliers.length === 0 ? (
                <div className="card flex flex-col items-center py-16">
                    <div className="p-4 rounded-xl bg-stone-50 dark:bg-zinc-700/50 mb-4">
                        <Truck size={32} className="text-stone-300 dark:text-stone-500" />
                    </div>
                    <p className="text-base font-semibold text-stone-900 dark:text-white">Henüz tedarikçi eklenmedi</p>
                    <p className="text-sm text-stone-400 mt-1 mb-6">Yeni bir tedarikçi ekleyerek başlayın</p>
                    {canManage && (
                        <button className="btn-primary mt-4" onClick={() => openModal()}>
                            <Plus className="w-4 h-4 mr-2" />
                            İlk Tedarikçiyi Ekle
                        </button>
                    )}
                </div>
            ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {suppliers.map((s: any) => (
                        <div key={s.id} className="card p-5 hover:shadow-lg transition-all duration-200 group">
                            <div className="flex items-start justify-between">
                                <div className="flex items-center gap-3">
                                    <div className="w-10 h-10 rounded-lg bg-stone-100 dark:bg-zinc-700/40 flex items-center justify-center">
                                        <Truck className="w-5 h-5 text-orange-600" />
                                    </div>
                                    <div>
                                        <h3 className="font-semibold text-stone-900 dark:text-white text-sm">{s.name}</h3>
                                        {s.contactInfo && <p className="text-xs text-stone-500">{s.contactInfo}</p>}
                                    </div>
                                </div>
                                {canManage && (
                                    <div className="flex gap-1">
                                        <button onClick={() => openModal(s)} className="p-1.5 text-stone-400 hover:text-primary-700 rounded-lg transition-all">
                                            <Edit className="w-3.5 h-3.5" />
                                        </button>
                                        <button onClick={() => setDeleteId(s.id)} className="p-1.5 text-stone-400 hover:text-red-600 rounded-lg transition-all">
                                            <Trash2 className="w-3.5 h-3.5" />
                                        </button>
                                    </div>
                                )}
                            </div>
                            <div className="mt-3 space-y-1">
                                {s.email && (
                                    <p className="text-xs text-stone-500 flex items-center gap-1.5">
                                        <Mail className="w-3 h-3" /> {s.email}
                                    </p>
                                )}
                                {s.phone && (
                                    <p className="text-xs text-stone-500 flex items-center gap-1.5">
                                        <Phone className="w-3 h-3" /> {s.phone}
                                    </p>
                                )}
                                {s.address && (
                                    <p className="text-xs text-stone-500 flex items-center gap-1.5">
                                        <MapPin className="w-3 h-3" /> {s.address}
                                    </p>
                                )}
                            </div>
                        </div>
                    ))}
                </div>
            )}

            {/* Add/Edit Modal */}
            <Modal isOpen={isModalOpen} onClose={closeModal} title={editingSupplier ? 'Tedarikçi Düzenle' : 'Yeni Tedarikçi'}>
                <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
                    <div>
                        <label className="label">Tedarikçi Adı *</label>
                        <input {...register('name', { required: 'Ad zorunludur' })} className="input" placeholder="ABC Tedarik" />
                        {errors.name && <p className="text-sm text-red-500 mt-1">{errors.name.message}</p>}
                    </div>
                    <div>
                        <label className="label">İletişim Kişisi</label>
                        <input {...register('contactInfo')} className="input" placeholder="Ali Veli" />
                    </div>
                    <div className="grid grid-cols-2 gap-4">
                        <div>
                            <label className="label">E-posta</label>
                            <input type="email" {...register('email')} className="input" placeholder="info@firma.com" />
                        </div>
                        <div>
                            <label className="label">Telefon</label>
                            <input {...register('phone')} className="input" placeholder="+90 555 123 4567" />
                        </div>
                    </div>
                    <div>
                        <label className="label">Adres</label>
                        <textarea {...register('address')} className="input" rows={2} placeholder="İstanbul, Türkiye" />
                    </div>
                    <div className="flex justify-end gap-3 pt-4">
                        <button type="button" onClick={closeModal} className="btn-secondary">İptal</button>
                        <button type="submit" className="btn-primary" disabled={createMutation.isPending || updateMutation.isPending}>
                            {(createMutation.isPending || updateMutation.isPending) && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
                            {editingSupplier ? 'Güncelle' : 'Ekle'}
                        </button>
                    </div>
                </form>
            </Modal>

            {/* Delete Confirmation */}
            <ConfirmDialog
                isOpen={!!deleteId}
                onClose={() => setDeleteId(null)}
                onConfirm={() => deleteId && deleteMutation.mutate(deleteId)}
                title="Tedarikçi Sil"
                message="Bu tedarikçiyi silmek istediğinizden emin misiniz?"
                confirmText="Sil"
                isDestructive
            />
        </div>
    );
}
