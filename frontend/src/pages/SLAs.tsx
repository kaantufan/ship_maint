// A-07: SLA Configuration Page
// Allows admins to create/edit SLA rules that can be attached to work orders.
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Clock, Plus, PencilSimple, Power, Warning } from '@phosphor-icons/react';
import toast from 'react-hot-toast';
import { slaAPI, type SLAConfig, type CreateSLAInput } from '../services/api/sla';
import { useAuthStore, isAdmin } from '../store/authStore';

const DEFAULT_FORM: CreateSLAInput = {
  name: '',
  responseTimeMin: 120,
  resolutionTimeMin: 1440,
  escalation1Pct: 75,
  escalation2Pct: 100,
  escalation3Pct: 150,
  facilityId: null,
};

export default function SLAs() {
  const { t } = useTranslation();
  const { user } = useAuthStore();
  const queryClient = useQueryClient();
  const [showModal, setShowModal] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<CreateSLAInput>(DEFAULT_FORM);

  const canEdit = isAdmin(user);

  const { data: slas = [], isLoading, isError } = useQuery<SLAConfig[]>({
    queryKey: ['sla', 'list'],
    queryFn: slaAPI.list,
  });

  const { data: breaches = [] } = useQuery({
    queryKey: ['sla', 'breaches'],
    queryFn: slaAPI.breaches,
    refetchInterval: 60_000,
  });

  const createMut = useMutation({
    mutationFn: slaAPI.create,
    onSuccess: () => {
      toast.success(t('sla.created') || 'SLA created');
      queryClient.invalidateQueries({ queryKey: ['sla'] });
      closeModal();
    },
    onError: (e: any) => toast.error(e?.response?.data?.error || t('sla.createFailed')),
  });

  const updateMut = useMutation({
    mutationFn: ({ id, input }: { id: string; input: Partial<CreateSLAInput & { isActive: boolean }> }) =>
      slaAPI.update(id, input),
    onSuccess: () => {
      toast.success(t('sla.updated') || 'SLA updated');
      queryClient.invalidateQueries({ queryKey: ['sla'] });
      closeModal();
    },
    onError: (e: any) => toast.error(e?.response?.data?.error || t('sla.updateFailed')),
  });

  function openCreate() {
    setEditingId(null);
    setForm(DEFAULT_FORM);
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
    setForm(DEFAULT_FORM);
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!form.name.trim()) {
      toast.error(t('sla.nameRequired') || 'Name is required');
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
    if (min < 60) return `${min} ${t('common.minutes') || 'min'}`;
    const h = Math.floor(min / 60);
    const rem = min % 60;
    return rem === 0 ? `${h}h` : `${h}h ${rem}m`;
  }

  return (
    /* v7.4 A7: standard page template — full-width, left-aligned header like every other list page */
    <div className="p-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-6">
        <div>
          <h1 className="text-3xl font-bold tracking-tight flex items-center gap-2">
            <Clock className="text-n-accent" size={28} />
            {t('sla.title') || 'SLA Configurations'}
          </h1>
          <p className="text-n-muted mt-1">
            {t('sla.subtitle') || 'Define response & resolution targets for work orders.'}
          </p>
        </div>
        {canEdit && (
          <button
            onClick={openCreate}
            className="btn btn-primary flex items-center gap-2"
            data-testid="sla-create-btn"
          >
            <Plus size={18} />
            {t('sla.create') || 'New SLA'}
          </button>
        )}
      </div>

      {/* Breaches warning */}
      {breaches.length > 0 && (
        <div className="mb-6 rounded-[var(--n-radius-card)] border border-n-crit/40 bg-n-crit/10 p-4 flex items-center gap-3">
          <Warning size={22} className="text-n-crit" />
          <div>
            <div className="font-semibold text-n-crit">
              {breaches.length} {t('sla.activeBreaches') || 'active SLA breaches'}
            </div>
            <div className="text-sm text-n-crit/80">
              {t('sla.breachesHint') || 'Work orders exceeding their response or resolution targets.'}
            </div>
          </div>
        </div>
      )}

      {/* Content */}
      {isLoading && <div className="text-center p-8 text-n-muted">{t('common.loading')}</div>}
      {isError && (
        <div className="text-center p-8 text-n-crit">
          {t('common.loadingError') || 'Failed to load SLAs'}
        </div>
      )}
      {!isLoading && !isError && slas.length === 0 && (
        <div className="rounded-[var(--n-radius-card)] border border-n-border bg-n-panel p-8 text-center">
          <Clock className="mx-auto mb-4 text-n-muted" size={48} />
          <h3 className="text-lg font-semibold mb-2">{t('sla.empty') || 'No SLAs defined yet'}</h3>
          <p className="text-n-muted mb-4">
            {t('sla.emptyHint') || 'Create your first SLA to track work order response and resolution times.'}
          </p>
          {canEdit && (
            <button onClick={openCreate} className="btn btn-primary">
              {t('sla.createFirst') || 'Create First SLA'}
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
                  {sla.isActive ? t('common.active') || 'Active' : t('common.inactive') || 'Inactive'}
                </span>
              </div>
              <dl className="space-y-2 text-sm">
                <div className="flex justify-between">
                  <dt className="text-n-muted">{t('sla.responseTime') || 'Response Target'}</dt>
                  <dd className="font-medium">{fmtMinutes(sla.responseTimeMin)}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-n-muted">{t('sla.resolutionTime') || 'Resolution Target'}</dt>
                  <dd className="font-medium">{fmtMinutes(sla.resolutionTimeMin)}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-n-muted">{t('sla.escalation') || 'Escalation'}</dt>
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
                    <PencilSimple size={14} /> {t('common.edit') || 'Edit'}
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
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4">
          <form
            onSubmit={submit}
            className="bg-n-panel border border-n-border rounded-xl p-6 w-full max-w-lg"
          >
            <h2 className="text-xl font-semibold mb-4">
              {editingId ? t('sla.editTitle') || 'Edit SLA' : t('sla.createTitle') || 'Create SLA'}
            </h2>
            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium mb-1">
                  {t('sla.name') || 'Name'} *
                </label>
                <input
                  type="text"
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  className="input w-full"
                  placeholder={t('sla.namePlaceholder') || 'e.g. Standard SLA'}
                  required
                />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium mb-1">
                    {t('sla.responseTimeMin') || 'Response Time (min)'} *
                  </label>
                  <input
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
                  <label className="block text-sm font-medium mb-1">
                    {t('sla.resolutionTimeMin') || 'Resolution Time (min)'} *
                  </label>
                  <input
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
                  {t('sla.escalationSettings') || 'Escalation thresholds (advanced)'}
                </summary>
                <div className="grid grid-cols-3 gap-3 mt-3">
                  <div>
                    <label className="block text-xs font-medium mb-1">L1 %</label>
                    <input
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
                    <label className="block text-xs font-medium mb-1">L2 %</label>
                    <input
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
                    <label className="block text-xs font-medium mb-1">L3 %</label>
                    <input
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
                {t('common.cancel') || 'Cancel'}
              </button>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={createMut.isPending || updateMut.isPending}
              >
                {editingId
                  ? t('common.save') || 'Save'
                  : t('common.create') || 'Create'}
              </button>
            </div>
          </form>
        </div>,
        document.body
      )}
    </div>
  );
}
