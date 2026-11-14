// A-08: Checklist Template Builder & Management
// Admin/Manager create reusable checklist templates with multiple field types.
// Technicians fill these on work orders.
import { useCallback, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  Notepad as ClipboardCheck,
  Plus,
  PencilSimple,
  Copy,
  Trash,
  ArrowUp,
  ArrowDown,
} from '@phosphor-icons/react';
import toast from 'react-hot-toast';
import {
  checklistsAPI,
  type ChecklistTemplate,
  type ChecklistFieldDef,
  type ChecklistFieldType,
  type CreateTemplateInput,
} from '../services/api/checklists';
import { useAuthStore, isAdmin } from '../store/authStore';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../components/ui/dialog';

const FIELD_TYPES: ChecklistFieldType[] = [
  'TEXT',
  'NUMBER',
  'YES_NO',
  'DROPDOWN',
  'PHOTO',
  'SIGNATURE',
];

function newField(): ChecklistFieldDef {
  return {
    id: `f_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    label: '',
    type: 'TEXT',
    required: false,
  };
}

export default function Checklists() {
  const { t } = useTranslation();
  const { user } = useAuthStore();
  const queryClient = useQueryClient();
  const [showModal, setShowModal] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [cloneTarget, setCloneTarget] = useState<ChecklistTemplate | null>(null);
  const [cloneName, setCloneName] = useState('');
  const [form, setForm] = useState<CreateTemplateInput>({
    name: '',
    description: '',
    fields: [],
  });

  const canEdit = isAdmin(user);

  const handleBuilderOpenChange = useCallback((open: boolean) => {
    if (!open) {
      setShowModal(false);
      setEditingId(null);
    }
  }, []);

  const handleCloneOpenChange = useCallback((open: boolean) => {
    if (!open) {
      setCloneTarget(null);
      setCloneName('');
    }
  }, []);

  const { data: templates = [], isLoading } = useQuery<ChecklistTemplate[]>({
    queryKey: ['checklists', 'list'],
    queryFn: () => checklistsAPI.list(),
  });

  const createMut = useMutation({
    mutationFn: checklistsAPI.create,
    onSuccess: () => {
      toast.success(t('checklists.created'));
      queryClient.invalidateQueries({ queryKey: ['checklists'] });
      closeModal();
    },
    onError: (e: any) => toast.error(e?.response?.data?.error || t('sla.createFailed')),
  });

  const updateMut = useMutation({
    mutationFn: ({ id, input }: { id: string; input: Partial<CreateTemplateInput & { isActive: boolean }> }) =>
      checklistsAPI.update(id, input),
    onSuccess: () => {
      toast.success(t('checklists.updated'));
      queryClient.invalidateQueries({ queryKey: ['checklists'] });
      closeModal();
    },
    onError: (e: any) => toast.error(e?.response?.data?.error || t('sla.updateFailed')),
  });

  const cloneMut = useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) =>
      checklistsAPI.clone(id, name),
    onSuccess: () => {
      toast.success(t('checklists.cloned'));
      queryClient.invalidateQueries({ queryKey: ['checklists'] });
      closeCloneModal();
    },
    onError: (e: any) => toast.error(e?.response?.data?.error || t('checklists.cloneFailed')),
  });

  function openCreate() {
    setEditingId(null);
    setForm({ name: '', description: '', fields: [newField()] });
    setShowModal(true);
  }

  function openEdit(tpl: ChecklistTemplate) {
    setEditingId(tpl.id);
    setForm({
      name: tpl.name,
      description: tpl.description || '',
      fields: tpl.fields.length > 0 ? tpl.fields : [newField()],
      facilityId: tpl.facilityId,
    });
    setShowModal(true);
  }

  function closeModal() {
    setShowModal(false);
    setEditingId(null);
  }

  function closeCloneModal() {
    setCloneTarget(null);
    setCloneName('');
  }

  function addField() {
    setForm((current) => ({ ...current, fields: [...current.fields, newField()] }));
  }

  function removeField(id: string) {
    setForm((current) => ({
      ...current,
      fields: current.fields.filter((field) => field.id !== id),
    }));
  }

  function updateField(id: string, patch: Partial<ChecklistFieldDef>) {
    setForm((current) => ({
      ...current,
      fields: current.fields.map((field) =>
        field.id === id ? { ...field, ...patch } : field,
      ),
    }));
  }

  function moveField(id: string, dir: -1 | 1) {
    setForm((current) => {
      const idx = current.fields.findIndex((field) => field.id === id);
      if (idx < 0) return current;
      const newIdx = idx + dir;
      if (newIdx < 0 || newIdx >= current.fields.length) return current;
      const newFields = [...current.fields];
      [newFields[idx], newFields[newIdx]] = [newFields[newIdx], newFields[idx]];
      return { ...current, fields: newFields };
    });
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!form.name.trim()) {
      toast.error(t('checklists.nameRequired'));
      return;
    }
    if (form.fields.length === 0 || form.fields.some((f) => !f.label.trim())) {
      toast.error(t('checklists.fieldsRequired'));
      return;
    }
    if (editingId) {
      updateMut.mutate({ id: editingId, input: form });
    } else {
      createMut.mutate(form);
    }
  }

  function handleClone(tpl: ChecklistTemplate) {
    setCloneTarget(tpl);
    setCloneName(t('checklists.copyName', { name: tpl.name }));
  }

  function submitClone(e: React.FormEvent) {
    e.preventDefault();
    const name = cloneName.trim();
    if (!cloneTarget || !name) return;
    cloneMut.mutate({ id: cloneTarget.id, name });
  }

  return (
    /* v7.4 A7: standard page template — full-width, left-aligned header like every other list page */
    <div className="p-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-6">
        <div>
          <h1 className="text-3xl font-bold tracking-tight flex items-center gap-2">
            <ClipboardCheck className="text-n-accent" size={28} />
            {t('checklists.title')}
          </h1>
          <p className="text-n-muted mt-1">
            {t('checklists.subtitle')}
          </p>
        </div>
        {canEdit && (
          <button onClick={openCreate} className="btn btn-primary flex items-center gap-2">
            <Plus size={18} />
            {t('checklists.create')}
          </button>
        )}
      </div>

      {isLoading && <div className="text-center p-8 text-n-muted">{t('common.loading')}</div>}

      {!isLoading && templates.length === 0 && (
        <div className="rounded-[var(--n-radius-card)] border border-n-border bg-n-panel p-8 text-center">
          <ClipboardCheck className="mx-auto mb-4 text-n-muted" size={48} />
          <h2 className="text-lg font-semibold mb-2">
            {t('checklists.empty')}
          </h2>
          <p className="text-n-muted mb-4">
            {t('checklists.emptyHint')}
          </p>
          {canEdit && (
            <button onClick={openCreate} className="btn btn-primary">
              {t('checklists.createFirst')}
            </button>
          )}
        </div>
      )}

      {!isLoading && templates.length > 0 && (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {templates.map((tpl) => (
            <div
              key={tpl.id}
              className="rounded-[var(--n-radius-card)] border border-n-border bg-n-panel p-5"
            >
              <div className="flex items-start justify-between mb-2">
                <h2 className="font-semibold text-lg">{tpl.name}</h2>
                <span
                  className={`text-xs px-2 py-1 rounded-full ${
                    tpl.isActive
                      ? 'bg-n-ok/20 text-n-ok'
                      : 'bg-n-muted/20 text-n-muted'
                  }`}
                >
                  {tpl.isActive ? t('common.active') : t('common.inactive')}
                </span>
              </div>
              {tpl.description && (
                <p className="text-sm text-n-muted mb-3 line-clamp-2">{tpl.description}</p>
              )}
              <div className="text-sm text-n-muted">
                {tpl.fields.length} {t('checklists.fields')}
              </div>
              {canEdit && (
                <div className="flex gap-2 mt-4 pt-4 border-t border-n-border">
                  <button
                    onClick={() => openEdit(tpl)}
                    className="btn btn-sm btn-secondary flex items-center gap-1 flex-1"
                  >
                    <PencilSimple size={14} /> {t('common.edit')}
                  </button>
                  <button
                    onClick={() => handleClone(tpl)}
                    className="btn btn-sm btn-ghost !min-h-[44px] min-w-[44px]"
                    aria-label={t('checklists.cloneTemplate', { name: tpl.name })}
                  >
                    <Copy size={16} aria-hidden="true" />
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Create/Edit Modal — Field Builder */}
      <Dialog
        open={showModal}
        onOpenChange={handleBuilderOpenChange}
      >
        <DialogContent
          className="max-w-3xl max-h-[90vh] overflow-hidden"
          aria-labelledby="checklist-builder-title"
        >
          <form
            onSubmit={submit}
            className="flex max-h-[90vh] flex-col"
          >
            <DialogHeader className="border-b border-n-border pe-16 pb-4">
              <DialogTitle id="checklist-builder-title">
                {editingId
                  ? t('checklists.editTitle')
                  : t('checklists.createTitle')}
              </DialogTitle>
            </DialogHeader>

            <div className="flex-1 overflow-y-auto p-6 space-y-4">
              <div>
                <label htmlFor="checklist-template-name" className="block text-sm font-medium mb-1">
                  {t('checklists.name')} *
                </label>
                <input
                  id="checklist-template-name"
                  type="text"
                  value={form.name}
                  onChange={(e) => setForm((current) => ({ ...current, name: e.target.value }))}
                  className="input w-full"
                  placeholder={t('checklists.namePlaceholder')}
                  required
                />
              </div>

              <div>
                <label htmlFor="checklist-template-description" className="block text-sm font-medium mb-1">
                  {t('checklists.description')}
                </label>
                <textarea
                  id="checklist-template-description"
                  value={form.description}
                  onChange={(e) => setForm((current) => ({ ...current, description: e.target.value }))}
                  className="input w-full"
                  rows={2}
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-2">
                  <h3 className="text-sm font-medium">
                    {t('checklists.fieldsLabel')}
                  </h3>
                  <button
                    type="button"
                    onClick={addField}
                    className="btn btn-sm btn-secondary flex items-center gap-1"
                  >
                    <Plus size={14} /> {t('checklists.addField')}
                  </button>
                </div>

                <div className="space-y-3">
                  {form.fields.map((field, idx) => (
                    <fieldset
                      key={field.id}
                      className="rounded-lg border border-n-border bg-n-bg p-3"
                    >
                      <legend className="sr-only">
                        {t('checklists.fieldGroup', { position: idx + 1 })}
                      </legend>
                      <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_10rem_auto]">
                        <div>
                          <label
                            htmlFor={`checklist-field-label-${field.id}`}
                            className="mb-1 block text-xs font-medium text-n-muted"
                          >
                            {t('checklists.fieldLabel')}
                          </label>
                          <input
                            id={`checklist-field-label-${field.id}`}
                            type="text"
                            value={field.label}
                            onChange={(e) => updateField(field.id, { label: e.target.value })}
                            className="input w-full"
                            placeholder={t('checklists.fieldLabelPlaceholder')}
                            required
                          />
                        </div>
                        <div>
                          <label
                            htmlFor={`checklist-field-type-${field.id}`}
                            className="mb-1 block text-xs font-medium text-n-muted"
                          >
                            {t('checklists.fieldType')}
                          </label>
                          <select
                            id={`checklist-field-type-${field.id}`}
                            value={field.type}
                            onChange={(e) =>
                              updateField(field.id, {
                                type: e.target.value as ChecklistFieldType,
                              })
                            }
                            className="input w-full"
                          >
                            {FIELD_TYPES.map((fieldType) => (
                              <option key={fieldType} value={fieldType}>
                                {t(`checklists.fieldTypes.${fieldType}`)}
                              </option>
                            ))}
                          </select>
                        </div>
                        <label className="flex min-h-[44px] items-center gap-2 self-end text-sm text-n-muted">
                          <input
                            type="checkbox"
                            checked={field.required}
                            onChange={(e) =>
                              updateField(field.id, { required: e.target.checked })
                            }
                            aria-label={t('checklists.requiredField', { position: idx + 1 })}
                          />
                          {t('checklists.required')}
                        </label>
                      </div>
                      <div className="mt-3 flex justify-end gap-1 border-t border-n-border pt-3">
                        <button
                          type="button"
                          onClick={() => moveField(field.id, -1)}
                          disabled={idx === 0}
                          className="btn btn-ghost min-h-[44px] min-w-[44px] p-0 disabled:opacity-30"
                          aria-label={t('checklists.moveFieldUp', { position: idx + 1 })}
                        >
                          <ArrowUp size={16} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => moveField(field.id, 1)}
                          disabled={idx === form.fields.length - 1}
                          className="btn btn-ghost min-h-[44px] min-w-[44px] p-0 disabled:opacity-30"
                          aria-label={t('checklists.moveFieldDown', { position: idx + 1 })}
                        >
                          <ArrowDown size={16} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => removeField(field.id)}
                          className="btn btn-ghost min-h-[44px] min-w-[44px] p-0 text-n-crit"
                          disabled={form.fields.length === 1}
                          aria-label={t('checklists.removeField', { position: idx + 1 })}
                        >
                          <Trash size={16} aria-hidden="true" />
                        </button>
                      </div>
                      {field.type === 'DROPDOWN' && (
                        <div className="mt-3">
                          <label
                            htmlFor={`checklist-field-options-${field.id}`}
                            className="mb-1 block text-xs font-medium text-n-muted"
                          >
                            {t('checklists.options')}
                          </label>
                          <input
                            id={`checklist-field-options-${field.id}`}
                            type="text"
                            value={(field.options || []).join(', ')}
                            onChange={(e) =>
                              updateField(field.id, {
                                options: e.target.value
                                  .split(',')
                                  .map((s) => s.trim())
                                  .filter(Boolean),
                              })
                            }
                            className="input w-full text-sm"
                            placeholder={t('checklists.optionsPlaceholder')}
                          />
                        </div>
                      )}
                    </fieldset>
                  ))}
                </div>
              </div>
            </div>

            <DialogFooter className="border-t border-n-border px-6 py-4">
              <button type="button" onClick={closeModal} className="btn btn-secondary">
                {t('common.cancel')}
              </button>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={createMut.isPending || updateMut.isPending}
              >
                {editingId ? t('common.save') : t('common.create')}
              </button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        open={cloneTarget !== null}
        onOpenChange={handleCloneOpenChange}
      >
        <DialogContent aria-labelledby="checklist-clone-title">
          <form onSubmit={submitClone}>
            <DialogHeader className="pe-16">
              <DialogTitle id="checklist-clone-title">{t('checklists.clone')}</DialogTitle>
            </DialogHeader>
            <div className="px-6 py-4">
              <label htmlFor="checklist-clone-name" className="mb-1 block text-sm font-medium">
                {t('checklists.cloneName')}
              </label>
              <input
                id="checklist-clone-name"
                type="text"
                value={cloneName}
                onChange={(e) => setCloneName(e.target.value)}
                className="input w-full"
                required
              />
            </div>
            <DialogFooter>
              <button type="button" onClick={closeCloneModal} className="btn btn-secondary">
                {t('common.cancel')}
              </button>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={cloneMut.isPending || !cloneName.trim()}
              >
                {t('checklists.clone')}
              </button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
