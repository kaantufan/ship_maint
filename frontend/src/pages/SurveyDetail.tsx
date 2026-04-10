import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { surveysAPI, Survey, SurveyFinding, SurveyStatus } from '../services/api/surveys';
import { queryKeys } from '../services/queryKeys';
import { useAuthStore, isManager } from '../store/authStore';
import { SurveyStatusBadge } from '../components/surveys/SurveyStatusBadge';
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
    CircleNotch as Loader2,
    DownloadSimple as Download,
    User,
    EnvelopeSimple as Mail,
} from '@phosphor-icons/react';
import { motion } from 'framer-motion';
import { useForm } from 'react-hook-form';
import Modal from '../components/Modal';
import ConfirmDialog from '../components/ConfirmDialog';
import { cn } from '../lib/utils';

interface UpdateFormData {
    description: string;
    surveyorName: string;
    surveyorEmail: string;
    dueDate: string;
    windowStart: string;
    windowEnd: string;
    completedDate: string;
    estimatedCost: string;
    actualCost: string;
    notes: string;
    conditions: string;
}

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

const statusOptions = [
    { value: 'SCHEDULED', label: 'Scheduled', color: 'bg-blue-500' },
    { value: 'DUE_SOON', label: 'Due Soon', color: 'bg-yellow-500' },
    { value: 'OVERDUE', label: 'Overdue', color: 'bg-red-500' },
    { value: 'IN_PROGRESS', label: 'In Progress', color: 'bg-purple-500' },
    { value: 'COMPLETED', label: 'Completed', color: 'bg-green-500' },
    { value: 'POSTPONED', label: 'Postponed', color: 'bg-gray-500' },
];

export default function SurveyDetail() {
    const { id } = useParams<{ id: string }>();
    const navigate = useNavigate();
    const user = useAuthStore((state) => state.user);
    const queryClient = useQueryClient();
    const canManage = isManager(user);

    const [isEditModalOpen, setIsEditModalOpen] = useState(false);
    const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
    const [findings, setFindings] = useState<SurveyFinding[]>([]);

    const { register, handleSubmit, reset } = useForm<UpdateFormData>();

    // Fetch survey
    const { data: surveyData, isLoading, isError } = useQuery({
        queryKey: queryKeys.surveys.detail(id!),
        queryFn: () => surveysAPI.getById(id!),
        enabled: !!id,
    });

    const survey: Survey | undefined = surveyData?.data;

    // Update mutation
    const updateMutation = useMutation({
        mutationFn: (data: any) => surveysAPI.update(id!, data),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.surveys.detail(id!) });
            queryClient.invalidateQueries({ queryKey: queryKeys.surveys.all() });
            toast.success('Survey updated successfully');
            setIsEditModalOpen(false);
        },
        onError: (error: any) => {
            toast.error(error.response?.data?.error?.message || 'Failed to update survey');
        },
    });

    // Status mutation
    const statusMutation = useMutation({
        mutationFn: (status: SurveyStatus) => surveysAPI.updateStatus(id!, status),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.surveys.detail(id!) });
            queryClient.invalidateQueries({ queryKey: queryKeys.surveys.all() });
            toast.success('Status updated');
        },
        onError: (error: any) => {
            toast.error(error.response?.data?.error?.message || 'Failed to update status');
        },
    });

    // Delete mutation
    const deleteMutation = useMutation({
        mutationFn: () => surveysAPI.delete(id!),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.surveys.all() });
            toast.success('Survey deleted successfully');
            navigate('/surveys');
        },
        onError: (error: any) => {
            toast.error(error.response?.data?.error?.message || 'Failed to delete survey');
        },
    });

    // Open edit modal with current data
    const openEditModal = () => {
        if (!survey) return;

        reset({
            description: survey.description || '',
            surveyorName: survey.surveyorName || '',
            surveyorEmail: survey.surveyorEmail || '',
            dueDate: survey.dueDate ? new Date(survey.dueDate).toISOString().split('T')[0] : '',
            windowStart: survey.windowStart ? new Date(survey.windowStart).toISOString().split('T')[0] : '',
            windowEnd: survey.windowEnd ? new Date(survey.windowEnd).toISOString().split('T')[0] : '',
            completedDate: survey.completedDate ? new Date(survey.completedDate).toISOString().split('T')[0] : '',
            estimatedCost: survey.estimatedCost?.toString() || '',
            actualCost: survey.actualCost?.toString() || '',
            notes: survey.notes || '',
            conditions: survey.conditions || '',
        });
        setFindings(survey.findings || []);
        setIsEditModalOpen(true);
    };

    const onSubmit = (formData: UpdateFormData) => {
        const data = {
            description: formData.description || undefined,
            surveyorName: formData.surveyorName || undefined,
            surveyorEmail: formData.surveyorEmail || undefined,
            dueDate: formData.dueDate || undefined,
            windowStart: formData.windowStart || undefined,
            windowEnd: formData.windowEnd || undefined,
            completedDate: formData.completedDate || undefined,
            estimatedCost: formData.estimatedCost ? parseFloat(formData.estimatedCost) : undefined,
            actualCost: formData.actualCost ? parseFloat(formData.actualCost) : undefined,
            notes: formData.notes || undefined,
            conditions: formData.conditions || undefined,
            findings: findings.length > 0 ? findings : undefined,
        };

        updateMutation.mutate(data);
    };

    const getDaysUntilDue = (dueDate: string) => {
        const days = Math.ceil((new Date(dueDate).getTime() - Date.now()) / (1000 * 60 * 60 * 24));
        return days;
    };

    const getDueDateBadge = (days: number, status: SurveyStatus) => {
        if (status === 'COMPLETED') {
            return { text: 'Completed', color: 'bg-green-500/10 text-green-500', icon: CheckCircle };
        }
        if (days < 0) {
            return { text: `${Math.abs(days)} days overdue`, color: 'bg-red-500/10 text-red-500', icon: AlertTriangle };
        }
        if (days === 0) {
            return { text: 'Due today', color: 'bg-orange-500/10 text-orange-500', icon: Clock };
        }
        if (days <= 7) {
            return { text: `${days} days remaining`, color: 'bg-orange-500/10 text-orange-500', icon: Clock };
        }
        return { text: `${days} days remaining`, color: 'bg-blue-500/10 text-blue-500', icon: Calendar };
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
                <div className="w-16 h-16 rounded-lg bg-destructive/10 flex items-center justify-center mb-4">
                    <AlertTriangle className="w-8 h-8 text-destructive" />
                </div>
                <p className="text-lg font-semibold">Survey not found</p>
                <p className="text-muted-foreground mt-1 text-sm">The survey may have been deleted or you don't have access.</p>
                <Link to="/surveys" className="btn-secondary mt-4">
                    <ArrowLeft className="w-4 h-4 mr-2" />
                    Back to Surveys
                </Link>
            </div>
        );
    }

    const daysUntilDue = getDaysUntilDue(survey.dueDate);
    const dueBadge = getDueDateBadge(daysUntilDue, survey.status);
    const DueIcon = dueBadge.icon;

    return (
        <div className="space-y-6">
            {/* Back Navigation */}
            <div className="flex items-center gap-2">
                <Link
                    to="/surveys"
                    className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground transition-colors"
                >
                    <ArrowLeft className="w-4 h-4" />
                    Back to Surveys
                </Link>
            </div>

            {/* Header */}
            <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4">
                <div>
                    <div className="flex items-center gap-2 flex-wrap">
                        <h1 className="page-title">
                            {surveyTypeLabels[survey.surveyType] || survey.surveyType}
                        </h1>
                        <SurveyStatusBadge status={survey.status} />
                    </div>
                    <div className="flex items-center gap-2 mt-2 text-sm text-muted-foreground">
                        <Building2 className="w-4 h-4" />
                        <Link
                            to={`/facilities/${survey.facilityId}`}
                            className="hover:text-accent transition-colors"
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
                                onClick={openEditModal}
                                className="btn-secondary"
                            >
                                <Edit className="w-4 h-4 mr-2" />
                                Edit
                            </button>
                            <button
                                onClick={() => setShowDeleteConfirm(true)}
                                className="btn-secondary text-destructive hover:bg-destructive/10"
                            >
                                <Trash2 className="w-4 h-4 mr-2" />
                                Delete
                            </button>
                        </>
                    )}
                </div>
            </div>

            {/* Status Bar */}
            {canManage && (
                <div className="card p-4">
                    <label className="label text-xs uppercase tracking-wide">Update Status</label>
                    <div className="flex flex-wrap gap-2 mt-2">
                        {statusOptions.map((option) => (
                            <button
                                key={option.value}
                                onClick={() => statusMutation.mutate(option.value as SurveyStatus)}
                                disabled={survey.status === option.value || statusMutation.isPending}
                                className={cn(
                                    'flex items-center gap-2 px-3 py-1.5 rounded-lg text-sm font-medium transition-all',
                                    survey.status === option.value
                                        ? `${option.color} text-white`
                                        : 'bg-muted hover:bg-muted/80 text-muted-foreground',
                                    statusMutation.isPending && 'opacity-50 cursor-not-allowed'
                                )}
                            >
                                <span className={cn('w-2 h-2 rounded-full', option.color)} />
                                {option.label}
                            </button>
                        ))}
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
                                <FileText className="w-5 h-5 text-accent" />
                                Overview
                            </h2>
                        </div>
                        <div className="p-4 space-y-4">
                            {survey.description && (
                                <div>
                                    <label className="label text-xs uppercase">Description</label>
                                    <p className="text-sm mt-1">{survey.description}</p>
                                </div>
                            )}

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                <div className="flex items-center gap-3 p-3 rounded-lg bg-muted/50">
                                    <Calendar className="w-5 h-5 text-muted-foreground" />
                                    <div>
                                        <p className="text-xs text-muted-foreground">Due Date</p>
                                        <p className="font-medium">
                                            {new Date(survey.dueDate).toLocaleDateString()}
                                        </p>
                                    </div>
                                </div>

                                <div className={cn(
                                    'flex items-center gap-3 p-3 rounded-lg',
                                    dueBadge.color
                                )}>
                                    <DueIcon className="w-5 h-5" />
                                    <div>
                                        <p className="text-xs opacity-80">Time Status</p>
                                        <p className="font-medium">{dueBadge.text}</p>
                                    </div>
                                </div>
                            </div>

                            {(survey.windowStart || survey.windowEnd) && (
                                <div className="flex items-center gap-3 p-3 rounded-lg bg-muted/50">
                                    <Clock className="w-5 h-5 text-muted-foreground" />
                                    <div>
                                        <p className="text-xs text-muted-foreground">Survey Window</p>
                                        <p className="font-medium">
                                            {survey.windowStart && new Date(survey.windowStart).toLocaleDateString()}
                                            {survey.windowStart && survey.windowEnd && ' — '}
                                            {survey.windowEnd && new Date(survey.windowEnd).toLocaleDateString()}
                                        </p>
                                    </div>
                                </div>
                            )}

                            {survey.completedDate && (
                                <div className="flex items-center gap-3 p-3 rounded-lg bg-green-500/10 text-green-600">
                                    <CheckCircle className="w-5 h-5" />
                                    <div>
                                        <p className="text-xs opacity-80">Completed</p>
                                        <p className="font-medium">
                                            {new Date(survey.completedDate).toLocaleDateString()}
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
                                    <User className="w-5 h-5 text-accent" />
                                    Surveyor Information
                                </h2>
                            </div>
                            <div className="p-4 space-y-3">
                                {survey.surveyorName && (
                                    <div className="flex items-center gap-3">
                                        <User className="w-4 h-4 text-muted-foreground" />
                                        <span className="text-sm">{survey.surveyorName}</span>
                                    </div>
                                )}
                                {survey.surveyorEmail && (
                                    <div className="flex items-center gap-3">
                                        <Mail className="w-4 h-4 text-muted-foreground" />
                                        <a
                                            href={`mailto:${survey.surveyorEmail}`}
                                            className="text-sm text-accent hover:underline"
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
                                <AlertTriangle className="w-5 h-5 text-accent" />
                                Findings
                                {survey.findings && survey.findings.length > 0 && (
                                    <span className="text-xs bg-muted px-2 py-0.5 rounded-full">
                                        {survey.findings.length}
                                    </span>
                                )}
                            </h2>
                        </div>
                        <div className="p-4">
                            <FindingsList
                                findings={survey.findings || []}
                                onChange={() => {}}
                                readOnly
                            />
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
                                    <FileText className="w-5 h-5 text-accent" />
                                    Conditions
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
                                <h2 className="font-semibold">Notes</h2>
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
                            <h3 className="font-semibold text-sm">Classification</h3>
                        </div>
                        <div className="p-4 space-y-4">
                            <div>
                                <p className="text-xs text-muted-foreground uppercase">Class Society</p>
                                <p className="font-medium">{classSocietyLabels[survey.classSociety] || survey.classSociety}</p>
                            </div>
                            <div>
                                <p className="text-xs text-muted-foreground uppercase">Survey Type</p>
                                <p className="font-medium">{surveyTypeLabels[survey.surveyType] || survey.surveyType}</p>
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
                                Cost Summary
                            </h3>
                        </div>
                        <div className="p-4 space-y-4">
                            <div>
                                <p className="text-xs text-muted-foreground uppercase">Estimated Cost</p>
                                <p className="font-medium text-lg">
                                    {survey.estimatedCost
                                        ? `$${parseFloat(survey.estimatedCost.toString()).toLocaleString()}`
                                        : '—'}
                                </p>
                            </div>
                            {survey.actualCost && (
                                <div>
                                    <p className="text-xs text-muted-foreground uppercase">Actual Cost</p>
                                    <p className="font-medium text-lg">
                                        ${parseFloat(survey.actualCost.toString()).toLocaleString()}
                                    </p>
                                </div>
                            )}
                            {survey.estimatedCost && survey.actualCost && (
                                <div className="pt-2 border-t">
                                    <p className="text-xs text-muted-foreground uppercase">Variance</p>
                                    <p className={cn(
                                        'font-medium',
                                        parseFloat(survey.actualCost.toString()) > parseFloat(survey.estimatedCost.toString())
                                            ? 'text-red-500'
                                            : 'text-green-500'
                                    )}>
                                        ${(parseFloat(survey.actualCost.toString()) - parseFloat(survey.estimatedCost.toString())).toLocaleString()}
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
                                <h3 className="font-semibold text-sm">Document</h3>
                            </div>
                            <div className="p-4">
                                <a
                                    href={survey.documentUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="flex items-center gap-2 text-sm text-accent hover:underline"
                                >
                                    <Download className="w-4 h-4" />
                                    Download Report
                                </a>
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
                            <h3 className="font-semibold text-sm">Metadata</h3>
                        </div>
                        <div className="p-4 space-y-2 text-sm">
                            <div className="flex justify-between">
                                <span className="text-muted-foreground">Created</span>
                                <span>{new Date(survey.createdAt).toLocaleDateString()}</span>
                            </div>
                            <div className="flex justify-between">
                                <span className="text-muted-foreground">Updated</span>
                                <span>{new Date(survey.updatedAt).toLocaleDateString()}</span>
                            </div>
                        </div>
                    </motion.div>
                </div>
            </div>

            {/* Edit Modal */}
            <Modal
                isOpen={isEditModalOpen}
                onClose={() => setIsEditModalOpen(false)}
                title="Edit Survey"
                size="lg"
            >
                <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
                    <div>
                        <label className="label">Description</label>
                        <textarea
                            {...register('description')}
                            className="input"
                            rows={2}
                            placeholder="Survey description or scope..."
                        />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                            <label className="label">Surveyor Name</label>
                            <input
                                {...register('surveyorName')}
                                className="input"
                                placeholder="Name of surveyor"
                            />
                        </div>
                        <div>
                            <label className="label">Surveyor Email</label>
                            <input
                                {...register('surveyorEmail')}
                                type="email"
                                className="input"
                                placeholder="surveyor@example.com"
                            />
                        </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                        <div>
                            <label className="label">Due Date</label>
                            <input
                                {...register('dueDate')}
                                type="date"
                                className="input"
                            />
                        </div>
                        <div>
                            <label className="label">Window Start</label>
                            <input
                                {...register('windowStart')}
                                type="date"
                                className="input"
                            />
                        </div>
                        <div>
                            <label className="label">Window End</label>
                            <input
                                {...register('windowEnd')}
                                type="date"
                                className="input"
                            />
                        </div>
                    </div>

                    <div>
                        <label className="label">Completed Date</label>
                        <input
                            {...register('completedDate')}
                            type="date"
                            className="input"
                        />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                            <label className="label">Estimated Cost</label>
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
                            <label className="label">Actual Cost</label>
                            <input
                                {...register('actualCost')}
                                type="number"
                                step="0.01"
                                min="0"
                                className="input"
                                placeholder="0.00"
                            />
                        </div>
                    </div>

                    <div>
                        <label className="label">Conditions</label>
                        <textarea
                            {...register('conditions')}
                            className="input"
                            rows={3}
                            placeholder="Survey conditions, restrictions, or special requirements..."
                        />
                    </div>

                    <div>
                        <label className="label">Notes</label>
                        <textarea
                            {...register('notes')}
                            className="input"
                            rows={2}
                            placeholder="Additional notes..."
                        />
                    </div>

                    <div>
                        <label className="label">Findings</label>
                        <FindingsList findings={findings} onChange={setFindings} />
                    </div>

                    <div className="flex justify-end gap-3 pt-4 border-t">
                        <button
                            type="button"
                            onClick={() => setIsEditModalOpen(false)}
                            className="btn-secondary"
                        >
                            Cancel
                        </button>
                        <button
                            type="submit"
                            className="btn-primary"
                            disabled={updateMutation.isPending}
                        >
                            {updateMutation.isPending && (
                                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                            )}
                            Update Survey
                        </button>
                    </div>
                </form>
            </Modal>

            {/* Delete Confirmation */}
            <ConfirmDialog
                isOpen={showDeleteConfirm}
                onClose={() => setShowDeleteConfirm(false)}
                onConfirm={() => deleteMutation.mutate()}
                title="Delete Survey"
                message="Are you sure you want to delete this survey? This action cannot be undone."
                confirmText="Delete"
                isDestructive
            />
        </div>
    );
}
