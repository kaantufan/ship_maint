import { useState, useCallback } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { facilitiesAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import { useAuthStore, isAdmin } from '../store/authStore';
import { useTerminology } from '../hooks/useTerminology';
import { useTranslation } from 'react-i18next';
import {
    Buildings as Building2,
    Plus,
    PencilSimple as Edit,
    Trash as Trash2,
    CircleNotch as Loader2,
    GearSix as Settings,
    CaretRight as ChevronRight,
    Boat as Ship,
    Factory,
    Anchor,
    Building,
    Warehouse,
    Waves,
    Lightning as Zap,
    Wrench,
    Check,
} from '@phosphor-icons/react';
import { motion, useReducedMotion } from 'framer-motion';
import toast from 'react-hot-toast';
import HintButton from '../components/HintButton';
import Modal from '../components/Modal';
import ConfirmDialog from '../components/ConfirmDialog';
import CountrySelect from '../components/CountrySelect';
import { useForm } from 'react-hook-form';
import { cn } from '../lib/utils';
import SectorBadge from "../components/SectorBadge";
import { useCreateQueryModal } from '../hooks/useCreateQueryModal';
import { lowerCase } from '../lib/format';

// ==========================================
// FACILITY CATEGORIES - Predefined List (8-10 categories)
// ==========================================
const FACILITY_CATEGORIES = [
    { id: 'container-vessel', name: 'Container Vessel', icon: Ship },
    { id: 'bulk-carrier', name: 'Bulk Carrier', icon: Warehouse },
    { id: 'tanker', name: 'Tanker / Oil Tanker', icon: Waves },
    { id: 'lng-carrier', name: 'LNG / LPG Carrier', icon: Zap },
    { id: 'passenger-ship', name: 'Passenger / Cruise Ship', icon: Building },
    { id: 'offshore', name: 'Offshore Platform / Rig', icon: Factory },
    { id: 'tugboat', name: 'Tugboat / Support Vessel', icon: Anchor },
    { id: 'fishing', name: 'Fishing Vessel', icon: Ship },
    { id: 'shipyard', name: 'Shipyard / Dry Dock', icon: Wrench },
    { id: 'other', name: 'Other / Unspecified', icon: Building2 },
];

interface FacilityForm {
    name: string;
    identifier?: string;
    flag?: string;
    categoryId?: string;
}

export default function Facilities() {
    const user = useAuthStore((state) => state.user);
    const t = useTerminology();
    const { t: i18t } = useTranslation();
    const queryClient = useQueryClient();
    const canManage = isAdmin(user);
    const shouldReduceMotion = useReducedMotion();

    const [editingFacility, setEditingFacility] = useState<any>(null);
    const [deleteId, setDeleteId] = useState<string | null>(null);

    const { register, handleSubmit, reset, setValue, watch, formState: { errors } } = useForm<FacilityForm>();
    const flagValue = watch('flag') || '';
    const categoryId = watch('categoryId') || '';

    const resetModalForm = useCallback(() => {
        setEditingFacility(null);
        reset({ name: '', identifier: '', flag: '', categoryId: '' });
    }, [reset]);
    const {
        isOpen: isModalOpen,
        open: openModalState,
        close: closeModal,
    } = useCreateQueryModal({
        enabled: canManage,
        onOpen: resetModalForm,
        onClose: resetModalForm,
    });

    const { data, isLoading, isError } = useQuery({
        queryKey: queryKeys.facilities.all(),
        queryFn: () => facilitiesAPI.getAll()
    });

    const createMutation = useMutation({
        mutationFn: (facility: FacilityForm) => facilitiesAPI.create(facility),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.facilities.all() });
            toast.success(i18t('facilities.addedToast', { facility: t.facility }));
            closeModal();
        },
        onError: (error: any) => {
            toast.error(error.response?.data?.error || i18t('facilities.addFailed', { facility: t.facility }));
        }
    });

    const updateMutation = useMutation({
        mutationFn: ({ id, data }: { id: string; data: FacilityForm }) => facilitiesAPI.update(id, data),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.facilities.all() });
            toast.success(i18t('facilities.updatedToast', { facility: t.facility }));
            closeModal();
        },
        onError: (error: any) => {
            toast.error(error.response?.data?.error || i18t('facilities.updateFailed', { facility: t.facility }));
        }
    });

    const deleteMutation = useMutation({
        mutationFn: (id: string) => facilitiesAPI.delete(id),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.facilities.all() });
            toast.success(i18t('facilities.deletedToast', { facility: t.facility }));
            setDeleteId(null);
        },
        onError: (error: any) => {
            toast.error(error.response?.data?.error || i18t('facilities.deleteFailed', { facility: t.facility }));
        }
    });

    const openModal = useCallback((facility?: any) => {
        if (facility) {
            setEditingFacility(facility);
            reset({
                name: facility.name,
                identifier: facility.identifier || '',
                flag: facility.flag || '',
                categoryId: facility.categoryId || ''
            });
        } else {
            resetModalForm();
        }
        openModalState();
    }, [openModalState, reset, resetModalForm]);

    const closeDeleteDialog = useCallback(() => setDeleteId(null), []);

    const onSubmit = (formData: FacilityForm) => {
        const cleaned: FacilityForm = {
            name: formData.name,
            identifier: formData.identifier?.trim() || undefined,
            flag: formData.flag?.trim() || undefined,
            categoryId: formData.categoryId || undefined,
        };
        if (editingFacility) {
            updateMutation.mutate({ id: editingFacility.id, data: cleaned });
        } else {
            createMutation.mutate(cleaned);
        }
    };

    const SECTOR_LABELS: Record<string, string> = {
        DEFAULT: i18t('sectors.default'),
        MARITIME: i18t('sectors.maritime'),
        AVIATION: i18t('sectors.aviation'),
        MANUFACTURING: i18t('sectors.manufacturing'),
        FACILITY_MANAGEMENT: i18t('sectors.facilityManagement'),
        TRANSPORTATION: i18t('sectors.transportation'),
        ENERGY: i18t('sectors.energy'),
        TELECOMMUNICATIONS: i18t('sectors.telecommunications'),
        AGRICULTURE: i18t('sectors.agriculture'),
        CONSTRUCTION: i18t('sectors.construction'),
        WATER_WASTEWATER: i18t('sectors.waterWastewater'),
    };

    const getCategoryName = (facility: any) => {
        // V6: prefer sector over categoryId
        if (facility.sector && facility.sector !== 'DEFAULT') {
            return SECTOR_LABELS[facility.sector] || facility.sector;
        }
        if (facility.facilityType?.name) {
            return facility.facilityType.name;
        }
        if (!facility.categoryId) return SECTOR_LABELS['DEFAULT'];
        const category = FACILITY_CATEGORIES.find(c => c.id === facility.categoryId);
        return category?.name || SECTOR_LABELS['DEFAULT'];
    };

    const getCategoryIcon = (categoryId: string | undefined) => {
        const category = FACILITY_CATEGORIES.find(c => c.id === categoryId);
        return category?.icon || Building2;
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
                <p className="text-lg font-semibold text-n-text">{i18t('facilities.loadError', 'Could not load {{facilities}}', { facilities: t.facilities })}</p>
                <p className="text-n-muted mt-1 text-sm">{i18t('common.connectionError', 'Check your connection and try again.')}</p>
            </div>
        );
    }

    const facilities = data?.data || [];

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div>
                    <div className="flex items-center gap-2">
                        <h1 className="page-title">{t.facilities}</h1>
                        <HintButton hint={i18t('facilities.hint', `Manage all your company's {{facility}}/vessel records here. {{systems}} and {{parts}} are defined under each {{facility}}.`, { facility: lowerCase(t.facility), systems: t.systems, parts: t.parts })} />
                    </div>
                    <p className="page-subtitle">{i18t('facilities.registeredCount', '{{count}} {{facility}} registered', { count: facilities.length, facility: lowerCase(t.facility) })}</p>
                </div>
                {canManage && (
                    <motion.button whileTap={{ y: 1 }} className="btn-primary" onClick={() => openModal()}>
                        <Plus size={16} className="mr-2" />
                        {i18t('facilities.new', 'New {{facility}}', { facility: t.facility })}
                    </motion.button>
                )}
            </div>

            {/* Facility Grid */}
            {facilities.length === 0 ? (
                <div className="card flex flex-col items-center py-16">
                    <div className="p-4 rounded-lg bg-n-panel-alt mb-4">
                        <Building2 size={32} className="text-n-muted" />
                    </div>
                    <p className="text-base font-semibold text-n-text">{i18t('facilities.noFacilities', 'No {{facility}} added yet', { facility: lowerCase(t.facility) })}</p>
                    <p className="text-sm text-n-muted mt-1 mb-6">{i18t('facilities.startAdding', 'Start by adding a new {{facility}}', { facility: lowerCase(t.facility) })}</p>
                    {canManage && (
                        <button className="btn-primary" onClick={() => openModal()}>
                            <Plus size={16} className="mr-2" />
                            {i18t('facilities.addFirst', 'Add First {{facility}}', { facility: t.facility })}
                        </button>
                    )}
                </div>
            ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {facilities.map((facility: any, i: number) => {
                        const CategoryIcon = getCategoryIcon(facility.categoryId);
                        return (
                            <motion.div
                                key={facility.id}
                                initial={shouldReduceMotion ? false : { opacity: 0, y: 12 }}
                                animate={{ opacity: 1, y: 0 }}
                                transition={shouldReduceMotion ? { duration: 0 } : { delay: i * 0.05 }}
                                className="group relative rounded-[var(--n-radius-card)] overflow-hidden cursor-default transition-shadow duration-220"
                                style={{
                                    background: 'rgb(var(--n-panel))',
                                    border: '1px solid rgb(var(--n-border))',
                                    boxShadow: 'var(--n-shadow-panel)',
                                }}
                                onMouseEnter={e => {
                                    (e.currentTarget as HTMLDivElement).style.boxShadow = 'var(--n-shadow-panel-hover)';
                                }}
                                onMouseLeave={e => {
                                    (e.currentTarget as HTMLDivElement).style.boxShadow = 'var(--n-shadow-panel)';
                                }}
                            >
                                <div className="absolute top-0 right-0 w-32 h-20 pointer-events-none"
                                     style={{ background: 'radial-gradient(ellipse at 100% 0%, rgb(var(--n-accent) / 0.07) 0%, transparent 70%)' }} />

                                <div className="p-5">
                                    <div className="flex items-start justify-between">
                                        <div className="flex items-center gap-3">
                                            <div className="w-11 h-11 rounded-[var(--n-radius-card)] flex items-center justify-center flex-shrink-0"
                                                 style={{ background: 'rgb(var(--n-accent) / 0.12)', border: '1px solid rgb(var(--n-accent) / 0.18)' }}>
                                                <CategoryIcon size={20} className="text-n-accent" />
                                            </div>
                                            <div>
                                                <h2 className="font-semibold text-n-text text-sm tracking-tight">
                                                    {facility.name}
                                                </h2>
                                {facility.sector && <SectorBadge sector={facility.sector} />}
                                                <p className="text-xs text-n-muted mt-0.5">
                                                    {getCategoryName(facility)}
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
                                                    aria-label={i18t('common.edit')}
                                                >
                                                    <Edit className="w-3.5 h-3.5" />
                                                </button>
                                                <button
                                                    onClick={(e) => { e.stopPropagation(); setDeleteId(facility.id); }}
                                                    className="p-1.5 text-n-muted hover:text-n-crit rounded-lg transition-all duration-180"
                                                    style={{ background: 'transparent' }}
                                                    onMouseEnter={e => (e.currentTarget as HTMLButtonElement).style.background = 'rgba(158,61,61,0.1)'}
                                                    onMouseLeave={e => (e.currentTarget as HTMLButtonElement).style.background = 'transparent'}
                                                    aria-label={i18t('common.delete')}
                                                >
                                                    <Trash2 className="w-3.5 h-3.5" />
                                                </button>
                                            </div>
                                        )}
                                    </div>

                                    <div className="mt-4 grid grid-cols-2 gap-2">
                                        <div className="rounded-lg px-3 py-2" style={{ background: 'rgb(var(--n-panel-alt))' }}>
                                            <p className="text-[10px] text-n-muted uppercase tracking-wider font-semibold">{t.systems}</p>
                                            <p className="text-lg font-bold text-n-text tabular-nums mt-0.5">{facility._count?.systems || 0}</p>
                                        </div>
                                        <div className="rounded-lg px-3 py-2" style={{ background: 'rgb(var(--n-panel-alt))' }}>
                                            <p className="text-[10px] text-n-muted uppercase tracking-wider font-semibold">{t.parts}</p>
                                            <p className="text-lg font-bold text-n-text tabular-nums mt-0.5">{facility.systems?.reduce((sum: number, system: any) => sum + (system._count?.parts ?? 0), 0) ?? facility._count?.parts ?? 0}</p>
                                        </div>
                                    </div>

                                    <div className="mt-4 pt-3" style={{ borderTop: '1px solid var(--n-stroke-soft)' }}>
                                        <Link
                                            to={`/facilities/${facility.id}`}
                                            className="flex items-center justify-between w-full text-xs font-semibold transition-all duration-180 rounded-lg px-2 py-1.5"
                                            style={{ color: 'rgb(var(--n-muted))' }}
                                            onMouseEnter={e => {
                                                const el = e.currentTarget as HTMLAnchorElement;
                                                el.style.background = 'rgb(var(--n-accent) / 0.09)';
                                                el.style.color = 'rgb(var(--n-accent))';
                                            }}
                                            onMouseLeave={e => {
                                                const el = e.currentTarget as HTMLAnchorElement;
                                                el.style.background = 'transparent';
                                                el.style.color = 'rgb(var(--n-muted))';
                                            }}
                                        >
                                            <span className="flex items-center gap-1.5">
                                                <Settings size={13} />
                                                {i18t('facilities.manage', 'Manage {{facility}}', { facility: t.facility })}
                                            </span>
                                            <ChevronRight size={13} />
                                        </Link>
                                    </div>
                                </div>
                            </motion.div>
                        );
                    })}
                </div>
            )}

            {/* Add/Edit Modal */}
            <Modal
                isOpen={isModalOpen}
                onClose={closeModal}
                title={editingFacility ? i18t('facilities.edit', 'Edit {{facility}}', { facility: t.facility }) : i18t('facilities.new', 'New {{facility}}', { facility: t.facility })}
            >
                <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
                    <div>
                        <label className="label">{t.facility} {i18t('common.name', 'Name')} *</label>
                        <input
                            {...register('name', { required: i18t('facilities.nameRequired', '{{facility}} name is required', { facility: t.facility }) })}
                            className="input"
                            placeholder={i18t('facilities.namePlaceholder', 'E.g.: Ocean Voyager')}
                        />
                        {errors.name && (
                            <p className="text-sm text-n-crit mt-1">{errors.name.message}</p>
                        )}
                    </div>

                    {/* Category Selection - Grid Cards */}
                    <div>
                        <label className="label">{t.facility} {i18t('facilities.category', 'Category')}</label>
                        <div className="grid grid-cols-2 gap-2 max-h-64 overflow-y-auto p-1">
                            {FACILITY_CATEGORIES.map((category) => {
                                const Icon = category.icon;
                                const isSelected = categoryId === category.id;
                                return (
                                    <button
                                        key={category.id}
                                        type="button"
                                        onClick={() => setValue('categoryId', category.id)}
                                        className={cn(
                                            'flex items-center gap-2 p-3 rounded-lg text-left transition-all',
                                            'border border-[rgb(var(--n-border))]/50',
                                            isSelected
                                                ? 'bg-[rgb(var(--n-accent))]/10 border-[rgb(var(--n-accent))]/50 ring-1 ring-[rgb(var(--n-accent))]/30'
                                                : 'bg-[rgb(var(--n-panel-alt))]/50 hover:bg-[rgb(var(--n-panel-alt))]'
                                        )}
                                    >
                                        <div className={cn(
                                            'p-1.5 rounded-md flex-shrink-0',
                                            isSelected ? 'bg-[rgb(var(--n-accent))]/20' : 'bg-[rgb(var(--n-panel))]'
                                        )}>
                                            <Icon size={16} className={isSelected ? 'text-[rgb(var(--n-accent))]' : 'text-[rgb(var(--n-muted))]'} />
                                        </div>
                                        <div className="flex-1 min-w-0">
                                            <p className={cn(
                                                'text-sm font-medium truncate',
                                                isSelected ? 'text-[rgb(var(--n-accent))]' : 'text-[rgb(var(--n-text-0))]'
                                            )}>
                                                {category.name}
                                            </p>
                                        </div>
                                        {isSelected && <Check size={14} className="text-[rgb(var(--n-accent))] flex-shrink-0" />}
                                    </button>
                                );
                            })}
                        </div>
                    </div>

                    <div className="grid grid-cols-2 gap-4">
                        <div>
                            <label className="label">{i18t('facilities.idImo', 'ID / IMO No')}</label>
                            <input
                                {...register('identifier')}
                                className="input"
                                placeholder={i18t('facilities.idPlaceholder', 'E.g.: 1234567')}
                            />
                        </div>
                        <div>
                            <label className="label">{i18t('facilities.flagLocation', 'Flag / Location')}</label>
                            <CountrySelect
                                value={flagValue}
                                onChange={(val) => setValue('flag', val)}
                                placeholder={i18t('facilities.selectCountry', 'Select country...')}
                            />
                        </div>
                    </div>

                    <div className="flex justify-end gap-3 pt-4">
                        <button type="button" onClick={closeModal} className="btn-secondary">
                            {i18t('common.cancel', 'Cancel')}
                        </button>
                        <button
                            type="submit"
                            className="btn-primary"
                            disabled={createMutation.isPending || updateMutation.isPending}
                        >
                            {(createMutation.isPending || updateMutation.isPending) && (
                                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                            )}
                            {editingFacility ? i18t('common.update', 'Update') : i18t('common.add', 'Add')}
                        </button>
                    </div>
                </form>
            </Modal>

            {/* Delete Confirmation */}
            <ConfirmDialog
                isOpen={!!deleteId}
                onClose={closeDeleteDialog}
                onConfirm={() => deleteId && deleteMutation.mutate(deleteId)}
                title={i18t('facilities.deleteTitle', 'Delete {{facility}}', { facility: t.facility })}
                message={i18t('facilities.deleteMessage', 'Are you sure you want to delete this {{facility}}? All {{systems}} and {{parts}} will also be deleted.', { facility: lowerCase(t.facility), systems: lowerCase(t.systems), parts: lowerCase(t.parts) })}
                confirmText={i18t('common.delete', 'Delete')}
                isDestructive
            />
        </div>
    );
}
