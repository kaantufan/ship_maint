import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { maintenanceAPI, facilitiesAPI, systemsAPI, partsAPI, maintenanceTypesAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import { canApprove, canWriteWithPermission, isAdmin, useAuthStore } from '../store/authStore';
import { useTerminology } from '../hooks/useTerminology';
import { usePageClamp } from '../hooks/usePageClamp';
import { resolveIdentityLabel } from '../config/routeLabelRegistry';
import {
    Wrench,
    Plus,
    CircleNotch as Loader2,
    CheckCircle,
    XCircle,
    Eye,
    Trash as Trash2,
    Calendar,
    User,
    Clock,
    FileText,
    PencilSimple as Pencil,
} from '@phosphor-icons/react';
import toast from 'react-hot-toast';
import SearchInput from '../components/SearchInput';
import Modal from '../components/Modal';
import ConfirmDialog from '../components/ConfirmDialog';
import HintButton from '../components/HintButton';
import { useForm } from 'react-hook-form';
import { format } from 'date-fns';
import { getDateLocale } from '../lib/dateLocale';
import { motion } from 'framer-motion';
import StatusBadge from '../components/StatusBadge';
import PhotoUploader from '../components/PhotoUploader';
import { useCreateQueryModal } from '../hooks/useCreateQueryModal';
import { offlineMutationMessage } from '../db/offlinePolicy';
import { Tabs, TabsList, TabsTrigger } from '../components/ui/tabs';
import MaintenancePlanView from '../components/maintenance/MaintenancePlanView';
import EquipmentHistoryView from '../components/maintenance/EquipmentHistoryView';

// The menu entry opens the plan (what is due); the record log is the second tab.
const MAINTENANCE_VIEWS = ['plan', 'records', 'history'] as const;
type MaintenanceView = typeof MAINTENANCE_VIEWS[number];

interface MaintenanceForm {
    partId: string;
    performedDate: string;
    performedTime: string;
    workDescription: string;
    notes: string;
    maintenanceTypeId: string;
    runningHoursReading: string;
}

interface MaintenanceEditForm {
    performedDate: string;
    performedTime: string;
    workDescription: string;
    notes: string;
    maintenanceTypeId: string;
}

interface RejectForm {
    reviewComment: string;
}

export default function Maintenance() {
    const queryClient = useQueryClient();
    const { user } = useAuthStore();
    const t = useTerminology();
    const { t: i18t } = useTranslation();
    const pageHeading = resolveIdentityLabel(
        'maintenance',
        'heading',
        t,
        i18t,
    ) || t.maintenance;
    const canCreateMaintenance = canWriteWithPermission(user, 'MAINTENANCE_CREATE');
    const [isEditOpen, setIsEditOpen] = useState(false);
    const [editingRecord, setEditingRecord] = useState<any>(null);
    const [viewingRecord, setViewingRecord] = useState<any>(null);
    const [rejectRecordId, setRejectRecordId] = useState<string | null>(null);
    const [deleteId, setDeleteId] = useState<string | null>(null);
    const [statusFilter, setStatusFilter] = useState('');
    const [facilityFilter, setFacilityFilter] = useState('');
    const [search, setSearch] = useState('');
    const [page, setPage] = useState(1);
    const limit = 20;

    // `?record=<id>` deep link (Dashboard action center): open that record's detail once.
    const [searchParams, setSearchParams] = useSearchParams();
    const view: MaintenanceView = MAINTENANCE_VIEWS.find((value) => value === searchParams.get('view')) ?? 'plan';
    const changeView = (next: string) => setSearchParams(next === 'plan' ? {} : { view: next });
    const recordParam = searchParams.get('record');
    const { data: linkedRecord } = useQuery({
        queryKey: queryKeys.maintenance.all('detail', recordParam),
        queryFn: () => maintenanceAPI.getById(recordParam!),
        enabled: Boolean(recordParam),
        retry: false,
    });
    useEffect(() => {
        if (!recordParam || !linkedRecord?.data) return;
        setViewingRecord(linkedRecord.data);
        setSearchParams((prev) => {
            const next = new URLSearchParams(prev);
            next.delete('record');
            return next;
        }, { replace: true });
    }, [linkedRecord, recordParam, setSearchParams]);

    // For cascading selects in create form
    const [selectedFacilityId, setSelectedFacilityId] = useState('');
    const [selectedSystemId, setSelectedSystemId] = useState('');
    const [accessChangedLevel, setAccessChangedLevel] = useState<'systems' | 'parts' | null>(null);

    const { register, handleSubmit, reset, setValue, watch } = useForm<MaintenanceForm>();
    const {
        register: registerEdit,
        handleSubmit: handleSubmitEdit,
        reset: resetEdit,
        formState: { errors: editErrors }
    } = useForm<MaintenanceEditForm>();
    const {
        register: registerReject,
        handleSubmit: handleSubmitReject,
        reset: resetReject,
        formState: { errors: rejectErrors }
    } = useForm<RejectForm>();

    const watchedPartId = watch('partId');

    const resetCreateForm = useCallback(() => {
        setSelectedFacilityId('');
        setSelectedSystemId('');
        setAccessChangedLevel(null);
        reset();
    }, [reset]);
    const {
        isOpen: isCreateOpen,
        open: openCreate,
        close: closeCreate,
    } = useCreateQueryModal({
        enabled: canCreateMaintenance,
        onOpen: resetCreateForm,
        onClose: resetCreateForm,
    });

    useEffect(() => {
        setPage(1);
    }, [statusFilter, facilityFilter, search]);

    const { data: recordsData, isLoading } = useQuery({
        queryKey: queryKeys.maintenance.all(statusFilter, facilityFilter, search, page, limit),
        queryFn: () => {
            const params: any = { page, limit };
            if (statusFilter) params.status = statusFilter;
            if (facilityFilter) params.facilityId = facilityFilter;
            if (search.trim()) params.q = search.trim();
            return maintenanceAPI.getAll(params);
        },
        enabled: view === 'records',
    });

    const { data: facilitiesData } = useQuery({
        queryKey: queryKeys.facilities.all(),
        queryFn: () => facilitiesAPI.getAll()
    });

    const { data: maintenanceTypesData } = useQuery({
        queryKey: queryKeys.maintenance.types(),
        queryFn: () => maintenanceTypesAPI.getAll()
    });

    const systemsQuery = useQuery({
        queryKey: queryKeys.systems.byFacility(selectedFacilityId),
        queryFn: async () => {
            const response = await systemsAPI.getAll(selectedFacilityId);
            return response.data || [];
        },
        enabled: isCreateOpen && Boolean(selectedFacilityId),
        retry: false,
        staleTime: 0,
        refetchOnMount: 'always',
    });
    const selectedSystemIsInvalid = Boolean(selectedSystemId)
        && systemsQuery.isSuccess
        && !systemsQuery.isFetching
        && !systemsQuery.data?.some((system: any) => system.id === selectedSystemId);
    const parentScopeBlocked = systemsQuery.isFetching
        || systemsQuery.isError
        || selectedSystemIsInvalid
        || accessChangedLevel !== null;

    const partsQuery = useQuery({
        queryKey: queryKeys.parts.bySystem(selectedSystemId, selectedFacilityId),
        queryFn: async () => {
            const response = await partsAPI.getAll({ systemId: selectedSystemId });
            return response.data || [];
        },
        enabled: isCreateOpen && Boolean(selectedSystemId) && !parentScopeBlocked,
        retry: false,
        staleTime: 0,
        refetchOnMount: 'always',
    });
    const selectedPartIsInvalid = Boolean(watchedPartId)
        && partsQuery.isSuccess
        && !partsQuery.isFetching
        && !partsQuery.data?.some((part: any) => part.id === watchedPartId);
    const cascadeSubmissionBlocked = parentScopeBlocked
        || partsQuery.isFetching
        || partsQuery.isError
        || selectedPartIsInvalid;

    useEffect(() => {
        if (systemsQuery.isError && (systemsQuery.error as any)?.response?.status === 403) {
            setSelectedSystemId('');
            setValue('partId', '');
            setAccessChangedLevel('systems');
        }
    }, [setValue, systemsQuery.error, systemsQuery.isError]);

    useEffect(() => {
        if (partsQuery.isError && (partsQuery.error as any)?.response?.status === 403) {
            setSelectedSystemId('');
            setValue('partId', '');
            setAccessChangedLevel('parts');
        }
    }, [partsQuery.error, partsQuery.isError, setValue]);

    useEffect(() => {
        if (!systemsQuery.isSuccess || systemsQuery.isFetching || !selectedSystemId) return;
        if (!systemsQuery.data?.some((system: any) => system.id === selectedSystemId)) {
            setSelectedSystemId('');
            setValue('partId', '');
        }
    }, [selectedSystemId, setValue, systemsQuery.data, systemsQuery.isFetching, systemsQuery.isSuccess]);

    useEffect(() => {
        if (parentScopeBlocked || !partsQuery.isSuccess || partsQuery.isFetching || !watchedPartId) return;
        if (!partsQuery.data?.some((part: any) => part.id === watchedPartId)) {
            setValue('partId', '');
        }
    }, [parentScopeBlocked, partsQuery.data, partsQuery.isFetching, partsQuery.isSuccess, setValue, watchedPartId]);

    const createMutation = useMutation({
        mutationFn: (d: any) => maintenanceAPI.create(d),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.maintenance.all() });
            queryClient.invalidateQueries({ queryKey: queryKeys.dashboard.all() });
            toast.success(i18t('maintenance.recordCreated'));
            closeCreate();
        },
        onError: (error: any) => toast.error(offlineMutationMessage(error, (key, defaultValue) => i18t(key, defaultValue)) || error.response?.data?.error?.message || error.response?.data?.error || i18t('maintenance.createFailed'))
    });

    const updateMutation = useMutation({
        mutationFn: ({ id, payload }: { id: string; payload: any }) => maintenanceAPI.update(id, payload),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.maintenance.all() });
            queryClient.invalidateQueries({ queryKey: queryKeys.dashboard.all() });
            toast.success(i18t('maintenance.recordUpdated'));
            closeEdit();
        },
        onError: (error: any) => toast.error(offlineMutationMessage(error, (key, defaultValue) => i18t(key, defaultValue)) || error.response?.data?.error?.message || error.response?.data?.error || i18t('maintenance.updateFailed'))
    });

    const reviewMutation = useMutation({
        mutationFn: ({ id, status, comment }: { id: string; status: 'APPROVED' | 'REJECTED'; comment?: string }) =>
            maintenanceAPI.review(id, status, comment),
        onSuccess: (_result, { status }) => {
            queryClient.invalidateQueries({ queryKey: queryKeys.maintenance.all() });
            queryClient.invalidateQueries({ queryKey: queryKeys.dashboard.all() });
            toast.success(i18t(status === 'APPROVED' ? 'maintenance.recordApproved' : 'maintenance.recordRejected'));
            setViewingRecord(null);
            closeRejectModal();
        },
        onError: (error: any) => toast.error(offlineMutationMessage(error, (key, defaultValue) => i18t(key, defaultValue)) || error.response?.data?.error?.message || error.response?.data?.error || i18t('common.operationFailed'))
    });

    const deleteMutation = useMutation({
        mutationFn: (id: string) => maintenanceAPI.delete(id),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.maintenance.all() });
            toast.success(i18t('common.deleted'));
            setDeleteId(null);
        },
        onError: (error: any) => toast.error(offlineMutationMessage(error, (key, defaultValue) => i18t(key, defaultValue)) || error.response?.data?.error?.message || error.response?.data?.error || i18t('common.couldNotDelete'))
    });

    const openEdit = (record: any) => {
        setEditingRecord(record);
        resetEdit({
            performedDate: record.performedDate ? format(new Date(record.performedDate), 'yyyy-MM-dd') : '',
            performedTime: record.performedTime || '',
            workDescription: record.workDescription || '',
            notes: record.notes || '',
            maintenanceTypeId: record.maintenanceTypeId || ''
        });
        setIsEditOpen(true);
    };

    const closeEdit = () => {
        setIsEditOpen(false);
        setEditingRecord(null);
        resetEdit();
    };

    const openRejectModal = (recordId: string) => {
        setRejectRecordId(recordId);
        resetReject({ reviewComment: '' });
    };

    const closeRejectModal = () => {
        setRejectRecordId(null);
        resetReject();
    };

    // v7.3 B8: invalid create submits used to fail silently (RHF blocks onSubmit
    // but no error UI existed for the create form). Surface a toast instead.
    const onInvalidCreate = () => {
        toast.error(i18t('maintenance.missingRequiredFields', 'Please fill all required fields'));
    };

    const onSubmit = (d: MaintenanceForm) => {
        if (cascadeSubmissionBlocked) return;
        const payload: any = {
            partId: d.partId,
            performedDate: d.performedDate,
            workDescription: d.workDescription,
        };
        if (d.performedTime) payload.performedTime = d.performedTime;
        if (d.notes) payload.notes = d.notes;
        if (d.maintenanceTypeId) payload.maintenanceTypeId = d.maintenanceTypeId;
        if (d.runningHoursReading) payload.runningHoursReading = parseFloat(d.runningHoursReading);
        createMutation.mutate(payload);
    };

    const onSubmitEdit = (d: MaintenanceEditForm) => {
        if (!editingRecord?.id) return;
        const payload: any = {
            performedDate: d.performedDate,
            workDescription: d.workDescription,
        };
        if (d.performedTime) payload.performedTime = d.performedTime;
        if (d.notes) payload.notes = d.notes;
        if (d.maintenanceTypeId) payload.maintenanceTypeId = d.maintenanceTypeId;
        updateMutation.mutate({ id: editingRecord.id, payload });
    };

    const onSubmitReject = (d: RejectForm) => {
        if (!rejectRecordId) return;
        const comment = d.reviewComment?.trim();
        if (!comment) {
            toast.error(i18t('maintenance.rejectionNoteRequired'));
            return;
        }
        reviewMutation.mutate({ id: rejectRecordId, status: 'REJECTED', comment });
    };

    const canEditRecord = (record: any) => {
        if (!user) return false;
        if (record.status !== 'PENDING') return false;
        if (!record.createdAt) return false;
        const createdAt = new Date(record.createdAt);
        if (Number.isNaN(createdAt.getTime())) return false;
        const within24Hours = Date.now() - createdAt.getTime() <= 24 * 60 * 60 * 1000;
        if (!within24Hours) return false;
        const owner = record.performedById === user.id || record.performedBy?.id === user.id;
        return owner || isAdmin(user);
    };

    // Approved maintenance history is immutable; the API lets only SUPER_ADMIN delete it (REV-F-05).
    const canDeleteRecord = (record: { status: string }) => record.status !== 'APPROVED' || user?.role === 'SUPER_ADMIN';

    const records = recordsData?.data || [];
    const pagination = recordsData?.pagination;
    usePageClamp(page, setPage, pagination?.total, limit);

    const facilities = facilitiesData?.data || [];
    const maintenanceTypes = maintenanceTypesData?.data || [];
    const systems = systemsQuery.isFetching || systemsQuery.isError ? [] : systemsQuery.data || [];
    const parts = parentScopeBlocked || partsQuery.isFetching || partsQuery.isError ? [] : partsQuery.data || [];

    const statusCounts = {
        all: records.length,
        PENDING: records.filter((r: any) => r.status === 'PENDING').length,
        APPROVED: records.filter((r: any) => r.status === 'APPROVED').length,
        REJECTED: records.filter((r: any) => r.status === 'REJECTED').length,
    };

    return (
        <div className="space-y-6">
            {/* Page Header */}
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div>
                    <div className="flex items-center gap-2">
                        <h1 className="page-title">{pageHeading}</h1>
                        <HintButton hint={i18t('maintenance.hint')} />
                    </div>
                    <p className="page-subtitle">{i18t(view === 'plan' ? 'maintenancePlan.subtitle' : view === 'history' ? 'equipmentHistory.subtitle' : 'maintenance.subtitle')}</p>
                </div>
                {canCreateMaintenance && (
                    <motion.button
                        whileTap={{ scale: 0.98 }}
                        className="btn-primary min-h-11"
                        onClick={openCreate}
                    >
                        <Plus size={16} className="mr-2" /> {i18t('maintenance.create')}
                    </motion.button>
                )}
            </div>

            <Tabs value={view} onValueChange={changeView}>
                <TabsList aria-label={pageHeading}>
                    {MAINTENANCE_VIEWS.map((value) => (
                        <TabsTrigger key={value} value={value} className="min-h-11">{i18t(value === 'history' ? 'equipmentHistory.tab' : `maintenancePlan.tab.${value}`)}</TabsTrigger>
                    ))}
                </TabsList>
            </Tabs>

            {view === 'plan' && <MaintenancePlanView />}
            {view === 'history' && <EquipmentHistoryView />}

            {view === 'records' && <>
            {/* Filters Bar */}
            <div className="card p-4">
                <div className="flex flex-col md:flex-row gap-3">
                    <SearchInput value={search} onChange={setSearch} placeholder={i18t('maintenance.searchPlaceholder')} className="flex-1" debounceMs={300} />
                    <div className="flex flex-col gap-2 sm:flex-row">
                        <div className="relative w-full sm:w-auto">
                            <select
                                value={statusFilter}
                                onChange={e => setStatusFilter(e.target.value)}
                                className="select min-h-11 w-full sm:min-w-[160px]"
                                aria-label={i18t('maintenance.allStatuses')}
                            >
                                <option value="">{i18t('maintenance.allStatuses')} ({statusCounts.all})</option>
                                <option value="PENDING">{i18t('maintenance.pending')} ({statusCounts.PENDING})</option>
                                <option value="APPROVED">{i18t('maintenance.approved')} ({statusCounts.APPROVED})</option>
                                <option value="REJECTED">{i18t('maintenance.rejected')} ({statusCounts.REJECTED})</option>
                            </select>
                        </div>
                        <select
                            value={facilityFilter}
                            onChange={e => setFacilityFilter(e.target.value)}
                            className="select min-h-11 w-full sm:min-w-[160px]"
                            aria-label={`${i18t('common.all')} ${t.facilities}`}
                        >
                            <option value="">{`${i18t('common.all')} ${t.facilities}`}</option>
                            {facilities.map((f: any) => (
                                <option key={f.id} value={f.id}>{f.name}</option>
                            ))}
                        </select>
                    </div>
                </div>
            </div>

            {/* Records */}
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
                                <div className="h-6 w-20 skeleton rounded-lg" />
                            </div>
                        ))}
                    </div>
                </div>
            ) : records.length === 0 ? (
                <div className="card flex flex-col items-center py-16">
                    <div className="p-4 rounded-lg bg-n-panel-alt mb-4">
                        <Wrench size={32} className="text-n-muted" />
                    </div>
                    <p className="text-base font-semibold text-n-text">{i18t('maintenance.noRecords')}</p>
                    <p className="text-sm text-n-muted mt-1 mb-6">{i18t('maintenance.noRecordsDesc')}</p>
                    {canCreateMaintenance && (
                        <button className="btn-primary btn-sm" onClick={openCreate}>
                            <Plus size={14} className="mr-1.5" /> {i18t('maintenance.addFirstRecord')}
                        </button>
                    )}
                </div>
            ) : (
                <div className="card overflow-hidden">
                    <div className="overflow-x-auto">
                        <table className="w-full">
                            <thead>
                                <tr className="border-b border-n-border">
                                    <th scope="col" className="text-left px-5 py-3.5 text-xs font-semibold text-n-muted uppercase tracking-wider">{i18t('common.date')}</th>
                                    <th scope="col" className="text-left px-5 py-3.5 text-xs font-semibold text-n-muted uppercase tracking-wider">{t.facility} / {t.system}</th>
                                    <th scope="col" className="text-left px-5 py-3.5 text-xs font-semibold text-n-muted uppercase tracking-wider">{t.part}</th>
                                    <th scope="col" className="text-left px-5 py-3.5 text-xs font-semibold text-n-muted uppercase tracking-wider">{i18t('maintenance.operation')}</th>
                                    <th scope="col" className="text-left px-5 py-3.5 text-xs font-semibold text-n-muted uppercase tracking-wider">{i18t('maintenance.performedBy')}</th>
                                    <th scope="col" className="text-center px-5 py-3.5 text-xs font-semibold text-n-muted uppercase tracking-wider">{i18t('common.status')}</th>
                                    <th scope="col" className="text-right px-5 py-3.5 text-xs font-semibold text-n-muted uppercase tracking-wider"></th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-n-border/50">
                                {records.map((record: any, i: number) => (
                                    <motion.tr
                                        key={record.id}
                                        initial={{ opacity: 0 }}
                                        animate={{ opacity: 1 }}
                                        transition={{ delay: i * 0.02 }}
                                        className="group hover:bg-[rgb(var(--n-accent)/0.09)] transition-colors duration-200 ease-maritime"
                                    >
                                        <td className="px-5 py-3.5 text-sm whitespace-nowrap">
                                            <div className="flex items-center gap-2 text-n-text">
                                                <Calendar size={14} className="text-n-muted" />
                                                {record.performedDate && format(new Date(record.performedDate), 'dd MMM yyyy', { locale: getDateLocale() })}
                                            </div>
                                        </td>
                                        <td className="px-5 py-3.5">
                                            <div className="text-sm font-medium text-n-text">
                                                {record.part?.system?.facility?.name || '-'}
                                            </div>
                                            <div className="text-xs text-n-muted mt-0.5">
                                                {record.part?.system?.name || '-'}
                                            </div>
                                        </td>
                                        <td className="px-5 py-3.5 text-sm font-medium text-n-text">
                                            {record.part?.name || '-'}
                                        </td>
                                        <td className="px-5 py-3.5 text-sm text-n-muted max-w-[200px] truncate">
                                            {record.workDescription}
                                        </td>
                                        <td className="px-5 py-3.5">
                                            <div className="flex items-center gap-2 text-sm text-n-muted">
                                                <div className="w-6 h-6 rounded-full bg-n-panel-alt flex items-center justify-center text-[10px] font-bold text-n-text-sub">
                                                    {record.performedBy?.name?.charAt(0) || '?'}
                                                </div>
                                                {record.performedBy?.name || '-'}
                                            </div>
                                        </td>
                                        <td className="px-5 py-3.5 text-center">
                                            <StatusBadge status={record.status} />
                                        </td>
                                        <td className="px-5 py-3.5">
                                            <div className="flex justify-end gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity duration-200 ease-maritime">
                                                <button
                                                    onClick={() => setViewingRecord(record)}
                                                    className="p-2 rounded-lg text-n-muted hover:text-n-text-sub hover:bg-n-panel-alt transition-colors duration-200 ease-maritime"
                                                    title={i18t('common.details')}
                                                >
                                                    <Eye size={15} />
                                                </button>
                                                {canEditRecord(record) && (
                                                    <button
                                                        onClick={() => openEdit(record)}
                                                        className="p-2 rounded-lg text-n-muted hover:text-n-accent-light hover:bg-n-accent/10 transition-colors duration-200 ease-maritime"
                                                        title={i18t('common.edit')}
                                                    >
                                                        <Pencil size={15} />
                                                    </button>
                                                )}
                                                {canDeleteRecord(record) && (
                                                    <button
                                                        onClick={() => setDeleteId(record.id)}
                                                        className="p-2 rounded-lg text-n-muted hover:text-n-crit hover:bg-n-crit/10 transition-colors duration-200 ease-maritime"
                                                        title={i18t('common.delete')}
                                                    >
                                                        <Trash2 size={15} />
                                                    </button>
                                                )}
                                            </div>
                                        </td>
                                    </motion.tr>
                                ))}
                            </tbody>
                        </table>
                    </div>

                    <div className="px-5 py-3 border-t border-n-border flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                        <p className="text-xs text-n-muted">
                            {pagination
                                ? `${i18t('common.page')} ${pagination.page} / ${Math.max(pagination.pages, 1)} • ${i18t('common.total')} ${pagination.total} ${i18t('common.records')}`
                                : `${i18t('common.total')} ${records.length} ${i18t('common.records')}`}
                        </p>
                        <div className="flex items-center gap-2">
                            <button
                                className="btn-secondary text-xs px-3 py-1.5"
                                onClick={() => setPage((prev) => Math.max(1, prev - 1))}
                                disabled={!pagination || pagination.page <= 1}
                            >
                                {i18t('common.previous')}
                            </button>
                            <button
                                className="btn-secondary text-xs px-3 py-1.5"
                                onClick={() => setPage((prev) => prev + 1)}
                                disabled={!pagination || pagination.page >= pagination.pages}
                            >
                                {i18t('common.next')}
                            </button>
                        </div>
                    </div>
                </div>
            )}
            </>}

            {/* Create Modal */}
            <Modal isOpen={canCreateMaintenance && isCreateOpen} onClose={closeCreate} title={i18t('maintenance.newMaintenanceRecord')} size="lg">
                <form onSubmit={handleSubmit(onSubmit, onInvalidCreate)} className="space-y-5">
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                        <div>
                            <label className="label" htmlFor="maintenance-facility">{t.facility} *</label>
                            <select
                                id="maintenance-facility"
                                className="select"
                                value={selectedFacilityId}
                                onChange={e => {
                                    setSelectedFacilityId(e.target.value);
                                    setSelectedSystemId('');
                                    setValue('partId', '');
                                    setAccessChangedLevel(null);
                                }}
                            >
                                <option value="">{i18t('common.select')}</option>
                                {facilities.map((f: any) => <option key={f.id} value={f.id}>{f.name}</option>)}
                            </select>
                        </div>
                        <div>
                            <label className="label" htmlFor="maintenance-system">{t.system} *</label>
                            <select
                                id="maintenance-system"
                                className="select"
                                value={selectedSystemId}
                                onChange={e => {
                                    setSelectedSystemId(e.target.value);
                                    setValue('partId', '');
                                    setAccessChangedLevel(null);
                                }}
                                disabled={!selectedFacilityId || systemsQuery.isFetching || systemsQuery.isError}
                            >
                                <option value="">
                                    {!selectedFacilityId ? i18t('components.selectFacilityFirst') : i18t('common.select')}
                                </option>
                                {systems.map((s: any) => <option key={s.id} value={s.id}>{s.name}</option>)}
                            </select>
                            {selectedFacilityId && systemsQuery.isFetching && <p className="text-xs text-n-muted mt-1" role="status">{i18t('components.systemsLoading')}</p>}
                            {selectedFacilityId && systemsQuery.isSuccess && !systemsQuery.isFetching && systems.length === 0 && <p className="text-xs text-n-muted mt-1">{i18t('components.systemsEmpty')}</p>}
                            {systemsQuery.isError && (
                                <div className="mt-1 flex items-center gap-2">
                                    <p className="text-xs text-n-crit">{accessChangedLevel ? i18t('components.accessChanged') : i18t('components.systemsLoadError')}</p>
                                    <button type="button" className="text-xs text-n-accent" onClick={() => { setAccessChangedLevel(null); void systemsQuery.refetch(); }}>{i18t('components.retry')}</button>
                                </div>
                            )}
                            {accessChangedLevel === 'parts' && !systemsQuery.isError && (
                                <div className="mt-1 flex items-center gap-2">
                                    <p className="text-xs text-n-crit">{i18t('components.accessChanged')}</p>
                                    <button type="button" className="text-xs text-n-accent" onClick={() => { setAccessChangedLevel(null); void systemsQuery.refetch(); }}>{i18t('components.retry')}</button>
                                </div>
                            )}
                        </div>
                        <div>
                            <label className="label" htmlFor="maintenance-part">{t.part} *</label>
                            <select id="maintenance-part" {...register('partId', { required: true })} className="select" disabled={!selectedSystemId || parentScopeBlocked || partsQuery.isFetching || partsQuery.isError}>
                                <option value="">
                                    {!selectedFacilityId
                                        ? i18t('components.selectFacilityFirst')
                                        : !selectedSystemId
                                            ? i18t('components.selectSystemFirst')
                                            : i18t('common.select')}
                                </option>
                                {parts.map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}
                            </select>
                            {!parentScopeBlocked && selectedSystemId && partsQuery.isFetching && <p className="text-xs text-n-muted mt-1" role="status">{i18t('components.partsLoading')}</p>}
                            {!parentScopeBlocked && selectedSystemId && partsQuery.isSuccess && !partsQuery.isFetching && parts.length === 0 && <p className="text-xs text-n-muted mt-1">{i18t('components.partsEmpty')}</p>}
                            {!parentScopeBlocked && partsQuery.isError && accessChangedLevel !== 'parts' && (
                                <div className="mt-1 flex items-center gap-2">
                                    <p className="text-xs text-n-crit">{i18t('components.partsLoadError')}</p>
                                    <button type="button" className="text-xs text-n-accent" onClick={() => void partsQuery.refetch()}>{i18t('components.retry')}</button>
                                </div>
                            )}
                        </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                        <div>
                            <label className="label">{i18t('common.date', 'Date')} *</label>
                            <input type="date" {...register('performedDate', { required: true })} className="input" />
                        </div>
                        <div>
                            <label className="label">{i18t('common.time', 'Time')}</label>
                            <input type="time" {...register('performedTime')} className="input" />
                        </div>
                        <div>
                            <label className="label">{i18t('maintenance.maintenanceType', 'Maintenance Type')}</label>
                            <select {...register('maintenanceTypeId')} className="select">
                                <option value="">{i18t('common.select', 'Select')}</option>
                                {maintenanceTypes.map((mt: any) => (
                                    <option key={mt.id} value={mt.id}>{mt.name}</option>
                                ))}
                            </select>
                        </div>
                    </div>

                    <div>
                        <label className="label">{i18t('maintenance.workDone', 'Work Done')} *</label>
                        <textarea {...register('workDescription', { required: true })} className="input" rows={3} placeholder={i18t('maintenance.workDonePlaceholder', 'Details of work performed...')} />
                    </div>

                    {/* Running Hours Reading - shown when selected part has runningHoursEnabled */}
                    {(() => {
                        const selectedPart = parts.find((p: any) => p.id === watchedPartId);
                        if (!selectedPart?.runningHoursEnabled) return null;
                        return (
                            <div className="bg-n-accent/10 p-4 rounded-lg border border-n-accent/20">
                                <label className="label flex items-center gap-1.5">
                                    <Clock size={14} className="text-n-accent" />
                                    {i18t('maintenance.counterReadingLabel', 'Counter Reading (hours)')} *
                                </label>
                                <input
                                    type="number"
                                    step="0.1"
                                    {...register('runningHoursReading', { required: selectedPart?.runningHoursEnabled })}
                                    className="input"
                                    placeholder={`${i18t('maintenance.counterReading')}: ${Math.round(selectedPart?.currentRunningHours || 0)} ${i18t('common.hours')}`}
                                />
                                <p className="text-xs text-n-accent-light mt-1">
                                    {i18t('maintenance.counterDescription')}
                                    {selectedPart?.nextMaintenanceHours != null && (
                                        <span> • {i18t('maintenance.nextMaintenance')}: {Math.round(selectedPart.nextMaintenanceHours)} {i18t('common.hours')}</span>
                                    )}
                                </p>
                            </div>
                        );
                    })()}

                    <div>
                        <label className="label">{i18t('common.notes', 'Notes')}</label>
                        <textarea {...register('notes')} className="input" rows={2} placeholder={i18t('common.notesPlaceholder', 'Additional notes...')} />
                    </div>

                    <div className="flex justify-end gap-3 pt-3 border-t border-n-border">
                        <button type="button" onClick={closeCreate} className="btn-secondary">{i18t('common.cancel', 'Cancel')}</button>
                        <button type="submit" disabled={createMutation.isPending || cascadeSubmissionBlocked} className="btn-primary">
                            {createMutation.isPending ? <Loader2 size={16} className="animate-spin mr-2" /> : null}
                            {i18t('common.save', 'Save')}
                        </button>
                    </div>
                </form>
            </Modal>

            <Modal isOpen={isEditOpen} onClose={closeEdit} title={i18t('maintenance.editMaintenanceRecord')} size="lg">
                <form onSubmit={handleSubmitEdit(onSubmitEdit)} className="space-y-4">
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                        <div>
                            <label className="label">{i18t('common.date', 'Date')} *</label>
                            <input type="date" {...registerEdit('performedDate', { required: true })} className="input" />
                        </div>
                        <div>
                            <label className="label">{i18t('common.time', 'Time')}</label>
                            <input type="time" {...registerEdit('performedTime')} className="input" />
                        </div>
                        <div>
                            <label className="label">{i18t('maintenance.maintenanceType', 'Maintenance Type')}</label>
                            <select {...registerEdit('maintenanceTypeId')} className="select">
                                <option value="">{i18t('common.select', 'Select')}</option>
                                {maintenanceTypes.map((mt: any) => (
                                    <option key={mt.id} value={mt.id}>{mt.name}</option>
                                ))}
                            </select>
                        </div>
                    </div>

                    <div>
                        <label className="label">{i18t('maintenance.workDone', 'Work Done')} *</label>
                        <textarea
                            {...registerEdit('workDescription', { required: i18t('maintenance.workDescriptionRequired') })}
                            className="input"
                            rows={3}
                        />
                        {editErrors.workDescription && (
                            <p className="text-xs text-n-crit mt-1">{editErrors.workDescription.message}</p>
                        )}
                    </div>

                    <div>
                        <label className="label">{i18t('common.notes', 'Notes')}</label>
                        <textarea {...registerEdit('notes')} className="input" rows={2} />
                    </div>

                    <div className="flex justify-end gap-3 pt-3 border-t border-n-border">
                        <button type="button" onClick={closeEdit} className="btn-secondary">{i18t('common.cancel', 'Cancel')}</button>
                        <button type="submit" disabled={updateMutation.isPending} className="btn-primary">
                            {updateMutation.isPending ? <Loader2 size={16} className="animate-spin mr-2" /> : null}
                            {i18t('common.update', 'Update')}
                        </button>
                    </div>
                </form>
            </Modal>

            {/* View / Review Modal */}
            <Modal isOpen={!!viewingRecord} onClose={() => setViewingRecord(null)} title={i18t('maintenance.detail')} size="lg">
                {viewingRecord && (
                    <div className="space-y-5">
                        {/* Status Banner */}
                        <div className="flex items-center">
                            <StatusBadge status={viewingRecord.status} size="md" />
                        </div>

                        <div className="grid grid-cols-2 gap-x-6 gap-y-4">
                            <DetailField label={t.facility} value={viewingRecord.part?.system?.facility?.name} icon={FileText} />
                            <DetailField label={t.system} value={viewingRecord.part?.system?.name} icon={Wrench} />
                            <DetailField label={t.part} value={viewingRecord.part?.name} icon={Wrench} />
                            <DetailField
                                label={i18t('common.date')}
                                value={
                                    viewingRecord.performedDate
                                        ? format(new Date(viewingRecord.performedDate), 'dd MMMM yyyy', { locale: getDateLocale() }) +
                                          (viewingRecord.performedTime ? ` - ${viewingRecord.performedTime}` : '')
                                        : '-'
                                }
                                icon={Calendar}
                            />
                            <DetailField label={i18t('maintenance.performedBy')} value={viewingRecord.performedBy?.name} icon={User} />
                            <DetailField label={i18t('maintenance.maintenanceType', 'Maintenance Type')} value={viewingRecord.maintenanceType?.name} icon={Clock} />
                        </div>

                        <div>
                            <p className="text-xs font-semibold text-n-muted uppercase tracking-wider mb-2">{i18t('maintenance.workDone', 'Work Done')}</p>
                            <p className="text-sm bg-n-panel-alt rounded-lg p-4 leading-relaxed text-n-text-sub">{viewingRecord.workDescription}</p>
                        </div>

                        {viewingRecord.notes && (
                            <div>
                                <p className="text-xs font-semibold text-n-muted uppercase tracking-wider mb-2">{i18t('common.notes')}</p>
                                <p className="text-sm bg-n-panel-alt rounded-lg p-4 leading-relaxed text-n-text-sub">{viewingRecord.notes}</p>
                            </div>
                        )}

                        {viewingRecord.reviewComment && (
                            <div>
                                <p className="text-xs font-semibold text-n-muted uppercase tracking-wider mb-2">{i18t('maintenance.reviewNote')}</p>
                                <p className="text-sm bg-n-panel-alt rounded-lg p-4 leading-relaxed text-n-text-sub">{viewingRecord.reviewComment}</p>
                            </div>
                        )}

                        {/* Photos */}
                        <div className="pt-2 border-t border-n-border">
                            <PhotoUploader
                                recordId={viewingRecord.id}
                                disabled={viewingRecord.status === 'APPROVED'}
                            />
                        </div>

                        {/* Review buttons */}
                        {canApprove(user) && viewingRecord.status === 'PENDING' && (
                            <div className="flex gap-3 pt-4 border-t border-n-border">
                                <button
                                    onClick={() => reviewMutation.mutate({ id: viewingRecord.id, status: 'APPROVED' })}
                                    className="flex-1 btn-success"
                                    disabled={reviewMutation.isPending}
                                >
                                    <CheckCircle size={16} className="mr-2" /> {i18t('maintenance.approve')}
                                </button>
                                <button
                                    onClick={() => {
                                        setViewingRecord(null);
                                        openRejectModal(viewingRecord.id);
                                    }}
                                    className="flex-1 btn-secondary text-n-crit border-n-crit/30 hover:bg-n-crit/10"
                                    disabled={reviewMutation.isPending}
                                >
                                    <XCircle size={16} className="mr-2" /> {i18t('maintenance.reject')}
                                </button>
                            </div>
                        )}
                    </div>
                )}
            </Modal>

            <Modal isOpen={!!rejectRecordId} onClose={closeRejectModal} title={i18t('maintenance.reject')} size="md">
                <form onSubmit={handleSubmitReject(onSubmitReject)} className="space-y-4">
                    <div>
                        <label className="label">{i18t('maintenance.rejectionNote')} *</label>
                        <textarea
                            {...registerReject('reviewComment', {
                                required: i18t('maintenance.rejectionNoteRequired'),
                                validate: (value) => value.trim().length > 0 || i18t('maintenance.rejectionNoteRequired')
                            })}
                            className="input"
                            rows={4}
                            placeholder={i18t('maintenance.explainRejection')}
                        />
                        {rejectErrors.reviewComment && (
                            <p className="text-xs text-n-crit mt-1">{rejectErrors.reviewComment.message}</p>
                        )}
                    </div>
                    <div className="flex justify-end gap-3 pt-3 border-t border-n-border">
                        <button type="button" onClick={closeRejectModal} className="btn-secondary">{i18t('common.cancel', 'Cancel')}</button>
                        <button type="submit" disabled={reviewMutation.isPending} className="btn-primary">
                            {reviewMutation.isPending ? <Loader2 size={16} className="animate-spin mr-2" /> : null}
                            {i18t('maintenance.submitRejection')}
                        </button>
                    </div>
                </form>
            </Modal>

            <ConfirmDialog
                isOpen={!!deleteId}
                onClose={() => setDeleteId(null)}
                onConfirm={() => deleteId && deleteMutation.mutate(deleteId)}
                title={i18t('maintenance.deleteRecord')}
                message={i18t('maintenance.deleteRecordConfirm')}
                confirmText={i18t('common.delete')}
                isDestructive
            />
        </div>
    );
}

function DetailField({ label, value, icon: Icon }: { label: string; value?: string; icon: any }) {
    return (
        <div className="flex items-start gap-2.5">
            <div className="p-1.5 rounded-lg bg-n-panel-alt mt-0.5">
                <Icon size={14} className="text-n-muted" />
            </div>
            <div>
                <p className="text-[11px] text-n-muted uppercase tracking-wider font-medium">{label}</p>
                <p className="text-sm font-medium text-n-text mt-0.5">{value || '-'}</p>
            </div>
        </div>
    );
}
