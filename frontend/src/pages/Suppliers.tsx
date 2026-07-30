import { useState, useCallback } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { suppliersAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import { useAuthStore, isAdmin } from '../store/authStore';
import { useTranslation } from 'react-i18next';
import {
    Truck,
    Plus,
    PencilSimple as Edit,
    Trash as Trash2,
    CircleNotch as Loader2,
    EnvelopeSimple as Mail,
    Phone,
    MapPin
} from '@phosphor-icons/react';
import toast from 'react-hot-toast';
import Modal from '../components/Modal';
import ConfirmDialog from '../components/ConfirmDialog';
import { useForm } from 'react-hook-form';
import HintButton from '../components/HintButton';
import { useTerminology } from '../hooks/useTerminology';
import { apiErrorMessage } from '../lib/apiError';

interface SupplierForm {
    name: string;
    contactInfo?: string;
    email?: string;
    phone?: string;
    address?: string;
}

export default function Suppliers() {
    const user = useAuthStore((state) => state.user);
    const t = useTerminology();
    const { t: i18n } = useTranslation();
    const queryClient = useQueryClient();
    const canManage = isAdmin(user);

    const [isModalOpen, setIsModalOpen] = useState(false);
    const [editingSupplier, setEditingSupplier] = useState<any>(null);
    const [deleteId, setDeleteId] = useState<string | null>(null);

    const { register, handleSubmit, reset, formState: { errors } } = useForm<SupplierForm>();

    const { data, isLoading } = useQuery({
        queryKey: queryKeys.suppliers.all(),
        queryFn: () => suppliersAPI.getAll()
    });

    const createMutation = useMutation({
        mutationFn: (data: SupplierForm) => suppliersAPI.create(data),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.suppliers.all() });
            toast.success(i18n('suppliers.create'));
            closeModal();
        },
        onError: (error: unknown) => toast.error(apiErrorMessage(error, i18n('errors.generic')))
    });

    const updateMutation = useMutation({
        mutationFn: ({ id, data }: { id: string; data: any }) => suppliersAPI.update(id, data),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.suppliers.all() });
            toast.success(i18n('common.update'));
            closeModal();
        },
        onError: (error: unknown) => toast.error(apiErrorMessage(error, i18n('errors.generic')))
    });

    const deleteMutation = useMutation({
        mutationFn: (id: string) => suppliersAPI.delete(id),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.suppliers.all() });
            toast.success(i18n('common.delete'));
            setDeleteId(null);
        },
        onError: (error: unknown) => toast.error(apiErrorMessage(error, i18n('errors.generic')))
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

    const closeModal = useCallback(() => {
        setIsModalOpen(false);
        setEditingSupplier(null);
        reset();
    }, [reset]);

    const closeDeleteDialog = useCallback(() => setDeleteId(null), []);

    const onSubmit = (data: SupplierForm) => {
        const cleaned = {
            name: data.name,
            contactInfo: data.contactInfo?.trim() || undefined,
            email: data.email?.trim() || undefined,
            phone: data.phone?.trim() || undefined,
            address: data.address?.trim() || undefined,
        };
        if (editingSupplier) {
            updateMutation.mutate({ id: editingSupplier.id, data: cleaned });
        } else {
            createMutation.mutate(cleaned as SupplierForm);
        }
    };

    const suppliers = data?.data || [];

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div>
                    <div className="flex items-center gap-2">
                        <h1 className="page-title">{i18n('suppliers.title')}</h1>
                        <HintButton hint={i18n("suppliers.hint", { part: t.part.toLowerCase() })} />
                    </div>
                    <p className="page-subtitle">{i18n('suppliers.registered', { count: suppliers.length })}</p>
                </div>
                {canManage && (
                    <button className="btn-primary min-h-11" onClick={() => openModal()}>
                        <Plus className="w-5 h-5 mr-2" />
                        {i18n('suppliers.create')}
                    </button>
                )}
            </div>

            {/* List */}
            {isLoading ? (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {[1, 2, 3].map(i => (
                        <div key={i} className="h-40 skeleton rounded-lg" />
                    ))}
                </div>
            ) : suppliers.length === 0 ? (
                <div className="card flex flex-col items-center py-16">
                    <div className="p-4 rounded-lg bg-n-panel-alt mb-4">
                        <Truck size={32} className="text-n-muted" />
                    </div>
                    <p className="text-base font-semibold text-n-text">{i18n('suppliers.noSuppliers')}</p>
                    <p className="text-sm text-n-muted mt-1 mb-6">{i18n('suppliers.noSuppliersDesc')}</p>
                    {canManage && (
                        <button className="btn-primary mt-4 min-h-11" onClick={() => openModal()}>
                            <Plus className="w-4 h-4 mr-2" />
                            {i18n('suppliers.create')}
                        </button>
                    )}
                </div>
            ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {suppliers.map((s: any) => (
                        <div key={s.id} className="card p-5 hover:shadow-panel-hover transition-all duration-200 ease-maritime group">
                            <div className="flex items-start justify-between">
                                <div className="flex items-center gap-3">
                                    <div className="w-10 h-10 rounded-lg bg-n-panel-alt flex items-center justify-center">
                                        <Truck className="w-5 h-5 text-n-warn" />
                                    </div>
                                    <div>
                                        <h3 className="font-semibold text-n-text text-sm">{s.name}</h3>
                                        {s.contactInfo && <p className="text-xs text-n-muted">{s.contactInfo}</p>}
                                    </div>
                                </div>
                                {canManage && (
                                    <div className="flex gap-1">
                                        <button
                                            type="button"
                                            onClick={() => openModal(s)}
                                            aria-label={`${i18n('common.edit')} ${s.name}`}
                                            className="p-1.5 text-n-muted hover:text-n-text-sub rounded-lg transition-all duration-200 ease-maritime"
                                        >
                                            <Edit className="w-3.5 h-3.5" />
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => setDeleteId(s.id)}
                                            aria-label={`${i18n('common.delete')} ${s.name}`}
                                            className="p-1.5 text-n-muted hover:text-n-crit rounded-lg transition-all duration-200 ease-maritime"
                                        >
                                            <Trash2 className="w-3.5 h-3.5" />
                                        </button>
                                    </div>
                                )}
                            </div>
                            <div className="mt-3 space-y-1">
                                {s.email && (
                                    <p className="text-xs text-n-muted flex items-center gap-1.5">
                                        <Mail className="w-3 h-3" /> {s.email}
                                    </p>
                                )}
                                {s.phone && (
                                    <p className="text-xs text-n-muted flex items-center gap-1.5">
                                        <Phone className="w-3 h-3" /> {s.phone}
                                    </p>
                                )}
                                {s.address && (
                                    <p className="text-xs text-n-muted flex items-center gap-1.5">
                                        <MapPin className="w-3 h-3" /> {s.address}
                                    </p>
                                )}
                            </div>
                        </div>
                    ))}
                </div>
            )}

            {/* Add/Edit Modal */}
            <Modal isOpen={isModalOpen} onClose={closeModal} title={editingSupplier ? i18n('suppliers.editSupplier') : i18n('suppliers.newSupplier')}>
                <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
                    <div>
                        <label htmlFor="supplier-name" className="label">{i18n('common.name')} *</label>
                        <input
                            id="supplier-name"
                            {...register('name', { required: i18n('common.nameRequired') })}
                            className="input"
                            placeholder={i18n('suppliers.namePlaceholder')}
                            aria-invalid={!!errors.name}
                            aria-describedby={errors.name ? 'supplier-name-error' : undefined}
                        />
                        {errors.name && <p id="supplier-name-error" className="text-sm text-n-crit mt-1">{errors.name.message}</p>}
                    </div>
                    <div>
                        <label htmlFor="supplier-contact-info" className="label">{i18n('suppliers.contactPerson')}</label>
                        <input
                            id="supplier-contact-info"
                            {...register('contactInfo')}
                            className="input"
                            placeholder={i18n('suppliers.contactPerson')}
                        />
                    </div>
                    <div className="grid grid-cols-2 gap-4">
                        <div>
                            <label htmlFor="supplier-email" className="label">{i18n('common.email')}</label>
                            <input
                                id="supplier-email"
                                type="email"
                                {...register('email')}
                                className="input"
                                placeholder={i18n('suppliers.emailPlaceholder')}
                            />
                        </div>
                        <div>
                            <label htmlFor="supplier-phone" className="label">{i18n('suppliers.phone')}</label>
                            <input
                                id="supplier-phone"
                                {...register('phone')}
                                className="input"
                                placeholder={i18n('suppliers.phone')}
                            />
                        </div>
                    </div>
                    <div>
                        <label htmlFor="supplier-address" className="label">{i18n('suppliers.address')}</label>
                        <textarea
                            id="supplier-address"
                            {...register('address')}
                            className="input"
                            rows={2}
                            placeholder={i18n('suppliers.addressPlaceholder')}
                        />
                    </div>
                    <div className="flex justify-end gap-3 pt-4">
                        <button type="button" onClick={closeModal} className="btn-secondary">{i18n('common.cancel')}</button>
                        <button type="submit" className="btn-primary" disabled={createMutation.isPending || updateMutation.isPending}>
                            {(createMutation.isPending || updateMutation.isPending) && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
                            {editingSupplier ? i18n('common.update') : i18n('common.add')}
                        </button>
                    </div>
                </form>
            </Modal>

            {/* Delete Confirmation */}
            <ConfirmDialog
                isOpen={!!deleteId}
                onClose={closeDeleteDialog}
                onConfirm={() => deleteId && deleteMutation.mutate(deleteId)}
                title={i18n('suppliers.deleteSupplier')}
                message={i18n('suppliers.deleteConfirm')}
                confirmText={i18n('common.delete')}
                isDestructive
            />
        </div>
    );
}
