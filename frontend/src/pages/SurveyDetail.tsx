import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { surveysAPI, Survey, SurveyStatus } from '../services/api/surveys';
import { queryKeys } from '../services/queryKeys';
import { useAuthStore, isManager } from '../store/authStore';
import { FindingsList } from '../components/surveys/FindingsList';
import toast from 'react-hot-toast';
import {
    ArrowLeft,
    Buildings as Building2,
    Calendar,
    CurrencyDollar as DollarSign,
    FileText,
    Warning as AlertTriangle,
    CheckCircle,
    Clock,
    PencilSimple as Edit,
    Trash as Trash2,
    DownloadSimple as Download,
    User,
    EnvelopeSimple as Mail,
} from '@phosphor-icons/react';
import { motion } from 'framer-motion';
import ConfirmDialog from '../components/ConfirmDialog';
import { safeExternalUrl } from '../lib/safeNavigation';
import { formatCurrency, formatDateTime } from '../lib/format';
import { cn } from '../lib/utils';
import {
    SURVEY_STATUS_DEFINITIONS,
    resolveClassSocietyLabel,
    resolveFindingSeverityLabel,
    resolveFindingStatusLabel,
    resolveSurveyStatusLabel,
    resolveSurveyTypeLabel,
    surveyStatusColorClass,
} from '../lib/surveyLabels';

/** Set by the due date on the server, never by a button. */
const DATE_DRIVEN_STATUSES = new Set<SurveyStatus>([SurveyStatus.SCHEDULED, SurveyStatus.DUE_SOON, SurveyStatus.OVERDUE]);
const FOLLOW_DUE_DATE = 'FOLLOW_DUE_DATE';

const MALWARE_STATUS_KEYS: Record<string, string> = {
    NOT_SCANNED: 'manuals.malwareStatus.NOT_SCANNED',
    PENDING: 'manuals.malwareStatus.PENDING',
    CLEAN: 'manuals.malwareStatus.CLEAN',
    INFECTED: 'manuals.malwareStatus.INFECTED',
    FAILED: 'manuals.malwareStatus.FAILED',
};

export default function SurveyDetail() {
    const { id } = useParams<{ id: string }>();
    const navigate = useNavigate();
    const { t: i18t } = useTranslation();
    const user = useAuthStore((state) => state.user);
    const queryClient = useQueryClient();
    const canManage = isManager(user);

    const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);

    // Fetch survey
    const { data: surveyData, isLoading, isError } = useQuery({
        queryKey: queryKeys.surveys.detail(id!),
        queryFn: () => surveysAPI.getById(id!),
        enabled: !!id,
    });

    const survey: Survey | undefined = surveyData?.data;

    // Status mutation
    const statusMutation = useMutation({
        mutationFn: (status: SurveyStatus | typeof FOLLOW_DUE_DATE) => (status === FOLLOW_DUE_DATE
            ? surveysAPI.followDueDate(id!)
            : surveysAPI.updateStatus(id!, status)),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.surveys.detail(id!) });
            queryClient.invalidateQueries({ queryKey: queryKeys.surveys.all() });
            toast.success(i18t('surveys.statusUpdated'));
        },
        onError: () => {
            toast.error(i18t('surveys.statusUpdateFailed'));
        },
    });

    // Delete mutation
    const deleteMutation = useMutation({
        mutationFn: () => surveysAPI.delete(id!),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.surveys.all() });
            toast.success(i18t('surveys.deleted'));
            navigate('/surveys');
        },
        onError: () => {
            toast.error(i18t('surveys.deleteFailed'));
        },
    });

    const getDaysUntilDue = (dueDate: string) => {
        const days = Math.ceil((new Date(dueDate).getTime() - Date.now()) / (1000 * 60 * 60 * 24));
        return days;
    };

    const getDueDateBadge = (days: number, status: SurveyStatus) => {
        if (status === 'COMPLETED') {
            return {
                text: resolveSurveyStatusLabel(SurveyStatus.COMPLETED, i18t),
                color: 'bg-n-ok/10 text-n-ok',
                icon: CheckCircle,
            };
        }
        if (days < 0) {
            return {
                text: i18t('surveys.daysOverdueCount', { count: Math.abs(days) }),
                color: 'bg-n-crit/10 text-n-crit',
                icon: AlertTriangle,
            };
        }
        if (days === 0) {
            return { text: i18t('surveys.dueToday'), color: 'bg-n-warn/10 text-n-warn', icon: Clock };
        }
        if (days <= 7) {
            return {
                text: i18t('surveys.daysRemainingCount', { count: days }),
                color: 'bg-n-warn/10 text-n-warn',
                icon: Clock,
            };
        }
        return {
            text: i18t('surveys.daysRemainingCount', { count: days }),
            color: 'bg-n-accent/10 text-n-accent',
            icon: Calendar,
        };
    };

    if (isLoading) {
        return (
            <div className="space-y-6">
                <div className="h-8 w-48 skeleton" />
                <div className="h-64 skeleton rounded-lg" />
            </div>
        );
    }

    if (isError || !survey) {
        return (
            <div className="flex flex-col items-center justify-center h-64 text-center">
                <div className="w-16 h-16 rounded-lg bg-n-crit/10 flex items-center justify-center mb-4">
                    <AlertTriangle className="w-8 h-8 text-n-crit" />
                </div>
                <p className="text-lg font-semibold text-n-text">{i18t('surveys.notFound')}</p>
                <p className="text-n-muted mt-1 text-sm">{i18t('surveys.notFoundDescription')}</p>
                <Link to="/surveys" className="btn-secondary mt-4">
                    <ArrowLeft className="w-4 h-4 mr-2" />
                    {i18t('surveys.backToList')}
                </Link>
            </div>
        );
    }

    const daysUntilDue = getDaysUntilDue(survey.dueDate);
    const dueBadge = getDueDateBadge(daysUntilDue, survey.status);
    const DueIcon = dueBadge.icon;
    const findingCount = survey.findingRecords?.length ?? survey.findings?.length ?? 0;

    return (
        <div className="space-y-6">
            {/* Back Navigation */}
            <div className="flex items-center gap-2">
                <Link
                    to="/surveys"
                    className="flex items-center gap-1 text-sm text-n-muted hover:text-n-text transition-colors"
                >
                    <ArrowLeft className="w-4 h-4" />
                    {i18t('surveys.backToList')}
                </Link>
            </div>

            {/* Header */}
            <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4">
                <div>
                    <div className="flex items-center gap-2 flex-wrap">
                        <h1 className="page-title">
                            {resolveSurveyTypeLabel(survey.surveyType, i18t)}
                        </h1>
                        <span
                            className={cn(
                                'inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium',
                                surveyStatusColorClass(survey.status),
                            )}
                        >
                            {resolveSurveyStatusLabel(survey.status, i18t)}
                        </span>
                    </div>
                    <div className="flex items-center gap-2 mt-2 text-sm text-n-muted">
                        <Building2 className="w-4 h-4" />
                        <Link
                            to={`/facilities/${survey.facilityId}`}
                            className="hover:text-n-accent transition-colors"
                        >
                            {survey.facility.name}
                        </Link>
                        {survey.facility.identifier && (
                            <span>· {survey.facility.identifier}</span>
                        )}
                    </div>
                </div>

                <div className="flex items-center gap-2">
                    {canManage && (
                        <>
                            <button
                                onClick={() => navigate(`/surveys/${survey.id}/edit`)}
                                className="btn-secondary"
                            >
                                <Edit className="w-4 h-4 mr-2" />
                                {i18t('common.edit')}
                            </button>
                            <button
                                onClick={() => setShowDeleteConfirm(true)}
                                className="btn-secondary text-n-crit hover:bg-n-crit/10"
                            >
                                <Trash2 className="w-4 h-4 mr-2" />
                                {i18t('common.delete')}
                            </button>
                        </>
                    )}
                </div>
            </div>

            {/* Status Bar */}
            {canManage && (
                <div className="card p-4">
                    <label className="label text-xs uppercase tracking-wide">
                        {i18t('surveys.updateStatus')}
                    </label>
                    <p className="text-xs text-n-muted mt-1">{i18t('surveys.statusFollowsDueDate')}</p>
                    <div className="flex flex-wrap gap-2 mt-2">
                        {/* Scheduled, due soon and overdue follow the due date (the daily job sets them). */}
                        {SURVEY_STATUS_DEFINITIONS.filter((option) => !DATE_DRIVEN_STATUSES.has(option.value)).map((option) => (
                            <button
                                key={option.value}
                                onClick={() => statusMutation.mutate(option.value as SurveyStatus)}
                                disabled={survey.status === option.value || statusMutation.isPending}
                                className={cn(
                                    'flex items-center gap-2 px-3 py-1.5 rounded-lg text-sm font-medium transition-all',
                                    survey.status === option.value
                                        ? option.colorClass
                                        : 'bg-n-panel-alt hover:bg-n-border/40 text-n-muted',
                                    statusMutation.isPending && 'opacity-50 cursor-not-allowed'
                                )}
                            >
                                <span className={cn('w-2 h-2 rounded-full', option.colorClass)} />
                                {resolveSurveyStatusLabel(option.value, i18t)}
                            </button>
                        ))}
                        {(survey.status === SurveyStatus.IN_PROGRESS || survey.status === SurveyStatus.POSTPONED) && (
                            // Back to the due date; a completed survey is not reopened.
                            <button
                                onClick={() => statusMutation.mutate(FOLLOW_DUE_DATE)}
                                disabled={statusMutation.isPending}
                                className="px-3 py-1.5 rounded-lg text-sm font-medium bg-n-panel-alt hover:bg-n-border/40 text-n-muted"
                            >
                                {i18t('surveys.followDueDate')}
                            </button>
                        )}
                    </div>
                </div>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                {/* Main Info */}
                <div className="lg:col-span-2 space-y-6">
                    {/* Overview Card */}
                    <motion.div
                        initial={{ opacity: 0, y: 20 }}
                        animate={{ opacity: 1, y: 0 }}
                        className="card"
                    >
                        <div className="p-4 border-b">
                            <h2 className="font-semibold flex items-center gap-2">
                                <FileText className="w-5 h-5 text-n-accent" />
                                {i18t('surveys.overview')}
                            </h2>
                        </div>
                        <div className="p-4 space-y-4">
                            {survey.description && (
                                <div>
                                    <label className="label text-xs uppercase">
                                        {i18t('surveys.description')}
                                    </label>
                                    <p className="text-sm mt-1">{survey.description}</p>
                                </div>
                            )}

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                <div className="flex items-center gap-3 p-3 rounded-lg bg-n-panel-alt">
                                    <Calendar className="w-5 h-5 text-n-muted" />
                                    <div>
                                        <p className="text-xs text-n-muted">{i18t('surveys.dueDate')}</p>
                                        <p className="font-medium">
                                            {formatDateTime(survey.dueDate)}
                                        </p>
                                    </div>
                                </div>

                                <div className={cn(
                                    'flex items-center gap-3 p-3 rounded-lg',
                                    dueBadge.color
                                )}>
                                    <DueIcon className="w-5 h-5" />
                                    <div>
                                        <p className="text-xs opacity-80">{i18t('surveys.timeStatus')}</p>
                                        <p className="font-medium">{dueBadge.text}</p>
                                    </div>
                                </div>
                            </div>

                            {(survey.windowStart || survey.windowEnd) && (
                                <div className="flex items-center gap-3 p-3 rounded-lg bg-n-panel-alt">
                                    <Clock className="w-5 h-5 text-n-muted" />
                                    <div>
                                        <p className="text-xs text-n-muted">{i18t('surveys.surveyWindow')}</p>
                                        <p className="font-medium">
                                            {survey.windowStart && formatDateTime(survey.windowStart)}
                                            {survey.windowStart && survey.windowEnd && ' — '}
                                            {survey.windowEnd && formatDateTime(survey.windowEnd)}
                                        </p>
                                    </div>
                                </div>
                            )}

                            {survey.completedDate && (
                                <div className="flex items-center gap-3 p-3 rounded-lg bg-green-500/10 text-green-600">
                                    <CheckCircle className="w-5 h-5" />
                                    <div>
                                        <p className="text-xs opacity-80">
                                            {resolveSurveyStatusLabel(SurveyStatus.COMPLETED, i18t)}
                                        </p>
                                        <p className="font-medium">
                                            {formatDateTime(survey.completedDate)}
                                        </p>
                                    </div>
                                </div>
                            )}
                        </div>
                    </motion.div>

                    {/* Surveyor Info */}
                    {(survey.surveyorName || survey.surveyorEmail) && (
                        <motion.div
                            initial={{ opacity: 0, y: 20 }}
                            animate={{ opacity: 1, y: 0 }}
                            transition={{ delay: 0.1 }}
                            className="card"
                        >
                            <div className="p-4 border-b">
                                <h2 className="font-semibold flex items-center gap-2">
                                    <User className="w-5 h-5 text-n-accent" />
                                    {i18t('surveys.surveyorInfo')}
                                </h2>
                            </div>
                            <div className="p-4 space-y-3">
                                {survey.surveyorName && (
                                    <div className="flex items-center gap-3">
                                        <User className="w-4 h-4 text-n-muted" />
                                        <span className="text-sm text-n-text">{survey.surveyorName}</span>
                                    </div>
                                )}
                                {survey.surveyorEmail && (
                                    <div className="flex items-center gap-3">
                                        <Mail className="w-4 h-4 text-n-muted" />
                                        <a
                                            href={`mailto:${survey.surveyorEmail}`}
                                            className="text-sm text-n-accent hover:underline"
                                        >
                                            {survey.surveyorEmail}
                                        </a>
                                    </div>
                                )}
                            </div>
                        </motion.div>
                    )}

                    {/* Findings */}
                    <motion.div
                        initial={{ opacity: 0, y: 20 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ delay: 0.2 }}
                        className="card"
                    >
                        <div className="p-4 border-b flex items-center justify-between">
                            <h2 className="font-semibold flex items-center gap-2">
                                <AlertTriangle className="w-5 h-5 text-n-accent" />
                                {i18t('surveys.findings')}
                                {findingCount > 0 && (
                                    <span className="text-xs bg-n-panel-alt text-n-muted px-2 py-0.5 rounded-full">
                                        {findingCount}
                                    </span>
                                )}
                            </h2>
                        </div>
                        <div className="p-4">
                            <p className="mb-3 rounded-lg border border-n-border bg-n-panel-alt p-3 text-xs text-n-muted" role="note">
                                {i18t('common.classWorkflowDisclaimer')}
                            </p>
                            {(survey.findingRecords?.length ?? 0) > 0 ? (
                                <div className="space-y-3">
                                    {survey.findingRecords?.map((finding) => (
                                        <div key={finding.id} className="rounded-lg border border-n-border p-3">
                                            <div className="flex flex-wrap items-center gap-2">
                                                <span className="font-medium text-n-text">{finding.description}</span>
                                                <span className="badge text-xs">
                                                    {resolveFindingSeverityLabel(finding.severity.toLowerCase(), i18t)}
                                                </span>
                                                <span className="badge text-xs">
                                                    {resolveFindingStatusLabel(
                                                        finding.status === 'CLOSED' ? 'resolved' : finding.status.toLowerCase(),
                                                        i18t,
                                                    )}
                                                </span>
                                            </div>
                                            <div className="mt-2 grid gap-1 text-xs text-n-muted sm:grid-cols-2">
                                                <span>{i18t('compliance.assessedBy')}: {finding.owner.name}</span>
                                                <span>{i18t('surveys.dueDate')}: {formatDateTime(finding.dueDate)}</span>
                                                <span>{finding.correctiveWorkOrder.workOrderNumber} · {finding.correctiveWorkOrder.title}</span>
                                                {finding.closureEvidenceDocument && (
                                                    <span>
                                                        {finding.closureEvidenceDocument.fileName} · {i18t(
                                                            MALWARE_STATUS_KEYS[finding.closureEvidenceDocument.malwareScanStatus]
                                                            ?? 'manuals.malwareStatus.NOT_SCANNED',
                                                        )}
                                                    </span>
                                                )}
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            ) : (
                                <FindingsList
                                    findings={survey.findings || []}
                                    onChange={() => {}}
                                    readOnly
                                />
                            )}
                        </div>
                    </motion.div>

                    {/* Conditions */}
                    {survey.conditions && (
                        <motion.div
                            initial={{ opacity: 0, y: 20 }}
                            animate={{ opacity: 1, y: 0 }}
                            transition={{ delay: 0.3 }}
                            className="card"
                        >
                            <div className="p-4 border-b">
                                <h2 className="font-semibold flex items-center gap-2">
                                    <FileText className="w-5 h-5 text-n-accent" />
                                    {i18t('surveys.conditions')}
                                </h2>
                            </div>
                            <div className="p-4">
                                <p className="text-sm whitespace-pre-wrap">{survey.conditions}</p>
                            </div>
                        </motion.div>
                    )}

                    {/* Notes */}
                    {survey.notes && (
                        <motion.div
                            initial={{ opacity: 0, y: 20 }}
                            animate={{ opacity: 1, y: 0 }}
                            transition={{ delay: 0.3 }}
                            className="card"
                        >
                            <div className="p-4 border-b">
                                <h2 className="font-semibold">{i18t('surveys.notes')}</h2>
                            </div>
                            <div className="p-4">
                                <p className="text-sm whitespace-pre-wrap">{survey.notes}</p>
                            </div>
                        </motion.div>
                    )}
                </div>

                {/* Sidebar */}
                <div className="space-y-6">
                    {/* Class Society & Type */}
                    <motion.div
                        initial={{ opacity: 0, x: 20 }}
                        animate={{ opacity: 1, x: 0 }}
                        className="card"
                    >
                        <div className="p-4 border-b">
                            <h3 className="font-semibold text-sm">{i18t('surveys.classification')}</h3>
                        </div>
                        <div className="p-4 space-y-4">
                            <div>
                                <p className="text-xs text-n-muted uppercase">{i18t('surveys.classSociety')}</p>
                                <p className="font-medium text-n-text">
                                    {resolveClassSocietyLabel(survey.classSociety, i18t)}
                                </p>
                            </div>
                            <div>
                                <p className="text-xs text-n-muted uppercase">{i18t('surveys.surveyType')}</p>
                                <p className="font-medium text-n-text">
                                    {resolveSurveyTypeLabel(survey.surveyType, i18t)}
                                </p>
                            </div>
                        </div>
                    </motion.div>

                    {/* Cost Summary */}
                    <motion.div
                        initial={{ opacity: 0, x: 20 }}
                        animate={{ opacity: 1, x: 0 }}
                        transition={{ delay: 0.1 }}
                        className="card"
                    >
                        <div className="p-4 border-b">
                            <h3 className="font-semibold text-sm flex items-center gap-2">
                                <DollarSign className="w-4 h-4" />
                                {i18t('surveys.costSummary')}
                            </h3>
                        </div>
                        <div className="p-4 space-y-4">
                            <div>
                                <p className="text-xs text-n-muted uppercase">{i18t('surveys.estimatedCost')}</p>
                                <p className="font-medium text-lg text-n-text">
                                    {survey.estimatedCost !== null
                                        ? formatCurrency(survey.estimatedCost)
                                        : '—'}
                                </p>
                            </div>
                            {survey.actualCost !== null && (
                                <div>
                                    <p className="text-xs text-n-muted uppercase">{i18t('surveys.actualCost')}</p>
                                    <p className="font-medium text-lg text-n-text">
                                        {formatCurrency(survey.actualCost)}
                                    </p>
                                </div>
                            )}
                            {survey.estimatedCost !== null && survey.actualCost !== null && (
                                <div className="pt-2 border-t border-n-border">
                                    <p className="text-xs text-n-muted uppercase">{i18t('surveys.variance')}</p>
                                    <p className={cn(
                                        'font-medium',
                                        survey.actualCost > survey.estimatedCost
                                            ? 'text-n-crit'
                                            : 'text-n-ok'
                                    )}>
                                        {formatCurrency(survey.actualCost - survey.estimatedCost)}
                                    </p>
                                </div>
                            )}
                        </div>
                    </motion.div>

                    {/* Document */}
                    {survey.documentUrl && (
                        <motion.div
                            initial={{ opacity: 0, x: 20 }}
                            animate={{ opacity: 1, x: 0 }}
                            transition={{ delay: 0.2 }}
                            className="card"
                        >
                            <div className="p-4 border-b">
                                <h3 className="font-semibold text-sm">{i18t('surveys.document')}</h3>
                            </div>
                            <div className="p-4">
                                {safeExternalUrl(survey.documentUrl) ? (
                                    <a
                                        href={safeExternalUrl(survey.documentUrl) ?? undefined}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="flex items-center gap-2 text-sm text-n-accent hover:underline"
                                    >
                                        <Download className="w-4 h-4" />
                                        {i18t('surveys.downloadReport')}
                                    </a>
                                ) : (
                                    <p className="text-xs text-n-muted break-all">{survey.documentUrl}</p>
                                )}
                            </div>
                        </motion.div>
                    )}

                    {/* Metadata */}
                    <motion.div
                        initial={{ opacity: 0, x: 20 }}
                        animate={{ opacity: 1, x: 0 }}
                        transition={{ delay: 0.3 }}
                        className="card"
                    >
                        <div className="p-4 border-b">
                            <h3 className="font-semibold text-sm">{i18t('surveys.metadata')}</h3>
                        </div>
                        <div className="p-4 space-y-2 text-sm">
                            <div className="flex justify-between">
                                <span className="text-n-muted">{i18t('surveys.created')}</span>
                                <span className="text-n-text-sub">{formatDateTime(survey.createdAt)}</span>
                            </div>
                            <div className="flex justify-between">
                                <span className="text-n-muted">{i18t('surveys.updated')}</span>
                                <span className="text-n-text-sub">{formatDateTime(survey.updatedAt)}</span>
                            </div>
                        </div>
                    </motion.div>
                </div>
            </div>

            {/* Delete Confirmation */}
            <ConfirmDialog
                isOpen={showDeleteConfirm}
                onClose={() => setShowDeleteConfirm(false)}
                onConfirm={() => deleteMutation.mutate()}
                title={i18t('surveys.deleteTitle')}
                message={i18t('surveys.deleteConfirm')}
                confirmText={i18t('common.delete')}
                isDestructive
            />
        </div>
    );
}
