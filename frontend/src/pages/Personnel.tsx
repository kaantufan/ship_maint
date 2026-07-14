import { useState, useCallback, useEffect, useRef } from 'react';
import { useQuery, useQueries, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { motion } from 'framer-motion';
import { personnelAPI, ranksAPI, facilitiesAPI, partsAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import {
    Users,
    Plus,
    PencilSimple as Edit,
    Trash as Trash2,
    CircleNotch as Loader2,
    Key as KeyRound,
    Shield,
    Buildings as Building2,
    Check,
    Clock,
    EnvelopeSimple as Mail,
    CheckSquare,
    Square,
} from '@phosphor-icons/react';
import toast from 'react-hot-toast';
import HintButton from '../components/HintButton';
import SearchInput from '../components/SearchInput';
import { useTerminology } from '../hooks/useTerminology';
import { useUndoToast } from '../hooks/useUndoToast';
import Modal from '../components/Modal';
import CredentialsModal from '../components/CredentialsModal';
import ConfirmDialog from '../components/ConfirmDialog';
import InlineEdit from '../components/InlineEdit';
import { useForm } from 'react-hook-form';
import { cn } from '../lib/utils';
import { useSelectionStore } from '../store/selectionStore';
import { useCreateQueryModal } from '../hooks/useCreateQueryModal';
import { isAdmin, useAuthStore } from '../store/authStore';

interface PersonnelForm {
    name: string;
    email: string;
    rankId: string;
    role?: 'ADMIN' | 'MANAGER' | 'TECHNICIAN' | 'VIEWER' | 'REQUESTER';
    facilityIds: string[];
    partIds: string[];
}

interface ResponsibilityPart {
    id: string;
    name: string;
}

export default function Personnel() {
    const t = useTerminology();
    const { t: i18t } = useTranslation();
    const user = useAuthStore((state) => state.user);
    const canManageTenantAccounts = isAdmin(user);
    const queryClient = useQueryClient();
    const { showUndo } = useUndoToast();
    const [editing, setEditing] = useState<any>(null);
    const [deleteId, setDeleteId] = useState<string | null>(null);
    const [search, setSearch] = useState('');
    const [selectedFacilities, setSelectedFacilities] = useState<string[]>([]);
    const [selectedPartIds, setSelectedPartIds] = useState<string[]>([]);
    const [responsibilityFacilityId, setResponsibilityFacilityId] = useState<string | null>(null);
    const [pendingDeleteIds, setPendingDeleteIds] = useState<string[]>([]);
    const [createdCredentials, setCreatedCredentials] = useState<{
        name: string; username: string; password: string; email: string;
    } | null>(null);

    const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);

    const selection = useSelectionStore();

    const { register, handleSubmit, reset, setValue, watch } = useForm<PersonnelForm>();
    const selectedRankId = watch('rankId');

    const resetModalForm = useCallback(() => {
        setEditing(null);
        setSelectedFacilities([]);
        setSelectedPartIds([]);
        setResponsibilityFacilityId(null);
        reset({ name: '', email: '', rankId: '', role: 'TECHNICIAN', facilityIds: [], partIds: [] });
    }, [reset]);
    const {
        isOpen: isModalOpen,
        open: openModalState,
        close: closeModal,
    } = useCreateQueryModal({
        enabled: canManageTenantAccounts,
        onOpen: resetModalForm,
        onClose: resetModalForm,
    });
    const previouslyManagedTenantAccounts = useRef(canManageTenantAccounts);

    useEffect(() => {
        const lostTenantAccountAccess = previouslyManagedTenantAccounts.current
            && !canManageTenantAccounts;
        previouslyManagedTenantAccounts.current = canManageTenantAccounts;

        if (!lostTenantAccountAccess) return;

        // A live demotion must invalidate every admin-origin interaction state.
        // Rank managers may open a fresh operational edit afterwards, but an
        // already-open admin form/confirmation must never survive the boundary.
        closeModal();
        setDeleteId(null);
        setBulkDeleteOpen(false);
        setPendingDeleteIds([]);
        setCreatedCredentials(null);
        selection.clearSelection();
        selection.setSelectionMode(false);
    }, [canManageTenantAccounts, closeModal, selection]);

    const { data: personnelData, isLoading } = useQuery({
        queryKey: queryKeys.personnel.all(),
        queryFn: () => personnelAPI.getAll()
    });

    const { data: ranksData } = useQuery({
        queryKey: queryKeys.ranks.all(),
        queryFn: () => ranksAPI.getAll(),
        enabled: canManageTenantAccounts,
    });

    const { data: facilitiesData } = useQuery({
        queryKey: queryKeys.facilities.all(),
        queryFn: () => facilitiesAPI.getAll()
    });

    const responsibilityQueries = useQueries({
        queries: selectedFacilities.map((facilityId) => ({
            queryKey: queryKeys.parts.byFacilityResponsibility(facilityId, 'all'),
            queryFn: () => partsAPI.getAll({ facilityId, responsibility: 'all' }),
            enabled: isModalOpen,
            retry: false,
            staleTime: 0,
            refetchOnMount: 'always' as const,
        })),
    });

    const responsibilityQueryByFacility = new Map(
        selectedFacilities.map((facilityId, index) => [facilityId, responsibilityQueries[index]]),
    );
    const partFacilityMap = new Map<string, string>();
    responsibilityQueries.forEach((query, index) => {
        if (!query.isSuccess || query.isFetching) return;
        const facilityId = selectedFacilities[index];
        const parts = (query.data?.data ?? []) as ResponsibilityPart[];
        parts.forEach((part) => partFacilityMap.set(part.id, facilityId));
    });
    const responsibilityDataResolved = selectedFacilities.every(
        (facilityId) => {
            const query = responsibilityQueryByFacility.get(facilityId);
            return query?.isSuccess && !query.isFetching;
        },
    );
    const responsibilitySelectionValid = responsibilityDataResolved
        && selectedPartIds.every((partId) => {
            const facilityId = partFacilityMap.get(partId);
            return facilityId !== undefined && selectedFacilities.includes(facilityId);
        });
    const activeResponsibilityFacilityId = responsibilityFacilityId
        && selectedFacilities.includes(responsibilityFacilityId)
        ? responsibilityFacilityId
        : selectedFacilities[0] ?? null;
    const activeResponsibilityQuery = activeResponsibilityFacilityId
        ? responsibilityQueryByFacility.get(activeResponsibilityFacilityId)
        : undefined;
    const hasResponsibilityFetchInFlight = responsibilityQueries.some((query) => query.isFetching);
    const failedResponsibilityQueries = responsibilityQueries.filter(
        (query) => query.isError && !query.isFetching,
    );

    const createMutation = useMutation({
        mutationFn: (d: any) => personnelAPI.create(d),
        onSuccess: (response: any) => {
            queryClient.invalidateQueries({ queryKey: queryKeys.personnel.all() });
            const data = response?.data;
            if (data?.password) {
                setCreatedCredentials({
                    name: data.name || '',
                    username: data.username || '',
                    password: data.password,
                    email: data.email || '',
                });
            } else {
                toast.success(i18t('personnel.verificationEmailSent'), { duration: 5000 });
            }
            closeModal();
        },
        onError: (err: any) => toast.error(err.response?.data?.error || i18t('common.couldNotAdd'))
    });

    const updateMutation = useMutation({
        mutationFn: ({ id, data }: { id: string; data: any }) => personnelAPI.update(id, data),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.personnel.all() });
            toast.success(i18t('common.updated'));
            closeModal();
        },
        onError: (error: any) => toast.error(error.response?.data?.error || i18t('common.couldNotUpdate'))
    });

    const deleteMutation = useMutation({
        mutationFn: (id: string) => personnelAPI.delete(id),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.personnel.all() });
            toast.success(i18t('common.deleted'));
            setDeleteId(null);
        },
        onError: (error: any) => toast.error(error.response?.data?.error || i18t('common.couldNotDelete'))
    });

    const resetPasswordMutation = useMutation({
        mutationFn: (id: string) => personnelAPI.resetPassword(id),
        onSuccess: (response: any, personId: string) => {
            const newPassword = response?.data?.password;
            if (newPassword) {
                const person = personnel.find((p: any) => p.id === personId);
                setCreatedCredentials({
                    name: person?.name || '',
                    username: person?.username || person?.email || '',
                    password: newPassword,
                    email: person?.email || '',
                });
            } else {
                toast.success(i18t('personnel.passwordResetSent'), { duration: 5000 });
            }
        },
        onError: (error: any) => toast.error(error.response?.data?.error || i18t('personnel.resetPasswordFailed'))
    });

    const bulkDeleteMutation = useMutation({
        mutationFn: (ids: string[]) => personnelAPI.bulkDelete(ids),
        onSuccess: (_, ids) => {
            queryClient.invalidateQueries({ queryKey: queryKeys.personnel.all() });
            toast.success(i18t('undo.itemsDeleted', { count: ids.length }));
            selection.clearSelection();
            setPendingDeleteIds([]);
        },
        onError: (error: any) => {
            toast.error(error.response?.data?.error || i18t('bulkActions.deleteFailed'));
            setPendingDeleteIds([]);
        }
    });

    const resendConfirmationMutation = useMutation({
        mutationFn: (id: string) => personnelAPI.resendConfirmation(id),
        onSuccess: () => toast.success(i18t('personnel.resendSuccess')),
        onError: (error: any) => toast.error(error.response?.data?.error || i18t('common.operationFailed'))
    });

    const approveMutation = useMutation({
        mutationFn: (id: string) => personnelAPI.approve(id),
        onSuccess: (response: any, personId: string) => {
            queryClient.invalidateQueries({ queryKey: queryKeys.personnel.all() });
            const newPassword = response?.data?.password;
            if (newPassword) {
                const person = personnel.find((p: any) => p.id === personId);
                setCreatedCredentials({
                    name: person?.name || '',
                    username: person?.username || person?.email || '',
                    password: newPassword,
                    email: person?.email || '',
                });
            }
            toast.success(i18t('personnel.approvedSuccess'));
        },
        onError: (error: any) => toast.error(error.response?.data?.error || i18t('personnel.approveFailed'))
    });

    const handleBulkDelete = () => {
        if (!canManageTenantAccounts || selection.selectedIds.length === 0) return;

        const idsToDelete = [...selection.selectedIds];
        setPendingDeleteIds(idsToDelete);
        setBulkDeleteOpen(false);

        showUndo({
            message: i18t('undo.willBeDeleted', { count: idsToDelete.length }),
            duration: 5000,
            onUndo: async () => {
                // Restore from pending state
                setPendingDeleteIds([]);
                toast.success(i18t('undo.deleteCancelled'));
            },
            onConfirm: async () => {
                // The undo timer may outlive a live role demotion. Re-check the
                // current store instead of trusting the capability at click time.
                if (!isAdmin(useAuthStore.getState().user)) {
                    setPendingDeleteIds([]);
                    return;
                }
                bulkDeleteMutation.mutate(idsToDelete);
            }
        });
    };

    const openModal = useCallback((person?: any) => {
        if (person) {
            setEditing(person);
            reset({
                name: person.name,
                email: person.email,
                rankId: person.rankId || '',
                role: (person.role as any) || 'TECHNICIAN',
                partIds: (person.partAssignments || [])
                    .map((assignment: any) => assignment.partId || assignment.part?.id)
                    .filter(Boolean),
            });
            const fIds = (person.facilityAssignments || []).map((fa: any) => fa.facilityId || fa.facility?.id).filter(Boolean);
            const pIds = (person.partAssignments || []).map((assignment: any) => assignment.partId || assignment.part?.id).filter(Boolean);
            setSelectedFacilities(fIds);
            setSelectedPartIds(pIds);
            setResponsibilityFacilityId(fIds[0] ?? null);
        } else {
            resetModalForm();
        }
        openModalState();
    }, [openModalState, reset, resetModalForm]);

    const closeDeleteDialog = useCallback(() => setDeleteId(null), []);
    const closeBulkDeleteDialog = useCallback(() => setBulkDeleteOpen(false), []);
    const closeCredentialsModal = useCallback(() => setCreatedCredentials(null), []);

    const onSubmit = (d: PersonnelForm) => {
        if (!responsibilitySelectionValid) return;

        if (editing) {
            const payload = canManageTenantAccounts
                ? {
                    name: d.name,
                    email: d.email,
                    rankId: d.rankId || undefined,
                    role: d.role || 'TECHNICIAN',
                    facilityIds: selectedFacilities,
                    partIds: selectedPartIds,
                }
                : {
                    name: d.name,
                    facilityIds: selectedFacilities,
                    partIds: selectedPartIds,
                };
            updateMutation.mutate({ id: editing.id, data: payload });
            return;
        }

        // Create is a tenant-account lifecycle operation. The button and
        // deep-link are hidden for rank managers, and this guard keeps the
        // mutation fail-closed if the form is ever opened by stale UI state.
        if (!canManageTenantAccounts) return;
        createMutation.mutate({
            name: d.name,
            email: d.email,
            rankId: d.rankId || undefined,
            role: d.role || 'TECHNICIAN',
            facilityIds: selectedFacilities,
            partIds: selectedPartIds,
        });
    };

    const toggleFacility = (fId: string) => {
        if (selectedFacilities.includes(fId)) {
            const facilityQuery = responsibilityQueryByFacility.get(fId);
            if (!facilityQuery?.isSuccess || facilityQuery.isFetching) return;
            const removedPartIds = new Set(
                ((facilityQuery.data?.data ?? []) as ResponsibilityPart[]).map((part) => part.id),
            );
            setSelectedPartIds((current) => current.filter((partId) => !removedPartIds.has(partId)));
            setSelectedFacilities((current) => current.filter((id) => id !== fId));
            setResponsibilityFacilityId((current) => current === fId ? null : current);
            return;
        }

        setSelectedFacilities((current) => [...current, fId]);
        setResponsibilityFacilityId((current) => current ?? fId);
    };

    const togglePart = (partId: string) => {
        if (!partFacilityMap.has(partId)) return;
        setSelectedPartIds((current) => current.includes(partId)
            ? current.filter((id) => id !== partId)
            : [...current, partId]);
    };

    const personnel = (personnelData?.data || []).filter((p: any) => {
        if (!search) return true;
        const q = search.toLowerCase();
        return p.name?.toLowerCase().includes(q) || p.email?.toLowerCase().includes(q);
    });

    const ranks = ((ranksData?.data || []) as any[]).sort((a: any, b: any) => a.level - b.level);
    const facilities = facilitiesData?.data || [];

    const getRankName = (person: any) => {
        if (person.rank?.name) return person.rank.name;
        if (person.rankId) {
            const r = ranks.find((r: any) => r.id === person.rankId);
            return r?.name || '-';
        }
        return '-';
    };

    return (
        <div className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div>
                    <div className="flex items-center gap-2">
                        <h1 className="page-title">{i18t('personnel.title')}</h1>
                        <HintButton hint={i18t("personnel.hint", { facility: t.facility.toLowerCase(), role: i18t("roles.SUPER_ADMIN") })} />
                    </div>
                    <p className="page-subtitle">{i18t('personnel.subtitle')}</p>
                </div>
                {canManageTenantAccounts && (
                    <>
                        <button
                            onClick={() => selection.setSelectionMode(!selection.isSelectionMode)}
                            className={cn(
                                'btn-outline text-sm flex items-center gap-2',
                                selection.isSelectionMode && 'bg-n-accent/10 border-n-accent/30'
                            )}
                        >
                            {selection.isSelectionMode ? (
                                <><CheckSquare size={16} /> {i18t('bulkActions.exitSelection')}</>
                            ) : (
                                <><Square size={16} /> {i18t('bulkActions.selectMultiple')}</>
                            )}
                        </button>
                        <button className="btn-primary" onClick={() => openModal()}>
                            <Plus size={16} className="mr-2" /> {i18t('personnel.create')}
                        </button>
                    </>
                )}
            </div>

            {/* Search */}
            <SearchInput value={search} onChange={setSearch} placeholder={i18t('personnel.searchPlaceholder')} />

            {/* Hint */}
            <p className="text-xs text-n-muted">
                💡 {i18t('personnel.tipDoubleClick')}
            </p>

            {/* List */}
            {isLoading ? (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {[1, 2, 3].map(i => (
                        <div key={i} className="h-48 skeleton rounded-lg" />
                    ))}
                </div>
            ) : personnel.length === 0 ? (
                <div className="card flex flex-col items-center py-16">
                    <div className="p-4 rounded-lg bg-n-panel-alt mb-4">
                        <Users size={32} className="text-n-muted" />
                    </div>
                    <p className="text-base font-semibold text-n-text">{i18t('personnel.noPersonnel')}</p>
                    <p className="text-sm text-n-muted mt-1">{i18t('personnel.startAdding')}</p>
                </div>
            ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-4">
                {personnel.map((person: any) => {
                    const isPendingDelete = pendingDeleteIds.includes(person.id);
                    const cardClasses = cn(
                        "card group hover:shadow-panel-hover transition-all duration-200 ease-maritime relative",
                        isPendingDelete && "opacity-50 grayscale"
                    );
                    return (
                        <div key={person.id} className={cardClasses}>
                            {isPendingDelete && (
                                <div className="absolute inset-0 flex items-center justify-center z-10">
                                    <span className="text-xs text-n-crit bg-n-crit/20 px-2 py-1 rounded font-medium">
                                        {i18t('undo.deleting')}
                                    </span>
                                </div>
                            )}
                            <div className="flex items-start justify-between">
                                <div className="flex items-center gap-3">
                                    {canManageTenantAccounts && selection.isSelectionMode && (
                                        <button
                                            onClick={() => !isPendingDelete && selection.toggleSelection(person.id)}
                                            disabled={isPendingDelete}
                                            className={cn(
                                                'p-1 rounded-md transition-colors',
                                                selection.isSelected(person.id)
                                                    ? 'bg-n-accent text-n-accent-contrast'
                                                    : 'bg-n-panel-alt text-n-muted hover:text-n-text',
                                                isPendingDelete && 'opacity-50 cursor-not-allowed'
                                            )}
                                        >
                                            {selection.isSelected(person.id) ? <CheckSquare size={18} /> : <Square size={18} />}
                                        </button>
                                    )}
                                    <div className="w-10 h-10 rounded-full bg-n-accent/10 flex items-center justify-center text-n-accent-light font-bold text-sm">
                                        {person.name?.charAt(0)?.toUpperCase() || '?'}
                                    </div>
                                    <div className="min-w-0 flex-1">
                                        <InlineEdit
                                            value={person.name}
                                            onSave={async (val) => {
                                                await personnelAPI.inlineUpdate(person.id, 'name', val);
                                                queryClient.invalidateQueries({ queryKey: queryKeys.personnel.all() });
                                                toast.success(i18t('common.updated'));
                                            }}
                                            className="font-medium"
                                            disabled={isPendingDelete}
                                        />
                                        <p className="text-xs text-n-muted font-mono">{person.username || person.email}</p>
                                    </div>
                                </div>
                                <div className="flex flex-wrap items-center justify-end gap-1">
                                    {person.status === 'PENDING' && (
                                        <span className="px-1.5 py-0.5 text-[10px] font-medium bg-n-warn/15 text-n-warn rounded-md flex items-center gap-1">
                                            <Clock size={10} /> {i18t('personnel.pending')}
                                        </span>
                                    )}
                                    {(person.status === 'APPROVED' || person.status === 'ACTIVE') && (
                                        <span className="px-1.5 py-0.5 text-[10px] font-medium bg-n-ok/15 text-n-ok rounded-md flex items-center gap-1">
                                            <Check size={10} /> {i18t('personnel.active')}
                                        </span>
                                    )}
                                    {person.emailVerified === false && (
                                        <span className="px-1.5 py-0.5 text-[10px] font-medium bg-n-warn/15 text-n-warn rounded-md">
                                            {i18t('personnel.unverified')}
                                        </span>
                                    )}
                                    <button onClick={() => !isPendingDelete && openModal(person)} disabled={isPendingDelete} className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-[var(--n-radius-btn)] text-n-muted transition-colors duration-150 hover:bg-n-panel-alt hover:text-n-text-sub disabled:cursor-not-allowed disabled:opacity-50 [@media(pointer:coarse)]:w-auto [@media(pointer:coarse)]:px-3" aria-label={`${i18t('common.edit')}: ${person.name}`}>
                                        <Edit className="w-4 h-4" />
                                        <span className="hidden text-xs font-medium [@media(pointer:coarse)]:inline">{i18t('common.edit')}</span>
                                    </button>
                                    {canManageTenantAccounts && (
                                        <button onClick={() => !isPendingDelete && setDeleteId(person.id)} disabled={isPendingDelete} className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-[var(--n-radius-btn)] text-n-muted transition-colors duration-150 hover:bg-n-crit/10 hover:text-n-crit disabled:cursor-not-allowed disabled:opacity-50" aria-label={`${i18t('common.delete')}: ${person.name}`}>
                                            <Trash2 className="w-4 h-4" />
                                        </button>
                                    )}
                                </div>
                            </div>

                            <div className="mt-3 space-y-2">
                                <div className="flex items-center gap-2">
                                    <Shield className="w-3.5 h-3.5 text-n-muted" />
                                    <span className="text-sm text-n-text-sub">{getRankName(person)}</span>
                                    {(person.rank?.canApprove) && (
                                        <span className="badge badge-success text-xs">{i18t('personnel.approvalAuthorized')}</span>
                                    )}
                                </div>
                                <div className="flex items-center gap-2">
                                    <Building2 className="w-3.5 h-3.5 text-n-muted" />
                                    <div className="flex flex-wrap gap-1">
                                        {(person.facilityAssignments || []).length > 0 ?
                                            (person.facilityAssignments || []).slice(0, 3).map((fa: any) => (
                                                <span key={fa.facilityId || fa.facility?.id} className="badge badge-info text-xs">
                                                    {fa.facility?.name || t.facility}
                                                </span>
                                            ))
                                            : <span className="text-xs text-n-muted">{i18t('personnel.facilityAssignmentsUnassigned')}</span>
                                        }
                                        {(person.facilityAssignments || []).length > 3 && (
                                            <span className="text-xs text-n-muted">+{(person.facilityAssignments || []).length - 3}</span>
                                        )}
                                    </div>
                                </div>
                                <div className="flex items-center gap-2 text-xs text-n-muted">
                                    <span className={`badge ${person.role === 'ADMIN' || person.role === 'SUPER_ADMIN' ? 'badge-danger' : 'badge-info'} text-xs`}>
                                        {i18t(`roles.${person.role}`)}
                                    </span>
                                </div>
                            </div>

                            {canManageTenantAccounts && (
                                <div className="mt-3 pt-3 border-t border-n-border space-y-2">
                                    <button
                                        onClick={() => resetPasswordMutation.mutate(person.id)}
                                        disabled={resetPasswordMutation.isPending || isPendingDelete}
                                        className="text-xs text-n-muted hover:text-n-accent-light flex items-center gap-1 transition-colors duration-200 ease-maritime disabled:opacity-50 disabled:cursor-not-allowed"
                                    >
                                        <KeyRound className="w-3 h-3" /> {i18t('personnel.resetPassword')}
                                    </button>
                                    {person.status === 'PENDING' && (
                                        <button
                                            onClick={() => approveMutation.mutate(person.id)}
                                            disabled={approveMutation.isPending || isPendingDelete}
                                            className="text-xs text-n-ok hover:text-n-ok/80 font-medium flex items-center gap-1 transition-colors duration-200 ease-maritime disabled:opacity-50 disabled:cursor-not-allowed"
                                        >
                                            <Check className="w-3 h-3" /> {i18t('personnel.approve')}
                                        </button>
                                    )}
                                    {person.status === 'PENDING' && (
                                        <button
                                            onClick={() => resendConfirmationMutation.mutate(person.id)}
                                            disabled={resendConfirmationMutation.isPending || isPendingDelete}
                                            className="text-xs text-n-muted hover:text-n-accent-light flex items-center gap-1 transition-colors duration-200 ease-maritime disabled:opacity-50 disabled:cursor-not-allowed"
                                        >
                                            <Mail className="w-3 h-3" /> {i18t('personnel.resendConfirmation')}
                                        </button>
                                    )}
                                </div>
                            )}
                        </div>
                    );
                })}
            </div>
            )}

            {/* Create/Edit Modal */}
            <Modal isOpen={isModalOpen} onClose={closeModal} title={editing ? i18t('personnel.editPersonnel') : i18t('personnel.newPersonnel')} size="md">
                <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
                    <div>
                        <label className="label">{i18t('personnel.fullName')} *</label>
                        <input {...register('name', { required: true })} className="input" placeholder={i18t('register.fullNamePlaceholder')} />
                    </div>
                    {canManageTenantAccounts && (
                        <>
                            <div>
                                <label className="label">{i18t('common.email')} *</label>
                                <input type="email" {...register('email', { required: true })} className="input" placeholder="user@example.com" />
                                {!editing && <p className="text-xs text-n-muted mt-1">{i18t('personnel.confirmationEmailNotice')}</p>}
                            </div>
                            {/* Role (RBAC) */}
                            <div>
                                <label className="label">{i18t('personnel.role')} *</label>
                                <select
                                    {...register('role', { required: true })}
                                    className="input"
                                    defaultValue="TECHNICIAN"
                                >
                                    <option value="ADMIN">{i18t('personnel.roleADMIN')}</option>
                                    <option value="MANAGER">{i18t('personnel.roleMANAGER')}</option>
                                    <option value="TECHNICIAN">{i18t('personnel.roleTECHNICIAN')}</option>
                                    <option value="VIEWER">{i18t('personnel.roleVIEWER')}</option>
                                    <option value="REQUESTER">{i18t('personnel.roleREQUESTER')}</option>
                                </select>
                                <p className="text-xs text-n-muted mt-1">{i18t('personnel.roleHint')}</p>
                            </div>

                            {/* Rank Selection - Grid Cards */}
                            <div>
                                <label className="label">{i18t('personnel.rank')}</label>
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-48 overflow-y-auto p-1">
                                    {ranks.map((rank: any) => {
                                        const isSelected = selectedRankId === rank.id;
                                        return (
                                            <button
                                                key={rank.id}
                                                type="button"
                                                onClick={() => setValue('rankId', rank.id)}
                                                className={cn(
                                                    'flex items-center gap-3 p-3 rounded-lg text-left transition-all',
                                                    'border border-[rgb(var(--n-border))]/50',
                                                    isSelected
                                                        ? 'bg-[rgb(var(--n-accent))]/10 border-[rgb(var(--n-accent))]/50 ring-1 ring-[rgb(var(--n-accent))]/30'
                                                        : 'bg-[rgb(var(--n-panel-alt))]/50 hover:bg-[rgb(var(--n-panel-alt))]'
                                                )}
                                            >
                                                <div className={cn(
                                                    'p-2 rounded-lg flex-shrink-0',
                                                    isSelected ? 'bg-[rgb(var(--n-accent))]/20' : 'bg-[rgb(var(--n-panel))]'
                                                )}>
                                                    <Shield size={18} className={isSelected ? 'text-[rgb(var(--n-accent))]' : 'text-[rgb(var(--n-muted))]'} />
                                                </div>
                                                <div className="flex-1 min-w-0">
                                                    <p className={cn(
                                                        'font-medium text-sm truncate',
                                                        isSelected ? 'text-[rgb(var(--n-accent))]' : 'text-[rgb(var(--n-text-0))]'
                                                    )}>
                                                        {rank.name}
                                                    </p>
                                                    <p className="text-xs text-[rgb(var(--n-muted))]">
                                                        {i18t('personnel.level')} {rank.level}
                                                        {rank.permissions?.length > 0 && ` · ${rank.permissions.length} ${i18t('personnel.permissions')}`}
                                                    </p>
                                                </div>
                                                {isSelected && <Check size={16} className="text-[rgb(var(--n-accent))] flex-shrink-0" />}
                                            </button>
                                        );
                                    })}
                                    {ranks.length === 0 && (
                                        <p className="text-xs text-n-muted col-span-2 py-4 text-center">{i18t('personnel.noRanksDefined')}</p>
                                    )}
                                </div>
                            </div>
                        </>
                    )}

                    <div>
                        <label className="label">{i18t('personnel.facilityAssignments')}</label>
                        <div className="grid grid-cols-2 gap-2 max-h-40 overflow-y-auto border border-n-border rounded-lg p-3">
                            {facilities.map((f: any) => (
                                <label key={f.id} className="flex items-center gap-2 text-sm cursor-pointer hover:bg-n-panel-alt p-1 rounded-md transition-colors duration-200 ease-maritime">
                                    <input
                                        type="checkbox"
                                        checked={selectedFacilities.includes(f.id)}
                                        onChange={() => toggleFacility(f.id)}
                                        disabled={selectedFacilities.includes(f.id)
                                            && (!responsibilityQueryByFacility.get(f.id)?.isSuccess
                                                || responsibilityQueryByFacility.get(f.id)?.isFetching)}
                                        className="rounded"
                                    />
                                    <span className="text-n-text-sub">{f.name}</span>
                                </label>
                            ))}
                            {facilities.length === 0 && <p className="text-xs text-n-muted col-span-2">{i18t('personnel.noFacilityAdded')}</p>}
                        </div>
                    </div>
                    <section
                        data-testid="component-responsibilities"
                        className="min-w-0 overflow-hidden rounded-lg border border-n-border p-3"
                        aria-labelledby="component-responsibilities-title"
                    >
                        <h3 id="component-responsibilities-title" className="text-sm font-medium text-n-text">
                            {i18t('personnel.componentResponsibilities')}
                        </h3>
                        <p className="mt-1 text-xs text-n-muted">{i18t('components.responsibilityHelp')}</p>
                        {selectedFacilities.length === 0 ? (
                            <p className="mt-3 text-sm text-n-muted">
                                {i18t('personnel.selectFacilityForResponsibilities')}
                            </p>
                        ) : (
                            <div className="mt-3 min-w-0 space-y-3">
                                {selectedFacilities.length > 1 && (
                                    <div
                                        role="group"
                                        aria-label={i18t('personnel.responsibilityFacility')}
                                        className="flex min-w-0 flex-wrap gap-2"
                                    >
                                        {selectedFacilities.map((facilityId) => {
                                            const facility = facilities.find((item: any) => item.id === facilityId);
                                            const selected = activeResponsibilityFacilityId === facilityId;
                                            return (
                                                <button
                                                    key={facilityId}
                                                    type="button"
                                                    onClick={() => setResponsibilityFacilityId(facilityId)}
                                                    aria-pressed={selected}
                                                    className={cn(
                                                        'min-h-11 max-w-full truncate rounded-lg border px-3 py-2 text-sm',
                                                        selected
                                                            ? 'border-n-accent bg-n-accent/10 text-n-accent-light'
                                                            : 'border-n-border text-n-text-sub hover:bg-n-panel-alt',
                                                    )}
                                                >
                                                    {facility?.name ?? facilityId}
                                                </button>
                                            );
                                        })}
                                    </div>
                                )}
                                {hasResponsibilityFetchInFlight && (
                                    <p className="text-sm text-n-muted" role="status">
                                        {i18t('personnel.responsibilitiesLoading')}
                                    </p>
                                )}
                                {failedResponsibilityQueries.length > 0 && (
                                    <div className="space-y-2" role="alert">
                                        <p className="text-sm text-n-crit">{i18t('personnel.responsibilitiesLoadFailed')}</p>
                                        <button
                                            type="button"
                                            onClick={() => {
                                                failedResponsibilityQueries.forEach((query) => {
                                                    void query.refetch();
                                                });
                                            }}
                                            className="btn-secondary min-h-11 text-sm"
                                        >
                                            {i18t('components.retry')}
                                        </button>
                                    </div>
                                )}
                                {activeResponsibilityQuery?.isSuccess && !activeResponsibilityQuery.isFetching && (
                                    ((activeResponsibilityQuery.data?.data ?? []) as ResponsibilityPart[]).length === 0 ? (
                                        <p className="text-sm text-n-muted">{i18t('personnel.noComponentsInFacility')}</p>
                                    ) : (
                                        <div className="grid min-w-0 grid-cols-1 gap-2">
                                            {((activeResponsibilityQuery.data?.data ?? []) as ResponsibilityPart[]).map((part) => (
                                                <label
                                                    key={part.id}
                                                    className="flex min-h-11 min-w-0 cursor-pointer items-center gap-2 rounded-md p-2 text-sm hover:bg-n-panel-alt"
                                                >
                                                    <input
                                                        type="checkbox"
                                                        checked={selectedPartIds.includes(part.id)}
                                                        onChange={() => togglePart(part.id)}
                                                        className="rounded"
                                                    />
                                                    <span className="min-w-0 break-words text-n-text-sub">{part.name}</span>
                                                </label>
                                            ))}
                                        </div>
                                    )
                                )}
                                {responsibilityDataResolved && !responsibilitySelectionValid && (
                                    <div className="space-y-2" role="alert">
                                        <p className="text-sm text-n-crit">
                                            {i18t('personnel.responsibilitiesInvalid')}
                                        </p>
                                        <button
                                            type="button"
                                            onClick={() => setSelectedPartIds((current) => current.filter(
                                                (partId) => partFacilityMap.has(partId),
                                            ))}
                                            className="btn-secondary min-h-11 text-sm"
                                        >
                                            {i18t('personnel.removeUnavailableResponsibilities')}
                                        </button>
                                    </div>
                                )}
                            </div>
                        )}
                    </section>
                    <div className="flex justify-end gap-3 pt-2">
                        <button type="button" onClick={closeModal} className="btn-secondary">{i18t('common.cancel')}</button>
                        <button
                            type="submit"
                            disabled={createMutation.isPending || updateMutation.isPending || !responsibilitySelectionValid}
                            className="btn-primary"
                        >
                            {(createMutation.isPending || updateMutation.isPending) ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : null}
                            {editing ? i18t('common.update') : i18t('common.add')}
                        </button>
                    </div>
                </form>
            </Modal>

            <ConfirmDialog
                isOpen={canManageTenantAccounts && !!deleteId}
                onClose={closeDeleteDialog}
                onConfirm={() => deleteId && deleteMutation.mutate(deleteId)}
                title={i18t('personnel.deletePersonnel')}
                message={i18t('personnel.deletePersonnelConfirm')}
                confirmText={i18t('common.delete')}
                isDestructive
            />

            <ConfirmDialog
                isOpen={canManageTenantAccounts && bulkDeleteOpen}
                onClose={closeBulkDeleteDialog}
                onConfirm={handleBulkDelete}
                title={i18t('bulkActions.deleteSelected')}
                message={i18t('bulkActions.confirmDelete', { count: selection.selectedIds.length })}
                confirmText={i18t('common.delete')}
                isDestructive
            />

            <CredentialsModal
                isOpen={!!createdCredentials}
                onClose={closeCredentialsModal}
                credentials={createdCredentials}
            />

            {/* Bulk Action Bar */}
            {canManageTenantAccounts && selection.hasSelection() && (
                <motion.div
                    initial={{ y: 50, opacity: 0 }}
                    animate={{ y: 0, opacity: 1 }}
                    exit={{ y: 50, opacity: 0 }}
                    className="fixed bottom-4 left-1/2 -translate-x-1/2 bg-n-panel border border-n-border rounded-card px-4 py-3 shadow-panel-hover flex items-center gap-4 z-40"
                >
                    <span className="text-sm text-n-muted">
                        {i18t('bulkActions.selected', { count: selection.selectedIds.length })}
                    </span>
                    <button
                        onClick={handleBulkDelete}
                        disabled={bulkDeleteMutation.isPending}
                        className="btn-crit text-sm py-1.5 px-3 flex items-center gap-2"
                    >
                        {bulkDeleteMutation.isPending ? <Loader2 className="w-3 h-3 animate-spin" /> : <Trash2 size={14} />}
                        {i18t('bulkActions.deleteSelected')}
                    </button>
                    <button
                        onClick={() => selection.clearSelection()}
                        className="text-n-muted hover:text-n-text text-sm"
                    >
                        {i18t('bulkActions.cancel')}
                    </button>
                </motion.div>
            )}
        </div>
    );
}
