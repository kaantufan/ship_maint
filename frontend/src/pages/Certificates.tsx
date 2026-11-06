import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import i18n from 'i18next';
import {
  FileText,
  Plus,
  Buildings as Building2,
  Warning as AlertTriangle,
} from '@phosphor-icons/react';
import SearchInput from '../components/SearchInput';
import DataTable from '../components/DataTable';
import EmptyState from '../components/EmptyState';
import HintButton from '../components/HintButton';
import { certificatesAPI, facilitiesAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import { useAuthStore, isAdmin, canWriteWithPermission } from '../store/authStore';
import { useTerminology } from '../hooks/useTerminology';
import toast from 'react-hot-toast';
import ExpiryBadge, { CertificateStatusBadge } from '../components/certificates/ExpiryBadge';
import { ClassSocietyBadge } from '../components/certificates/ClassSocietySelector';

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
  facility: {
    id: string;
    name: string;
    identifier: string | null;
  };
  calculatedStatus: string;
  daysUntilExpiry: number;
  needsUpdate: boolean;
  createdAt: string;
}

const STATUS_KEYS: Record<string, { key: string; color: string }> = {
  ACTIVE: { key: 'certificates.active', color: 'text-n-ok' },
  EXPIRING_SOON: { key: 'certificates.expiringSoon', color: 'text-n-warn' },
  EXPIRED: { key: 'certificates.expired', color: 'text-n-crit' },
  RENEWED: { key: 'certificates.renewed', color: 'text-n-accent' },
  SUSPENDED: { key: 'certificates.suspended', color: 'text-n-muted' },
};

export default function Certificates() {
  const { user } = useAuthStore();
  const t = useTerminology();
  const { t: i18t } = useTranslation();
  const navigate = useNavigate();

  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [facilityFilter, setFacilityFilter] = useState('');

  const canCreate = canWriteWithPermission(user, 'CERTIFICATE_CREATE');

  // Fetch certificates
  const { data: certificatesData, isLoading: loading } = useQuery({
    queryKey: queryKeys.certificates.all({
      status: statusFilter,
      facilityId: facilityFilter,
      search: searchQuery,
    }),
    queryFn: () =>
      certificatesAPI.getAll({
        status: statusFilter || undefined,
        facilityId: facilityFilter || undefined,
        search: searchQuery || undefined,
        limit: 50,
      }),
  });

  // Fetch stats
  const { data: statsData } = useQuery({
    queryKey: queryKeys.certificates.stats(facilityFilter),
    queryFn: () => certificatesAPI.getStats(facilityFilter || undefined),
  });

  // Fetch facilities for filter
  const { data: facilitiesData } = useQuery({
    queryKey: queryKeys.facilities.all(),
    queryFn: () => facilitiesAPI.getAll(),
  });

  const certificates: Certificate[] = certificatesData?.data || [];
  const stats = statsData?.data;
  const facilities = facilitiesData?.data || [];

  const formatDate = (dateStr?: string | null) => {
    if (!dateStr) return '-';
    return new Date(dateStr).toLocaleDateString(i18n.language, {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  };

  const handleCheckExpiry = async () => {
    try {
      const result = await certificatesAPI.checkExpiry();
      toast.success(i18t('certificates.expiryUpdated', { count: result.updatedCount }));
    } catch {
      toast.error(i18t('certificates.checkExpiryFailed'));
    }
  };

  const columns = [
    {
      key: 'name',
      title: i18t('certificates.columns.certificate'),
      sortable: true,
      render: (cert: Certificate) => (
        <div className="min-w-0">
          <p className="font-medium text-n-text truncate">{cert.name}</p>
          {cert.certificateNo && (
            <p className="text-xs text-n-muted">{cert.certificateNo}</p>
          )}
        </div>
      ),
    },
    {
      key: 'facility',
      title: t.facility,
      sortable: true,
      render: (cert: Certificate) => (
        <div className="flex items-center gap-2">
          <Building2 size={14} className="text-n-muted" />
          <span className="text-sm text-n-text-sub">{cert.facility?.name || '-'}</span>
        </div>
      ),
    },
    {
      key: 'classSociety',
      title: i18t('certificates.classSociety'),
      sortable: true,
      render: (cert: Certificate) => <ClassSocietyBadge value={cert.classSociety} size="sm" />,
    },
    {
      key: 'expiryDate',
      title: i18t('certificates.columns.expiry'),
      sortable: true,
      render: (cert: Certificate) => (
        <div className="flex flex-col gap-1">
          <span className="text-sm text-n-text-sub">{formatDate(cert.expiryDate)}</span>
          <ExpiryBadge daysUntilExpiry={cert.daysUntilExpiry} size="sm" />
        </div>
      ),
    },
    {
      key: 'status',
      title: i18t('common.status'),
      sortable: true,
      render: (cert: Certificate) => <CertificateStatusBadge status={cert.status} size="sm" />,
    },
    {
      key: 'issuedBy',
      title: i18t('certificates.issuedBy'),
      sortable: true,
      render: (cert: Certificate) => (
        <span className="text-sm text-n-text-sub">{cert.issuedBy}</span>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold text-n-text">{i18t('certificates.title')}</h1>
            <HintButton hint={i18t('certificates.hint')} />
          </div>
          <p className="text-sm text-n-muted mt-1">{i18t('certificates.subtitle')}</p>
        </div>
        <div className="flex items-center gap-2">
          {isAdmin(user) && (
            <button onClick={handleCheckExpiry} className="btn-secondary text-sm">
              {i18t('certificates.checkExpiry')}
            </button>
          )}
          {canCreate && (
            <button
              onClick={() => navigate('/certificates/new')}
              className="btn-primary flex items-center gap-2"
            >
              <Plus size={18} />
              <span className="hidden sm:inline">{i18t('certificates.create')}</span>
            </button>
          )}
        </div>
      </div>

      {/* Stats */}
      {stats && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {[
            { label: i18t('certificates.total'), value: stats.total, color: 'text-n-text' },
            { label: i18t('certificates.active'), value: stats.active, color: 'text-n-ok' },
            { label: i18t('certificates.expiringSoon'), value: stats.expiringSoon, color: 'text-n-warn' },
            { label: i18t('certificates.expired'), value: stats.expired, color: 'text-n-crit' },
          ].map((s) => (
            <div key={s.label} className="card p-3 text-center">
              <p className={`text-2xl font-bold ${s.color}`}>{s.value}</p>
              <p className="text-xs text-n-muted mt-0.5">{s.label}</p>
            </div>
          ))}
        </div>
      )}

      {/* Alerts */}
      {stats && stats.expiringSoon > 0 && (
        <div className="flex items-start gap-3 p-3 rounded-lg bg-amber-500/10 border border-amber-500/20">
          <AlertTriangle size={18} className="text-amber-500 flex-shrink-0 mt-0.5" />
          <div>
            <p className="text-sm font-medium text-amber-500">
              {i18t('certificates.expiringAlert', { count: stats.expiringSoon })}
            </p>
          </div>
        </div>
      )}

      {stats && stats.expired > 0 && (
        <div className="flex items-start gap-3 p-3 rounded-lg bg-red-500/10 border border-red-500/20">
          <AlertTriangle size={18} className="text-red-500 flex-shrink-0 mt-0.5" />
          <div>
            <p className="text-sm font-medium text-red-500">
              {i18t('certificates.expiredAlert', { count: stats.expired })}
            </p>
          </div>
        </div>
      )}

      {/* Filters */}
      <div className="flex flex-col sm:flex-row flex-wrap gap-3">
        <SearchInput
          value={searchQuery}
          onChange={setSearchQuery}
          placeholder={i18t('certificates.searchPlaceholder')}
          className="flex-1 w-full sm:w-auto min-w-[200px]"
        />
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="input w-full sm:w-auto min-w-[130px]"
        >
          <option value="">{i18t('certificates.allStatuses')}</option>
          {Object.entries(STATUS_KEYS).map(([k, v]) => (
            <option key={k} value={k}>
              {i18t(v.key)}
            </option>
          ))}
        </select>
        <select
          value={facilityFilter}
          onChange={(e) => setFacilityFilter(e.target.value)}
          className="input w-full sm:w-auto min-w-[140px]"
        >
          <option value="">
            {i18t('common.all')} {t.facilities}
          </option>
          {facilities.map((f: any) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </select>
      </div>

      {/* Data Table */}
      {loading ? (
        <div className="flex justify-center py-16">
          <div className="w-8 h-8 border-2 border-n-accent border-t-transparent rounded-full animate-spin" />
        </div>
      ) : certificates.length === 0 ? (
        <EmptyState
          icon={FileText}
          title={i18t('certificates.noCertificates')}
          description={i18t('certificates.noCertificatesDesc')}
          action={
            canCreate
              ? {
                  label: i18t('certificates.create'),
                  onClick: () => navigate('/certificates/new'),
                }
              : undefined
          }
        />
      ) : (
        <DataTable
          columns={columns}
          data={certificates}
          keyField="id"
          onRowClick={(cert) => navigate(`/certificates/${cert.id}`)}
          emptyMessage={i18t('certificates.noCertificates')}
          loading={loading}
        />
      )}
    </div>
  );
}
