import { useState } from 'react';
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
  ArrowsClockwise as Renew,
} from '@phosphor-icons/react';
import { certificatesAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import { useAuthStore, canWriteWithPermission, hasPermission, isRoleAtLeast } from '../store/authStore';
import { useTerminology } from '../hooks/useTerminology';
import Modal from '../components/Modal';
import { safeExternalUrl } from '../lib/safeNavigation';
import toast from 'react-hot-toast';
import { format } from 'date-fns';
import ExpiryBadge, { CertificateStatusBadge } from '../components/certificates/ExpiryBadge';
import { ClassSocietyBadge } from '../components/certificates/ClassSocietySelector';
import { formatDate } from '../lib/format';
import { apiErrorCode } from '../lib/apiError';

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
  const [renewForm, setRenewForm] = useState<Record<'certificateNo' | 'issuedBy' | 'issuedDate' | 'expiryDate' | 'notes', string> | null>(null);
  const [renewing, setRenewing] = useState(false);

  const canEdit = canWriteWithPermission(user, 'CERTIFICATE_UPDATE');
  const canDelete = canWriteWithPermission(user, 'CERTIFICATE_DELETE');
  // Same gate as POST /certificates/:id/renew: MANAGER or above with CERTIFICATE_UPDATE.
  const canRenew = isRoleAtLeast(user, 'MANAGER') && hasPermission(user, 'CERTIFICATE_UPDATE');

  // Fetch certificate
  const { data: certificateData, isLoading: loading } = useQuery({
    queryKey: queryKeys.certificates.detail(id!),
    queryFn: () => certificatesAPI.getById(id!),
    enabled: !!id,
  });

  const certificate: Certificate | undefined = certificateData?.data;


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

  const handleRenew = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!id || !renewForm) return;
    if (renewForm.expiryDate <= renewForm.issuedDate) {
      toast.error(i18t('certificates.expiryBeforeIssue'));
      return;
    }
    const optional = (value: string) => value.trim() || undefined;
    try {
      setRenewing(true);
      const result = await certificatesAPI.renew(id, {
        issuedDate: renewForm.issuedDate,
        expiryDate: renewForm.expiryDate,
        certificateNo: optional(renewForm.certificateNo),
        issuedBy: optional(renewForm.issuedBy),
        notes: optional(renewForm.notes),
      });
      toast.success(i18t('certificates.renewSuccess'));
      queryClient.invalidateQueries({ queryKey: ['certificates'] });
      setRenewForm(null);
      navigate(`/certificates/${result.data.id}`);
    } catch (error) {
      const code = apiErrorCode(error);
      toast.error(i18t([...(code ? [`errors.${code}`] : []), 'certificates.renewFailed']));
    } finally {
      setRenewing(false);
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
          {canRenew && certificate.status !== 'RENEWED' && !certificate.renewedCertificate && (
            <button
              onClick={() => setRenewForm({
                certificateNo: '',
                issuedBy: certificate.issuedBy,
                issuedDate: format(new Date(), 'yyyy-MM-dd'), // the user's local day, not UTC's
                expiryDate: '',
                notes: '',
              })}
              className="btn-primary flex items-center gap-2"
            >
              <Renew size={16} />
              <span className="hidden sm:inline">{i18t('certificates.renew')}</span>
            </button>
          )}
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

          {/* Document Card */}
          {certificate.documentUrl && (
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
                    {certificate.documentUrl.split('/').pop()}
                  </span>
                </div>
                {safeExternalUrl(certificate.documentUrl) ? (
                  <a
                    href={safeExternalUrl(certificate.documentUrl) ?? undefined}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn-secondary w-full flex items-center justify-center gap-2 text-sm"
                  >
                    <ExternalLink size={14} />
                    {i18t('certificates.viewDocument')}
                  </a>
                ) : (
                  <p className="text-xs text-n-muted break-all">{certificate.documentUrl}</p>
                )}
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

      {/* Renew Modal: the backend keeps this certificate as RENEWED history and creates its successor. */}
      <Modal
        isOpen={renewForm !== null}
        onClose={() => setRenewForm(null)}
        title={i18t('certificates.renewTitle')}
        size="md"
      >
        {renewForm && (
          <form onSubmit={handleRenew} className="space-y-4">
            <p className="text-sm text-n-text-sub">{i18t('certificates.renewHint')}</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="label" htmlFor="renew-issued-date">
                  {i18t('certificates.issuedDate')} <span className="text-n-crit">*</span>
                </label>
                <input
                  id="renew-issued-date"
                  type="date"
                  required
                  value={renewForm.issuedDate}
                  onChange={(e) => setRenewForm({ ...renewForm, issuedDate: e.target.value })}
                  className="input w-full"
                />
              </div>
              <div>
                <label className="label" htmlFor="renew-expiry-date">
                  {i18t('certificates.expiryDate')} <span className="text-n-crit">*</span>
                </label>
                <input
                  id="renew-expiry-date"
                  type="date"
                  required
                  value={renewForm.expiryDate}
                  onChange={(e) => setRenewForm({ ...renewForm, expiryDate: e.target.value })}
                  className="input w-full"
                />
              </div>
              <div>
                <label className="label" htmlFor="renew-certificate-no">{i18t('certificates.certificateNo')}</label>
                <input
                  id="renew-certificate-no"
                  type="text"
                  value={renewForm.certificateNo}
                  onChange={(e) => setRenewForm({ ...renewForm, certificateNo: e.target.value })}
                  className="input w-full"
                  placeholder={i18t('certificates.certificateNoPlaceholder')}
                />
              </div>
              <div>
                <label className="label" htmlFor="renew-issued-by">{i18t('certificates.issuedBy')}</label>
                <input
                  id="renew-issued-by"
                  type="text"
                  value={renewForm.issuedBy}
                  onChange={(e) => setRenewForm({ ...renewForm, issuedBy: e.target.value })}
                  className="input w-full"
                />
              </div>
            </div>
            <div>
              <label className="label" htmlFor="renew-notes">{i18t('common.notes')}</label>
              <textarea
                id="renew-notes"
                rows={3}
                value={renewForm.notes}
                onChange={(e) => setRenewForm({ ...renewForm, notes: e.target.value })}
                className="input w-full"
              />
            </div>
            <div className="flex justify-end gap-3">
              <button type="button" onClick={() => setRenewForm(null)} className="btn-secondary">
                {i18t('common.cancel')}
              </button>
              <button type="submit" disabled={renewing} className="btn-primary">
                {renewing ? i18t('common.loading') : i18t('certificates.renew')}
              </button>
            </div>
          </form>
        )}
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
