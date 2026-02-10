import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { facilitiesAPI, facilityTypesAPI } from '../services/api';
import { useAuthStore, isAdmin } from '../store/authStore';
import {
    Building2,
    Plus,
    Edit,
    Trash2,
    Loader2,
    Settings,
} from 'lucide-react';
import { motion } from 'framer-motion';
import toast from 'react-hot-toast';
import HintButton from '../components/HintButton';
import Modal from '../components/Modal';
import ConfirmDialog from '../components/ConfirmDialog';
import { useForm } from 'react-hook-form';

interface FacilityForm {
    name: string;
    identifier?: string;
    flag?: string;
    facilityTypeId?: string;
}

export default function Facilities() {
    const user = useAuthStore((state) => state.user);
    const queryClient = useQueryClient();
    const canManage = isAdmin(user);

    const [isModalOpen, setIsModalOpen] = useState(false);
    const [editingFacility, setEditingFacility] = useState<any>(null);
    const [deleteId, setDeleteId] = useState<string | null>(null);

    const { register, handleSubmit, reset, formState: { errors } } = useForm<FacilityForm>();

    const { data, isLoading, isError } = useQuery({
        queryKey: ['facilities'],
        queryFn: () => facilitiesAPI.getAll()
    });

    const { data: facilityTypes } = useQuery({
        queryKey: ['facility-types'],
        queryFn: () => facilityTypesAPI.getAll()
    });

    const createMutation = useMutation({
        mutationFn: (facility: FacilityForm) => facilitiesAPI.create(facility),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['facilities'] });
            toast.success('Tesis eklendi');
            closeModal();
        },
        onError: (error: any) => {
            toast.error(error.response?.data?.error || 'Tesis eklenemedi');
        }
    });

    const updateMutation = useMutation({
        mutationFn: ({ id, data }: { id: string; data: FacilityForm }) => facilitiesAPI.update(id, data),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['facilities'] });
            toast.success('Tesis güncellendi');
            closeModal();
        },
        onError: () => {
            toast.error('Tesis güncellenemedi');
        }
    });

    const deleteMutation = useMutation({
        mutationFn: (id: string) => facilitiesAPI.delete(id),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['facilities'] });
            toast.success('Tesis silindi');
            setDeleteId(null);
        },
        onError: () => {
            toast.error('Tesis silinemedi');
        }
    });

    const openModal = (facility?: any) => {
        if (facility) {
            setEditingFacility(facility);
            reset({
                name: facility.name,
                identifier: facility.identifier || '',
                flag: facility.flag || '',
                facilityTypeId: facility.facilityTypeId || ''
            });
        } else {
            setEditingFacility(null);
            reset({ name: '', identifier: '', flag: '', facilityTypeId: '' });
        }
        setIsModalOpen(true);
    };

    const closeModal = () => {
        setIsModalOpen(false);
        setEditingFacility(null);
        reset();
    };

    const onSubmit = (data: FacilityForm) => {
        if (editingFacility) {
            updateMutation.mutate({ id: editingFacility.id, data });
        } else {
            createMutation.mutate(data);
        }
    };

    if (isLoading) {
        return (
            <div className="space-y-6">
                <div className="h-8 w-48 skeleton" />
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {[1, 2, 3].map(i => (
                        <div key={i} className="h-44 skeleton rounded-xl" />
                    ))}
                </div>
            </div>
        );
    }

    if (isError) {
        return (
            <div className="flex flex-col items-center justify-center h-64 text-center">
                <div className="w-16 h-16 rounded-xl bg-red-50 dark:bg-red-900/20 flex items-center justify-center mb-4">
                    <Building2 className="w-8 h-8 text-red-400" />
                </div>
                <p className="text-lg font-semibold text-stone-900 dark:text-white">Tesisler yüklenemedi</p>
                <p className="text-stone-500 mt-1 text-sm">Bağlantınızı kontrol edip tekrar deneyin.</p>
            </div>
        );
    }

    const facilities = data?.data || [];
    const types = facilityTypes?.data || [];

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div>
                    <div className="flex items-center gap-2">
                        <h1 className="page-title">Tesisler</h1>
                        <HintButton hint="Şirketinize ait tüm tesis/gemi kayıtlarını buradan yönetirsiniz. Her tesisin altında sistemler ve parçalar tanımlanır." />
                    </div>
                    <p className="page-subtitle">{facilities.length} tesis kayıtlı</p>
                </div>
                {canManage && (
                    <motion.button whileHover={{ scale: 1.02 }} whileTap={{ scale: 0.98 }} className="btn-primary" onClick={() => openModal()}>
                        <Plus size={16} className="mr-2" />
                        Yeni Tesis
                    </motion.button>
                )}
            </div>

            {/* Facility Grid */}
            {facilities.length === 0 ? (
                <div className="card flex flex-col items-center py-16">
                    <div className="p-4 rounded-xl bg-stone-50 dark:bg-zinc-700/50 mb-4">
                        <Building2 size={32} className="text-stone-300 dark:text-stone-500" />
                    </div>
                    <p className="text-base font-semibold text-stone-900 dark:text-white">Henüz tesis eklenmedi</p>
                    <p className="text-sm text-stone-400 mt-1 mb-6">Yeni bir tesis ekleyerek başlayın</p>
                    {canManage && (
                        <button className="btn-primary" onClick={() => openModal()}>
                            <Plus size={16} className="mr-2" />
                            İlk Tesisi Ekle
                        </button>
                    )}
                </div>
            ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {facilities.map((facility: any, i: number) => (
                        <motion.div
                            key={facility.id}
                            initial={{ opacity: 0, y: 12 }}
                            animate={{ opacity: 1, y: 0 }}
                            transition={{ delay: i * 0.04 }}
                            className="card hover:shadow-lg transition-all duration-200 group"
                        >
                            <div className="p-5">
                                <div className="flex items-start justify-between">
                                    <div className="flex items-center gap-3">
                                        <div className="w-11 h-11 rounded-lg bg-stone-100 dark:bg-zinc-700/40 flex items-center justify-center group-hover:scale-105 transition-transform">
                                            <Building2 size={20} className="text-primary-600 dark:text-primary-400" />
                                        </div>
                                        <div>
                                            <h3 className="font-semibold text-stone-900 dark:text-white text-sm">
                                                {facility.name}
                                            </h3>
                                            <p className="text-xs text-stone-500">
                                                {facility.facilityType?.name || 'Genel'}
                                                {facility.identifier && ` • ${facility.identifier}`}
                                            </p>
                                        </div>
                                    </div>
                                    {canManage && (
                                        <div className="flex gap-1">
                                            <button
                                                onClick={(e) => { e.stopPropagation(); openModal(facility); }}
                                                className="p-1.5 text-stone-400 hover:text-primary-700 hover:bg-primary-50 dark:hover:bg-primary-900/20 rounded-lg transition-all"
                                            >
                                                <Edit className="w-3.5 h-3.5" />
                                            </button>
                                            <button
                                                onClick={(e) => { e.stopPropagation(); setDeleteId(facility.id); }}
                                                className="p-1.5 text-stone-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-900/20 rounded-lg transition-all"
                                            >
                                                <Trash2 className="w-3.5 h-3.5" />
                                            </button>
                                        </div>
                                    )}
                                </div>

                                <div className="mt-4 flex items-center gap-4 text-sm text-stone-500">
                                    {facility.flag && <span>🏳️ {facility.flag}</span>}
                                </div>

                                <div className="mt-4 pt-3 border-t border-stone-100 dark:border-zinc-700/50">
                                    <div className="flex items-center justify-between">
                                        <span className="text-xs text-stone-500 font-medium">
                                            {facility._count?.systems || 0} sistem
                                        </span>
                                        <Link
                                            to={`/facilities/${facility.id}`}
                                            className="inline-flex items-center gap-1.5 text-xs font-semibold text-primary-600 dark:text-primary-400 hover:text-primary-700 transition-colors"
                                        >
                                            <Settings size={14} />
                                            Yönet
                                        </Link>
                                    </div>
                                </div>
                            </div>
                        </motion.div>
                    ))}
                </div>
            )}

            {/* Add/Edit Modal */}
            <Modal
                isOpen={isModalOpen}
                onClose={closeModal}
                title={editingFacility ? 'Tesis Düzenle' : 'Yeni Tesis'}
            >
                <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
                    <div>
                        <label className="label">Tesis Adı *</label>
                        <input
                            {...register('name', { required: 'Tesis adı zorunludur' })}
                            className="input"
                            placeholder="Örn: Gemisol Star"
                        />
                        {errors.name && (
                            <p className="text-sm text-red-500 mt-1">{errors.name.message}</p>
                        )}
                    </div>

                    <div>
                        <label className="label">Tesis Tipi</label>
                        <select {...register('facilityTypeId')} className="select">
                            <option value="">Seçiniz...</option>
                            {types.map((t: any) => (
                                <option key={t.id} value={t.id}>{t.name}</option>
                            ))}
                        </select>
                    </div>

                    <div className="grid grid-cols-2 gap-4">
                        <div>
                            <label className="label">Kimlik / IMO No</label>
                            <input
                                {...register('identifier')}
                                className="input"
                                placeholder="Ör: 1234567"
                            />
                        </div>
                        <div>
                            <label className="label">Bayrak / Konum</label>
                            <input
                                {...register('flag')}
                                className="input"
                                placeholder="Türkiye"
                            />
                        </div>
                    </div>

                    <div className="flex justify-end gap-3 pt-4">
                        <button type="button" onClick={closeModal} className="btn-secondary">
                            İptal
                        </button>
                        <button
                            type="submit"
                            className="btn-primary"
                            disabled={createMutation.isPending || updateMutation.isPending}
                        >
                            {(createMutation.isPending || updateMutation.isPending) && (
                                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                            )}
                            {editingFacility ? 'Güncelle' : 'Ekle'}
                        </button>
                    </div>
                </form>
            </Modal>

            {/* Delete Confirmation */}
            <ConfirmDialog
                isOpen={!!deleteId}
                onClose={() => setDeleteId(null)}
                onConfirm={() => deleteId && deleteMutation.mutate(deleteId)}
                title="Tesis Sil"
                message="Bu tesisi silmek istediğinizden emin misiniz? Tüm sistemler ve parçalar da silinecektir."
                confirmText="Sil"
                isDestructive
            />
        </div>
    );
}
