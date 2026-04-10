import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { surveysAPI, SurveyFilters, Survey, SurveyFinding, SurveyStatus } from '../services/api/surveys';
import { queryKeys } from '../services/queryKeys';
import { useAuthStore, isManager } from '../store/authStore';
import { useTerminology } from '../hooks/useTerminology';
import { SurveyStatusBadge } from '../components/surveys/SurveyStatusBadge';
import { FindingsList } from '../components/surveys/FindingsList';
import toast from 'react-hot-toast';
import {
    ClipboardText as ClipboardList,
    Plus,
    MagnifyingGlass as Search,
    Funnel as Filter,
    Calendar,
    Buildings as Building2,
    PencilSimple as Edit,
    Trash as Trash2,
    CircleNotch as Loader2,
    CheckCircle,
} from '@phosphor-icons/react';
import { motion } from 'framer-motion';
import Modal from '../components/Modal';
import ConfirmDialog from '../components/ConfirmDialog';
import { useForm } from 'react-hook-form';
import { cn } from '../lib/utils';

interface SurveyFormData {
    surveyType: string;
    description: string;
    classSociety: string;
    surveyorName: string;
    surveyorEmail: string;
    dueDate: string;
    windowStart: string;
    windowEnd: string;
    estimatedCost: string;
    notes: string;
    facilityId: string;
}

// Survey type labels
const surveyTypeLabels: Record<string, string> = {
    ANNUAL: 'Annual Survey',
    INTERMEDIATE: 'Intermediate Survey',
    SPECIAL: 'Special Survey',
    TAIL_SHAFT: 'Tail Shaft Survey',
    BOILER: 'Boiler Survey',
    SAFETY_EQUIPMENT: 'Safety Equipment Survey',
    SAFETY_RADIO: 'Safety Radio Survey',
    SAFETY_CONSTRUCTION: 'Safety Construction Survey',
    LOAD_LINE: 'Load Line Survey',
    IOPP: 'IOPP Survey',
    ISPP: 'ISPP Survey',
    IAPP: 'IAPP Survey',
    CAS: 'CAS Survey',
    CONTINUOUS: 'Continuous Survey',
    BOTTOM: 'Bottom Survey',
    OTHER: 'Other Survey',
};

// Class society labels
const classSocietyLabels: Record<string, string> = {
    DNV: 'DNV',
    LLOYDS_REGISTER: "Lloyd's Register",
    BUREAU_VERITAS: 'Bureau Veritas',
    ABS: 'ABS',
    NIPPON_KAIJI: 'Nippon Kaiji',
    CCS: 'CCS',
    RINA: 'RINA',
    KOREAN_REGISTER: 'Korean Register',
    INDIAN_REGISTER: 'Indian Register',
    TURKISH_LLOYD: 'Turkish Lloyd',
    OTHER: 'Other',
};

export default function Surveys() {
    const user = useAuthStore((state) => state.user);
    const t = useTerminology();
    const { t: i18t } = useTranslation();
    const queryClient = useQueryClient();
    const canManage = isManager(user);

    const [filters, setFilters] = useState<SurveyFilters>({});
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [editingSurvey, setEditingSurvey] = useState<Survey | null>(null);
    const [deleteId, setDeleteId] = useState<string | null>(null);
    const [findings, setFindings] = useState<SurveyFinding[]>([]);
    const [showFilters, setShowFilters] = useState(false);

    const { register, handleSubmit, reset, formState: { errors } } = useForm<SurveyFormData>();

    // Fetch surveys
    const { data: surveysData, isLoading, isError } = useQuery({
        queryKey: queryKeys.surveys.all(filters),
        queryFn: () => surveysAPI.getAll(filters),
    });

    // Fetch facilities for dropdown
    const { data: facilitiesData } = useQuery({
        queryKey: queryKeys.facilities.all(),
        queryFn: () => fetch('/api/v1/facilities').then(r => r.json()),
        enabled: isModalOpen,
    });

    // Create mutation
    const createMutation = useMutation({
        mutationFn: (data: any) => surveysAPI.create(data),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.surveys.all() });
            toast.success(i18t('surveys.created'));
            closeModal();
        },
        onError: (error: any) => {
            toast.error(error.response?.data?.error?.message || i18t('surveys.createFailed'));
        },
    });

    // Update mutation
    const updateMutation = useMutation({
        mutationFn: ({ id, data }: { id: string; data: any }) => surveysAPI.update(id, data),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.surveys.all() });
            toast.success(i18t('surveys.updated'));
            closeModal();
        },
        onError: (error: any) => {
            toast.error(error.response?.data?.error?.message || i18t('surveys.updateFailed'));
        },
    });

    // Delete mutation
    const deleteMutation = useMutation({
        mutationFn: (id: string) => surveysAPI.delete(id),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.surveys.all() });
            toast.success(i18t('surveys.deleted'));
            setDeleteId(null);
        },
        onError: (error: any) => {
            toast.error(error.response?.data?.error?.message || i18t('surveys.deleteFailed'));
        },
    });

    // Status update mutation
    const statusMutation = useMutation({
        mutationFn: ({ id, status }: { id: string; status: SurveyStatus }) => surveysAPI.updateStatus(id, status),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.surveys.all() });
            toast.success(i18t('surveys.statusUpdated'));
        },
        onError: (error: any) => {
            toast.error(error.response?.data?.error?.message || i18t('surveys.statusUpdateFailed'));
        },
    });

    const openModal = (survey?: Survey) => {
        if (survey) {
            setEditingSurvey(survey);
            reset({
                surveyType: survey.surveyType,
                description: survey.description || '',
                classSociety: survey.classSociety,
                surveyorName: survey.surveyorName || '',
                surveyorEmail: survey.surveyorEmail || '',
                dueDate: survey.dueDate ? new Date(survey.dueDate).toISOString().split('T')[0] : '',
                windowStart: survey.windowStart ? new Date(survey.windowStart).toISOString().split('T')[0] : '',
                windowEnd: survey.windowEnd ? new Date(survey.windowEnd).toISOString().split('T')[0] : '',
                estimatedCost: survey.estimatedCost?.toString() || '',
                notes: survey.notes || '',
                facilityId: survey.facilityId,
            });
            setFindings(survey.findings || []);
        } else {
            setEditingSurvey(null);
            reset({
                surveyType: 'ANNUAL',
                description: '',
                classSociety: 'DNV',
                surveyorName: '',
                surveyorEmail: '',
                dueDate: '',
                windowStart: '',
                windowEnd: '',
                estimatedCost: '',
                notes: '',
                facilityId: '',
            });
            setFindings([]);
        }
        setIsModalOpen(true);
    };

    const closeModal = () => {
        setIsModalOpen(false);
        setEditingSurvey(null);
        reset();
        setFindings([]);
    };

    const onSubmit = (formData: SurveyFormData) => {
        const data = {
            surveyType: formData.surveyType,
            description: formData.description || undefined,
            classSociety: formData.classSociety,
            surveyorName: formData.surveyorName || undefined,
            surveyorEmail: formData.surveyorEmail || undefined,
            dueDate: formData.dueDate,
            windowStart: formData.windowStart || undefined,
            windowEnd: formData.windowEnd || undefined,
            estimatedCost: formData.estimatedCost ? parseFloat(formData.estimatedCost) : undefined,
            notes: formData.notes || undefined,
            facilityId: formData.facilityId,
            findings: findings.length > 0 ? findings : undefined,
        };

        if (editingSurvey) {
            updateMutation.mutate({ id: editingSurvey.id, data });
        } else {
            createMutation.mutate(data);
        }
    };

    const getDaysUntilDue = (dueDate: string) => {
        const days = Math.ceil((new Date(dueDate).getTime() - Date.now()) / (1000 * 60 * 60 * 24));
        return days;
    };

    const getDueDateColor = (days: number, status: SurveyStatus) => {
        if (status === 'COMPLETED') return 'text-green-500';
        if (days < 0) return 'text-red-500';
        if (days <= 7) return 'text-orange-500';
        if (days <= 30) return 'text-yellow-500';
        return 'text-muted-foreground';
    };

    const surveys: Survey[] = surveysData?.data || [];
    const facilities = facilitiesData?.data || [];

    if (isLoading) {
        return (
            <div className="space-y-6">
                <div className="h-8 w-48 skeleton" />
                <div className="space-y-3">
                    {[1, 2, 3].map(i => (
                        <div key={i} className="h-20 skeleton rounded-lg" />
                    ))}
                </div>
            </div>
        );
    }

    if (isError) {
        return (
            <div className="flex flex-col items-center justify-center h-64 text-center">
                <div className="w-16 h-16 rounded-lg bg-destructive/10 flex items-center justify-center mb-4">
                    <ClipboardList className="w-8 h-8 text-destructive" />
                </div>
                <p className="text-lg font-semibold">{i18t('surveys.loadError')}</p>
                <p className="text-muted-foreground mt-1 text-sm">{i18t('surveys.loadErrorDesc')}</p>
            </div>
        );
    }

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div>
                    <h1 className="page-title">{i18t('surveys.title')}</h1>
                    <p className="page-subtitle">{surveys.length} {i18t('surveys.subtitle')}</p>
                </div>
                <div className="flex gap-2">
                    <button
                        onClick={() => setShowFilters(!showFilters)}
                        className={cn('btn-secondary', showFilters && 'bg-accent/10')}
                    >
                        <Filter size={16} className="mr-2" />
                        {i18t('surveys.filter')}
                    </button>
                    {canManage && (
                        <motion.button
                            whileHover={{ scale: 1.02 }}
                            whileTap={{ scale: 0.98 }}
                            className="btn-primary"
                            onClick={() => openModal()}
                        >
                            <Plus size={16} className="mr-2" />
                            {i18t('surveys.create')}
                        </motion.button>
                    )}
                </div>
            </div>

            {/* Filters */}
            {showFilters && (
                <div className="card p-4 space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                        <div>
                            <label className="label">{i18t('surveys.status')}</label>
                            <select
                                className="input"
                                value={filters.status || ''}
                                onChange={(e) => setFilters({ ...filters, status: e.target.value as SurveyStatus || undefined })}
                            >
                                <option value="">{i18t('surveys.allStatuses')}</option>
                                <option value="SCHEDULED">{i18t('surveys.statuses.SCHEDULED')}</option>
                                <option value="DUE_SOON">{i18t('surveys.statuses.DUE_SOON')}</option>
                                <option value="OVERDUE">{i18t('surveys.statuses.OVERDUE')}</option>
                                <option value="IN_PROGRESS">{i18t('surveys.statuses.IN_PROGRESS')}</option>
                                <option value="COMPLETED">{i18t('surveys.statuses.COMPLETED')}</option>
                                <option value="POSTPONED">{i18t('surveys.statuses.POSTPONED')}</option>
                            </select>
                        </div>
                        <div>
                            <label className="label">{i18t('surveys.surveyType')}</label>
                            <select
                                className="input"
                                value={filters.surveyType || ''}
                                onChange={(e) => setFilters({ ...filters, surveyType: e.target.value || undefined })}
                            >
                                <option value="">{i18t('surveys.allTypes')}</option>
                                {Object.entries(surveyTypeLabels).map(([value, label]) => (
                                    <option key={value} value={value}>{label}</option>
                                ))}
                            </select>
                        </div>
                        <div>
                            <label className="label">{i18t('surveys.classSociety')}</label>
                            <select
                                className="input"
                                value={filters.classSociety || ''}
                                onChange={(e) => setFilters({ ...filters, classSociety: e.target.value || undefined })}
                            >
                                <option value="">{i18t('surveys.allSocieties')}</option>
                                {Object.entries(classSocietyLabels).map(([value, label]) => (
                                    <option key={value} value={value}>{label}</option>
                                ))}
                            </select>
                        </div>
                        <div>
                            <label className="label">{i18t('surveys.search')}</label>
                            <div className="relative">
                                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                                <input
                                    type="text"
                                    className="input pl-9"
                                    placeholder={i18t('surveys.searchPlaceholder')}
                                    value={filters.search || ''}
                                    onChange={(e) => setFilters({ ...filters, search: e.target.value || undefined })}
                                />
                            </div>
                        </div>
                    </div>
                    <div className="flex justify-end">
                        <button
                            onClick={() => setFilters({})}
                            className="text-sm text-muted-foreground hover:text-foreground"
                        >
                            {i18t('surveys.clearFilters')}
                        </button>
                    </div>
                </div>
            )}

            {/* Survey List */}
            {surveys.length === 0 ? (
                <div className="card flex flex-col items-center py-16">
                    <div className="p-4 rounded-lg bg-muted mb-4">
                        <ClipboardList size={32} className="text-muted-foreground" />
                    </div>
                    <p className="text-base font-semibold">{i18t('surveys.noSurveys')}</p>
                    <p className="text-sm text-muted-foreground mt-1 mb-6">
                        {filters.status || filters.surveyType || filters.search
                            ? i18t('surveys.noSurveysFilterHint')
                            : i18t('surveys.noSurveysHint')}
                    </p>
                    {canManage && (
                        <button className="btn-primary" onClick={() => openModal()}>
                            <Plus size={16} className="mr-2" />
                            {i18t('surveys.addFirst')}
                        </button>
                    )}
                </div>
            ) : (
                <div className="space-y-3">
                    {surveys.map((survey: Survey, i: number) => {
                        const daysUntilDue = getDaysUntilDue(survey.dueDate);
                        const dueDateColor = getDueDateColor(daysUntilDue, survey.status);

                        return (
                            <motion.div
                                key={survey.id}
                                initial={{ opacity: 0, y: 12 }}
                                animate={{ opacity: 1, y: 0 }}
                                transition={{ delay: i * 0.05 }}
                                className="card p-4 hover:shadow-md transition-shadow"
                            >
                                <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
                                    <div className="flex-1 min-w-0">
                                        <div className="flex items-center gap-2 flex-wrap">
                                            <Link
                                                to={`/surveys/${survey.id}`}
                                                className="font-semibold text-foreground hover:text-accent transition-colors"
                                            >
                                                {surveyTypeLabels[survey.surveyType] || survey.surveyType}
                                            </Link>
                                            <SurveyStatusBadge status={survey.status} />
                                            {survey.findings && survey.findings.length > 0 && (
                                                <span className="text-xs bg-red-500/10 text-red-500 px-2 py-0.5 rounded-full">
                                                    {survey.findings.length} {i18t('surveys.finding')}
                                                </span>
                                            )}
                                        </div>
                                        <p className="text-sm text-muted-foreground mt-1">
                                            {survey.description || i18t('surveys.noDescription')}
                                        </p>
                                        <div className="flex flex-wrap items-center gap-4 mt-2 text-sm">
                                            <span className="flex items-center gap-1.5 text-muted-foreground">
                                                <Building2 size={14} />
                                                {survey.facility.name}
                                            </span>
                                            <span className="flex items-center gap-1.5 text-muted-foreground">
                                                <span className="font-medium">{survey.classSociety}</span>
                                            </span>
                                            {survey.surveyorName && (
                                                <span className="text-muted-foreground">
                                                    {i18t('surveys.surveyor')}: {survey.surveyorName}
                                                </span>
                                            )}
                                        </div>
                                    </div>

                                    <div className="flex items-center gap-4 sm:flex-col sm:items-end sm:gap-1">
                                        <div className={cn('flex items-center gap-1.5 text-sm font-medium', dueDateColor)}>
                                            <Calendar size={14} />
                                            {daysUntilDue < 0
                                                ? `${Math.abs(daysUntilDue)} ${i18t('surveys.daysOverdue')}`
                                                : daysUntilDue === 0
                                                    ? i18t('surveys.dueToday')
                                                    : `${daysUntilDue} ${i18t('surveys.daysRemaining')}`}
                                        </div>
                                        <span className="text-xs text-muted-foreground">
                                            Due: {new Date(survey.dueDate).toLocaleDateString()}
                                        </span>
                                    </div>

                                    {canManage && (
                                        <div className="flex items-center gap-1 sm:flex-col">
                                            {survey.status !== SurveyStatus.COMPLETED && (
                                                <button
                                                    onClick={() => statusMutation.mutate({ id: survey.id, status: SurveyStatus.COMPLETED })}
                                                    className="p-1.5 text-muted-foreground hover:text-green-500 rounded transition-colors"
                                                    title={i18t('surveys.markCompleted')}
                                                >
                                                    <CheckCircle className="w-4 h-4" />
                                                </button>
                                            )}
                                            <button
                                                onClick={() => openModal(survey)}
                                                className="p-1.5 text-muted-foreground hover:text-foreground rounded transition-colors"
                                                title={i18t('common.edit')}
                                            >
                                                <Edit className="w-4 h-4" />
                                            </button>
                                            <button
                                                onClick={() => setDeleteId(survey.id)}
                                                className="p-1.5 text-muted-foreground hover:text-destructive rounded transition-colors"
                                                title={i18t('common.delete')}
                                            >
                                                <Trash2 className="w-4 h-4" />
                                            </button>
                                        </div>
                                    )}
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
                title={editingSurvey ? i18t('surveys.edit') : i18t('surveys.create')}
                size="lg"
            >
                <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                            <label className="label">{i18t('surveys.surveyType')} *</label>
                            <select
                                {...register('surveyType', { required: i18t('surveys.typeRequired') })}
                                className="input"
                            >
                                {Object.entries(surveyTypeLabels).map(([value, label]) => (
                                    <option key={value} value={value}>{label}</option>
                                ))}
                            </select>
                            {errors.surveyType && (
                                <p className="text-sm text-destructive mt-1">{errors.surveyType.message}</p>
                            )}
                        </div>
                        <div>
                            <label className="label">{i18t('surveys.classSociety')} *</label>
                            <select
                                {...register('classSociety', { required: i18t('surveys.classSocietyRequired') })}
                                className="input"
                            >
                                {Object.entries(classSocietyLabels).map(([value, label]) => (
                                    <option key={value} value={value}>{label}</option>
                                ))}
                            </select>
                        </div>
                    </div>

                    <div>
                        <label className="label">{t.facility} *</label>
                        <select
                            {...register('facilityId', { required: i18t('surveys.dueDateRequired') })}
                            className="input"
                        >
                            <option value="">{i18t('common.select')}...</option>
                            {facilities.map((f: any) => (
                                <option key={f.id} value={f.id}>{f.name}</option>
                            ))}
                        </select>
                        {errors.facilityId && (
                            <p className="text-sm text-destructive mt-1">{errors.facilityId.message}</p>
                        )}
                    </div>

                    <div>
                        <label className="label">{i18t('surveys.description')}</label>
                        <textarea
                            {...register('description')}
                            className="input"
                            rows={2}
                            placeholder={i18t('surveys.descriptionPlaceholder')}
                        />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                            <label className="label">{i18t('surveys.surveyorName')}</label>
                            <input
                                {...register('surveyorName')}
                                className="input"
                                placeholder={i18t('surveys.surveyorNamePlaceholder')}
                            />
                        </div>
                        <div>
                            <label className="label">{i18t('surveys.surveyorEmail')}</label>
                            <input
                                {...register('surveyorEmail')}
                                type="email"
                                className="input"
                                placeholder={i18t('surveys.surveyorEmailPlaceholder')}
                            />
                        </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                        <div>
                            <label className="label">{i18t('surveys.dueDate')} *</label>
                            <input
                                {...register('dueDate', { required: i18t('surveys.dueDateRequired') })}
                                type="date"
                                className="input"
                            />
                        </div>
                        <div>
                            <label className="label">{i18t('surveys.windowStart')}</label>
                            <input
                                {...register('windowStart')}
                                type="date"
                                className="input"
                            />
                        </div>
                        <div>
                            <label className="label">{i18t('surveys.windowEnd')}</label>
                            <input
                                {...register('windowEnd')}
                                type="date"
                                className="input"
                            />
                        </div>
                    </div>

                    <div>
                        <label className="label">{i18t('surveys.estimatedCost')}</label>
                        <input
                            {...register('estimatedCost')}
                            type="number"
                            step="0.01"
                            min="0"
                            className="input"
                            placeholder="0.00"
                        />
                    </div>

                    <div>
                        <label className="label">{i18t('surveys.notes')}</label>
                        <textarea
                            {...register('notes')}
                            className="input"
                            rows={2}
                            placeholder={i18t('surveys.notesPlaceholder')}
                        />
                    </div>

                    <div>
                        <label className="label">{i18t('surveys.findings')}</label>
                        <FindingsList findings={findings} onChange={setFindings} />
                    </div>

                    <div className="flex justify-end gap-3 pt-4 border-t">
                        <button type="button" onClick={closeModal} className="btn-secondary">
                            {i18t('surveys.cancel')}
                        </button>
                        <button
                            type="submit"
                            className="btn-primary"
                            disabled={createMutation.isPending || updateMutation.isPending}
                        >
                            {(createMutation.isPending || updateMutation.isPending) && (
                                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                            )}
                            {editingSurvey ? i18t('surveys.update') : i18t('common.create')}
                        </button>
                    </div>
                </form>
            </Modal>

            {/* Delete Confirmation */}
            <ConfirmDialog
                isOpen={!!deleteId}
                onClose={() => setDeleteId(null)}
                onConfirm={() => deleteId && deleteMutation.mutate(deleteId)}
                title={i18t('surveys.deleteTitle')}
                message={i18t('surveys.deleteConfirm')}
                confirmText={i18t('common.delete')}
                isDestructive
            />
        </div>
    );
}
