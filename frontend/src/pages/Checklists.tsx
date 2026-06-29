// A-08: Checklist Template Builder & Management
// Admin/Manager create reusable checklist templates with multiple field types.
// Technicians fill these on work orders.
import { useState } from 'react';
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

const FIELD_TYPES: { value: ChecklistFieldType; label: string }[] = [
  { value: 'TEXT', label: 'Text' },
  { value: 'NUMBER', label: 'Number' },
  { value: 'YES_NO', label: 'Yes / No' },
  { value: 'DROPDOWN', label: 'Dropdown' },
  { value: 'PHOTO', label: 'Photo' },
  { value: 'SIGNATURE', label: 'Signature' },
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
  const [form, setForm] = useState<CreateTemplateInput>({
    name: '',
    description: '',
    fields: [],
  });

  const canEdit = isAdmin(user);

  const { data: templates = [], isLoading } = useQuery<ChecklistTemplate[]>({
    queryKey: ['checklists', 'list'],
    queryFn: () => checklistsAPI.list(),
  });

  const createMut = useMutation({
    mutationFn: checklistsAPI.create,
    onSuccess: () => {
      toast.success(t('checklists.created') || 'Template created');
      queryClient.invalidateQueries({ queryKey: ['checklists'] });
      closeModal();
    },
    onError: (e: any) => toast.error(e?.response?.data?.error || 'Create failed'),
  });

  const updateMut = useMutation({
    mutationFn: ({ id, input }: { id: string; input: Partial<CreateTemplateInput & { isActive: boolean }> }) =>
      checklistsAPI.update(id, input),
    onSuccess: () => {
      toast.success(t('checklists.updated') || 'Template updated');
      queryClient.invalidateQueries({ queryKey: ['checklists'] });
      closeModal();
    },
    onError: (e: any) => toast.error(e?.response?.data?.error || 'Update failed'),
  });

  const cloneMut = useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) =>
      checklistsAPI.clone(id, name),
    onSuccess: () => {
      toast.success(t('checklists.cloned') || 'Template cloned');
      queryClient.invalidateQueries({ queryKey: ['checklists'] });
    },
    onError: (e: any) => toast.error(e?.response?.data?.error || 'Clone failed'),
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

  function addField() {
    setForm({ ...form, fields: [...form.fields, newField()] });
  }

  function removeField(id: string) {
    setForm({ ...form, fields: form.fields.filter((f) => f.id !== id) });
  }

  function updateField(id: string, patch: Partial<ChecklistFieldDef>) {
    setForm({
      ...form,
      fields: form.fields.map((f) => (f.id === id ? { ...f, ...patch } : f)),
    });
  }

  function moveField(id: string, dir: -1 | 1) {
    const idx = form.fields.findIndex((f) => f.id === id);
    if (idx < 0) return;
    const newIdx = idx + dir;
    if (newIdx < 0 || newIdx >= form.fields.length) return;
    const newFields = [...form.fields];
    [newFields[idx], newFields[newIdx]] = [newFields[newIdx], newFields[idx]];
    setForm({ ...form, fields: newFields });
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!form.name.trim()) {
      toast.error(t('checklists.nameRequired') || 'Name is required');
      return;
    }
    if (form.fields.length === 0 || form.fields.some((f) => !f.label.trim())) {
      toast.error(t('checklists.fieldsRequired') || 'All fields must have a label');
      return;
    }
    if (editingId) {
      updateMut.mutate({ id: editingId, input: form });
    } else {
      createMut.mutate(form);
    }
  }

  function handleClone(tpl: ChecklistTemplate) {
    const name = prompt(t('checklists.cloneName') || 'New name:', `${tpl.name} (copy)`);
    if (name) cloneMut.mutate({ id: tpl.id, name });
  }

  return (
    /* v7.4 A7: standard page template — full-width, left-aligned header like every other list page */
    <div className="p-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-6">
        <div>
          <h1 className="text-3xl font-bold tracking-tight flex items-center gap-2">
            <ClipboardCheck className="text-n-accent" size={28} />
            {t('checklists.title') || 'Checklist Templates'}
          </h1>
          <p className="text-n-muted mt-1">
            {t('checklists.subtitle') || 'Reusable inspection and completion forms for work orders.'}
          </p>
        </div>
        {canEdit && (
          <button onClick={openCreate} className="btn btn-primary flex items-center gap-2">
            <Plus size={18} />
            {t('checklists.create') || 'New Template'}
          </button>
        )}
      </div>

      {isLoading && <div className="text-center p-8 text-n-muted">{t('common.loading')}</div>}

      {!isLoading && templates.length === 0 && (
        <div className="rounded-[var(--n-radius-card)] border border-n-border bg-n-panel p-8 text-center">
          <ClipboardCheck className="mx-auto mb-4 text-n-muted" size={48} />
          <h3 className="text-lg font-semibold mb-2">
            {t('checklists.empty') || 'No checklist templates'}
          </h3>
          <p className="text-n-muted mb-4">
            {t('checklists.emptyHint') ||
              'Build your first template — define fields once, use them on many work orders.'}
          </p>
          {canEdit && (
            <button onClick={openCreate} className="btn btn-primary">
              {t('checklists.createFirst') || 'Create First Template'}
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
                <h3 className="font-semibold text-lg">{tpl.name}</h3>
                <span
                  className={`text-xs px-2 py-1 rounded-full ${
                    tpl.isActive
                      ? 'bg-n-ok/20 text-n-ok'
                      : 'bg-n-muted/20 text-n-muted'
                  }`}
                >
                  {tpl.isActive ? t('common.active') || 'Active' : t('common.inactive') || 'Inactive'}
                </span>
              </div>
              {tpl.description && (
                <p className="text-sm text-n-muted mb-3 line-clamp-2">{tpl.description}</p>
              )}
              <div className="text-sm text-n-muted">
                {tpl.fields.length} {t('checklists.fields') || 'field(s)'}
              </div>
              {canEdit && (
                <div className="flex gap-2 mt-4 pt-4 border-t border-n-border">
                  <button
                    onClick={() => openEdit(tpl)}
                    className="btn btn-sm btn-secondary flex items-center gap-1 flex-1"
                  >
                    <PencilSimple size={14} /> {t('common.edit') || 'Edit'}
                  </button>
                  <button
                    onClick={() => handleClone(tpl)}
                    className="btn btn-sm btn-ghost"
                    title={t('checklists.clone') || 'Clone'}
                  >
                    <Copy size={14} />
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Create/Edit Modal — Field Builder */}
      {showModal && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4">
          <form
            onSubmit={submit}
            className="bg-n-panel border border-n-border rounded-xl w-full max-w-3xl max-h-[90vh] overflow-hidden flex flex-col"
          >
            <div className="p-6 border-b border-n-border">
              <h2 className="text-xl font-semibold">
                {editingId
                  ? t('checklists.editTitle') || 'Edit Template'
                  : t('checklists.createTitle') || 'Create Template'}
              </h2>
            </div>

            <div className="flex-1 overflow-y-auto p-6 space-y-4">
              <div>
                <label className="block text-sm font-medium mb-1">
                  {t('checklists.name') || 'Name'} *
                </label>
                <input
                  type="text"
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  className="input w-full"
                  placeholder={t('checklists.namePlaceholder') || 'e.g. Daily Equipment Inspection'}
                  required
                />
              </div>

              <div>
                <label className="block text-sm font-medium mb-1">
                  {t('checklists.description') || 'Description'}
                </label>
                <textarea
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                  className="input w-full"
                  rows={2}
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-2">
                  <label className="text-sm font-medium">
                    {t('checklists.fieldsLabel') || 'Fields'}
                  </label>
                  <button
                    type="button"
                    onClick={addField}
                    className="btn btn-sm btn-secondary flex items-center gap-1"
                  >
                    <Plus size={14} /> {t('checklists.addField') || 'Add field'}
                  </button>
                </div>

                <div className="space-y-3">
                  {form.fields.map((field, idx) => (
                    <div
                      key={field.id}
                      className="rounded-lg border border-n-border bg-n-bg p-3"
                    >
                      <div className="flex items-center gap-2 mb-2">
                        <span className="text-xs text-n-muted w-6">{idx + 1}.</span>
                        <input
                          type="text"
                          value={field.label}
                          onChange={(e) => updateField(field.id, { label: e.target.value })}
                          className="input flex-1"
                          placeholder={t('checklists.fieldLabelPlaceholder') || 'Field label'}
                          required
                        />
                        <select
                          value={field.type}
                          onChange={(e) =>
                            updateField(field.id, {
                              type: e.target.value as ChecklistFieldType,
                            })
                          }
                          className="input w-32"
                        >
                          {FIELD_TYPES.map((ft) => (
                            <option key={ft.value} value={ft.value}>
                              {t(`checklists.fieldTypes.${ft.value}`, ft.label)}
                            </option>
                          ))}
                        </select>
                        <label className="flex items-center gap-1 text-xs text-n-muted">
                          <input
                            type="checkbox"
                            checked={field.required}
                            onChange={(e) =>
                              updateField(field.id, { required: e.target.checked })
                            }
                          />
                          {t('checklists.required') || 'Req'}
                        </label>
                        <button
                          type="button"
                          onClick={() => moveField(field.id, -1)}
                          disabled={idx === 0}
                          className="btn btn-xs btn-ghost disabled:opacity-30"
                        >
                          <ArrowUp size={12} />
                        </button>
                        <button
                          type="button"
                          onClick={() => moveField(field.id, 1)}
                          disabled={idx === form.fields.length - 1}
                          className="btn btn-xs btn-ghost disabled:opacity-30"
                        >
                          <ArrowDown size={12} />
                        </button>
                        <button
                          type="button"
                          onClick={() => removeField(field.id)}
                          className="btn btn-xs btn-ghost text-n-crit"
                          disabled={form.fields.length === 1}
                        >
                          <Trash size={12} />
                        </button>
                      </div>
                      {field.type === 'DROPDOWN' && (
                        <input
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
                          className="input w-full text-xs"
                          placeholder={t('checklists.optionsPlaceholder') || 'Options (comma-separated): OK, Needs attention, Critical'}
                        />
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="p-6 border-t border-n-border flex gap-2 justify-end">
              <button type="button" onClick={closeModal} className="btn btn-secondary">
                {t('common.cancel') || 'Cancel'}
              </button>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={createMut.isPending || updateMut.isPending}
              >
                {editingId ? t('common.save') || 'Save' : t('common.create') || 'Create'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
