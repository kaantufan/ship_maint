import { useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { motion } from 'framer-motion';
import {
  ArrowLeft,
  PencilSimple as Edit,
  Trash as Trash2,
  ArrowSquareOut as ExternalLink,
  Calendar,
  Buildings as Building2,
  FileText,
  Warning as AlertTriangle,
  Clock,
  FileMagnifyingGlass as FileCheck,
  Download,
  Plus,
} from '@phosphor-icons/react';
import { certificatesAPI, documentsAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import { useAuthStore, canWriteWithPermission } from '../store/authStore';
import { useTerminology } from '../hooks/useTerminology';
import Modal from '../components/Modal';
import { safeExternalUrl } from '../lib/safeNavigation';
import toast from 'react-hot-toast';
import ExpiryBadge, { CertificateStatusBadge } from '../components/certificates/ExpiryBadge';
import { ClassSocietyBadge } from '../components/certificates/ClassSocietySelector';
import { formatDate, formatFileSize } from '../lib/format';
import { apiErrorMessage } from '../lib/apiError';
import { DOCUMENT_ACCEPT, documentFileProblem } from '../lib/documentFile';
import { offlineMutationMessage } from '../db/offlinePolicy';

interface CertificateDocument {
  id: string;
  title: string | null;
  fileName: string;
  fileType: string;
  fileSize: number;
  createdAt: string;
  malwareScanStatus: string;
}


interface Certificate {
  id: string;
  name: string;
  certificateNo: string | null;
  category: string;
  issuedBy: string;
  classSociety: string | null;
  issuedDate: string;
  expiryDate: string;
  lastEndorsement: string | null;
  nextEndorsement: string | null;
  status: string;
  documentUrl: string | null;
  notes: string | null;
  metadata: Record<string, any> | null;
  facility: {
    id: string;
    name: string;
    identifier: string | null;
    flag: string | null;
  };
  calculatedStatus: string;
  daysUntilExpiry: number;
  needsUpdate: boolean;
  createdAt: string;
  updatedAt: string;
  previousCertificate: {
    id: string;
    certificateNo: string | null;
    issuedDate: string;
    expiryDate: string;
    status: string;
  } | null;
  renewedCertificate: {
    id: string;
    certificateNo: string | null;
    issuedDate: string;
    expiryDate: string;
    status: string;
  } | null;
  documents?: CertificateDocument[];
}

const CATEGORY_KEYS: Record<string, string> = {
  statutory: 'statutory',
  class: 'class',
  flag_state: 'flagState',
  p_and_i: 'pAndI',
};

export default function CertificateDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user } = useAuthStore();
  const t = useTerminology();
  const { t: i18t } = useTranslation();

  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [documentToDelete, setDocumentToDelete] = useState<CertificateDocument | null>(null);
  const [deletingDocument, setDeletingDocument] = useState(false);
  const documentInputRef = useRef<HTMLInputElement>(null);

  const canEdit = canWriteWithPermission(user, 'CERTIFICATE_UPDATE');
  const canDelete = canWriteWithPermission(user, 'CERTIFICATE_DELETE');

  // Fetch certificate
  const { data: certificateData, isLoading: loading } = useQuery({
    queryKey: queryKeys.certificates.detail(id!),
    queryFn: () => certificatesAPI.getById(id!),
    enabled: !!id,
    // A fresh upload is PENDING until the malware scan finishes; poll while one is in flight.
    refetchInterval: (query) => (
      (query.state.data?.data?.documents as CertificateDocument[] | undefined)
        ?.some((doc) => doc.malwareScanStatus === 'PENDING') ? 5000 : false
    ),
  });

  const certificate: Certificate | undefined = certificateData?.data;
  const documents = certificate?.documents ?? [];
  // Older records may hold a placeholder path that was never uploaded; only a real link is shown.
  const legacyDocumentUrl = safeExternalUrl(certificate?.documentUrl);

  const refreshCertificate = () => queryClient.invalidateQueries({ queryKey: queryKeys.certificates.detail(id!) });

  const handleDocumentFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !id) return;
    const problem = documentFileProblem(file);
    if (problem) {
      toast.error(i18t(problem === 'tooLarge' ? 'manuals.fileTooLarge' : 'certificates.fileTypeNotAllowed'));
      return;
    }
    try {
      setUploading(true);
      await documentsAPI.uploadForCertificate(id, file);
      toast.success(i18t('workOrders.documents.uploadSuccess'));
      await refreshCertificate();
    } catch (error) {
      toast.error(
        offlineMutationMessage(error, (key, defaultValue) => i18t(key, defaultValue))
          || apiErrorMessage(error, i18t('workOrders.documents.uploadError')),
      );
    } finally {
      setUploading(false);
    }
  };

  const handleDeleteDocument = async () => {
    if (!documentToDelete) return;
    try {
      setDeletingDocument(true);
      await documentsAPI.delete(documentToDelete.id);
      toast.success(i18t('certificates.documentDeleted'));
      await refreshCertificate();
    } catch (error) {
      toast.error(
        offlineMutationMessage(error, (key, defaultValue) => i18t(key, defaultValue))
          || apiErrorMessage(error, i18t('certificates.documentDeleteFailed')),
      );
    } finally {
      setDeletingDocument(false);
      setDocumentToDelete(null);
    }
  };


  const handleDelete = async () => {
    if (!id) return;
    try {
      setDeleting(true);
      await certificatesAPI.delete(id);
      toast.success(i18t('certificates.deleted'));
      queryClient.invalidateQueries({ queryKey: ['certificates'] });
      navigate('/certificates');
    } catch {
      toast.error(i18t('certificates.deleteFailed'));
    } finally {
      setDeleting(false);
      setShowDeleteModal(false);
    }
  };

  if (loading) {
    return (
      <div className="flex justify-center py-16">
        <div className="w-8 h-8 border-2 border-n-accent border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (!certificate) {
    return (
      <div className="text-center py-16">
        <p className="text-n-muted">{i18t('certificates.notFound')}</p>
        <button onClick={() => navigate('/certificates')} className="btn-primary mt-4">
          {i18t('common.back')}
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => navigate('/certificates')}
            aria-label={i18t('common.back')}
            className="p-2 min-h-11 min-w-11 inline-flex items-center justify-center rounded-lg hover:bg-n-panel-alt transition-colors"
          >
            <ArrowLeft size={20} className="text-n-muted" />
          </button>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-2xl font-bold text-n-text">{certificate.name}</h1>
              <CertificateStatusBadge status={certificate.status} />
            </div>
            {certificate.certificateNo && (
              <p className="text-sm text-n-muted">{certificate.certificateNo}</p>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2">
          {canEdit && (
            <button
              onClick={() => navigate(`/certificates/${id}/edit`)}
              className="btn-secondary flex items-center gap-2"
            >
              <Edit size={16} />
              <span className="hidden sm:inline">{i18t('common.edit')}</span>
            </button>
          )}
          {canDelete && (
            <button
              onClick={() => setShowDeleteModal(true)}
              className="btn-danger flex items-center gap-2"
            >
              <Trash2 size={16} />
              <span className="hidden sm:inline">{i18t('common.delete')}</span>
            </button>
          )}
        </div>
      </div>

      {/* Alerts */}
      <div className="rounded-lg border border-n-border bg-n-panel-alt p-3 text-sm text-n-muted" role="note">
        {i18t('common.classWorkflowDisclaimer')}
      </div>
      {(certificate.previousCertificate || certificate.renewedCertificate) && (
        <div className="card p-4">
          <h2 className="font-semibold text-n-text">{i18t('certificates.renewed')}</h2>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {certificate.previousCertificate && (
              <button
                type="button"
                className="rounded-lg border border-n-border p-3 text-left hover:border-n-accent"
                onClick={() => navigate(`/certificates/${certificate.previousCertificate!.id}`)}
              >
                <p className="text-sm font-medium text-n-text">
                  {certificate.previousCertificate.certificateNo || certificate.name}
                </p>
                <p className="text-xs text-n-muted">
                  {formatDate(certificate.previousCertificate.issuedDate)} – {formatDate(certificate.previousCertificate.expiryDate)}
                </p>
              </button>
            )}
            {certificate.renewedCertificate && (
              <button
                type="button"
                className="rounded-lg border border-n-border p-3 text-left hover:border-n-accent"
                onClick={() => navigate(`/certificates/${certificate.renewedCertificate!.id}`)}
              >
                <p className="text-sm font-medium text-n-text">
                  {certificate.renewedCertificate.certificateNo || certificate.name}
                </p>
                <p className="text-xs text-n-muted">
                  {formatDate(certificate.renewedCertificate.issuedDate)} – {formatDate(certificate.renewedCertificate.expiryDate)}
                </p>
              </button>
            )}
          </div>
        </div>
      )}
      {certificate.needsUpdate && (
        <div className="flex items-start gap-3 p-3 rounded-lg bg-amber-500/10 border border-amber-500/20">
          <AlertTriangle size={18} className="text-amber-500 flex-shrink-0 mt-0.5" />
          <div>
            <p className="text-sm font-medium text-amber-500">
              {i18t('certificates.statusMismatch')}
            </p>
            <p className="text-xs text-amber-500/80">
              {i18t('certificates.statusMismatchDesc')}
            </p>
          </div>
        </div>
      )}

      {certificate.daysUntilExpiry < 0 && (
        <div className="flex items-start gap-3 p-3 rounded-lg bg-red-500/10 border border-red-500/20">
          <AlertTriangle size={18} className="text-red-500 flex-shrink-0 mt-0.5" />
          <div>
            <p className="text-sm font-medium text-red-500">
              {i18t('certificates.expiredAlert', { count: 1 })}
            </p>
            <p className="text-xs text-red-500/80">
              {i18t('certificates.expiredDesc', { days: Math.abs(certificate.daysUntilExpiry) })}
            </p>
          </div>
        </div>
      )}

      {certificate.daysUntilExpiry >= 0 && certificate.daysUntilExpiry <= 30 && (
        <div className="flex items-start gap-3 p-3 rounded-lg bg-amber-500/10 border border-amber-500/20">
          <Clock size={18} className="text-amber-500 flex-shrink-0 mt-0.5" />
          <div>
            <p className="text-sm font-medium text-amber-500">
              {i18t('certificates.expiringAlert', { count: 1 })}
            </p>
            <p className="text-xs text-amber-500/80">
              {i18t('certificates.expiringDesc', { days: certificate.daysUntilExpiry })}
            </p>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Main Info */}
        <div className="lg:col-span-2 space-y-6">
          {/* Certificate Info Card */}
          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            className="card p-5"
          >
            <h2 className="text-lg font-semibold text-n-text mb-4 flex items-center gap-2">
              <FileText size={18} className="text-n-accent" />
              {i18t('certificates.certificateInfo')}
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <p className="text-xs text-n-muted uppercase tracking-wide">{i18t('certificates.category')}</p>
                <p className="text-sm font-medium text-n-text mt-1">
                  {CATEGORY_KEYS[certificate.category]
                    ? i18t(`certificates.categoryLabels.${CATEGORY_KEYS[certificate.category]}`)
                    : certificate.category}
                </p>
              </div>
              <div>
                <p className="text-xs text-n-muted uppercase tracking-wide">{i18t('certificates.issuedBy')}</p>
                <p className="text-sm font-medium text-n-text mt-1">{certificate.issuedBy}</p>
              </div>
              <div>
                <p className="text-xs text-n-muted uppercase tracking-wide">{i18t('certificates.classSociety')}</p>
                <div className="mt-1">
                  <ClassSocietyBadge value={certificate.classSociety} size="md" />
                </div>
              </div>
              <div>
                <p className="text-xs text-n-muted uppercase tracking-wide">{i18t('certificates.status')}</p>
                <div className="mt-1">
                  <CertificateStatusBadge status={certificate.status} size="md" />
                </div>
              </div>
            </div>
          </motion.div>

          {/* Dates Card */}
          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.1 }}
            className="card p-5"
          >
            <h2 className="text-lg font-semibold text-n-text mb-4 flex items-center gap-2">
              <Calendar size={18} className="text-n-accent" />
              {i18t('certificates.dates')}
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="p-3 rounded-lg bg-n-panel-alt">
                <p className="text-xs text-n-muted">{i18t('certificates.issuedDate')}</p>
                <p className="text-sm font-medium text-n-text mt-1">{formatDate(certificate.issuedDate)}</p>
              </div>
              <div className={`p-3 rounded-lg ${certificate.daysUntilExpiry < 0 ? 'bg-red-500/10' : certificate.daysUntilExpiry <= 30 ? 'bg-amber-500/10' : 'bg-n-panel-alt'}`}>
                <p className="text-xs text-n-muted">{i18t('certificates.expiryDate')}</p>
                <p className="text-sm font-medium text-n-text mt-1">{formatDate(certificate.expiryDate)}</p>
                <div className="mt-2">
                  <ExpiryBadge daysUntilExpiry={certificate.daysUntilExpiry} size="sm" />
                </div>
              </div>
              {certificate.lastEndorsement && (
                <div className="p-3 rounded-lg bg-n-panel-alt">
                  <p className="text-xs text-n-muted">{i18t('certificates.lastEndorsement')}</p>
                  <p className="text-sm font-medium text-n-text mt-1">{formatDate(certificate.lastEndorsement)}</p>
                </div>
              )}
              {certificate.nextEndorsement && (
                <div className="p-3 rounded-lg bg-n-panel-alt">
                  <p className="text-xs text-n-muted">{i18t('certificates.nextEndorsement')}</p>
                  <p className="text-sm font-medium text-n-text mt-1">{formatDate(certificate.nextEndorsement)}</p>
                </div>
              )}
            </div>
          </motion.div>

          {/* Notes */}
          {certificate.notes && (
            <motion.div
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.2 }}
              className="card p-5"
            >
              <h2 className="text-lg font-semibold text-n-text mb-3">{i18t('common.notes')}</h2>
              <p className="text-sm text-n-text-sub whitespace-pre-wrap">{certificate.notes}</p>
            </motion.div>
          )}
        </div>

        {/* Sidebar */}
        <div className="space-y-6">
          {/* Facility Card */}
          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            className="card p-5"
          >
            <h2 className="text-sm font-semibold text-n-text mb-3 flex items-center gap-2">
              <Building2 size={16} className="text-n-accent" />
              {t.facility}
            </h2>
            <div className="space-y-2">
              <p className="text-sm font-medium text-n-text">{certificate.facility.name}</p>
              {certificate.facility.identifier && (
                <p className="text-xs text-n-muted">{certificate.facility.identifier}</p>
              )}
              {certificate.facility.flag && (
                <p className="text-xs text-n-muted flex items-center gap-1">
                  <span className="text-base">{certificate.facility.flag}</span>
                </p>
              )}
            </div>
          </motion.div>

          {/* Attached documents */}
          {(documents.length > 0 || canEdit) && (
            <motion.div
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.1 }}
              className="card p-5"
            >
              <div className="flex items-center justify-between gap-2 mb-3">
                <h2 className="text-sm font-semibold text-n-text flex items-center gap-2">
                  <FileText size={16} className="text-n-accent" />
                  {i18t('workOrders.documents.title')}
                  {documents.length > 0 && (
                    <span className="text-xs font-normal text-n-muted">({documents.length})</span>
                  )}
                </h2>
                {canEdit && (
                  <>
                    <input
                      ref={documentInputRef}
                      type="file"
                      accept={DOCUMENT_ACCEPT}
                      className="hidden"
                      onChange={handleDocumentFileChange}
                    />
                    <button
                      type="button"
                      onClick={() => documentInputRef.current?.click()}
                      disabled={uploading}
                      className="btn-secondary btn-sm flex items-center gap-1.5"
                    >
                      <Plus size={14} />
                      {uploading ? i18t('workOrders.documents.uploading') : i18t('workOrders.documents.add')}
                    </button>
                  </>
                )}
              </div>
              {documents.length > 0 ? (
                <div className="space-y-2">
                  {documents.map((doc) => (
                    <div key={doc.id} className="p-2.5 rounded-lg bg-n-panel-alt text-sm">
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-n-text-sub truncate">{doc.fileName}</p>
                          <p className="text-xs text-n-muted">
                            {formatFileSize(doc.fileSize)} · {formatDate(doc.createdAt)}
                          </p>
                        </div>
                        <div className="flex items-center gap-1 flex-shrink-0">
                          <button
                            type="button"
                            aria-label={`${i18t('manuals.download')} ${doc.fileName}`}
                            // The API refuses unscanned or infected files; do not open a tab with raw JSON.
                            disabled={doc.malwareScanStatus !== 'CLEAN'}
                            title={doc.malwareScanStatus !== 'CLEAN' ? i18t('manuals.downloadBlocked') : undefined}
                            onClick={() => {
                              void documentsAPI.openDownload(doc.id)
                                .catch(() => toast.error(i18t('common.downloadFailed')));
                            }}
                            className="btn-secondary btn-sm disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            <Download size={14} />
                          </button>
                          {canEdit && (
                            <button
                              type="button"
                              aria-label={`${i18t('common.delete')} ${doc.fileName}`}
                              onClick={() => setDocumentToDelete(doc)}
                              className="btn-danger btn-sm"
                            >
                              <Trash2 size={14} />
                            </button>
                          )}
                        </div>
                      </div>
                      <span
                        className={`badge text-xs mt-2 ${doc.malwareScanStatus === 'CLEAN' ? 'badge-success' : doc.malwareScanStatus === 'INFECTED' ? 'badge-danger' : 'badge-warning'}`}
                      >
                        {i18t(`manuals.malwareStatus.${doc.malwareScanStatus}`)}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-sm text-n-muted text-center py-2">{i18t('workOrders.documents.empty')}</p>
              )}
            </motion.div>
          )}

          {/* Document Card */}
          {legacyDocumentUrl && (
            <motion.div
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.1 }}
              className="card p-5"
            >
              <h2 className="text-sm font-semibold text-n-text mb-3 flex items-center gap-2">
                <FileText size={16} className="text-n-accent" />
                {i18t('certificates.document')}
              </h2>
              <div className="space-y-3">
                <div className="flex items-center gap-2 p-2 rounded-lg bg-n-panel-alt">
                  <FileCheck size={16} className="text-n-accent" />
                  <span className="text-sm text-n-text-sub truncate flex-1">
                    {legacyDocumentUrl.split('/').pop()}
                  </span>
                </div>
                <a
                  href={legacyDocumentUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn-secondary w-full flex items-center justify-center gap-2 text-sm"
                >
                  <ExternalLink size={14} />
                  {i18t('certificates.viewDocument')}
                </a>
              </div>
            </motion.div>
          )}

          {/* Metadata */}
          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.2 }}
            className="card p-5"
          >
            <h2 className="text-sm font-semibold text-n-text mb-3">{i18t('common.details')}</h2>
            <div className="space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-n-muted">{i18t('certificates.created')}</span>
                <span className="text-n-text-sub">{formatDate(certificate.createdAt)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-n-muted">{i18t('certificates.updated')}</span>
                <span className="text-n-text-sub">{formatDate(certificate.updatedAt)}</span>
              </div>
            </div>
          </motion.div>
        </div>
      </div>

      <Modal
        isOpen={documentToDelete !== null}
        onClose={() => setDocumentToDelete(null)}
        title={i18t('certificates.documentDeleteTitle')}
        size="sm"
      >
        <div className="space-y-4">
          <p className="text-sm text-n-text-sub">{i18t('certificates.documentDeleteConfirm')}</p>
          <div className="flex justify-end gap-3">
            <button onClick={() => setDocumentToDelete(null)} className="btn-secondary">
              {i18t('common.cancel')}
            </button>
            <button onClick={handleDeleteDocument} disabled={deletingDocument} className="btn-danger">
              {deletingDocument ? i18t('common.loading') : i18t('common.delete')}
            </button>
          </div>
        </div>
      </Modal>

      {/* Delete Modal */}
      <Modal
        isOpen={showDeleteModal}
        onClose={() => setShowDeleteModal(false)}
        title={i18t('certificates.deleteTitle')}
        size="sm"
      >
        <div className="space-y-4">
          <p className="text-sm text-n-text-sub">{i18t('certificates.deleteConfirm')}</p>
          <div className="flex justify-end gap-3">
            <button onClick={() => setShowDeleteModal(false)} className="btn-secondary">
              {i18t('common.cancel')}
            </button>
            <button onClick={handleDelete} disabled={deleting} className="btn-danger">
              {deleting ? i18t('common.loading') : i18t('common.delete')}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
