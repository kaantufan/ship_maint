import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { facilitiesAPI, facilityTypesAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import { useAuthStore, isAdmin } from '../store/authStore';
import { useTerminology } from '../hooks/useTerminology';
import {
    Building2,
    Plus,
    Edit,
    Trash2,
    Loader2,
    Settings,
    ChevronRight,
} from 'lucide-react';
import { motion } from 'framer-motion';
import toast from 'react-hot-toast';
import HintButton from '../components/HintButton';
import Modal from '../components/Modal';
import ConfirmDialog from '../components/ConfirmDialog';
import CountrySelect from '../components/CountrySelect';
import { useForm } from 'react-hook-form';

interface FacilityForm {
    name: string;
    identifier?: string;
    flag?: string;
    facilityTypeId?: string;
}

export default function Facilities() {
    const user = useAuthStore((state) => state.user);
    const t = useTerminology();
    const queryClient = useQueryClient();
    const canManage = isAdmin(user);

    const [isModalOpen, setIsModalOpen] = useState(false);
    const [editingFacility, setEditingFacility] = useState<any>(null);
    const [deleteId, setDeleteId] = useState<string | null>(null);

    const { register, handleSubmit, reset, setValue, watch, formState: { errors } } = useForm<FacilityForm>();
    const flagValue = watch('flag') || '';

    const { data, isLoading, isError } = useQuery({
        queryKey: queryKeys.facilities.all(),
        queryFn: () => facilitiesAPI.getAll()
    });

    const { data: facilityTypes } = useQuery({
        queryKey: queryKeys.facilities.types(),
        queryFn: () => facilityTypesAPI.getAll()
    });

    const createMutation = useMutation({
        mutationFn: (facility: FacilityForm) => facilitiesAPI.create(facility),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.facilities.all() });
            toast.success(`${t.facility} added`);
            closeModal();
        },
        onError: (error: any) => {
            toast.error(error.response?.data?.error || `Could not add ${t.facility}`);
        }
    });

    const updateMutation = useMutation({
        mutationFn: ({ id, data }: { id: string; data: FacilityForm }) => facilitiesAPI.update(id, data),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.facilities.all() });
            toast.success(`${t.facility} updated`);
            closeModal();
        },
        onError: (error: any) => {
            toast.error(error.response?.data?.error || `Could not update ${t.facility}`);
        }
    });

    const deleteMutation = useMutation({
        mutationFn: (id: string) => facilitiesAPI.delete(id),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.facilities.all() });
            toast.success(`${t.facility} deleted`);
            setDeleteId(null);
        },
        onError: (error: any) => {
            toast.error(error.response?.data?.error || `Could not delete ${t.facility}`);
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

    const onSubmit = (formData: FacilityForm) => {
        // Clean empty strings to undefined so backend receives null/absent instead of ""
        const cleaned: FacilityForm = {
            name: formData.name,
            identifier: formData.identifier?.trim() || undefined,
            flag: formData.flag?.trim() || undefined,
            facilityTypeId: formData.facilityTypeId || undefined,
        };
        if (editingFacility) {
            updateMutation.mutate({ id: editingFacility.id, data: cleaned });
        } else {
            createMutation.mutate(cleaned);
        }
    };

    if (isLoading) {
        return (
            <div className="space-y-6">
                <div className="h-8 w-48 skeleton" />
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {[1, 2, 3].map(i => (
                        <div key={i} className="h-44 skeleton rounded-lg" />
                    ))}
                </div>
            </div>
        );
    }

    if (isError) {
        return (
            <div className="flex flex-col items-center justify-center h-64 text-center">
                <div className="w-16 h-16 rounded-lg bg-n-crit/10 flex items-center justify-center mb-4">
                    <Building2 className="w-8 h-8 text-n-crit" />
                </div>
                <p className="text-lg font-semibold text-n-text">Could not load {t.facilities}</p>
                <p className="text-n-muted mt-1 text-sm">Check your connection and try again.</p>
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
                        <h1 className="page-title">{t.facilities}</h1>
                        <HintButton hint={`Manage all your company's ${t.facility.toLowerCase()}/vessel records here. ${t.systems} and ${t.parts} are defined under each ${t.facility.toLowerCase()}.`} />
                    </div>
                    <p className="page-subtitle">{facilities.length} {t.facility.toLowerCase()} registered</p>
                </div>
                {canManage && (
                    <motion.button whileHover={{ scale: 1.02 }} whileTap={{ scale: 0.98 }} className="btn-primary" onClick={() => openModal()}>
                        <Plus size={16} className="mr-2" />
                        New {t.facility}
                    </motion.button>
                )}
            </div>

            {/* Facility Grid */}
            {facilities.length === 0 ? (
                <div className="card flex flex-col items-center py-16">
                    <div className="p-4 rounded-lg bg-n-panel-alt mb-4">
                        <Building2 size={32} className="text-n-muted" />
                    </div>
                    <p className="text-base font-semibold text-n-text">No {t.facility.toLowerCase()} added yet</p>
                    <p className="text-sm text-n-muted mt-1 mb-6">Start by adding a new {t.facility.toLowerCase()}</p>
                    {canManage && (
                        <button className="btn-primary" onClick={() => openModal()}>
                            <Plus size={16} className="mr-2" />
                            Add First {t.facility}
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
                            transition={{ delay: i * 0.05 }}
                            className="group relative rounded-xl overflow-hidden cursor-default transition-all duration-220"
                            style={{
                                background: 'rgb(var(--n-panel))',
                                border: '1px solid var(--n-stroke-soft)',
                                boxShadow: 'var(--n-shadow-panel)',
                            }}
                            onMouseEnter={e => {
                                const el = e.currentTarget as HTMLDivElement;
                                el.style.transform = 'translateY(-2px)';
                                el.style.boxShadow = '0 8px 32px rgba(28,111,212,0.12), 0 4px 12px rgba(0,0,0,0.4)';
                            }}
                            onMouseLeave={e => {
                                const el = e.currentTarget as HTMLDivElement;
                                el.style.transform = 'translateY(0)';
                                el.style.boxShadow = 'var(--n-shadow-panel)';
                            }}
                        >
                            {/* Subtle radial gradient top corner */}
                            <div className="absolute top-0 right-0 w-32 h-20 pointer-events-none"
                                 style={{ background: 'radial-gradient(ellipse at 100% 0%, rgba(28,111,212,0.07) 0%, transparent 70%)' }} />

                            <div className="p-5">
                                <div className="flex items-start justify-between">
                                    <div className="flex items-center gap-3">
                                        <div className="w-11 h-11 rounded-xl flex items-center justify-center flex-shrink-0"
                                             style={{ background: 'rgba(28,111,212,0.12)', border: '1px solid rgba(28,111,212,0.18)' }}>
                                            <Building2 size={20} className="text-n-accent" />
                                        </div>
                                        <div>
                                            <h3 className="font-semibold text-n-text text-sm tracking-tight">
                                                {facility.name}
                                            </h3>
                                            <p className="text-xs text-n-muted mt-0.5">
                                                {facility.facilityType?.name || 'General'}
                                                {facility.identifier && ` · ${facility.identifier}`}
                                                {facility.flag && ` · ${facility.flag}`}
                                            </p>
                                        </div>
                                    </div>
                                    {canManage && (
                                        <div className="flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity duration-200">
                                            <button
                                                onClick={(e) => { e.stopPropagation(); openModal(facility); }}
                                                className="p-1.5 text-n-muted hover:text-n-text rounded-lg transition-all duration-180"
                                                style={{ background: 'transparent' }}
                                                onMouseEnter={e => (e.currentTarget as HTMLButtonElement).style.background = 'var(--n-stroke-soft)'}
                                                onMouseLeave={e => (e.currentTarget as HTMLButtonElement).style.background = 'transparent'}
                                            >
                                                <Edit className="w-3.5 h-3.5" />
                                            </button>
                                            <button
                                                onClick={(e) => { e.stopPropagation(); setDeleteId(facility.id); }}
                                                className="p-1.5 text-n-muted hover:text-n-crit rounded-lg transition-all duration-180"
                                                style={{ background: 'transparent' }}
                                                onMouseEnter={e => (e.currentTarget as HTMLButtonElement).style.background = 'rgba(158,61,61,0.1)'}
                                                onMouseLeave={e => (e.currentTarget as HTMLButtonElement).style.background = 'transparent'}
                                            >
                                                <Trash2 className="w-3.5 h-3.5" />
                                            </button>
                                        </div>
                                    )}
                                </div>

                                {/* Stats row */}
                                <div className="mt-4 grid grid-cols-2 gap-2">
                                    <div className="rounded-lg px-3 py-2" style={{ background: 'rgb(var(--n-panel-alt))' }}>
                                        <p className="text-[10px] text-n-muted uppercase tracking-wider font-semibold">{t.systems}</p>
                                        <p className="text-lg font-bold text-n-text tabular-nums mt-0.5">{facility._count?.systems || 0}</p>
                                    </div>
                                    <div className="rounded-lg px-3 py-2" style={{ background: 'rgb(var(--n-panel-alt))' }}>
                                        <p className="text-[10px] text-n-muted uppercase tracking-wider font-semibold">{t.parts}</p>
                                        <p className="text-lg font-bold text-n-text tabular-nums mt-0.5">{facility._count?.parts || 0}</p>
                                    </div>
                                </div>

                                <div className="mt-4 pt-3" style={{ borderTop: '1px solid var(--n-stroke-soft)' }}>
                                    <Link
                                        to={`/facilities/${facility.id}`}
                                        className="flex items-center justify-between w-full text-xs font-semibold transition-all duration-180 rounded-lg px-2 py-1.5"
                                        style={{ color: 'rgb(var(--n-muted))' }}
                                        onMouseEnter={e => {
                                            const el = e.currentTarget as HTMLAnchorElement;
                                            el.style.background = 'rgba(28,111,212,0.09)';
                                            el.style.color = 'var(--n-accent)';
                                        }}
                                        onMouseLeave={e => {
                                            const el = e.currentTarget as HTMLAnchorElement;
                                            el.style.background = 'transparent';
                                            el.style.color = 'rgb(var(--n-muted))';
                                        }}
                                    >
                                        <span className="flex items-center gap-1.5">
                                            <Settings size={13} />
                                            Manage {t.facility}
                                        </span>
                                        <ChevronRight size={13} />
                                    </Link>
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
                title={editingFacility ? `Edit ${t.facility}` : `New ${t.facility}`}
            >
                <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
                    <div>
                        <label className="label">{t.facility} Name *</label>
                        <input
                            {...register('name', { required: `${t.facility} name is required` })}
                            className="input"
                            placeholder="E.g.: Ocean Voyager"
                        />
                        {errors.name && (
                            <p className="text-sm text-n-crit mt-1">{errors.name.message}</p>
                        )}
                    </div>

                    <div>
                        <label className="label">{t.facility} Type</label>
                        <select {...register('facilityTypeId')} className="select">
                            <option value="">Select...</option>
                            {types.map((ft: any) => (
                                <option key={ft.id} value={ft.id}>{ft.name}</option>
                            ))}
                        </select>
                    </div>

                    <div className="grid grid-cols-2 gap-4">
                        <div>
                            <label className="label">ID / IMO No</label>
                            <input
                                {...register('identifier')}
                                className="input"
                                placeholder="E.g.: 1234567"
                            />
                        </div>
                        <div>
                            <label className="label">Flag / Location</label>
                            <CountrySelect
                                value={flagValue}
                                onChange={(val) => setValue('flag', val)}
                                placeholder="Select country..."
                            />
                        </div>
                    </div>

                    <div className="flex justify-end gap-3 pt-4">
                        <button type="button" onClick={closeModal} className="btn-secondary">
                            Cancel
                        </button>
                        <button
                            type="submit"
                            className="btn-primary"
                            disabled={createMutation.isPending || updateMutation.isPending}
                        >
                            {(createMutation.isPending || updateMutation.isPending) && (
                                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                            )}
                            {editingFacility ? 'Update' : 'Add'}
                        </button>
                    </div>
                </form>
            </Modal>

            {/* Delete Confirmation */}
            <ConfirmDialog
                isOpen={!!deleteId}
                onClose={() => setDeleteId(null)}
                onConfirm={() => deleteId && deleteMutation.mutate(deleteId)}
                title={`Delete ${t.facility}`}
                message={`Are you sure you want to delete this ${t.facility.toLowerCase()}? All ${t.systems.toLowerCase()} and ${t.parts.toLowerCase()} will also be deleted.`}
                confirmText="Delete"
                isDestructive
            />
        </div>
    );
}
