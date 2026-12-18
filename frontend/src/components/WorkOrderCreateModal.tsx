import { memo, useEffect, useId, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Plus, Warning as AlertTriangle, XCircle } from '@phosphor-icons/react';
import toast from 'react-hot-toast';
import { apiErrorMessage } from '../lib/apiError';
import Modal from './Modal';
import { workOrdersAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import { useTerminology } from '../hooks/useTerminology';
import { offlineMutationMessage } from '../db/offlinePolicy';
import { formatDate } from '../lib/format';

/**
 * v7.3 — B1/B3/B7 fix: isolated Work Order create form.
 *
 * Why a separate component (B1 — focus loss while typing Title):
 * the form state used to live inside the 785-line WorkOrders page, so every
 * keystroke re-rendered the entire page (stats grid, framer-motion list,
 * filters). Combined with background TanStack refetches this caused the
 * Title input to lose focus on every letter. Keeping the form state HERE
 * means a keystroke re-renders only this small subtree.
 *
 * B3: facility now defaults to the active facility context and is REQUIRED,
 * so work orders can no longer be created with facilityId=null (ghost
 * records invisible in the facility-filtered list).
 *
 * B7: the form resets every time the modal opens, so values no longer leak
 * across Cancel/reopen cycles.
 */

const PRIORITY_KEYS: Record<string, string> = {
    LOW: 'workOrders.low',
    MEDIUM: 'workOrders.medium',
    HIGH: 'workOrders.high',
    CRITICAL: 'workOrders.critical',
};
const TYPE_KEYS: Record<string, { key: string }> = {
    PLANNED: { key: 'workOrders.planned' },
    CORRECTIVE: { key: 'workOrders.corrective' },
    EMERGENCY: { key: 'workOrders.emergency' },
};

interface WorkOrderCreateModalProps {
    isOpen: boolean;
    onClose: () => void;
    facilities: Array<{ id: string; name: string }>;
    canAssign: boolean;
    /** Without canAssign, a technician who may create can still assign the new order to themselves. */
    selfAssignId?: string;
    currentFacilityId: string | null;
    defaultFacilityId?: string;
    /** Prefill for a work order opened from an equipment item (maintenance plan). */
    defaults?: { systemId: string; partId: string; title: string };
    /** Called with the new work order id, e.g. to open it. */
    onCreated?: (id: string) => void;
}

interface CreateForm {
    title: string;
    description: string;
    type: string;
    priority: string;
    scheduledDate: string;
    dueDate: string;
    estimatedHours: string;
    facilityId: string;
    systemId: string;
    partId: string;
    assignedToId: string;
    notes: string;
    checklist: string[];
}

function WorkOrderCreateModal({
    isOpen,
    onClose,
    facilities,
    canAssign,
    selfAssignId,
    currentFacilityId,
    defaultFacilityId,
    defaults,
    onCreated,
}: WorkOrderCreateModalProps) {
    const { t: i18t } = useTranslation();
    const t = useTerminology();
    const queryClient = useQueryClient();
    const uid = useId();
    const fid = (name: string) => `${uid}-${name}`;

    const buildInitialForm = (): CreateForm => ({
        title: defaults?.title ?? '', description: '', type: 'PLANNED', priority: 'MEDIUM',
        scheduledDate: '', dueDate: '', estimatedHours: '',
        // B3: prefer the active facility context, then user defaults
        // Facility defaults come only from the authenticated scope or the
        // caller-provided default. Never read an ownerless legacy key here.
        facilityId: currentFacilityId || defaultFacilityId || '',
        systemId: defaults?.systemId ?? '', partId: defaults?.partId ?? '', assignedToId: '',
        notes: '', checklist: [],
    });

    const [form, setForm] = useState<CreateForm>(buildInitialForm);
    const [newChecklistItem, setNewChecklistItem] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [repeatAlert, setRepeatAlert] = useState<{ hasRepeat: boolean; count: number; lastSeenAt: string | null } | null>(null);
    const [techSuggestions, setTechSuggestions] = useState<Array<{ id: string; name: string; score: number; reasons: string[] }>>([]);
    const [accessChangedLevel, setAccessChangedLevel] = useState<'systems' | 'parts' | null>(null);

    const systemsQuery = useQuery({
        queryKey: queryKeys.systems.byFacility(form.facilityId || undefined),
        queryFn: async ({ signal }) => {
            const api = (await import('../services/client')).default;
            const { data } = await api.get('/systems', {
                params: { facilityId: form.facilityId },
                signal,
            });
            return data.data || [];
        },
        enabled: isOpen && Boolean(form.facilityId),
        retry: false,
        staleTime: 0,
        refetchOnMount: 'always',
    });
    const systems: any[] = systemsQuery.isFetching || systemsQuery.isError ? [] : systemsQuery.data || [];
    const selectedSystemIsInvalid = Boolean(form.systemId)
        && systemsQuery.isSuccess
        && !systemsQuery.isFetching
        && !systemsQuery.data?.some((system: any) => system.id === form.systemId);
    const parentScopeBlocked = systemsQuery.isFetching
        || systemsQuery.isError
        || selectedSystemIsInvalid
        || accessChangedLevel !== null;

    const partsQuery = useQuery({
        queryKey: queryKeys.parts.bySystem(form.systemId || undefined, form.facilityId || undefined),
        queryFn: async ({ signal }) => {
            const api = (await import('../services/client')).default;
            const { data } = await api.get('/parts', {
                params: { systemId: form.systemId },
                signal,
            });
            return data.data || [];
        },
        enabled: isOpen && Boolean(form.systemId) && !parentScopeBlocked,
        retry: false,
        staleTime: 0,
        refetchOnMount: 'always',
    });
    const parts: any[] = parentScopeBlocked || partsQuery.isFetching || partsQuery.isError ? [] : partsQuery.data || [];
    const selectedPartIsInvalid = Boolean(form.partId)
        && partsQuery.isSuccess
        && !partsQuery.isFetching
        && !partsQuery.data?.some((part: any) => part.id === form.partId);
    const cascadeSubmissionBlocked = parentScopeBlocked
        || partsQuery.isFetching
        || partsQuery.isError
        || selectedPartIsInvalid;

    const { data: personnelData, isLoading: personnelLoading } = useQuery({
        queryKey: queryKeys.workOrders.assignablePersonnel(form.facilityId || undefined),
        queryFn: () => workOrdersAPI.getAssignablePersonnel(form.facilityId),
        enabled: isOpen && canAssign && Boolean(form.facilityId),
    });
    const personnel: Array<{ id: string; name: string; rank?: { name: string } | null }> = personnelData?.data || [];

    // B7: reset the form each time the modal opens (fresh state, current facility default)
    useEffect(() => {
        if (isOpen) {
            setForm(buildInitialForm());
            setNewChecklistItem('');
            setRepeatAlert(null);
            setTechSuggestions([]);
            setAccessChangedLevel(null);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isOpen, currentFacilityId, defaultFacilityId, defaults?.partId]);

    useEffect(() => {
        if (systemsQuery.isError && (systemsQuery.error as any)?.response?.status === 403) {
            setForm((current) => ({ ...current, systemId: '', partId: '' }));
            setAccessChangedLevel('systems');
        }
    }, [systemsQuery.error, systemsQuery.isError]);

    useEffect(() => {
        if (partsQuery.isError && (partsQuery.error as any)?.response?.status === 403) {
            setForm((current) => ({ ...current, systemId: '', partId: '' }));
            setAccessChangedLevel('parts');
        }
    }, [partsQuery.error, partsQuery.isError]);

    useEffect(() => {
        if (!systemsQuery.isSuccess || systemsQuery.isFetching) return;
        setForm((current) => {
            if (!current.systemId || systemsQuery.data?.some((system: any) => system.id === current.systemId)) {
                return current;
            }
            return { ...current, systemId: '', partId: '' };
        });
    }, [systemsQuery.data, systemsQuery.isFetching, systemsQuery.isSuccess]);

    useEffect(() => {
        if (parentScopeBlocked || !partsQuery.isSuccess || partsQuery.isFetching) return;
        setForm((current) => {
            if (!current.partId || partsQuery.data?.some((part: any) => part.id === current.partId)) {
                return current;
            }
            return { ...current, partId: '' };
        });
    }, [parentScopeBlocked, partsQuery.data, partsQuery.isFetching, partsQuery.isSuccess]);

    // Repeat issue check (debounced)
    useEffect(() => {
        setRepeatAlert(null);
        if (!['CORRECTIVE', 'EMERGENCY'].includes(form.type) || !form.partId || !form.title.trim()) return;
        const timer = setTimeout(async () => {
            try {
                const res = await workOrdersAPI.checkRepeatIssue(form.partId, form.title.trim());
                if (res.data?.hasRepeat) setRepeatAlert(res.data);
            } catch { /* ignore */ }
        }, 500);
        return () => clearTimeout(timer);
    }, [form.type, form.partId, form.title]);

    // Technician suggestions
    useEffect(() => {
        setTechSuggestions([]);
        if (!canAssign) return;
        if (!form.facilityId) return;
        let cancelled = false;
        const timer = setTimeout(async () => {
            try {
                const res = await workOrdersAPI.getTechnicianSuggestions({
                    facilityId: form.facilityId || undefined,
                    systemId: form.systemId || undefined,
                    partId: form.partId || undefined,
                    limit: 3
                });
                if (!cancelled) setTechSuggestions(res.data || []);
            } catch { /* ignore */ }
        }, 300);
        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    }, [canAssign, form.facilityId, form.systemId, form.partId]);

    const assignablePersonnelIds = new Set(personnel.map((person) => person.id));
    const scopedTechSuggestions = techSuggestions.filter((tech) => assignablePersonnelIds.has(tech.id));

    // Open by default so the job can be started at once; a draft is an explicit choice.
    const handleCreate = async (asDraft = false) => {
        if (!form.title.trim()) return;
        if (cascadeSubmissionBlocked) return;
        // B3: facility is mandatory — otherwise the WO is invisible in facility-filtered lists
        if (!form.facilityId) {
            toast.error(i18t('workOrders.facilityRequired'));
            return;
        }
        try {
            setSubmitting(true);
            const payload: Record<string, any> = {
                title: form.title,
                type: form.type,
                priority: form.priority,
                facilityId: form.facilityId,
                status: asDraft ? 'DRAFT' : 'OPEN',
            };
            if (form.description) payload.description = form.description;
            if (form.scheduledDate) payload.scheduledDate = form.scheduledDate;
            if (form.dueDate) payload.dueDate = form.dueDate;
            if (form.estimatedHours) payload.estimatedHours = Number(form.estimatedHours);
            if (form.systemId) payload.systemId = form.systemId;
            if (form.partId) payload.partId = form.partId;
            if (form.assignedToId) payload.assignedToId = form.assignedToId;
            if (form.notes) payload.notes = form.notes;
            if (form.checklist.length > 0) {
                payload.checklist = form.checklist.map((desc: string) => ({ description: desc }));
            }

            const result = await workOrdersAPI.create(payload);
            onClose();
            toast.success(i18t('workOrders.created') || 'Work order created');
            if (result.repeatIssueAlert?.hasRepeat) {
                toast(`Repeat issue: this part had ${result.repeatIssueAlert.count} similar issue(s) in the last 90 days`, { icon: '⚠️', duration: 6000 });
            }
            queryClient.invalidateQueries({ queryKey: ['workOrders'] });
            if (result?.data?.id) onCreated?.(result.data.id);
        } catch (error: any) {
            console.error('Failed to create work order:', error);
            const offlineMessage = offlineMutationMessage(error, (key, defaultValue) => i18t(key, defaultValue));
            toast.error(offlineMessage || apiErrorMessage(error, i18t('workOrders.createFailed', 'Could not create work order')));
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <Modal
            isOpen={isOpen}
            onClose={onClose}
            title={i18t('workOrders.create')}
            size="lg"
        >
            <div className="space-y-4 max-h-[calc(100vh-22rem)] overflow-y-auto pr-1">
                {/* Title */}
                <div>
                    <label className="label" htmlFor={fid('title')}>{i18t('workOrders.workOrderTitle')} <span aria-hidden="true">*</span></label>
                    <input
                        id={fid('title')}
                        type="text"
                        required
                        value={form.title}
                        onChange={(e) => setForm({ ...form, title: e.target.value })}
                        className="input w-full"
                        placeholder={i18t('workOrders.workOrderTitle')}
                    />
                </div>

                {/* Type + Priority */}
                <div className="grid grid-cols-2 gap-3">
                    <div>
                        <label className="label" htmlFor={fid('type')}>{i18t('workOrders.type')}</label>
                        <select id={fid('type')} value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })} className="input w-full">
                            {Object.entries(TYPE_KEYS).map(([k, v]) => (
                                <option key={k} value={k}>{i18t(v.key)}</option>
                            ))}
                        </select>
                    </div>
                    <div>
                        <label className="label" htmlFor={fid('priority')}>{i18t('workOrders.priority')}</label>
                        <select id={fid('priority')} value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })} className="input w-full">
                            {Object.entries(PRIORITY_KEYS).map(([k, key]) => (
                                <option key={k} value={k}>{i18t(key)}</option>
                            ))}
                        </select>
                    </div>
                </div>

                {/* Description */}
                <div>
                    <label className="label" htmlFor={fid('description')}>{i18t('common.description')}</label>
                    <textarea
                        id={fid('description')}
                        value={form.description}
                        onChange={(e) => setForm({ ...form, description: e.target.value })}
                        className="input w-full"
                        rows={3}
                        placeholder={i18t('common.description')}
                    />
                </div>

                {/* Repeat Issue Alert */}
                {repeatAlert?.hasRepeat && (
                    <div className="flex items-start gap-2 p-3 rounded-lg bg-n-warn/10 border border-n-warn/20">
                        <AlertTriangle size={16} className="text-n-warn flex-shrink-0 mt-0.5" />
                        <div>
                            <p className="text-sm font-medium text-n-warn">{i18t('workOrders.repeatIssueDetected')}</p>
                            <p className="text-xs text-n-warn/80 mt-0.5">
                                {i18t('workOrders.repeatIssueBody', { count: repeatAlert.count })}
                                {repeatAlert.lastSeenAt && ` Last seen: ${formatDate(repeatAlert.lastSeenAt)}`}
                            </p>
                        </div>
                    </div>
                )}

                {/* Facility -> System -> Part cascade: two columns, then Part full width (three 147 px columns clipped the values) */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                        <label className="label" htmlFor="work-order-facility">{t.facility} <span aria-hidden="true">*</span></label>
                        <select
                            id="work-order-facility"
                            required
                            value={form.facilityId}
                            onChange={(e) => {
                                setForm({ ...form, facilityId: e.target.value, systemId: '', partId: '', assignedToId: '' });
                                setAccessChangedLevel(null);
                            }}
                            className="input w-full"
                        >
                            <option value="">{i18t('common.select')}</option>
                            {facilities.map((f: any) => (
                                <option key={f.id} value={f.id}>{f.name}</option>
                            ))}
                        </select>
                    </div>
                    <div>
                        <label className="label" htmlFor="work-order-system">{t.system}</label>
                        <select
                            id="work-order-system"
                            value={form.systemId}
                            onChange={(e) => {
                                setForm({ ...form, systemId: e.target.value, partId: '' });
                                setAccessChangedLevel(null);
                            }}
                            className="input w-full"
                            disabled={!form.facilityId || systemsQuery.isFetching || systemsQuery.isError}
                        >
                            <option value="">
                                {!form.facilityId
                                    ? i18t('components.selectFacilityFirst')
                                    : i18t('common.select')}
                            </option>
                            {systems.map((s: any) => (
                                <option key={s.id} value={s.id}>{s.name}</option>
                            ))}
                        </select>
                        {form.facilityId && systemsQuery.isFetching && <p className="text-xs text-n-muted mt-1" role="status">{i18t('components.systemsLoading')}</p>}
                        {form.facilityId && systemsQuery.isSuccess && !systemsQuery.isFetching && systems.length === 0 && <p className="text-xs text-n-muted mt-1">{i18t('components.systemsEmpty')}</p>}
                        {systemsQuery.isError && (
                            <div className="mt-1 flex items-center gap-2">
                                <p className="text-xs text-n-crit">{accessChangedLevel ? i18t('components.accessChanged') : i18t('components.systemsLoadError')}</p>
                                <button type="button" className="text-xs text-n-accent" onClick={() => { setAccessChangedLevel(null); void systemsQuery.refetch(); }}>{i18t('components.retry')}</button>
                            </div>
                        )}
                        {accessChangedLevel === 'parts' && !systemsQuery.isError && (
                            <div className="mt-1 flex items-center gap-2">
                                <p className="text-xs text-n-crit">{i18t('components.accessChanged')}</p>
                                <button type="button" className="text-xs text-n-accent" onClick={() => { setAccessChangedLevel(null); void systemsQuery.refetch(); }}>{i18t('components.retry')}</button>
                            </div>
                        )}
                    </div>
                    <div className="sm:col-span-2">
                        <label className="label" htmlFor="work-order-part">{t.part}</label>
                        <select
                            id="work-order-part"
                            value={form.partId}
                            onChange={(e) => setForm({ ...form, partId: e.target.value })}
                            className="input w-full"
                            disabled={!form.systemId || parentScopeBlocked || partsQuery.isFetching || partsQuery.isError}
                        >
                            <option value="">
                                {!form.facilityId
                                    ? i18t('components.selectFacilityFirst')
                                    : !form.systemId
                                        ? i18t('components.selectSystemFirst')
                                        : i18t('common.select')}
                            </option>
                            {parts.map((p: any) => (
                                <option key={p.id} value={p.id}>{p.name}</option>
                            ))}
                        </select>
                        {!parentScopeBlocked && form.systemId && partsQuery.isFetching && <p className="text-xs text-n-muted mt-1" role="status">{i18t('components.partsLoading')}</p>}
                        {!parentScopeBlocked && form.systemId && partsQuery.isSuccess && !partsQuery.isFetching && parts.length === 0 && <p className="text-xs text-n-muted mt-1">{i18t('components.partsEmpty')}</p>}
                        {!parentScopeBlocked && partsQuery.isError && accessChangedLevel !== 'parts' && (
                            <div className="mt-1 flex items-center gap-2">
                                <p className="text-xs text-n-crit">{i18t('components.partsLoadError')}</p>
                                <button type="button" className="text-xs text-n-accent" onClick={() => void partsQuery.refetch()}>{i18t('components.retry')}</button>
                            </div>
                        )}
                    </div>
                </div>

                {/* Dates + Hours: items-end keeps the three fields on one line when the hours label wraps */}
                <div className="grid grid-cols-1 sm:grid-cols-3 items-end gap-3">
                    <div>
                        <label className="label" htmlFor={fid('scheduled')}>{i18t('workOrders.scheduledDate')}</label>
                        <input id={fid('scheduled')} type="date" value={form.scheduledDate} onChange={(e) => setForm({ ...form, scheduledDate: e.target.value })} className="input w-full" />
                    </div>
                    <div>
                        <label className="label" htmlFor={fid('due')}>{i18t('workOrders.dueDate')}</label>
                        <input id={fid('due')} type="date" value={form.dueDate} onChange={(e) => setForm({ ...form, dueDate: e.target.value })} className="input w-full" />
                    </div>
                    <div>
                        <label className="label" htmlFor={fid('estimated')}>{i18t('workOrders.estimatedDuration')}</label>
                        <input id={fid('estimated')} type="number" inputMode="decimal" step="0.5" min="0" value={form.estimatedHours} onChange={(e) => setForm({ ...form, estimatedHours: e.target.value })} className="input w-full" />
                    </div>
                </div>

                {/* Assigned To */}
                {canAssign && (
                    <div>
                        <label className="label" htmlFor="work-order-assignee">{i18t('workOrders.assignedPerson')}</label>
                        <select
                            id="work-order-assignee"
                            value={form.assignedToId}
                            onChange={(e) => setForm({ ...form, assignedToId: e.target.value })}
                            className="input w-full"
                            disabled={!form.facilityId || personnelLoading}
                        >
                            <option value="">
                                {!form.facilityId
                                    ? i18t('workOrders.selectFacilityBeforeAssignee')
                                    : personnelLoading
                                        ? i18t('common.loading')
                                        : personnel.length === 0
                                            ? i18t('workOrders.noAssignablePersonnel')
                                            : i18t('common.unassigned')}
                            </option>
                            {personnel.map((p: any) => (
                                <option key={p.id} value={p.id}>{p.name} {p.rank ? `(${p.rank.name})` : ''}</option>
                            ))}
                        </select>
                    </div>
                )}

                {!canAssign && selfAssignId && (
                    <label className="flex min-h-11 items-center gap-2 text-sm text-n-text-sub">
                        <input
                            type="checkbox"
                            checked={form.assignedToId === selfAssignId}
                            onChange={(e) => setForm({ ...form, assignedToId: e.target.checked ? selfAssignId : '' })}
                        />
                        {i18t('workOrders.assignToMe')}
                    </label>
                )}

                {/* Technician Suggestions */}
                {canAssign && scopedTechSuggestions.length > 0 && (
                    <div className="p-3 rounded-lg bg-n-accent/5 border border-n-accent/10">
                        <p className="text-xs font-semibold text-n-text-sub mb-2">{i18t('workOrders.suggestedTechnicians')}</p>
                        <div className="space-y-1.5">
                            {scopedTechSuggestions.map((tech) => (
                                <div key={tech.id} className="flex items-center justify-between py-1.5 px-2 rounded-lg bg-n-panel-alt">
                                    <div className="min-w-0">
                                        <p className="text-sm font-medium text-n-text">{tech.name}</p>
                                        <p className="text-[11px] text-n-muted truncate">{tech.reasons.join(' · ')}</p>
                                    </div>
                                    <div className="flex items-center gap-2 flex-shrink-0 ml-2">
                                        <span className="text-xs font-bold text-n-accent">Score: {tech.score}</span>
                                        <button
                                            type="button"
                                            onClick={() => setForm({ ...form, assignedToId: tech.id })}
                                            className={`text-xs px-2 py-1 rounded-lg transition-colors duration-200 ease-maritime ${form.assignedToId === tech.id
                                                    ? 'bg-n-ok/10 text-n-ok'
                                                    : 'bg-n-panel-alt text-n-text-sub hover:bg-n-border/30'
                                                }`}
                                        >
                                            {form.assignedToId === tech.id ? i18t('workOrders.selected') : i18t('common.select')}
                                        </button>
                                    </div>
                                </div>
                            ))}
                        </div>
                    </div>
                )}

                {/* Checklist */}
                <div>
                    <label className="label" htmlFor={fid('step')}>{i18t('workOrders.checklist')}</label>
                    <div className="space-y-2">
                        {form.checklist.map((item, idx) => (
                            <div key={idx} className="flex items-center gap-2">
                                <span className="text-xs text-n-muted w-5">{idx + 1}.</span>
                                <span className="text-sm text-n-text-sub flex-1">{item}</span>
                                <button
                                    type="button"
                                    onClick={() => setForm({ ...form, checklist: form.checklist.filter((_, i) => i !== idx) })}
                                    className="p-3 -m-3 text-n-crit/60 hover:text-n-crit text-xs transition-colors duration-200 ease-maritime"
                                    aria-label={i18t('workOrders.deleteChecklistStep', { step: item })}
                                >
                                    <XCircle size={14} />
                                </button>
                            </div>
                        ))}
                        <div className="flex gap-2">
                            <input
                                id={fid('step')}
                                type="text"
                                value={newChecklistItem}
                                onChange={(e) => setNewChecklistItem(e.target.value)}
                                onKeyDown={(e) => {
                                    if (e.key === 'Enter' && newChecklistItem.trim()) {
                                        setForm({ ...form, checklist: [...form.checklist, newChecklistItem.trim()] });
                                        setNewChecklistItem('');
                                    }
                                }}
                                className="input flex-1"
                                placeholder={i18t('workOrders.addNewStep')}
                            />
                            <button
                                type="button"
                                onClick={() => {
                                    if (newChecklistItem.trim()) {
                                        setForm({ ...form, checklist: [...form.checklist, newChecklistItem.trim()] });
                                        setNewChecklistItem('');
                                    }
                                }}
                                className="btn-secondary px-3"
                                aria-label={i18t('common.add')}
                            >
                                <Plus size={16} />
                            </button>
                        </div>
                    </div>
                </div>

                {/* Notes */}
                <div>
                    <label className="label" htmlFor={fid('notes')}>{i18t('common.notes')}</label>
                    <textarea
                        id={fid('notes')}
                        value={form.notes}
                        onChange={(e) => setForm({ ...form, notes: e.target.value })}
                        className="input w-full"
                        rows={2}
                        placeholder={i18t('workOrders.notesPlaceholder') || 'Additional notes...'}
                    />
                </div>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-3 mt-6 pt-4 border-t border-n-border">
                {(!form.title.trim() || !form.facilityId) && (
                    <p id={fid('required-hint')} className="me-auto text-xs text-n-muted">{i18t('workOrders.requiredFieldsHint')}</p>
                )}
                <button type="button" onClick={onClose} className="btn-secondary">{i18t('common.cancel')}</button>
                <button
                    type="button"
                    onClick={() => handleCreate(true)}
                    disabled={submitting || cascadeSubmissionBlocked || !form.title.trim() || !form.facilityId}
                    className="btn-secondary"
                >
                    {i18t('workOrders.saveAsDraft')}
                </button>
                <button
                    type="button"
                    onClick={() => handleCreate()}
                    disabled={submitting || cascadeSubmissionBlocked || !form.title.trim() || !form.facilityId}
                    aria-describedby={!form.title.trim() || !form.facilityId ? fid('required-hint') : undefined}
                    className="btn-primary"
                >
                    {submitting ? i18t('workOrders.creating') : i18t('common.create')}
                </button>
            </div>
        </Modal>
    );
}

export default memo(WorkOrderCreateModal);
