import { useState, useEffect, useMemo } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { FieldErrors, useForm } from 'react-hook-form';
import { ArrowLeft, FloppyDisk as Save, FileText, UploadSimple as Upload, X } from '@phosphor-icons/react';
import { certificatesAPI, documentsAPI, facilitiesAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import { useAuthStore, canWriteWithPermission } from '../store/authStore';
import { useFacilityStore } from '../store/facilityStore';
import { useTerminology } from '../hooks/useTerminology';
import toast from 'react-hot-toast';
import { ClassSocietySelect } from '../components/certificates/ClassSocietySelector';
import ConfirmDialog from '../components/ConfirmDialog';
import AccessDenied from '../components/AccessDenied';
import FormErrorSummary from '../components/FormErrorSummary';
import { useUnsavedChangesGuard } from '../hooks/useUnsavedChangesGuard';
import { offlineMutationMessage } from '../db/offlinePolicy';
import { DOCUMENT_ACCEPT, documentFileProblem } from '../lib/documentFile';
import { apiErrorMessage } from '../lib/apiError';
import { safeExternalUrl } from '../lib/safeNavigation';

interface CertificateFormData {
  name: string;
  certificateNo: string;
  category: string;
  issuedBy: string;
  classSociety: string | null;
  issuedDate: string;
  expiryDate: string;
  lastEndorsement: string | null;
  nextEndorsement: string | null;
  facilityId: string;
  notes: string;
  documentUrl: string;
}

export default function CertificateCreate() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user } = useAuthStore();
  const currentFacility = useFacilityStore((state) => state.currentFacility);
  const t = useTerminology();
  const { t: i18t } = useTranslation();
  const isEditMode = !!id;

  const [submitting, setSubmitting] = useState(false);
  const [uploadedFile, setUploadedFile] = useState<File | null>(null);
  const [submitErrors, setSubmitErrors] = useState<string[]>([]);

  const {
    register,
    handleSubmit,
    formState: { errors, isDirty },
    setValue,
    setError,
    watch,
    reset,
  } = useForm<CertificateFormData>({
    defaultValues: {
      category: 'statutory',
      issuedDate: new Date().toISOString().split('T')[0],
      name: '',
      certificateNo: '',
      issuedBy: '',
      classSociety: null,
      expiryDate: '',
      lastEndorsement: null,
      nextEndorsement: null,
      facilityId: '',
      notes: '',
      documentUrl: '',
    },
  });
  // A chosen file is not a form field, but leaving without saving would still lose it.
  const unsavedGuard = useUnsavedChangesGuard(isDirty || uploadedFile !== null);

  const classSociety = watch('classSociety');
  const facilityId = watch('facilityId');
  const documentUrl = watch('documentUrl');

  // Fetch facilities
  const { data: facilitiesData } = useQuery({
    queryKey: queryKeys.facilities.all(),
    queryFn: () => facilitiesAPI.getAll(),
  });

  const facilities = useMemo(
    () => facilitiesData?.data || [],
    [facilitiesData?.data]
  );

  // Fetch certificate data for edit mode
  const { data: certificateData, isLoading: loadingCertificate } = useQuery({
    queryKey: queryKeys.certificates.detail(id!),
    queryFn: () => certificatesAPI.getById(id!),
    enabled: isEditMode,
  });

  // Populate form in edit mode
  useEffect(() => {
    if (isEditMode && certificateData?.data) {
      const cert = certificateData.data;
      reset({
        name: cert.name,
        certificateNo: cert.certificateNo || '',
        category: cert.category,
        issuedBy: cert.issuedBy,
        classSociety: cert.classSociety,
        issuedDate: cert.issuedDate.split('T')[0],
        expiryDate: cert.expiryDate.split('T')[0],
        lastEndorsement: cert.lastEndorsement?.split('T')[0] || null,
        nextEndorsement: cert.nextEndorsement?.split('T')[0] || null,
        facilityId: cert.facilityId,
        notes: cert.notes || '',
        documentUrl: cert.documentUrl || '',
      });
    }
  }, [isEditMode, certificateData, reset]);

  // Set default facility
  useEffect(() => {
    if (!isEditMode && facilities.length > 0 && !facilityId) {
      const preferredFacility = currentFacility?.id
        || (user as any)?.primaryFacilityId
        || null;
      const defaultFacility = preferredFacility && facilities.find((f: any) => f.id === preferredFacility)
        ? preferredFacility
        : facilities[0]?.id;
      if (defaultFacility) {
        setValue('facilityId', defaultFacility);
      }
    }
  }, [currentFacility?.id, facilities, isEditMode, setValue, facilityId, user]);

  const onSubmit = async (data: CertificateFormData) => {
    try {
      setSubmitErrors([]);
      setSubmitting(true);

      // Validate dates
      const issuedDate = new Date(data.issuedDate);
      const expiryDate = new Date(data.expiryDate);

      if (expiryDate <= issuedDate) {
        const message = i18t('certificates.expiryBeforeIssue');
        setError('expiryDate', { type: 'validate', message });
        setSubmitErrors([message]);
        toast.error(message);
        setSubmitting(false);
        return;
      }

      const payload = {
        ...data,
        classSociety: data.classSociety || undefined,
        lastEndorsement: data.lastEndorsement || undefined,
        nextEndorsement: data.nextEndorsement || undefined,
      };

      let savedId = id;
      if (isEditMode) {
        await certificatesAPI.update(id!, payload);
        toast.success(i18t('certificates.updated'));
      } else {
        const created = await certificatesAPI.create(payload);
        savedId = created.data.id;
        toast.success(i18t('certificates.created'));
      }

      let uploadFailed = false;
      if (uploadedFile) {
        try {
          await documentsAPI.uploadForCertificate(savedId!, uploadedFile);
        } catch (uploadError) {
          uploadFailed = true;
          const reason = apiErrorMessage(uploadError, '');
          toast.error(
            reason ? `${i18t('certificates.documentUploadFailed')} ${reason}` : i18t('certificates.documentUploadFailed'),
            { duration: 10000 },
          );
        }
      }

      queryClient.invalidateQueries({ queryKey: ['certificates'] });
      queryClient.invalidateQueries({ queryKey: queryKeys.certificates.detail(savedId!) });
      unsavedGuard.markSaved();
      // The certificate itself is saved; its detail page is where the document can be added again.
      navigate(uploadFailed ? `/certificates/${savedId}` : '/certificates');
    } catch (error: any) {
      const message = offlineMutationMessage(error, (key, defaultValue) => i18t(key, defaultValue))
        || error.response?.data?.error?.message
        || error.response?.data?.error
        || (isEditMode ? i18t('certificates.updateFailed') : i18t('certificates.createFailed'));
      setSubmitErrors([message]);
      toast.error(message);
    } finally {
      setSubmitting(false);
    }
  };

  const onInvalid = (invalidErrors: FieldErrors<CertificateFormData>) => {
    const messages = Object.values(invalidErrors)
      .map((error) => error?.message)
      .filter((message): message is string => typeof message === 'string');
    setSubmitErrors(messages.length > 0 ? messages : [i18t('common.validationErrorSummary')]);
  };

  const leaveForm = () => unsavedGuard.requestNavigation(() => navigate('/certificates'));

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const problem = documentFileProblem(file);
    if (problem) {
      toast.error(i18t(problem === 'tooLarge' ? 'manuals.fileTooLarge' : 'certificates.fileTypeNotAllowed'));
      e.target.value = '';
      return;
    }
    setUploadedFile(file);
  };

  const clearFile = () => setUploadedFile(null);

  // A legacy external link stays untouched unless the user removes it here.
  const clearDocumentUrl = () => setValue('documentUrl', '', { shouldDirty: true });

  // Mirrors the backend floor (TECHNICIAN + CERTIFICATE_CREATE/UPDATE) for direct URLs.
  if (!canWriteWithPermission(user, isEditMode ? 'CERTIFICATE_UPDATE' : 'CERTIFICATE_CREATE')) {
    return <AccessDenied />;
  }

  if (isEditMode && loadingCertificate) {
    return (
      <div className="flex justify-center py-16">
        <div className="w-8 h-8 border-2 border-n-accent border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center gap-3">
        <button
          onClick={leaveForm}
          aria-label={i18t('common.back')}
          className="p-2 rounded-lg hover:bg-n-panel-alt transition-colors"
        >
          <ArrowLeft size={20} className="text-n-muted" />
        </button>
        <div>
          <h1 className="text-2xl font-bold text-n-text">
            {isEditMode ? i18t('certificates.edit') : i18t('certificates.create')}
          </h1>
          <p className="text-sm text-n-muted">
            {isEditMode ? i18t('certificates.editSubtitle') : i18t('certificates.createSubtitle')}
          </p>
        </div>
      </div>

      <form onSubmit={handleSubmit(onSubmit, onInvalid)} noValidate className="space-y-6">
        <FormErrorSummary title={i18t('common.validationErrorSummary')} errors={submitErrors} />
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Main Form */}
          <div className="lg:col-span-2 space-y-6">
            {/* Basic Info */}
            <div className="card p-5 space-y-4">
              <h2 className="text-lg font-semibold text-n-text flex items-center gap-2">
                <FileText size={18} className="text-n-accent" />
                {i18t('certificates.basicInfo')}
              </h2>

              <div>
                <label className="label">
                  {i18t('certificates.name')} <span className="text-n-crit">*</span>
                </label>
                <input
                  type="text"
                  {...register('name', { required: i18t('certificates.nameRequired') })}
                  className="input w-full"
                  placeholder={i18t('certificates.namePlaceholder')}
                />
                {errors.name && (
                  <p className="text-sm text-n-crit mt-1">{errors.name.message}</p>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="label">{i18t('certificates.certificateNo')}</label>
                  <input
                    type="text"
                    {...register('certificateNo')}
                    className="input w-full"
                    placeholder={i18t('certificates.certificateNoPlaceholder')}
                  />
                </div>
                <div>
                  <label className="label">
                    {i18t('certificates.category')} <span className="text-n-crit">*</span>
                  </label>
                  <select {...register('category')} className="input w-full">
                    <option value="statutory">{i18t('certificates.categories.statutory')}</option>
                    <option value="class">{i18t('certificates.categories.class')}</option>
                    <option value="flag_state">{i18t('certificates.categories.flagState')}</option>
                    <option value="p_and_i">{i18t('certificates.categories.pAndI')}</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="label">
                    {i18t('certificates.issuedBy')} <span className="text-n-crit">*</span>
                  </label>
                  <input
                    type="text"
                    {...register('issuedBy', { required: i18t('certificates.issuedByRequired') })}
                    className="input w-full"
                    placeholder={i18t('certificates.issuedByPlaceholder')}
                  />
                  {errors.issuedBy && (
                    <p className="text-sm text-n-crit mt-1">{errors.issuedBy.message}</p>
                  )}
                </div>
                <div>
                  <label className="label">{i18t('certificates.classSociety')}</label>
                  <ClassSocietySelect
                    value={classSociety || null}
                    onChange={(value) => setValue('classSociety', value, { shouldDirty: true })}
                  />
                </div>
              </div>
            </div>

            {/* Dates */}
            <div className="card p-5 space-y-4">
              <h2 className="text-lg font-semibold text-n-text flex items-center gap-2">
                <FileText size={18} className="text-n-accent" />
                {i18t('certificates.dates')}
              </h2>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="label">
                    {i18t('certificates.issuedDate')} <span className="text-n-crit">*</span>
                  </label>
                  <input type="date" {...register('issuedDate', { required: i18t('certificates.issuedDate') })} className="input w-full" />
                  {errors.issuedDate && (
                    <p className="text-sm text-n-crit mt-1">{errors.issuedDate.message}</p>
                  )}
                </div>
                <div>
                  <label className="label">
                    {i18t('certificates.expiryDate')} <span className="text-n-crit">*</span>
                  </label>
                  <input type="date" {...register('expiryDate', { required: i18t('certificates.expiryDate') })} className="input w-full" />
                  {errors.expiryDate && (
                    <p className="text-sm text-n-crit mt-1">{errors.expiryDate.message}</p>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="label">{i18t('certificates.lastEndorsement')}</label>
                  <input
                    type="date"
                    {...register('lastEndorsement')}
                    className="input w-full"
                  />
                </div>
                <div>
                  <label className="label">{i18t('certificates.nextEndorsement')}</label>
                  <input
                    type="date"
                    {...register('nextEndorsement')}
                    className="input w-full"
                  />
                </div>
              </div>
            </div>

            {/* Notes */}
            <div className="card p-5 space-y-4">
              <h2 className="text-lg font-semibold text-n-text">{i18t('common.notes')}</h2>
              <textarea
                {...register('notes')}
                className="input w-full"
                rows={4}
                placeholder={i18t('certificates.notesPlaceholder')}
              />
            </div>
          </div>

          {/* Sidebar */}
          <div className="space-y-6">
            {/* Facility */}
            <div className="card p-5 space-y-4">
              <h2 className="text-sm font-semibold text-n-text uppercase tracking-wide">
                {t.facility}
              </h2>
              <div>
                <label className="label">
                  {t.facility} <span className="text-n-crit">*</span>
                </label>
                <select {...register('facilityId', { required: i18t('certificates.facilityRequired') })} className="input w-full">
                  <option value="">{i18t('common.select')}</option>
                  {facilities.map((f: any) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
                </select>
                {errors.facilityId && (
                  <p className="text-sm text-n-crit mt-1">{errors.facilityId.message}</p>
                )}
              </div>
            </div>

            {/* Document Upload */}
            <div className="card p-5 space-y-4">
              <h2 className="text-sm font-semibold text-n-text uppercase tracking-wide">
                {i18t('certificates.document')}
              </h2>

              {!uploadedFile && safeExternalUrl(documentUrl) && (
                <div className="flex items-center gap-2 p-3 rounded-lg bg-n-panel-alt">
                  <FileText size={16} className="text-n-accent" />
                  <span className="text-sm text-n-text-sub truncate flex-1">
                    {documentUrl.split('/').pop()}
                  </span>
                  <button
                    type="button"
                    onClick={clearDocumentUrl}
                    aria-label={i18t('common.remove')}
                    className="p-3 -m-2 rounded hover:bg-n-border/50 text-n-muted"
                  >
                    <X size={14} />
                  </button>
                </div>
              )}

              {uploadedFile ? (
                <div className="flex items-center gap-2 p-3 rounded-lg bg-n-panel-alt">
                  <FileText size={16} className="text-n-accent" />
                  <span className="text-sm text-n-text-sub truncate flex-1">{uploadedFile.name}</span>
                  <button
                    type="button"
                    onClick={clearFile}
                    aria-label={i18t('common.remove')}
                    className="p-3 -m-2 rounded hover:bg-n-border/50 text-n-muted"
                  >
                    <X size={14} />
                  </button>
                </div>
              ) : (
                <div className="relative">
                  <input
                    type="file"
                    accept={DOCUMENT_ACCEPT}
                    onChange={handleFileChange}
                    className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                  />
                  <div className="border-2 border-dashed border-n-border rounded-lg p-4 text-center hover:border-n-accent/50 transition-colors">
                    <Upload size={24} className="mx-auto text-n-muted mb-2" />
                    <p className="text-sm text-n-muted">{i18t('certificates.uploadDocument')}</p>
                    <p className="text-xs text-n-muted mt-1">{i18t('certificates.uploadHint')}</p>
                  </div>
                </div>
              )}
            </div>

            {/* Actions */}
            <div className="flex gap-3">
              <button
                type="button"
                onClick={leaveForm}
                className="btn-secondary flex-1"
              >
                {i18t('common.cancel')}
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="btn-primary flex-1 flex items-center justify-center gap-2"
              >
                <Save size={16} />
                {submitting ? i18t('common.loading') : i18t('common.save')}
              </button>
            </div>
          </div>
        </div>
      </form>
      <ConfirmDialog
        isOpen={unsavedGuard.isConfirmOpen}
        onClose={unsavedGuard.cancelDiscard}
        onConfirm={unsavedGuard.confirmDiscard}
        title={i18t('common.unsavedChangesTitle')}
        message={i18t('common.unsavedChangesMessage')}
        confirmText={i18t('common.discardChanges')}
        cancelText={i18t('common.stayOnPage')}
        isDestructive
      />
    </div>
  );
}
