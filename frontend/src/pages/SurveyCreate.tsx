import { useState, useEffect } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useForm } from 'react-hook-form';
import { ArrowLeft, FloppyDisk as Save, FileText, Buildings as Building2, Calendar, CurrencyDollar as DollarSign, Warning as AlertTriangle } from '@phosphor-icons/react';
import { surveysAPI, SurveyType, ClassSociety, SurveyFinding, Survey } from '../services/api/surveys';
import { certificatesAPI } from '../services/api/certificates';
import { facilitiesAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import { useAuthStore, isManager } from '../store/authStore';
import { useTerminology } from '../hooks/useTerminology';
import toast from 'react-hot-toast';
import { FindingsList } from '../components/surveys/FindingsList';
import { motion } from 'framer-motion';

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

interface SurveyFormData {
    surveyType: SurveyType;
    description: string;
    classSociety: ClassSociety;
    surveyorName: string;
    surveyorEmail: string;
    dueDate: string;
    windowStart: string;
    windowEnd: string;
    estimatedCost: string;
    actualCost: string;
    notes: string;
    conditions: string;
    facilityId: string;
    certificateId: string;
}

export default function SurveyCreate() {
    const { id } = useParams<{ id: string }>();
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const { user } = useAuthStore();
    const t = useTerminology();
    const { t: i18t } = useTranslation();
    const isEditMode = !!id;

    const [submitting, setSubmitting] = useState(false);
    const [findings, setFindings] = useState<SurveyFinding[]>([]);

    // RBAC check
    const canManage = isManager(user);

    const {
        register,
        handleSubmit,
        formState: { errors },
        setValue,
        watch,
        reset,
    } = useForm<SurveyFormData>({
        defaultValues: {
            surveyType: SurveyType.ANNUAL,
            classSociety: ClassSociety.DNV,
            description: '',
            surveyorName: '',
            surveyorEmail: '',
            dueDate: '',
            windowStart: '',
            windowEnd: '',
            estimatedCost: '',
            actualCost: '',
            notes: '',
            conditions: '',
            facilityId: '',
            certificateId: '',
        },
    });

    const facilityId = watch('facilityId');

    // Fetch facilities
    const { data: facilitiesData, isLoading: loadingFacilities } = useQuery({
        queryKey: queryKeys.facilities.all(),
        queryFn: () => facilitiesAPI.getAll(),
    });

    // Fetch certificates for association dropdown
    const { data: certificatesData } = useQuery({
        queryKey: queryKeys.certificates.all({ facilityId }),
        queryFn: () => certificatesAPI.getAll({ facilityId }),
        enabled: !!facilityId,
    });

    // Fetch survey data for edit mode
    const { data: surveyData, isLoading: loadingSurvey } = useQuery({
        queryKey: queryKeys.surveys.detail(id!),
        queryFn: () => surveysAPI.getById(id!),
        enabled: isEditMode,
    });

    const facilities = facilitiesData?.data || [];
    const certificates = certificatesData?.data || [];
    const survey: Survey | undefined = surveyData?.data;

    // Populate form in edit mode
    useEffect(() => {
        if (isEditMode && survey) {
            reset({
                surveyType: survey.surveyType,
                description: survey.description || '',
                classSociety: survey.classSociety,
                surveyorName: survey.surveyorName || '',
                surveyorEmail: survey.surveyorEmail || '',
                dueDate: survey.dueDate ? survey.dueDate.split('T')[0] : '',
                windowStart: survey.windowStart ? survey.windowStart.split('T')[0] : '',
                windowEnd: survey.windowEnd ? survey.windowEnd.split('T')[0] : '',
                estimatedCost: survey.estimatedCost?.toString() || '',
                actualCost: survey.actualCost?.toString() || '',
                notes: survey.notes || '',
                conditions: survey.conditions || '',
                facilityId: survey.facilityId,
                certificateId: (survey as any).certificateId || '',
            });
            setFindings(survey.findings || []);
        }
    }, [isEditMode, survey, reset]);

    // Set default facility for create mode
    useEffect(() => {
        if (!isEditMode && facilities.length > 0 && !facilityId) {
            const preferredFacility = (user as any)?.primaryFacilityId || localStorage.getItem('preferredFacility');
            const defaultFacility = preferredFacility && facilities.find((f: any) => f.id === preferredFacility)
                ? preferredFacility
                : facilities[0]?.id;
            if (defaultFacility) {
                setValue('facilityId', defaultFacility);
            }
        }
    }, [facilities, isEditMode, setValue, facilityId, user]);

    // Create/Update mutation
    const mutation = useMutation({
        mutationFn: (data: any) => {
            if (isEditMode) {
                return surveysAPI.update(id!, data);
            }
            return surveysAPI.create(data);
        },
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['surveys'] });
            toast.success(isEditMode ? i18t('surveys.updated') || 'Survey updated successfully' : i18t('surveys.created') || 'Survey created successfully');
            navigate('/surveys');
        },
        onError: (error: any) => {
            toast.error(error.response?.data?.error?.message || (isEditMode ? 'Failed to update survey' : 'Failed to create survey'));
        },
    });

    const onSubmit = async (data: SurveyFormData) => {
        if (!canManage) {
            toast.error(i18t('common.unauthorized') || 'You do not have permission to perform this action');
            return;
        }

        try {
            setSubmitting(true);

            // Validate required fields
            if (!data.surveyType) {
                toast.error('Survey type is required');
                setSubmitting(false);
                return;
            }

            if (!data.facilityId) {
                toast.error(`${t.facility} is required`);
                setSubmitting(false);
                return;
            }

            if (!data.dueDate) {
                toast.error('Due date is required');
                setSubmitting(false);
                return;
            }

            if (!data.classSociety) {
                toast.error('Class society is required');
                setSubmitting(false);
                return;
            }

            // Validate window dates if provided
            if (data.windowStart && data.windowEnd) {
                const windowStart = new Date(data.windowStart);
                const windowEnd = new Date(data.windowEnd);
                if (windowEnd < windowStart) {
                    toast.error('Window end date cannot be before window start date');
                    setSubmitting(false);
                    return;
                }
            }

            const payload = {
                surveyType: data.surveyType,
                description: data.description || undefined,
                classSociety: data.classSociety,
                surveyorName: data.surveyorName || undefined,
                surveyorEmail: data.surveyorEmail || undefined,
                dueDate: data.dueDate,
                windowStart: data.windowStart || undefined,
                windowEnd: data.windowEnd || undefined,
                estimatedCost: data.estimatedCost ? parseFloat(data.estimatedCost) : undefined,
                actualCost: isEditMode && data.actualCost ? parseFloat(data.actualCost) : undefined,
                notes: data.notes || undefined,
                conditions: data.conditions || undefined,
                facilityId: data.facilityId,
                findings: findings.length > 0 ? findings : undefined,
                certificateId: data.certificateId || undefined,
            };

            await mutation.mutateAsync(payload);
        } finally {
            setSubmitting(false);
        }
    };

    // Redirect if user doesn't have permission
    if (!canManage) {
        return (
            <div className="flex flex-col items-center justify-center h-64 text-center">
                <div className="w-16 h-16 rounded-lg bg-destructive/10 flex items-center justify-center mb-4">
                    <AlertTriangle className="w-8 h-8 text-destructive" />
                </div>
                <p className="text-lg font-semibold">{i18t('common.unauthorized') || 'Unauthorized'}</p>
                <p className="text-muted-foreground mt-1 text-sm">You need MANAGER or higher role to create/edit surveys.</p>
                <button onClick={() => navigate('/surveys')} className="btn-secondary mt-4">
                    <ArrowLeft className="w-4 h-4 mr-2" />
                    Back to Surveys
                </button>
            </div>
        );
    }

    if (isEditMode && loadingSurvey) {
        return (
            <div className="flex justify-center py-16">
                <div className="w-8 h-8 border-2 border-accent border-t-transparent rounded-full animate-spin" />
            </div>
        );
    }

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="flex items-center gap-3">
                <button
                    onClick={() => navigate('/surveys')}
                    className="p-2 rounded-lg hover:bg-muted transition-colors"
                >
                    <ArrowLeft size={20} className="text-muted-foreground" />
                </button>
                <div>
                    <h1 className="text-2xl font-bold text-foreground">
                        {isEditMode ? (i18t('surveys.edit') || 'Edit Survey') : (i18t('surveys.create') || 'Create Survey')}
                    </h1>
                    <p className="text-sm text-muted-foreground">
                        {isEditMode
                            ? (i18t('surveys.editSubtitle') || 'Update survey details and findings')
                            : (i18t('surveys.createSubtitle') || 'Schedule a new survey for your facility')}
                    </p>
                </div>
            </div>

            <form onSubmit={handleSubmit(onSubmit)} className="space-y-6">
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                    {/* Main Form */}
                    <div className="lg:col-span-2 space-y-6">
                        {/* Basic Info */}
                        <motion.div
                            initial={{ opacity: 0, y: 20 }}
                            animate={{ opacity: 1, y: 0 }}
                            className="card p-5 space-y-4"
                        >
                            <h2 className="text-lg font-semibold text-foreground flex items-center gap-2">
                                <FileText size={18} className="text-accent" />
                                {i18t('surveys.basicInfo') || 'Basic Information'}
                            </h2>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                <div>
                                    <label className="label">
                                        {i18t('surveys.type') || 'Survey Type'} <span className="text-destructive">*</span>
                                    </label>
                                    <select
                                        {...register('surveyType', { required: true })}
                                        className="input w-full"
                                    >
                                        {Object.entries(surveyTypeLabels).map(([value, label]) => (
                                            <option key={value} value={value}>{label}</option>
                                        ))}
                                    </select>
                                    {errors.surveyType && (
                                        <p className="text-sm text-destructive mt-1">Survey type is required</p>
                                    )}
                                </div>
                                <div>
                                    <label className="label">
                                        {i18t('surveys.classSociety') || 'Class Society'} <span className="text-destructive">*</span>
                                    </label>
                                    <select
                                        {...register('classSociety', { required: true })}
                                        className="input w-full"
                                    >
                                        {Object.entries(classSocietyLabels).map(([value, label]) => (
                                            <option key={value} value={value}>{label}</option>
                                        ))}
                                    </select>
                                    {errors.classSociety && (
                                        <p className="text-sm text-destructive mt-1">Class society is required</p>
                                    )}
                                </div>
                            </div>

                            <div>
                                <label className="label">{i18t('surveys.description') || 'Description'}</label>
                                <textarea
                                    {...register('description')}
                                    className="input w-full"
                                    rows={2}
                                    placeholder={i18t('surveys.descriptionPlaceholder') || 'Survey description or scope...'}
                                />
                            </div>
                        </motion.div>

                        {/* Dates */}
                        <motion.div
                            initial={{ opacity: 0, y: 20 }}
                            animate={{ opacity: 1, y: 0 }}
                            transition={{ delay: 0.1 }}
                            className="card p-5 space-y-4"
                        >
                            <h2 className="text-lg font-semibold text-foreground flex items-center gap-2">
                                <Calendar size={18} className="text-accent" />
                                {i18t('surveys.dates') || 'Survey Dates'}
                            </h2>

                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                                <div>
                                    <label className="label">
                                        {i18t('surveys.dueDate') || 'Due Date'} <span className="text-destructive">*</span>
                                    </label>
                                    <input
                                        type="date"
                                        {...register('dueDate', { required: true })}
                                        className="input w-full"
                                    />
                                    {errors.dueDate && (
                                        <p className="text-sm text-destructive mt-1">Due date is required</p>
                                    )}
                                </div>
                                <div>
                                    <label className="label">{i18t('surveys.windowStart') || 'Window Start'}</label>
                                    <input
                                        type="date"
                                        {...register('windowStart')}
                                        className="input w-full"
                                    />
                                </div>
                                <div>
                                    <label className="label">{i18t('surveys.windowEnd') || 'Window End'}</label>
                                    <input
                                        type="date"
                                        {...register('windowEnd')}
                                        className="input w-full"
                                    />
                                </div>
                            </div>
                        </motion.div>

                        {/* Surveyor Info */}
                        <motion.div
                            initial={{ opacity: 0, y: 20 }}
                            animate={{ opacity: 1, y: 0 }}
                            transition={{ delay: 0.2 }}
                            className="card p-5 space-y-4"
                        >
                            <h2 className="text-lg font-semibold text-foreground flex items-center gap-2">
                                <Building2 size={18} className="text-accent" />
                                {i18t('surveys.surveyorInfo') || 'Surveyor Information'}
                            </h2>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                <div>
                                    <label className="label">{i18t('surveys.surveyorName') || 'Surveyor Name'}</label>
                                    <input
                                        type="text"
                                        {...register('surveyorName')}
                                        className="input w-full"
                                        placeholder={i18t('surveys.surveyorNamePlaceholder') || 'Name of surveyor'}
                                    />
                                </div>
                                <div>
                                    <label className="label">{i18t('surveys.surveyorEmail') || 'Surveyor Email'}</label>
                                    <input
                                        type="email"
                                        {...register('surveyorEmail')}
                                        className="input w-full"
                                        placeholder="surveyor@example.com"
                                    />
                                </div>
                            </div>
                        </motion.div>

                        {/* Costs */}
                        <motion.div
                            initial={{ opacity: 0, y: 20 }}
                            animate={{ opacity: 1, y: 0 }}
                            transition={{ delay: 0.3 }}
                            className="card p-5 space-y-4"
                        >
                            <h2 className="text-lg font-semibold text-foreground flex items-center gap-2">
                                <DollarSign size={18} className="text-accent" />
                                {i18t('surveys.costs') || 'Cost Information'}
                            </h2>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                <div>
                                    <label className="label">{i18t('surveys.estimatedCost') || 'Estimated Cost'}</label>
                                    <input
                                        type="number"
                                        step="0.01"
                                        min="0"
                                        {...register('estimatedCost')}
                                        className="input w-full"
                                        placeholder="0.00"
                                    />
                                </div>
                                {isEditMode && (
                                    <div>
                                        <label className="label">{i18t('surveys.actualCost') || 'Actual Cost'}</label>
                                        <input
                                            type="number"
                                            step="0.01"
                                            min="0"
                                            {...register('actualCost')}
                                            className="input w-full"
                                            placeholder="0.00"
                                        />
                                    </div>
                                )}
                            </div>
                        </motion.div>

                        {/* Conditions & Notes */}
                        <motion.div
                            initial={{ opacity: 0, y: 20 }}
                            animate={{ opacity: 1, y: 0 }}
                            transition={{ delay: 0.4 }}
                            className="card p-5 space-y-4"
                        >
                            <h2 className="text-lg font-semibold text-foreground">{i18t('surveys.conditionsAndNotes') || 'Conditions & Notes'}</h2>

                            <div>
                                <label className="label">{i18t('surveys.conditions') || 'Conditions'}</label>
                                <textarea
                                    {...register('conditions')}
                                    className="input w-full"
                                    rows={3}
                                    placeholder={i18t('surveys.conditionsPlaceholder') || 'Survey conditions, restrictions, or special requirements...'}
                                />
                            </div>

                            <div>
                                <label className="label">{i18t('surveys.notes') || 'Notes'}</label>
                                <textarea
                                    {...register('notes')}
                                    className="input w-full"
                                    rows={2}
                                    placeholder={i18t('surveys.notesPlaceholder') || 'Additional notes...'}
                                />
                            </div>
                        </motion.div>

                        {/* Findings */}
                        <motion.div
                            initial={{ opacity: 0, y: 20 }}
                            animate={{ opacity: 1, y: 0 }}
                            transition={{ delay: 0.5 }}
                            className="card p-5 space-y-4"
                        >
                            <div className="flex items-center gap-2">
                                <AlertTriangle size={18} className="text-accent" />
                                <h2 className="text-lg font-semibold text-foreground">{i18t('surveys.findings') || 'Findings'}</h2>
                                {findings.length > 0 && (
                                    <span className="text-xs bg-muted px-2 py-0.5 rounded-full">
                                        {findings.length}
                                    </span>
                                )}
                            </div>
                            <FindingsList findings={findings} onChange={setFindings} />
                        </motion.div>
                    </div>

                    {/* Sidebar */}
                    <div className="space-y-6">
                        {/* Facility */}
                        <motion.div
                            initial={{ opacity: 0, x: 20 }}
                            animate={{ opacity: 1, x: 0 }}
                            className="card p-5 space-y-4"
                        >
                            <h2 className="text-sm font-semibold text-foreground uppercase tracking-wide flex items-center gap-2">
                                <Building2 size={16} />
                                {t.facility}
                            </h2>
                            <div>
                                <label className="label">
                                    {t.facility} <span className="text-destructive">*</span>
                                </label>
                                {loadingFacilities ? (
                                    <div className="h-10 bg-muted rounded animate-pulse" />
                                ) : (
                                    <select
                                        {...register('facilityId', { required: true })}
                                        className="input w-full"
                                    >
                                        <option value="">{i18t('common.select') || 'Select...'}</option>
                                        {facilities.map((f: any) => (
                                            <option key={f.id} value={f.id}>
                                                {f.name}
                                            </option>
                                        ))}
                                    </select>
                                )}
                                {errors.facilityId && (
                                    <p className="text-sm text-destructive mt-1">{t.facility} is required</p>
                                )}
                            </div>
                        </motion.div>

                        {/* Certificate Association */}
                        <motion.div
                            initial={{ opacity: 0, x: 20 }}
                            animate={{ opacity: 1, x: 0 }}
                            transition={{ delay: 0.1 }}
                            className="card p-5 space-y-4"
                        >
                            <h2 className="text-sm font-semibold text-foreground uppercase tracking-wide">
                                {i18t('surveys.certificateAssociation') || 'Certificate Association'}
                            </h2>
                            <div>
                                <label className="label">{i18t('surveys.relatedCertificate') || 'Related Certificate (Optional)'}</label>
                                <select
                                    {...register('certificateId')}
                                    className="input w-full"
                                    disabled={!facilityId}
                                >
                                    <option value="">{i18t('surveys.noCertificate') || 'No association'}</option>
                                    {certificates.map((c: any) => (
                                        <option key={c.id} value={c.id}>
                                            {c.name} ({c.certificateNo || 'No number'})
                                        </option>
                                    ))}
                                </select>
                                {!facilityId && (
                                    <p className="text-xs text-muted-foreground mt-1">
                                        Select a facility to see available certificates
                                    </p>
                                )}
                            </div>
                        </motion.div>

                        {/* Actions */}
                        <motion.div
                            initial={{ opacity: 0, x: 20 }}
                            animate={{ opacity: 1, x: 0 }}
                            transition={{ delay: 0.2 }}
                            className="flex flex-col gap-3"
                        >
                            <button
                                type="button"
                                onClick={() => navigate('/surveys')}
                                className="btn-secondary w-full"
                            >
                                {i18t('common.cancel') || 'Cancel'}
                            </button>
                            <button
                                type="submit"
                                disabled={submitting || mutation.isPending}
                                className="btn-primary w-full flex items-center justify-center gap-2"
                            >
                                <Save size={16} />
                                {submitting || mutation.isPending
                                    ? (i18t('common.saving') || 'Saving...')
                                    : (isEditMode ? (i18t('common.update') || 'Update') : (i18t('common.create') || 'Create'))}
                            </button>
                        </motion.div>
                    </div>
                </div>
            </form>
        </div>
    );
}
