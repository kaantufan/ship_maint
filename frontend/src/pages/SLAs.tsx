// A-07: SLA Configuration Page
// Allows admins to create/edit SLA rules that can be attached to work orders.
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Clock, Plus, PencilSimple, Power, Warning } from '@phosphor-icons/react';
import toast from 'react-hot-toast';
import { slaAPI, type SLAConfig, type CreateSLAInput } from '../services/api/sla';
import { useAuthStore, isManager, isTenantAdmin } from '../store/authStore';
import { useFacilityStore } from '../store/facilityStore';
import { useFacilityFeatures } from '../hooks/useFacilityFeatures';
import { queryKeys } from '../services/queryKeys';
import AccessDenied from '../components/AccessDenied';

const DEFAULT_FORM: CreateSLAInput = {
  name: '',
  responseTimeMin: 120,
  resolutionTimeMin: 1440,
  escalation1Pct: 75,
  escalation2Pct: 100,
  escalation3Pct: 150,
  facilityId: '',
};

export default function SLAs() {
  const { t } = useTranslation();
  const { user } = useAuthStore();
  const currentFacility = useFacilityStore((state) => state.currentFacility);
  const { features, isLoading: isFeatureLoading } = useFacilityFeatures();
  const queryClient = useQueryClient();
  const [showModal, setShowModal] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<CreateSLAInput>(DEFAULT_FORM);

  // SLA configuration is deliberately narrower than the global admin
  // hierarchy.  SUPER_ADMIN can inspect operational status, but the tenant
  // configuration contract is exact-ADMIN on both this page and the API.
  const canEdit = isTenantAdmin(user);
  const canReadBreaches = isManager(user);
  const facilityId = currentFacility?.id ?? '';
  const isSlaEnabled = !!facilityId && features.SLA === true;

  const { data: slas = [], isLoading, isError } = useQuery<SLAConfig[]>({
    queryKey: queryKeys.sla.list(facilityId),
    queryFn: () => slaAPI.list(facilityId),
    // Managers must never call the admin-only config list endpoint. They get
    // the status projection from /sla/breaches below instead.
    enabled: isSlaEnabled && canEdit,
  });

  const { data: breaches = [] } = useQuery({
    queryKey: queryKeys.sla.breaches(facilityId),
    queryFn: () => slaAPI.breaches(facilityId),
    enabled: isSlaEnabled && canReadBreaches,
    refetchInterval: 60_000,
  });

  const createMut = useMutation({
    mutationFn: slaAPI.create,
    onSuccess: () => {
      toast.success(t('sla.created'));
      queryClient.invalidateQueries({ queryKey: queryKeys.sla.all() });
      closeModal();
    },
    onError: (e: any) => toast.error(e?.response?.data?.error?.message || t('sla.createFailed')),
  });

  const updateMut = useMutation({
    mutationFn: ({ id, input }: { id: string; input: Partial<CreateSLAInput & { isActive: boolean }> }) =>
      slaAPI.update(id, input),
    onSuccess: () => {
      toast.success(t('sla.updated'));
      queryClient.invalidateQueries({ queryKey: queryKeys.sla.all() });
      closeModal();
    },
    onError: (e: any) => toast.error(e?.response?.data?.error?.message || t('sla.updateFailed')),
  });

  function openCreate() {
    setEditingId(null);
    setForm({ ...DEFAULT_FORM, facilityId });
    setShowModal(true);
  }

  function openEdit(sla: SLAConfig) {
    setEditingId(sla.id);
    setForm({
      name: sla.name,
      responseTimeMin: sla.responseTimeMin,
      resolutionTimeMin: sla.resolutionTimeMin,
      escalation1Pct: sla.escalation1Pct,
      escalation2Pct: sla.escalation2Pct,
      escalation3Pct: sla.escalation3Pct,
      facilityId: sla.facilityId,
    });
    setShowModal(true);
  }

  function closeModal() {
    setShowModal(false);
    setEditingId(null);
    setForm({ ...DEFAULT_FORM, facilityId });
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!form.name.trim()) {
      toast.error(t('sla.nameRequired'));
      return;
    }
    if (!facilityId || form.facilityId !== facilityId) {
      toast.error(t('sla.facilityRequired'));
      return;
    }
    // v7.3 B9: explicit guard — negative/zero minutes could slip past native
    // HTML validation (e.g. programmatic input) and previously failed silently.
    if (!Number.isFinite(form.responseTimeMin) || form.responseTimeMin < 1 ||
        !Number.isFinite(form.resolutionTimeMin) || form.resolutionTimeMin < 1) {
      toast.error(t('sla.invalidTimes'));
      return;
    }
    if (editingId) {
      updateMut.mutate({ id: editingId, input: form });
    } else {
      createMut.mutate(form);
    }
  }

  function toggleActive(sla: SLAConfig) {
    updateMut.mutate({ id: sla.id, input: { isActive: !sla.isActive } });
  }

  function fmtMinutes(min: number) {
    if (min < 60) return `${min} ${t('common.minutes')}`;
    const h = Math.floor(min / 60);
    const rem = min % 60;
    return rem === 0 ? `${h}h` : `${h}h ${rem}m`;
  }

  if (isFeatureLoading) return null;
  if (!isSlaEnabled) {
    return (
      <div className="p-6" data-testid="sla-disabled-state">
        <div className="rounded-[var(--n-radius-card)] border border-n-border bg-n-panel p-8 text-center">
          <Clock className="mx-auto mb-4 text-n-muted" size={48} />
          <h1 className="text-xl font-semibold">{t('sla.unavailableTitle')}</h1>
          <p className="mt-2 text-n-muted">{t(facilityId ? 'sla.disabledHint' : 'sla.selectFacilityHint')}</p>
        </div>
      </div>
    );
  }
  // VIEWER/TECHNICIAN may open the route but can read neither configs (ADMIN) nor breaches (MANAGER+).
  if (!canEdit && !canReadBreaches) return <AccessDenied />;

  return (
    /* v7.4 A7: standard page template — full-width, left-aligned header like every other list page */
    <div className="p-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-6">
        <div>
          <h1 className="text-3xl font-bold tracking-tight flex items-center gap-2">
            <Clock className="text-n-accent" size={28} />
            {t('sla.title')}
          </h1>
          <p className="text-n-muted mt-1">
            {t('sla.subtitle')}
          </p>
        </div>
        {canEdit && (
          <button
            onClick={openCreate}
            className="btn btn-primary flex items-center gap-2"
            data-testid="sla-create-btn"
          >
            <Plus size={18} />
            {t('sla.create')}
          </button>
        )}
      </div>

      {/* Breaches warning */}
      {breaches.length > 0 && (
        <div className="mb-6 rounded-[var(--n-radius-card)] border border-n-crit/40 bg-n-crit/10 p-4 flex items-center gap-3">
          <Warning size={22} className="text-n-crit" />
          <div>
            <div className="font-semibold text-n-crit">
              {breaches.length} {t('sla.activeBreaches')}
            </div>
            <div className="text-sm text-n-crit/80">
              {t('sla.breachesHint')}
            </div>
          </div>
        </div>
      )}

      {/* Content */}
      {isLoading && <div className="text-center p-8 text-n-muted">{t('common.loading')}</div>}
      {isError && (
        <div className="text-center p-8 text-n-crit">
          {t('common.loadingError')}
        </div>
      )}
      {!isLoading && !isError && slas.length === 0 && (
        <div className="rounded-[var(--n-radius-card)] border border-n-border bg-n-panel p-8 text-center">
          <Clock className="mx-auto mb-4 text-n-muted" size={48} />
          <h3 className="text-lg font-semibold mb-2">{t('sla.empty')}</h3>
          <p className="text-n-muted mb-4">
            {t('sla.emptyHint')}
          </p>
          {canEdit && (
            <button onClick={openCreate} className="btn btn-primary">
              {t('sla.createFirst')}
            </button>
          )}
        </div>
      )}

      {!isLoading && slas.length > 0 && (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {slas.map((sla) => (
            <div
              key={sla.id}
              className={`rounded-[var(--n-radius-card)] border bg-n-panel p-5 ${
                sla.isActive ? 'border-n-border' : 'border-n-border opacity-60'
              }`}
            >
              <div className="flex items-start justify-between mb-3">
                <h3 className="font-semibold text-lg">{sla.name}</h3>
                <span
                  className={`text-xs px-2 py-1 rounded-full ${
                    sla.isActive
                      ? 'bg-n-ok/20 text-n-ok'
                      : 'bg-n-muted/20 text-n-muted'
                  }`}
                >
                  {sla.isActive ? t('common.active') : t('common.inactive')}
                </span>
              </div>
              <dl className="space-y-2 text-sm">
                <div className="flex justify-between">
                  <dt className="text-n-muted">{t('sla.responseTime')}</dt>
                  <dd className="font-medium">{fmtMinutes(sla.responseTimeMin)}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-n-muted">{t('sla.resolutionTime')}</dt>
                  <dd className="font-medium">{fmtMinutes(sla.resolutionTimeMin)}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-n-muted">{t('sla.escalation')}</dt>
                  <dd className="font-medium">
                    {sla.escalation1Pct}% / {sla.escalation2Pct}% / {sla.escalation3Pct}%
                  </dd>
                </div>
              </dl>
              {canEdit && (
                <div className="flex gap-2 mt-4 pt-4 border-t border-n-border">
                  <button
                    onClick={() => openEdit(sla)}
                    className="btn btn-sm btn-secondary flex items-center gap-1 flex-1"
                  >
                    <PencilSimple size={14} /> {t('common.edit')}
                  </button>
                  <button
                    onClick={() => toggleActive(sla)}
                    className="btn btn-sm btn-ghost flex items-center gap-1"
                    title={sla.isActive ? t('sla.deactivate') : t('sla.activate')}
                  >
                    <Power size={14} />
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Create/Edit Modal — S0-T5: portal'e taşındı (parent transform/filter fix:fixed bozulmasın) + i18n placeholder */}
      {showModal && createPortal(
        <div
          className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="sla-form-title"
        >
          <form
            onSubmit={submit}
            className="bg-n-panel border border-n-border rounded-xl p-6 w-full max-w-lg"
          >
            <h2 id="sla-form-title" className="text-xl font-semibold mb-4">
              {editingId ? t('sla.editTitle') : t('sla.createTitle')}
            </h2>
            <div className="space-y-4">
              <div>
                <label htmlFor="sla-name" className="block text-sm font-medium mb-1">
                  {t('sla.name')} *
                </label>
                <input
                  id="sla-name"
                  type="text"
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  className="input w-full"
                  placeholder={t('sla.namePlaceholder')}
                  required
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="sla-response-time" className="block text-sm font-medium mb-1">
                    {t('sla.responseTimeMin')} *
                  </label>
                  <input
                    id="sla-response-time"
                    type="number"
                    min={1}
                    value={form.responseTimeMin}
                    onChange={(e) =>
                      setForm({ ...form, responseTimeMin: Number(e.target.value) })
                    }
                    className="input w-full"
                    required
                  />
                </div>
                <div>
                  <label htmlFor="sla-resolution-time" className="block text-sm font-medium mb-1">
                    {t('sla.resolutionTimeMin')} *
                  </label>
                  <input
                    id="sla-resolution-time"
                    type="number"
                    min={1}
                    value={form.resolutionTimeMin}
                    onChange={(e) =>
                      setForm({ ...form, resolutionTimeMin: Number(e.target.value) })
                    }
                    className="input w-full"
                    required
                  />
                </div>
              </div>
              <details className="text-sm">
                <summary className="cursor-pointer text-n-muted hover:text-n-text">
                  {t('sla.escalationSettings')}
                </summary>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mt-3">
                  <div>
                    <label htmlFor="sla-escalation-l1" className="block text-xs font-medium mb-1">L1 %</label>
                    <input
                      id="sla-escalation-l1"
                      type="number"
                      min={1}
                      max={300}
                      value={form.escalation1Pct}
                      onChange={(e) =>
                        setForm({ ...form, escalation1Pct: Number(e.target.value) })
                      }
                      className="input w-full"
                    />
                  </div>
                  <div>
                    <label htmlFor="sla-escalation-l2" className="block text-xs font-medium mb-1">L2 %</label>
                    <input
                      id="sla-escalation-l2"
                      type="number"
                      min={1}
                      max={300}
                      value={form.escalation2Pct}
                      onChange={(e) =>
                        setForm({ ...form, escalation2Pct: Number(e.target.value) })
                      }
                      className="input w-full"
                    />
                  </div>
                  <div>
                    <label htmlFor="sla-escalation-l3" className="block text-xs font-medium mb-1">L3 %</label>
                    <input
                      id="sla-escalation-l3"
                      type="number"
                      min={1}
                      max={300}
                      value={form.escalation3Pct}
                      onChange={(e) =>
                        setForm({ ...form, escalation3Pct: Number(e.target.value) })
                      }
                      className="input w-full"
                    />
                  </div>
                </div>
              </details>
            </div>
            <div className="flex gap-2 mt-6 justify-end">
              <button type="button" onClick={closeModal} className="btn btn-secondary">
                {t('common.cancel')}
              </button>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={createMut.isPending || updateMut.isPending}
              >
                {editingId
                  ? t('common.save')
                  : t('common.create')}
              </button>
            </div>
          </form>
        </div>,
        document.body
      )}
    </div>
  );
}
