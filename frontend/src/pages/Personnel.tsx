import { useState, useCallback, useEffect } from 'react';
import { useQuery, useQueries, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { personnelAPI, ranksAPI, facilitiesAPI, partsAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import {
    Users,
    PencilSimple as Edit,
    CircleNotch as Loader2,
    Shield,
    Buildings as Building2,
    Check,
} from '@phosphor-icons/react';
import toast from 'react-hot-toast';
import HintButton from '../components/HintButton';
import SearchInput from '../components/SearchInput';
import { useTerminology } from '../hooks/useTerminology';
import Modal from '../components/Modal';
import InlineEdit from '../components/InlineEdit';
import { useForm } from 'react-hook-form';
import { cn } from '../lib/utils';
import { useCreateQueryModal } from '../hooks/useCreateQueryModal';
import { useSubscription } from '../hooks/useSubscription';
import { createSupportMailto } from '../config/contact';
import { hasNoUserLimit } from '../config/subscriptionOffers';
import { foldForSearch, lowerCase } from '../lib/format';
import { canManagePersonnel, isTenantAdmin, useAuthStore } from '../store/authStore';
import { Link } from 'react-router-dom';
import { resolveIdentityLabel } from '../config/routeLabelRegistry';

interface PersonnelForm {
    name: string;
    rankId: string;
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
    const pageHeading = resolveIdentityLabel(
        'personnel',
        'heading',
        t,
        i18t,
    ) || t.personnel;
    const user = useAuthStore((state) => state.user);
    const canManageOperationalPersonnel = canManagePersonnel(user);
    const canManageTenantAccounts = isTenantAdmin(user);
    const subscription = useSubscription({ enabled: canManageTenantAccounts });
    const queryClient = useQueryClient();
    const [editing, setEditing] = useState<any>(null);
    const [search, setSearch] = useState('');
    const [selectedFacilities, setSelectedFacilities] = useState<string[]>([]);
    const [selectedPartIds, setSelectedPartIds] = useState<string[]>([]);
    const [responsibilityFacilityId, setResponsibilityFacilityId] = useState<string | null>(null);
    const { register, handleSubmit, reset, setValue, watch } = useForm<PersonnelForm>();
    const selectedRankId = watch('rankId');

    const resetModalForm = useCallback(() => {
        setEditing(null);
        setSelectedFacilities([]);
        setSelectedPartIds([]);
        setResponsibilityFacilityId(null);
        reset({ name: '', rankId: '', facilityIds: [], partIds: [] });
    }, [reset]);
    const {
        isOpen: isModalOpen,
        open: openModalState,
        close: closeModal,
    } = useCreateQueryModal({
        enabled: canManageOperationalPersonnel,
        onOpen: resetModalForm,
        onClose: resetModalForm,
    });
    useEffect(() => {
        if (!canManageOperationalPersonnel && isModalOpen) closeModal();
    }, [canManageOperationalPersonnel, closeModal, isModalOpen]);

    const { data: personnelData, isLoading } = useQuery({
        queryKey: queryKeys.personnel.all(),
        queryFn: () => personnelAPI.getAll()
    });

    const { data: ranksData } = useQuery({
        queryKey: queryKeys.ranks.all(),
        queryFn: () => ranksAPI.getAll(),
        enabled: canManageOperationalPersonnel,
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

    const updateMutation = useMutation({
        mutationFn: ({ id, data }: { id: string; data: any }) => personnelAPI.update(id, data),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.personnel.all() });
            toast.success(i18t('common.updated'));
            closeModal();
        },
        onError: (error: any) => toast.error(error.response?.data?.error || i18t('common.couldNotUpdate'))
    });

    const openModal = useCallback((person?: any) => {
        if (person) {
            setEditing(person);
            reset({
                name: person.name,
                rankId: person.rankId || '',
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

    const onSubmit = (d: PersonnelForm) => {
        if (!responsibilitySelectionValid) return;

        if (editing && canManageOperationalPersonnel) {
            updateMutation.mutate({
                id: editing.id,
                data: {
                    name: d.name,
                    rankId: d.rankId || undefined,
                    facilityIds: selectedFacilities,
                    partIds: selectedPartIds,
                },
            });
            return;
        }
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
        const q = foldForSearch(search.trim());
        return foldForSearch(p.name ?? '').includes(q) || foldForSearch(p.email ?? '').includes(q);
    });

    const ranks = ((ranksData?.data || []) as any[]).sort((a: any, b: any) => a.level - b.level);
    const facilities = facilitiesData?.data || [];

    const getRankName = (person: any) => {
        if (person.rank?.name) return person.rank.name;
        if (person.rankId) {
            const r = ranks.find((r: any) => r.id === person.rankId);
            if (r?.name) return r.name;
        }
        // No operational rank (e.g. tenant admins): show the account role instead of "-".
        return person.role ? i18t(`roles.${person.role}`) : '-';
    };

    const isTenantWide = (person: any) => person.role === 'ADMIN' || person.role === 'SUPER_ADMIN';
    const statusLabel = (person: any) => {
        if (person.status === 'PENDING') return i18t('personnel.statusPending');
        if (person.status === 'REJECTED') return i18t('personnel.statusRejected');
        return person.isActive === false ? i18t('personnel.statusInactive') : null;
    };

    const unavailableResponsibilitiesBlocker = responsibilityDataResolved
        && !responsibilitySelectionValid ? (
            <div className="mt-3 space-y-2" role="alert">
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
        ) : null;

    const activeUserCount = subscription.usage?.usage.activeUsers;
    const activeUserLimit = subscription.usage?.limits.maxUsers;
    // Fleet Pro and Enterprise store 999 users: show "no user limit", never "996 places available".
    const noUserLimit = typeof activeUserLimit === 'number' && hasNoUserLimit(activeUserLimit);
    const availableUserCount = typeof activeUserCount === 'number' && typeof activeUserLimit === 'number'
        ? Math.max(0, activeUserLimit - activeUserCount)
        : null;
    const capacityPercentage = typeof activeUserCount === 'number'
        && typeof activeUserLimit === 'number'
        && activeUserLimit > 0
        ? Math.min(100, Math.max(0, (activeUserCount / activeUserLimit) * 100))
        : 0;

    return (
        <div className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div>
                    <div className="flex items-center gap-2">
                        <h1 className="page-title">{pageHeading}</h1>
                        <HintButton hint={i18t("personnel.hint", { facility: lowerCase(t.facility), role: i18t("roles.SUPER_ADMIN") })} />
                    </div>
                    <p className="page-subtitle">{i18t('personnel.subtitle')}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                    {canManageTenantAccounts && (
                        <Link to="/access-management" className="btn-secondary min-h-11">
                            {i18t('accessManagement.title', 'Access Management')}
                        </Link>
                    )}
                </div>
            </div>

            {canManageTenantAccounts && (
                <section
                    className="card overflow-hidden p-0"
                    aria-label={i18t('personnel.capacity.title')}
                    aria-busy={subscription.isLoading || undefined}
                    role="region"
                >
                    <div className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6">
                        <div className="flex min-w-0 items-start gap-3">
                            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-n-accent/10 text-n-accent-light">
                                <Users size={22} aria-hidden="true" />
                            </div>
                            <div className="min-w-0">
                                <h2 className="font-semibold text-n-text">{i18t('personnel.capacity.title')}</h2>
                                {subscription.isLoading ? (
                                    <p className="mt-1 text-sm text-n-muted" role="status">{i18t('common.loading')}</p>
                                ) : subscription.isError || activeUserCount === undefined || activeUserLimit === undefined ? (
                                    <div className="mt-1 flex flex-wrap items-center gap-3">
                                        <p className="text-sm text-n-muted">{i18t('personnel.capacity.loadFailed')}</p>
                                        <button
                                            type="button"
                                            className="btn-ghost min-h-11 text-sm"
                                            onClick={() => { void subscription.refetch(); }}
                                        >
                                            {i18t('common.retry')}
                                        </button>
                                    </div>
                                ) : (
                                    <>
                                        <p className="mt-1 text-sm text-n-text-sub">
                                            {noUserLimit
                                                ? `${activeUserCount} · ${i18t('subscription.noUserLimit')}`
                                                : i18t('personnel.capacity.used', {
                                                    used: activeUserCount,
                                                    limit: activeUserLimit,
                                                })}
                                        </p>
                                        <p className="mt-1 text-xs text-n-muted">{i18t('personnel.capacity.description')}</p>
                                    </>
                                )}
                            </div>
                        </div>
                        {!subscription.isLoading
                            && !subscription.isError
                            && availableUserCount !== null
                            && activeUserLimit !== undefined && (
                            <div className="flex shrink-0 flex-wrap items-center gap-3 sm:justify-end">
                                <span className={`badge ${noUserLimit || availableUserCount > 0 ? 'badge-success' : 'badge-warning'}`}>
                                    {noUserLimit
                                        ? i18t('subscription.noUserLimit')
                                        : availableUserCount > 0
                                        ? i18t('personnel.capacity.available', { count: availableUserCount })
                                        : i18t('personnel.capacity.full')}
                                </span>
                                <a href={createSupportMailto(i18t('subscription.moreCapacitySubject'))} className="btn-secondary min-h-11 text-sm">
                                    {i18t('subscription.contactSupport')}
                                </a>
                            </div>
                        )}
                    </div>
                    {!subscription.isLoading
                        && !subscription.isError
                        && !noUserLimit
                        && activeUserCount !== undefined
                        && activeUserLimit !== undefined && (
                        <div
                            className="h-2 bg-n-panel-alt"
                            role="progressbar"
                            aria-label={i18t('personnel.capacity.title')}
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-valuenow={Math.round(capacityPercentage)}
                        >
                            <div
                                className={`h-full ${availableUserCount === 0 ? 'bg-n-warn' : 'bg-n-accent'}`}
                                style={{ width: `${capacityPercentage}%` }}
                            />
                        </div>
                    )}
                </section>
            )}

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
                    const cardClasses = "card group hover:shadow-panel-hover transition-all duration-200 ease-maritime relative";
                    return (
                        <div key={person.id} className={cardClasses}>
                            <div className="flex items-start justify-between">
                                <div className="flex items-center gap-3">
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
                                            disabled={!canManageOperationalPersonnel}
                                        />
                                        {canManageTenantAccounts && person.email && <p className="truncate text-xs text-n-muted">{person.email}</p>}
                                    </div>
                                </div>
                                <div className="flex flex-wrap items-center justify-end gap-1">
                                    {canManageOperationalPersonnel && (
                                        <button onClick={() => openModal(person)} className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-[var(--n-radius-btn)] text-n-muted transition-colors duration-150 hover:bg-n-panel-alt hover:text-n-text-sub [@media(pointer:coarse)]:w-auto [@media(pointer:coarse)]:px-3" aria-label={`${i18t('common.edit')}: ${person.name}`}>
                                            <Edit className="w-4 h-4" />
                                            <span className="hidden text-xs font-medium [@media(pointer:coarse)]:inline">{i18t('common.edit')}</span>
                                        </button>
                                    )}
                                </div>
                            </div>

                            <div className="mt-3 space-y-2">
                                <div className="flex items-center gap-2">
                                    <Shield className="w-3.5 h-3.5 text-n-muted" />
                                    <span className="text-sm text-n-text-sub">{getRankName(person)}</span>
                                    {canManageTenantAccounts && statusLabel(person) && (
                                        <span className="badge badge-warning text-xs">{statusLabel(person)}</span>
                                    )}
                                    {(person.rank?.canApprove) && (
                                        <span className="badge badge-success text-xs">{i18t('personnel.approvalAuthorized')}</span>
                                    )}
                                </div>
                                <div className="flex items-center gap-2">
                                    <Building2 className="w-3.5 h-3.5 text-n-muted" />
                                    <div className="flex flex-wrap gap-1">
                                        {isTenantWide(person) ? (
                                            <span className="text-xs text-n-muted">{i18t('personnel.allFacilities')}</span>
                                        ) : (person.facilityAssignments || []).length > 0 ?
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
                            </div>

                        </div>
                    );
                })}
            </div>
            )}

            {/* Operational edit modal. Account lifecycle controls live in Access Management. */}
            <Modal isOpen={isModalOpen && !!editing} onClose={closeModal} title={i18t('personnel.editPersonnel')} size="md">
                <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
                    <div>
                        <label className="label">{i18t('personnel.fullName')} *</label>
                        <input {...register('name', { required: true })} className="input" placeholder={i18t('register.fullNamePlaceholder')} />
                    </div>
                    {/* Operational rank — canonical tenant access role is managed in Access Management. */}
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
                                                    'flex items-center gap-3 p-3 rounded-lg text-start transition-all',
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
                            <>
                                <p className="mt-3 text-sm text-n-muted">
                                    {i18t('personnel.selectFacilityForResponsibilities')}
                                </p>
                                {unavailableResponsibilitiesBlocker}
                            </>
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
                                {unavailableResponsibilitiesBlocker}
                            </div>
                        )}
                    </section>
                    <div className="flex justify-end gap-3 pt-2">
                        <button type="button" onClick={closeModal} className="btn-secondary">{i18t('common.cancel')}</button>
                        <button
                            type="submit"
                            disabled={updateMutation.isPending || !responsibilitySelectionValid}
                            className="btn-primary"
                        >
                            {updateMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin me-2" /> : null}
                            {i18t('common.update')}
                        </button>
                    </div>
                </form>
            </Modal>

        </div>
    );
}
