import { useState, useCallback, useEffect, useRef } from 'react';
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
} from '@phosphor-icons/react';
import { motion, useReducedMotion } from 'framer-motion';
import toast from 'react-hot-toast';
import { apiErrorMessage, isPlanLimitError } from '../lib/apiError';
import HintButton from '../components/HintButton';
import Modal from '../components/Modal';
import ConfirmDialog from '../components/ConfirmDialog';
import PlanLimitLink from '../components/PlanLimitLink';
import CountrySelect from '../components/CountrySelect';
import { useForm } from 'react-hook-form';
import SectorBadge from "../components/SectorBadge";
import SectorPicker from '../components/SectorPicker';
import { useFacilityStore, type Sector } from '../store/facilityStore';
import { useCreateQueryModal } from '../hooks/useCreateQueryModal';
import { lowerCase } from '../lib/format';

interface FacilityForm {
    name: string;
    identifier?: string;
    flag?: string;
    sector?: string;
}

/** The sector most of the tenant's facilities already use, so a new vessel joins the fleet's sector. */
export function mostUsedSector(facilities: Array<{ sector?: string | null }>): string {
    const counts = new Map<string, number>();
    for (const f of facilities) {
        if (f.sector && f.sector !== 'DEFAULT') counts.set(f.sector, (counts.get(f.sector) ?? 0) + 1);
    }
    let best = '';
    counts.forEach((n, sector) => { if (n > (counts.get(best) ?? 0)) best = sector; });
    return best;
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
    const sectorValue = watch('sector') || '';
    const currentFacility = useFacilityStore((state) => state.currentFacility);
    const setCurrentFacility = useFacilityStore((state) => state.setCurrentFacility);

    const { data, isLoading, isError } = useQuery({
        queryKey: queryKeys.facilities.all(),
        queryFn: () => facilitiesAPI.getAll()
    });

    const resetModalForm = useCallback(() => {
        setEditingFacility(null);
        reset({ name: '', identifier: '', flag: '', sector: mostUsedSector(data?.data || []) });
    }, [reset, data]);
    const {
        isOpen: isModalOpen,
        open: openModalState,
        close: closeModal,
    } = useCreateQueryModal({
        enabled: canManage,
        onOpen: resetModalForm,
        // A limit error (and its link) belongs to the attempt that failed, not to the next opening.
        onClose: () => { resetModalForm(); createMutation.reset(); },
    });

    // Read when a save fails: closing the dialog resets the mutation, so its callbacks keep the old value.
    const modalOpenRef = useRef(isModalOpen);
    useEffect(() => { modalOpenRef.current = isModalOpen; }, [isModalOpen]);

    // A ?create=true link can open the dialog before the list loads: fill the fleet default once it arrives.
    useEffect(() => {
        if (!isModalOpen || editingFacility || sectorValue || !data) return;
        const fleetSector = mostUsedSector(data.data || []);
        if (fleetSector) setValue('sector', fleetSector);
    }, [data, isModalOpen, editingFacility, sectorValue, setValue]);

    const createMutation = useMutation({
        mutationFn: (facility: FacilityForm) => facilitiesAPI.create(facility),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.facilities.all() });
            toast.success(i18t('facilities.addedToast', { facility: t.facility }));
            closeModal();
        },
        onError: (error: any) => {
            // The open dialog already says it (with the packages link); a toast would say it twice.
            if (isPlanLimitError(error) && modalOpenRef.current) return;
            toast.error(apiErrorMessage(error, i18t('facilities.addFailed', { facility: t.facility })));
        }
    });

    const updateMutation = useMutation({
        mutationFn: ({ id, data }: { id: string; data: FacilityForm }) => facilitiesAPI.update(id, data),
        onSuccess: (_response, { id, data: sent }) => {
            queryClient.invalidateQueries({ queryKey: queryKeys.facilities.all() });
            queryClient.invalidateQueries({ queryKey: queryKeys.facilities.detail(id) });
            queryClient.invalidateQueries({ queryKey: queryKeys.facilities.features(id) });
            // Terminology and module gates read the selected facility's sector from the store.
            if (currentFacility?.id === id && sent.sector && sent.sector !== currentFacility.sector) {
                setCurrentFacility({ ...currentFacility, sector: sent.sector as Sector });
            }
            toast.success(i18t('facilities.updatedToast', { facility: t.facility }));
            closeModal();
        },
        onError: (error: any) => {
            toast.error(apiErrorMessage(error, i18t('facilities.updateFailed', { facility: t.facility })));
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
            toast.error(apiErrorMessage(error, i18t('facilities.deleteFailed', { facility: t.facility })));
        }
    });

    const openModal = useCallback((facility?: any) => {
        if (facility) {
            setEditingFacility(facility);
            reset({
                name: facility.name,
                identifier: facility.identifier || '',
                flag: facility.flag || '',
                sector: facility.sector || ''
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
            sector: formData.sector || undefined,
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
        if (facility.sector && facility.sector !== 'DEFAULT') {
            return SECTOR_LABELS[facility.sector] || facility.sector;
        }
        return facility.facilityType?.name || SECTOR_LABELS['DEFAULT'];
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
                                                <Building2 size={20} className="text-n-accent" />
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

                    <div>
                        <label className="label">{i18t('facilitySetup.steps.sector', 'Sector')} *</label>
                        <input type="hidden" {...register('sector', { required: i18t('facilities.sectorRequired', 'Select a sector') })} />
                        <div className="max-h-64 overflow-y-auto p-1">
                            <SectorPicker
                                selectedSector={sectorValue || null}
                                onSelect={(sector) => setValue('sector', sector, { shouldValidate: true })}
                            />
                        </div>
                        {errors.sector && (
                            <p className="text-sm text-n-crit mt-1">{errors.sector.message}</p>
                        )}
                        {editingFacility && sectorValue && sectorValue !== editingFacility.sector && (
                            <p className="text-xs text-n-muted mt-1">
                                {i18t('facilities.sectorChangeHint', 'Changing the sector changes which modules and terms this {{facility}} uses. Existing records are kept.', { facility: lowerCase(t.facility) })}
                            </p>
                        )}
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

                    {!editingFacility && <PlanLimitLink error={createMutation.error} withReason />}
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
