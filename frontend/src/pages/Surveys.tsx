import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { surveysAPI, SurveyFilters, Survey, SurveyStatus } from '../services/api/surveys';
import { queryKeys } from '../services/queryKeys';
import { useAuthStore, isManager } from '../store/authStore';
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
    CheckCircle,
} from '@phosphor-icons/react';
import { motion } from 'framer-motion';
import ConfirmDialog from '../components/ConfirmDialog';
import { cn } from '../lib/utils';
import { formatDateTime } from '../lib/format';
import { apiErrorMessage } from '../lib/apiError';
import {
    CLASS_SOCIETY_DEFINITIONS,
    SURVEY_STATUS_DEFINITIONS,
    SURVEY_TYPE_DEFINITIONS,
    resolveClassSocietyLabel,
    resolveSurveyStatusLabel,
    resolveSurveyTypeLabel,
    surveyStatusColorClass,
} from '../lib/surveyLabels';

export default function Surveys() {
    const user = useAuthStore((state) => state.user);
    const { t: i18t } = useTranslation();
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const canManage = isManager(user);

    const [filters, setFilters] = useState<SurveyFilters>({});
    const [deleteId, setDeleteId] = useState<string | null>(null);
    const [showFilters, setShowFilters] = useState(false);

    // Fetch surveys
    const { data: surveysData, isLoading, isError } = useQuery({
        queryKey: queryKeys.surveys.all(filters),
        queryFn: () => surveysAPI.getAll(filters),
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
            toast.error(apiErrorMessage(error, i18t('surveys.deleteFailed')));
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
            toast.error(apiErrorMessage(error, i18t('surveys.statusUpdateFailed')));
        },
    });

    const getDaysUntilDue = (dueDate: string) => {
        const days = Math.ceil((new Date(dueDate).getTime() - Date.now()) / (1000 * 60 * 60 * 24));
        return days;
    };

    const getDueDateColor = (days: number, status: SurveyStatus) => {
        if (status === 'COMPLETED') return 'text-n-ok';
        if (days < 0) return 'text-n-crit';
        if (days <= 7) return 'text-n-crit';
        if (days <= 30) return 'text-n-warn';
        return 'text-n-muted';
    };

    const surveys: Survey[] = surveysData?.data || [];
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
                <div className="w-16 h-16 rounded-lg bg-n-crit/10 flex items-center justify-center mb-4">
                    <ClipboardList className="w-8 h-8 text-n-crit" />
                </div>
                <p className="text-lg font-semibold">{i18t('surveys.loadError')}</p>
                <p className="text-n-muted mt-1 text-sm">{i18t('surveys.loadErrorDesc')}</p>
            </div>
        );
    }

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div>
                    <h1 className="page-title">{i18t('surveys.title')}</h1>
                    <p className="page-subtitle">{i18t('surveys.recordCount', { count: surveys.length })}</p>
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
                        <button
                            className="btn-primary"
                            onClick={() => navigate('/surveys/new')}
                        >
                            <Plus size={16} className="mr-2" />
                            {i18t('surveys.create')}
                        </button>
                    )}
                </div>
            </div>

            {/* Filters */}
            {showFilters && (
                <div className="card p-4 space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                        <div>
                            <label className="label" htmlFor="survey-status-filter">
                                {i18t('surveys.status')}
                            </label>
                            <select
                                id="survey-status-filter"
                                className="input"
                                value={filters.status || ''}
                                onChange={(e) => setFilters({ ...filters, status: e.target.value as SurveyStatus || undefined })}
                            >
                                <option value="">{i18t('surveys.allStatuses')}</option>
                                {SURVEY_STATUS_DEFINITIONS.map(({ value }) => (
                                    <option key={value} value={value}>
                                        {resolveSurveyStatusLabel(value, i18t)}
                                    </option>
                                ))}
                            </select>
                        </div>
                        <div>
                            <label className="label" htmlFor="survey-type-filter">
                                {i18t('surveys.surveyType')}
                            </label>
                            <select
                                id="survey-type-filter"
                                className="input"
                                value={filters.surveyType || ''}
                                onChange={(e) => setFilters({ ...filters, surveyType: e.target.value || undefined })}
                            >
                                <option value="">{i18t('surveys.allTypes')}</option>
                                {SURVEY_TYPE_DEFINITIONS.map(({ value }) => (
                                    <option key={value} value={value}>
                                        {resolveSurveyTypeLabel(value, i18t)}
                                    </option>
                                ))}
                            </select>
                        </div>
                        <div>
                            <label className="label" htmlFor="survey-class-filter">
                                {i18t('surveys.classSociety')}
                            </label>
                            <select
                                id="survey-class-filter"
                                className="input"
                                value={filters.classSociety || ''}
                                onChange={(e) => setFilters({ ...filters, classSociety: e.target.value || undefined })}
                            >
                                <option value="">{i18t('surveys.allSocieties')}</option>
                                {CLASS_SOCIETY_DEFINITIONS.map(({ value }) => (
                                    <option key={value} value={value}>
                                        {resolveClassSocietyLabel(value, i18t)}
                                    </option>
                                ))}
                            </select>
                        </div>
                        <div>
                            <label className="label" htmlFor="survey-search-filter">
                                {i18t('surveys.search')}
                            </label>
                            <div className="relative">
                                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-n-muted" />
                                <input
                                    id="survey-search-filter"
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
                            className="text-sm text-n-muted hover:text-n-text"
                        >
                            {i18t('surveys.clearFilters')}
                        </button>
                    </div>
                </div>
            )}

            {/* Survey List */}
            {surveys.length === 0 ? (
                <div className="card flex flex-col items-center py-16">
                    <div className="p-4 rounded-lg bg-n-panel-alt mb-4">
                        <ClipboardList size={32} className="text-n-muted" />
                    </div>
                    <p className="text-base font-semibold">{i18t('surveys.noSurveys')}</p>
                    <p className="text-sm text-n-muted mt-1 mb-6">
                        {filters.status || filters.surveyType || filters.search
                            ? i18t('surveys.noSurveysFilterHint')
                            : i18t('surveys.noSurveysHint')}
                    </p>
                    {canManage && (
                        <button className="btn-primary" onClick={() => navigate('/surveys/new')}>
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
                                                className="font-semibold text-n-text hover:text-n-accent transition-colors"
                                            >
                                                {resolveSurveyTypeLabel(survey.surveyType, i18t)}
                                            </Link>
                                            <span
                                                className={cn(
                                                    'inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium',
                                                    surveyStatusColorClass(survey.status),
                                                )}
                                            >
                                                {resolveSurveyStatusLabel(survey.status, i18t)}
                                            </span>
                                            {survey.findings && survey.findings.length > 0 && (
                                                <span className="text-xs bg-red-500/10 text-red-500 px-2 py-0.5 rounded-full">
                                                    {survey.findings.length} {i18t('surveys.finding')}
                                                </span>
                                            )}
                                        </div>
                                        <p className="text-sm text-n-muted mt-1">
                                            {survey.description || i18t('surveys.noDescription')}
                                        </p>
                                        <div className="flex flex-wrap items-center gap-4 mt-2 text-sm">
                                            <span className="flex items-center gap-1.5 text-n-muted">
                                                <Building2 size={14} />
                                                {survey.facility.name}
                                            </span>
                                            <span className="flex items-center gap-1.5 text-n-muted">
                                                <span className="font-medium">
                                                    {resolveClassSocietyLabel(survey.classSociety, i18t)}
                                                </span>
                                            </span>
                                            {survey.surveyorName && (
                                                <span className="text-n-muted">
                                                    {i18t('surveys.surveyor')}: {survey.surveyorName}
                                                </span>
                                            )}
                                        </div>
                                    </div>

                                    <div className="flex items-center gap-4 sm:flex-col sm:items-end sm:gap-1">
                                        <div className={cn('flex items-center gap-1.5 text-sm font-medium', dueDateColor)}>
                                            <Calendar size={14} />
                                            {daysUntilDue < 0
                                                ? i18t('surveys.daysOverdueCount', { count: Math.abs(daysUntilDue) })
                                                : daysUntilDue === 0
                                                    ? i18t('surveys.dueToday')
                                                    : i18t('surveys.daysRemainingCount', { count: daysUntilDue })}
                                        </div>
                                        <span className="text-xs text-n-muted">
                                            {i18t('surveys.dueLabel')} {formatDateTime(survey.dueDate)}
                                        </span>
                                    </div>

                                    {canManage && (
                                        <div className="flex items-center gap-1 sm:flex-col">
                                            {survey.status !== SurveyStatus.COMPLETED && (
                                                <button
                                                    onClick={() => statusMutation.mutate({ id: survey.id, status: SurveyStatus.COMPLETED })}
                                                    className="p-1.5 text-n-muted hover:text-n-ok rounded transition-colors"
                                                    title={i18t('surveys.markCompleted')}
                                                    aria-label={i18t('surveys.markCompleted')}
                                                >
                                                    <CheckCircle className="w-4 h-4" />
                                                </button>
                                            )}
                                            <button
                                                onClick={() => navigate(`/surveys/${survey.id}/edit`)}
                                                className="p-1.5 text-n-muted hover:text-n-text rounded transition-colors"
                                                title={i18t('common.edit')}
                                                aria-label={i18t('common.edit')}
                                            >
                                                <Edit className="w-4 h-4" />
                                            </button>
                                            <button
                                                onClick={() => setDeleteId(survey.id)}
                                                className="p-1.5 text-n-muted hover:text-n-crit rounded transition-colors"
                                                title={i18t('common.delete')}
                                                aria-label={i18t('common.delete')}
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
