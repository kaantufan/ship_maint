import { useState, type ChangeEvent } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { manualsAPI, facilitiesAPI, systemsAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import {
    ArrowsClockwise,
    CheckCircle,
    Clock,
    DownloadSimple as Download,
    Trash as Trash2,
    CircleNotch as Loader2,
    FileText,
    UploadSimple as Upload,
    WarningCircle,
} from '@phosphor-icons/react';
import toast from 'react-hot-toast';
import HintButton from '../components/HintButton';
import SearchInput from '../components/SearchInput';
import { useTerminology } from '../hooks/useTerminology';
import Modal from '../components/Modal';
import ConfirmDialog from '../components/ConfirmDialog';
import { useForm } from 'react-hook-form';
import { format } from 'date-fns';
import { getDateLocale } from '../lib/dateLocale';
import { foldForSearch, lowerCase } from '../lib/format';
import { useFacilityStore } from '../store/facilityStore';
import { DownloadWindowBlockedError, type ManualCategory, type ManualDocument } from '../services/api/documents';

export type SupportedManualCategory = Exclude<ManualCategory, 'MAINTENANCE_RECORD'>;

interface SupportedManualCategoryDefinition {
    value: SupportedManualCategory;
    labelKey: string;
}

export const SUPPORTED_MANUAL_CATEGORIES = [
    { value: 'GENERAL', labelKey: 'manuals.general' },
    { value: 'TECHNICAL_MANUAL', labelKey: 'manuals.categories.TECHNICAL_MANUAL' },
    { value: 'USER_GUIDE', labelKey: 'manuals.categories.USER_GUIDE' },
] as const satisfies readonly SupportedManualCategoryDefinition[];

/** Server limit (routes/manuals.ts MANUAL_MAX_FILE_SIZE). */
const MANUAL_MAX_BYTES = 10 * 1024 * 1024;

interface ManualForm {
    title: string;
    description: string;
    category: SupportedManualCategory;
    facilityId: string;
    systemId: string;
}

export function getManualUploadSuccessKey(
    manual: Pick<ManualDocument, 'ragStatus'>,
): string {
    if (manual.ragStatus === 'READY') return 'manuals.uploadedReady';
    if (manual.ragStatus === 'FAILED') return 'manuals.uploadedIndexFailed';
    if (manual.ragStatus === 'QUEUED' || manual.ragStatus === 'PROCESSING') {
        return 'manuals.uploaded';
    }
    return 'manuals.uploadedStorageOnly';
}

export default function Manuals() {
    const { t } = useTranslation();
    const term = useTerminology();
    const queryClient = useQueryClient();
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [deleteId, setDeleteId] = useState<string | null>(null);
    const [search, setSearch] = useState('');
    const [categoryFilter, setCategoryFilter] = useState<'' | SupportedManualCategory>('');
    const [facilityFilter, setFacilityFilter] = useState('');
    const [selectedFile, setSelectedFile] = useState<File | null>(null);
    const currentFacilityId = useFacilityStore((s) => s.currentFacilityId);

    const { register, handleSubmit, reset, watch, setValue } = useForm<ManualForm>();
    const watchFacilityId = watch('facilityId');

    const { data: manualsData, isLoading } = useQuery({
        queryKey: queryKeys.manuals.all(categoryFilter, facilityFilter),
        queryFn: () => {
            const params: Record<string, string> = {};
            if (categoryFilter) params.category = categoryFilter;
            if (facilityFilter) params.facilityId = facilityFilter;
            return manualsAPI.getAll(params);
        },
        refetchInterval: (query) => {
            const documents = query.state.data?.data ?? [];
            return documents.some((manual) =>
                (manual.ragStatus === 'QUEUED' || manual.ragStatus === 'PROCESSING')
                && !manual.ragIsStale
            ) ? 2500 : false;
        },
    });

    const { data: facilitiesData } = useQuery({
        queryKey: queryKeys.facilities.all(),
        queryFn: () => facilitiesAPI.getAll()
    });

    // Same query key and array shape as the other facility-scoped system pickers.
    const { data: systemsData, isLoading: systemsLoading } = useQuery({
        queryKey: queryKeys.systems.byFacility(watchFacilityId || undefined),
        queryFn: async () => {
            const response = await systemsAPI.getAll(watchFacilityId);
            return response.data || [];
        },
        enabled: isModalOpen && Boolean(watchFacilityId),
        retry: false,
        staleTime: 0,
        refetchOnMount: 'always',
    });

    const uploadMutation = useMutation({
        mutationFn: (formData: FormData) => manualsAPI.upload(formData),
        onSuccess: (response) => {
            queryClient.invalidateQueries({ queryKey: queryKeys.manuals.all() });
            toast.success(t(getManualUploadSuccessKey(response.data)));
            closeModal();
        },
        onError: () => toast.error(t('manuals.uploadFailed'))
    });

    const deleteMutation = useMutation({
        mutationFn: (id: string) => manualsAPI.delete(id),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.manuals.all() });
            toast.success(t('common.deleted'));
            setDeleteId(null);
        },
        onError: () => toast.error(t('manuals.deleteFailed'))
    });

    const retryRagMutation = useMutation({
        mutationFn: (id: string) => manualsAPI.retryRagIndex(id),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.manuals.all() });
            toast.success(t('manuals.rag.retryQueued'));
        },
        onError: () => toast.error(t('manuals.rag.retryFailed')),
    });

    // New manuals default to the facility being worked in: without one the backend
    // stores the file but never indexes it for the AI assistant.
    const openModal = () => {
        setValue('facilityId', currentFacilityId ?? '');
        setIsModalOpen(true);
    };

    const closeModal = () => {
        setIsModalOpen(false);
        setSelectedFile(null);
        reset();
    };

    const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0] || null;
        if (file && file.size > MANUAL_MAX_BYTES) {
            toast.error(t('manuals.fileTooLarge'));
            event.target.value = '';
            return;
        }
        setSelectedFile(file);
    };

    const onSubmit = (d: ManualForm) => {
        if (!selectedFile) {
            toast.error(t('manuals.selectFile'));
            return;
        }
        const formData = new FormData();
        formData.append('file', selectedFile);
        formData.append('title', d.title);
        if (d.description) formData.append('description', d.description);
        formData.append('category', d.category || 'GENERAL');
        if (d.facilityId) formData.append('facilityId', d.facilityId);
        if (d.systemId) formData.append('systemId', d.systemId);
        uploadMutation.mutate(formData);
    };

    const query = foldForSearch(search);
    const manuals = (manualsData?.data || []).filter((m) =>
        !search || foldForSearch(m.title ?? '').includes(query) || foldForSearch(m.description ?? '').includes(query)
    );

    const facilities = (facilitiesData?.data || []) as Array<{ id: string; name: string }>;
    const systems = (systemsData || []) as Array<{ id: string; name: string }>;
    const manualCategoryLabel = (category: ManualCategory) => {
        const definition = SUPPORTED_MANUAL_CATEGORIES.find(
            (candidate) => candidate.value === category,
        );
        return definition ? t(definition.labelKey) : t('common.other');
    };

    const retryableRagErrorCodes = new Set([
        'EXTRACTION_EMPTY',
        'LEGACY_CITATION_METADATA_INCOMPLETE',
        'PROCESSING_FAILED',
        'QUEUE_ENQUEUE_FAILED',
        'QUEUE_UNAVAILABLE',
    ]);

    const isRetryableRagState = (manual: ManualDocument) =>
        manual.malwareScanStatus === 'CLEAN'
        && (
            manual.ragIsStale
            || manual.ragStatus === 'FAILED'
            || (
                manual.ragStatus === 'READY'
                && manual.ragLastAttemptErrorCode !== null
                && retryableRagErrorCodes.has(manual.ragLastAttemptErrorCode)
            )
        );

    const ragBadgeClass = (status: ManualDocument['ragStatus']) => {
        if (status === 'READY') return 'badge-success';
        if (status === 'FAILED') return 'badge-danger';
        if (status === 'QUEUED' || status === 'PROCESSING') return 'badge-warning';
        return '';
    };

    const ragStatusIcon = (status: ManualDocument['ragStatus']) => {
        if (status === 'READY') return <CheckCircle className="h-3.5 w-3.5" />;
        if (status === 'FAILED') return <WarningCircle className="h-3.5 w-3.5" />;
        if (status === 'PROCESSING') return <Loader2 className="h-3.5 w-3.5 animate-spin" />;
        return <Clock className="h-3.5 w-3.5" />;
    };

    const getFileIcon = (fileName: string) => {
        const ext = fileName?.split('.').pop()?.toLowerCase();
        if (['pdf'].includes(ext || '')) return '📄';
        if (['doc', 'docx'].includes(ext || '')) return '📝';
        if (['xls', 'xlsx'].includes(ext || '')) return '📊';
        if (['jpg', 'jpeg', 'png', 'gif'].includes(ext || '')) return '🖼️';
        return '📎';
    };

    const formatFileSize = (bytes: number) => {
        if (!bytes) return '-';
        if (bytes < 1024) return bytes + ' B';
        if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(0) + ' KB';
        return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
    };

    return (
        <div className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div>
                    <div className="flex items-center gap-2">
                        <h1 className="page-title">{t('manuals.title')}</h1>
                        <HintButton hint={`${t('manuals.searchPlaceholder')} ${t('manuals.filterByCategory')} ${lowerCase(term.facility)} ${t('common.and')} ${lowerCase(term.system)}.`} />
                    </div>
                    <p className="page-subtitle">{t('manuals.subtitle')}</p>
                </div>
                <button className="btn-primary min-h-11" onClick={openModal}>
                    <Upload size={16} className="mr-2" /> {t('manuals.upload')}
                </button>
            </div>

            {/* Filters */}
            <div className="flex flex-wrap gap-3">
                <SearchInput value={search} onChange={setSearch} placeholder={t('manuals.searchPlaceholder')} className="flex-1 min-w-[200px]" />
                <select
                    value={categoryFilter}
                    onChange={(event) => setCategoryFilter(event.target.value as '' | SupportedManualCategory)}
                    className="select min-h-11 min-w-[160px] sm:w-auto"
                    aria-label={t('manuals.filterByCategory')}
                >
                    <option value="">{t('manuals.allCategories')}</option>
                    {SUPPORTED_MANUAL_CATEGORIES.map((category) => (
                        <option key={category.value} value={category.value}>
                            {t(category.labelKey)}
                        </option>
                    ))}
                </select>
                <select value={facilityFilter} onChange={e => setFacilityFilter(e.target.value)} className="select min-h-11 min-w-[160px] sm:w-auto" aria-label={t('manuals.allFacilities')}>
                    <option value="">{t('manuals.allFacilities')}</option>
                    {facilities.map((f) => (
                        <option key={f.id} value={f.id}>{f.name}</option>
                    ))}
                </select>
            </div>

            {/* Manuals Grid */}
            {isLoading ? (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {[1, 2, 3].map(i => (
                        <div key={i} className="h-44 skeleton rounded-lg" />
                    ))}
                </div>
            ) : manuals.length === 0 ? (
                <div className="card flex flex-col items-center py-16">
                    <div className="p-4 rounded-lg bg-n-panel-alt mb-4 border border-n-border">
                        <FileText size={32} className="text-n-muted" />
                    </div>
                    <p className="text-base font-semibold text-n-text">{t('manuals.noManuals')}</p>
                    <p className="text-sm text-n-muted mt-1">{t('manuals.emptyHint')}</p>
                </div>
            ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {manuals.map((manual) => (
                        <div key={manual.id} className="card hover:shadow-panel-hover transition-all duration-200 ease-maritime group">
                            <div className="flex items-start gap-3">
                                <span className="text-2xl">{getFileIcon(manual.fileName)}</span>
                                <div className="flex-1 min-w-0">
                                    <h3 className="font-medium text-n-text truncate">{manual.title}</h3>
                                    {manual.description && (
                                        <p className="text-sm text-n-muted mt-0.5 line-clamp-2">{manual.description}</p>
                                    )}
                                </div>
                            </div>
                            <div className="mt-3 flex flex-wrap gap-1.5">
                                <span className="badge badge-info text-xs">
                                    {manualCategoryLabel(manual.category)}
                                </span>
                                {manual.facility && (
                                    <span className="badge badge-warning text-xs">{manual.facility.name}</span>
                                )}
                                {manual.system && (
                                    <span className="badge text-xs">{manual.system.name}</span>
                                )}
                                <span className={`badge text-xs inline-flex items-center gap-1 ${ragBadgeClass(manual.ragStatus)}`}>
                                    {ragStatusIcon(manual.ragStatus)}
                                    {t(`manuals.rag.status.${manual.ragStatus}`)}
                                </span>
                                <span
                                    className={`badge text-xs ${manual.malwareScanStatus === 'CLEAN' ? 'badge-success' : manual.malwareScanStatus === 'INFECTED' ? 'badge-danger' : 'badge-warning'}`}
                                >
                                    {t(`manuals.malwareStatus.${manual.malwareScanStatus}`)}
                                </span>
                                <span className="badge text-xs">
                                    {t('manuals.revision', { revision: manual.revision ?? 1 })}
                                </span>
                            </div>
                            {manual.ragLastAttemptErrorCode && (
                                <p className="mt-2 text-xs text-n-muted" role="status">
                                    {t(
                                        `manuals.rag.error.${manual.ragLastAttemptErrorCode}`,
                                        { defaultValue: t('manuals.rag.error.UNKNOWN') },
                                    )}
                                </p>
                            )}
                            {manual.ragIsStale && !manual.ragLastAttemptErrorCode && (
                                <p className="mt-2 text-xs text-n-muted" role="status">
                                    {t('manuals.rag.stale')}
                                </p>
                            )}
                            <div className="mt-3 flex items-center justify-between text-xs text-n-muted">
                                <span>{manual.fileName} · {formatFileSize(manual.fileSize)}</span>
                                <span>{manual.createdAt && format(new Date(manual.createdAt), 'dd MMM yyyy', { locale: getDateLocale() })}</span>
                            </div>
                            <div className="mt-3 flex justify-end gap-2 border-t border-n-border pt-3">
                                {isRetryableRagState(manual) && (
                                    <button
                                        type="button"
                                        onClick={() => retryRagMutation.mutate(manual.id)}
                                        disabled={retryRagMutation.isPending}
                                        className="btn-secondary btn-sm"
                                    >
                                        {retryRagMutation.isPending ? (
                                            <Loader2 className="w-3.5 h-3.5 mr-1 animate-spin" />
                                        ) : (
                                            <ArrowsClockwise className="w-3.5 h-3.5 mr-1" />
                                        )}
                                        {t('manuals.rag.retry')}
                                    </button>
                                )}
                                <button
                                    type="button"
                                    aria-label={t('manuals.download')}
                                    // Unscanned or infected files are refused by the API; don't open a tab with raw JSON.
                                    disabled={manual.malwareScanStatus !== 'CLEAN'}
                                    title={manual.malwareScanStatus !== 'CLEAN' ? t('manuals.downloadBlocked') : undefined}
                                    onClick={() => {
                                        void manualsAPI.openDownload(manual.id)
                                            .catch((error) => toast.error(t(
                                                error instanceof DownloadWindowBlockedError
                                                    ? 'common.downloadPopupBlocked'
                                                    : 'common.downloadFailed',
                                            )));
                                    }}
                                    className="btn-secondary btn-sm disabled:cursor-not-allowed disabled:opacity-50"
                                >
                                    <Download className="w-3.5 h-3.5 mr-1" /> {t('manuals.download')}
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setDeleteId(manual.id)}
                                    aria-label={`${t('common.delete')}: ${manual.title}`}
                                    className="btn-sm min-w-11 inline-flex items-center justify-center text-n-crit hover:bg-n-crit/10 rounded-lg transition-colors duration-200 ease-maritime"
                                >
                                    <Trash2 className="w-3.5 h-3.5" />
                                </button>
                            </div>
                        </div>
                    ))}
                </div>
            )}

            {/* Upload Modal */}
            <Modal isOpen={isModalOpen} onClose={closeModal} title={t('manuals.uploadTitle')} size="md">
                <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
                    <div>
                        <label className="label">{t('manuals.titleField')} *</label>
                        <input {...register('title', { required: true })} className="input" placeholder={t('manuals.enterTitle')} />
                    </div>
                    <div>
                        <label className="label">{t('common.description')}</label>
                        <textarea {...register('description')} className="input" rows={2} placeholder={t('manuals.briefInfo')} />
                    </div>
                    <div>
                        <label className="label">{t('manuals.category')}</label>
                        <select
                            {...register('category')}
                            className="select"
                            aria-label={t('manuals.category')}
                        >
                            {SUPPORTED_MANUAL_CATEGORIES.map((category) => (
                                <option key={category.value} value={category.value}>
                                    {t(category.labelKey)}
                                </option>
                            ))}
                        </select>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                        <div>
                            <label className="label">{term.facility}</label>
                            <select
                                {...register('facilityId', { onChange: () => setValue('systemId', '') })}
                                className="select"
                            >
                                <option value="">{t('manuals.general')} ({t('manuals.notTied')})</option>
                                {facilities.map((f) => (
                                    <option key={f.id} value={f.id}>{f.name}</option>
                                ))}
                            </select>
                        </div>
                        <div>
                            <label className="label">{term.system}</label>
                            <select
                                {...register('systemId')}
                                className="select"
                                disabled={!watchFacilityId || systemsLoading}
                            >
                                <option value="">{t('common.select')}</option>
                                {systems.map((system) => (
                                    <option key={system.id} value={system.id}>{system.name}</option>
                                ))}
                            </select>
                            {!watchFacilityId && (
                                <p className="text-xs text-n-muted mt-0.5">
                                    {t('manuals.selectFirst', { item: lowerCase(term.facility) })}
                                </p>
                            )}
                        </div>
                    </div>
                    <div>
                        <label className="label">{t('manuals.file')} *</label>
                        <div className="border-2 border-dashed border-n-border rounded-lg p-4 text-center">
                            {selectedFile ? (
                                <div className="flex items-center justify-center gap-2">
                                    <FileText className="w-5 h-5 text-n-accent" />
                                    <span className="text-sm font-medium text-n-text">{selectedFile.name}</span>
                                    <span className="text-xs text-n-muted">({formatFileSize(selectedFile.size)})</span>
                                    <button type="button" onClick={() => setSelectedFile(null)} className="text-n-crit hover:text-n-crit/80 ml-2 transition-colors duration-200 ease-maritime">✕</button>
                                </div>
                            ) : (
                                <label className="cursor-pointer">
                                    <Upload className="w-8 h-8 text-n-muted mx-auto mb-2" />
                                    <p className="text-sm text-n-muted">{t('manuals.clickToSelect')}</p>
                                    <p className="text-xs text-n-muted mt-1">{t('manuals.fileTypes')}</p>
                                    <input type="file" className="hidden" onChange={handleFileChange} />
                                </label>
                            )}
                        </div>
                    </div>
                    {!watchFacilityId && (
                        <p className="text-xs text-n-warn" role="note">{t('manuals.aiNeedsFacility')}</p>
                    )}
                    <div className="sticky bottom-0 -mx-6 -mb-5 flex justify-end gap-3 border-t border-n-border bg-n-panel px-6 py-3">
                        <button type="button" onClick={closeModal} className="btn-secondary">{t('common.cancel')}</button>
                        <button type="submit" disabled={uploadMutation.isPending} className="btn-primary">
                            {uploadMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : <Upload className="w-4 h-4 mr-2" />}
                            {t('manuals.upload')}
                        </button>
                    </div>
                </form>
            </Modal>

            <ConfirmDialog
                isOpen={!!deleteId}
                onClose={() => setDeleteId(null)}
                onConfirm={() => deleteId && deleteMutation.mutate(deleteId)}
                title={t('manuals.deleteTitle')}
                message={t('manuals.areYouSure')}
                confirmText={t('common.delete')}
                isDestructive
            />
        </div>
    );
}
