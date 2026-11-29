import { useEffect, useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import toast from 'react-hot-toast';
import Modal from '../Modal';
import { workOrdersAPI, systemsAPI, partsAPI } from '../../services/api';
import { queryKeys } from '../../services/queryKeys';
import { apiErrorMessage } from '../../lib/apiError';
import { useTerminology } from '../../hooks/useTerminology';

const PRIORITY_KEYS: Record<string, string> = {
    LOW: 'workOrders.low',
    MEDIUM: 'workOrders.medium',
    HIGH: 'workOrders.high',
    CRITICAL: 'workOrders.critical',
};

interface EditableWorkOrder {
    id: string;
    version: number;
    title: string;
    type?: string;
    description?: string | null;
    priority: string;
    dueDate?: string | null;
    facilityId?: string | null;
    systemId?: string | null;
    partId?: string | null;
}

interface WorkOrderEditModalProps {
    isOpen: boolean;
    onClose: () => void;
    workOrder: EditableWorkOrder;
    onSaved: () => Promise<unknown> | void;
}

type Option = { id: string; name: string };

const toForm = (workOrder: EditableWorkOrder) => ({
    title: workOrder.title,
    description: workOrder.description ?? '',
    priority: workOrder.priority,
    // Due dates are entered as calendar days and stored at UTC midnight.
    dueDate: workOrder.dueDate ? workOrder.dueDate.slice(0, 10) : '',
    systemId: workOrder.systemId ?? '',
    partId: workOrder.partId ?? '',
});
type EditForm = ReturnType<typeof toForm>;

/** Edits the fields PUT /work-orders/:id accepts; the facility stays fixed (moving it re-scans documents). */
export default function WorkOrderEditModal({ isOpen, onClose, workOrder, onSaved }: WorkOrderEditModalProps) {
    const { t: i18t } = useTranslation();
    const t = useTerminology();
    const uid = useId();
    const fid = (name: string) => `${uid}-${name}`;
    const [form, setForm] = useState(() => toForm(workOrder));
    // The record as it was when the form opened: its version guards the save and its values say
    // which fields the user changed, even if the detail query refetches meanwhile.
    const [base, setBase] = useState(() => ({ version: workOrder.version, form: toForm(workOrder) }));
    const [conflict, setConflict] = useState(false);
    const [saving, setSaving] = useState(false);
    const facilityId = workOrder.facilityId ?? undefined;
    // The scheduler recognises its planned orders by part, so their equipment is fixed (backend rule).
    const equipmentLocked = workOrder.type === 'PLANNED';

    useEffect(() => {
        if (!isOpen) return;
        const opened = toForm(workOrder);
        setForm(opened);
        setBase({ version: workOrder.version, form: opened });
        setConflict(false);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isOpen]);

    // After a 409 the refreshed record becomes the new base: fields the user left alone take its
    // values, fields the user typed in keep their text, and the next save uses the new version.
    useEffect(() => {
        if (!conflict || workOrder.version === base.version) return;
        const fresh = toForm(workOrder);
        setForm((current) => {
            const merged = { ...current };
            for (const key of Object.keys(fresh) as Array<keyof EditForm>) {
                if (current[key] === base.form[key]) merged[key] = fresh[key];
            }
            return merged;
        });
        setBase({ version: workOrder.version, form: fresh });
    }, [conflict, workOrder, base]);

    const systemsQuery = useQuery({
        queryKey: queryKeys.systems.byFacility(facilityId),
        queryFn: async (): Promise<Option[]> => (await systemsAPI.getByFacility(facilityId!)).data || [],
        enabled: isOpen && Boolean(facilityId),
        retry: false,
    });
    const partsQuery = useQuery({
        queryKey: queryKeys.parts.bySystem(form.systemId || undefined, facilityId),
        queryFn: async (): Promise<Option[]> => (await partsAPI.getBySystem(form.systemId)).data || [],
        enabled: isOpen && Boolean(form.systemId),
        retry: false,
    });
    const systems = systemsQuery.data ?? [];
    const parts = partsQuery.data ?? [];
    const loadingScope = systemsQuery.isFetching || partsQuery.isFetching;

    const handleSave = async () => {
        if (!form.title.trim() || loadingScope) return;
        const initial = base.form;
        const payload: Record<string, unknown> = { version: base.version };
        if (form.title.trim() !== initial.title) payload.title = form.title.trim();
        if (form.description !== initial.description) payload.description = form.description;
        if (form.priority !== initial.priority) payload.priority = form.priority;
        if (form.dueDate !== initial.dueDate) payload.dueDate = form.dueDate || null;
        if (form.systemId !== initial.systemId) payload.systemId = form.systemId || null;
        if (form.partId !== initial.partId) payload.partId = form.partId || null;
        if (Object.keys(payload).length === 1) {
            onClose();
            return;
        }
        try {
            setSaving(true);
            await workOrdersAPI.update(workOrder.id, payload);
            toast.success(i18t('workOrders.edit.saved'));
            onClose();
            await onSaved();
        } catch (error) {
            if ((error as { response?: { status?: number } }).response?.status === 409) {
                setConflict(true);
                await onSaved();
                return;
            }
            toast.error(apiErrorMessage(error, i18t('workOrders.edit.failed')));
        } finally {
            setSaving(false);
        }
    };

    return (
        <Modal isOpen={isOpen} onClose={() => { if (!saving) onClose(); }} title={i18t('workOrders.edit.title')} size="lg">
            <div className="space-y-4">
                {conflict && (
                    <p role="alert" className="text-sm text-n-warn bg-n-warn/10 border border-n-warn/20 rounded-lg p-3">
                        {i18t('workOrders.editNotices.conflict')}
                    </p>
                )}
                <div>
                    <label className="label" htmlFor={fid('title')}>{i18t('workOrders.workOrderTitle')} <span aria-hidden="true">*</span></label>
                    <input
                        id={fid('title')}
                        type="text"
                        required
                        value={form.title}
                        onChange={(e) => setForm({ ...form, title: e.target.value })}
                        className="input w-full"
                    />
                </div>
                <div>
                    <label className="label" htmlFor={fid('description')}>{i18t('common.description')}</label>
                    <textarea
                        id={fid('description')}
                        value={form.description}
                        onChange={(e) => setForm({ ...form, description: e.target.value })}
                        className="input w-full"
                        rows={3}
                    />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                        <label className="label" htmlFor={fid('priority')}>{i18t('workOrders.priority')}</label>
                        <select id={fid('priority')} value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })} className="input w-full">
                            {Object.entries(PRIORITY_KEYS).map(([k, key]) => (
                                <option key={k} value={k}>{i18t(key)}</option>
                            ))}
                        </select>
                    </div>
                    <div>
                        <label className="label" htmlFor={fid('due')}>{i18t('workOrders.dueDate')}</label>
                        <input id={fid('due')} type="date" value={form.dueDate} onChange={(e) => setForm({ ...form, dueDate: e.target.value })} className="input w-full" />
                    </div>
                </div>
                {facilityId && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                            <label className="label" htmlFor={fid('system')}>{t.system}</label>
                            <select
                                id={fid('system')}
                                value={form.systemId}
                                onChange={(e) => setForm({ ...form, systemId: e.target.value, partId: '' })}
                                className="input w-full"
                                disabled={equipmentLocked || systemsQuery.isFetching}
                            >
                                <option value="">{i18t('common.select')}</option>
                                {systems.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                            </select>
                        </div>
                        <div>
                            <label className="label" htmlFor={fid('part')}>{t.part}</label>
                            <select
                                id={fid('part')}
                                value={form.partId}
                                onChange={(e) => setForm({ ...form, partId: e.target.value })}
                                className="input w-full"
                                disabled={equipmentLocked || !form.systemId || partsQuery.isFetching}
                            >
                                <option value="">{form.systemId ? i18t('common.select') : i18t('components.selectSystemFirst')}</option>
                                {parts.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                            </select>
                        </div>
                        {equipmentLocked && (
                            <p className="sm:col-span-2 text-xs text-n-muted">{i18t('workOrders.editNotices.plannedEquipmentLocked')}</p>
                        )}
                    </div>
                )}
            </div>
            <div className="flex justify-end gap-3 mt-6 pt-4 border-t border-n-border">
                <button type="button" onClick={onClose} disabled={saving} className="btn-secondary">{i18t('common.cancel')}</button>
                <button
                    type="button"
                    onClick={handleSave}
                    disabled={saving || loadingScope || !form.title.trim()}
                    className="btn-primary"
                >
                    {saving ? i18t('common.saving') : i18t('common.save')}
                </button>
            </div>
        </Modal>
    );
}
