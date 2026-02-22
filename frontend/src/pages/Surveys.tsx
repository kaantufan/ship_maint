import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { surveysAPI, facilitiesAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import { useAuthStore, isAdmin } from '../store/authStore';
import { ShieldCheck, Plus, Trash2, Edit, Eye, CheckCircle, Clock, XCircle, Calendar, Building2, Pause } from 'lucide-react';
import SearchInput from '../components/SearchInput';
import { format } from 'date-fns';
import { enUS } from 'date-fns/locale';
import { motion } from 'framer-motion';
import toast from 'react-hot-toast';
import Modal from '../components/Modal';
import ConfirmDialog from '../components/ConfirmDialog';

const SURVEY_TYPE_LABELS: Record<string, string> = {
    ANNUAL: 'Annual', INTERMEDIATE: 'Intermediate', SPECIAL: 'Special', TAIL_SHAFT: 'Tail Shaft', BOILER: 'Boiler',
    SAFETY_EQUIPMENT: 'Safety Equipment', SAFETY_RADIO: 'Radio Safety', SAFETY_CONSTRUCTION: 'Construction Safety',
    LOAD_LINE: 'Load Line', IOPP: 'IOPP', ISPP: 'ISPP', IAPP: 'IAPP', CAS: 'CAS',
    CONTINUOUS: 'Continuous', BOTTOM: 'Bottom', OTHER: 'Other',
};

const STATUS_CONFIG: Record<string, { label: string; color: string; icon: any }> = {
    SCHEDULED: { label: 'Scheduled', color: 'bg-n-accent/10 text-n-accent-light', icon: Calendar },
    DUE_SOON: { label: 'Due Soon', color: 'bg-n-warn/10 text-n-warn', icon: Clock },
    OVERDUE: { label: 'Overdue', color: 'bg-n-crit/10 text-n-crit', icon: XCircle },
    IN_PROGRESS: { label: 'In Progress', color: 'bg-n-accent/10 text-n-accent-light', icon: Clock },
    COMPLETED: { label: 'Completed', color: 'bg-n-ok/10 text-n-ok', icon: CheckCircle },
    POSTPONED: { label: 'Postponed', color: 'bg-n-panel-alt text-n-muted', icon: Pause },
};

const CLASS_SOCIETY_LABELS: Record<string, string> = {
    DNV: 'DNV', LLOYDS_REGISTER: "Lloyd's Register", BUREAU_VERITAS: 'Bureau Veritas', ABS: 'ABS',
    NIPPON_KAIJI: 'Nippon Kaiji', CCS: 'CCS', RINA: 'RINA', KOREAN_REGISTER: 'Korean Register',
    INDIAN_REGISTER: 'Indian Register', TURKISH_LLOYD: 'Turkish Lloyd', OTHER: 'Other',
};

export default function Surveys() {
    const queryClient = useQueryClient();
    const user = useAuthStore((s) => s.user);
    const admin = isAdmin(user);

    const [showCreate, setShowCreate] = useState(false);
    const [showDetail, setShowDetail] = useState<any>(null);
    const [showPostpone, setShowPostpone] = useState<any>(null);
    const [deleteId, setDeleteId] = useState<string | null>(null);
    const [editId, setEditId] = useState<string | null>(null);

    const [search, setSearch] = useState('');
    const [statusFilter, setStatusFilter] = useState('');
    const [typeFilter, setTypeFilter] = useState('');
    const [facilityFilter, setFacilityFilter] = useState('');

    const [form, setForm] = useState({
        surveyType: 'ANNUAL', description: '', classSociety: 'DNV', surveyorName: '', surveyorEmail: '',
        dueDate: '', windowStart: '', windowEnd: '', facilityId: '', estimatedCost: '', notes: '',
    });
    const [postponeForm, setPostponeForm] = useState({ newDueDate: '', reason: '' });
    const [completionForm, setCompletionForm] = useState({ completedDate: '', findings: '', conditions: '', actualCost: '', documentUrl: '' });

    const { data: surveysData, isLoading } = useQuery({
        queryKey: queryKeys.surveys.all(statusFilter, typeFilter, facilityFilter),
        queryFn: () => surveysAPI.getAll({
            ...(statusFilter && { status: statusFilter }),
            ...(typeFilter && { surveyType: typeFilter }),
            ...(facilityFilter && { facilityId: facilityFilter }),
            limit: 200,
        }),
    });

    const { data: facilitiesData } = useQuery({ queryKey: queryKeys.facilities.all(), queryFn: facilitiesAPI.getAll });
    const { data: summaryData } = useQuery({ queryKey: queryKeys.surveys.summary(), queryFn: () => surveysAPI.getSummary() });

    const invalidate = () => {
        queryClient.invalidateQueries({ queryKey: queryKeys.surveys.all() });
        queryClient.invalidateQueries({ queryKey: queryKeys.surveys.summary() });
    };

    const createMutation = useMutation({
        mutationFn: (data: any) => surveysAPI.create(data),
        onSuccess: () => { invalidate(); toast.success('Survey created'); setShowCreate(false); resetForm(); },
        onError: (err: any) => toast.error(err.response?.data?.error || 'An error occurred'),
    });

    const updateMutation = useMutation({
        mutationFn: ({ id, data }: { id: string; data: any }) => surveysAPI.update(id, data),
        onSuccess: () => { invalidate(); toast.success('Survey updated'); setEditId(null); setShowCreate(false); resetForm(); },
        onError: (err: any) => toast.error(err.response?.data?.error || 'An error occurred'),
    });

    const postponeMutation = useMutation({
        mutationFn: ({ id, data }: { id: string; data: any }) => surveysAPI.postpone(id, data),
        onSuccess: () => { invalidate(); toast.success('Survey postponed'); setShowPostpone(null); },
        onError: (err: any) => toast.error(err.response?.data?.error || 'An error occurred'),
    });

    const completeMutation = useMutation({
        mutationFn: ({ id, data }: { id: string; data: any }) => surveysAPI.update(id, data),
        onSuccess: () => { invalidate(); toast.success('Survey completed'); setShowDetail(null); },
        onError: (err: any) => toast.error(err.response?.data?.error || 'An error occurred'),
    });

    const deleteMutation = useMutation({
        mutationFn: (id: string) => surveysAPI.delete(id),
        onSuccess: () => { invalidate(); toast.success('Survey deleted'); setDeleteId(null); },
        onError: (err: any) => toast.error(err.response?.data?.error || 'An error occurred'),
    });

    const surveys = surveysData?.data || [];
    const facilities = facilitiesData?.data || [];
    const summary = summaryData?.data || { total: 0, scheduled: 0, dueSoon: 0, overdue: 0, completed: 0 };

    const filtered = surveys.filter((s: any) => {
        if (!search) return true;
        const q = search.toLowerCase();
        return s.surveyType?.toLowerCase().includes(q) || s.description?.toLowerCase().includes(q) || s.facility?.name?.toLowerCase().includes(q);
    });

    const resetForm = () => {
        setForm({ surveyType: 'ANNUAL', description: '', classSociety: 'DNV', surveyorName: '', surveyorEmail: '', dueDate: '', windowStart: '', windowEnd: '', facilityId: '', estimatedCost: '', notes: '' });
        setEditId(null);
    };

    const openEdit = (survey: any) => {
        setForm({
            surveyType: survey.surveyType || 'ANNUAL', description: survey.description || '',
            classSociety: survey.classSociety || 'DNV', surveyorName: survey.surveyorName || '',
            surveyorEmail: survey.surveyorEmail || '',
            dueDate: survey.dueDate ? format(new Date(survey.dueDate), 'yyyy-MM-dd') : '',
            windowStart: survey.windowStart ? format(new Date(survey.windowStart), 'yyyy-MM-dd') : '',
            windowEnd: survey.windowEnd ? format(new Date(survey.windowEnd), 'yyyy-MM-dd') : '',
            facilityId: survey.facilityId || '', estimatedCost: survey.estimatedCost?.toString() || '', notes: survey.notes || '',
        });
        setEditId(survey.id);
        setShowCreate(true);
    };

    const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        const payload = {
            ...form,
            description: form.description?.trim() || undefined,
            surveyorName: form.surveyorName?.trim() || undefined,
            surveyorEmail: form.surveyorEmail?.trim() || undefined,
            windowStart: form.windowStart || undefined,
            windowEnd: form.windowEnd || undefined,
            estimatedCost: form.estimatedCost ? Number(form.estimatedCost) : undefined,
            notes: form.notes?.trim() || undefined,
            facilityId: form.facilityId || undefined,
        };
        if (editId) {
            const { facilityId, ...rest } = payload;
            updateMutation.mutate({ id: editId, data: rest });
        } else {
            createMutation.mutate(payload);
        }
    };

    const daysUntil = (date: string) => Math.ceil((new Date(date).getTime() - Date.now()) / (1000 * 60 * 60 * 24));

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                    <div className="p-2 bg-n-accent rounded-lg text-white">
                        <ShieldCheck className="w-6 h-6" />
                    </div>
                    <div>
                        <h1 className="text-2xl font-bold text-n-text">Surveys</h1>
                        <p className="text-sm text-n-muted">Class and flag state survey schedule</p>
                    </div>
                </div>
                {admin && (
                    <button onClick={() => { resetForm(); setShowCreate(true); }} className="btn-primary flex items-center gap-2">
                        <Plus className="w-4 h-4" /> New Survey
                    </button>
                )}
            </div>

            {/* Summary Cards */}
            <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
                <div className="card p-4"><div className="text-sm text-n-muted">Total</div><div className="text-2xl font-bold text-n-text">{summary.total}</div></div>
                <div className="card p-4"><div className="text-sm text-n-accent">Scheduled</div><div className="text-2xl font-bold text-n-accent">{summary.scheduled}</div></div>
                <div className="card p-4"><div className="text-sm text-n-warn">Due Soon</div><div className="text-2xl font-bold text-n-warn">{summary.dueSoon}</div></div>
                <div className="card p-4"><div className="text-sm text-n-crit">Overdue</div><div className="text-2xl font-bold text-n-crit">{summary.overdue}</div></div>
                <div className="card p-4"><div className="text-sm text-n-ok">Completed</div><div className="text-2xl font-bold text-n-ok">{summary.completed}</div></div>
            </div>

            {/* Filters */}
            <div className="card p-4">
                <div className="flex flex-wrap gap-3">
                    <SearchInput value={search} onChange={setSearch} placeholder="Search surveys..." className="flex-1 min-w-[200px]" />
                    <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="select min-w-[150px]">
                        <option value="">All Statuses</option>
                        {Object.entries(STATUS_CONFIG).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
                    </select>
                    <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} className="select min-w-[150px]">
                        <option value="">All Types</option>
                        {Object.entries(SURVEY_TYPE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                    </select>
                    <select value={facilityFilter} onChange={(e) => setFacilityFilter(e.target.value)} className="select min-w-[150px]">
                        <option value="">All Facilities</option>
                        {facilities.map((f: any) => <option key={f.id} value={f.id}>{f.name}</option>)}
                    </select>
                </div>
            </div>

            {/* Table */}
            {isLoading ? (
                <div className="card p-8 text-center text-n-muted">Loading...</div>
            ) : filtered.length === 0 ? (
                <div className="card p-12 text-center">
                    <ShieldCheck className="w-12 h-12 mx-auto text-n-muted mb-3" />
                    <p className="text-n-muted">No surveys found</p>
                    {admin && <button onClick={() => { resetForm(); setShowCreate(true); }} className="btn-primary mt-4"><Plus className="w-4 h-4 inline mr-1" /> Add the first survey</button>}
                </div>
            ) : (
                <div className="card overflow-hidden">
                    <div className="overflow-x-auto">
                        <table className="w-full">
                            <thead>
                                <tr className="border-b border-n-border bg-n-panel-alt">
                                    <th className="text-left p-3 text-xs font-semibold text-n-muted uppercase">Survey Type</th>
                                    <th className="text-left p-3 text-xs font-semibold text-n-muted uppercase">Facility</th>
                                    <th className="text-left p-3 text-xs font-semibold text-n-muted uppercase">Class</th>
                                    <th className="text-left p-3 text-xs font-semibold text-n-muted uppercase">Due Date</th>
                                    <th className="text-left p-3 text-xs font-semibold text-n-muted uppercase">Status</th>
                                    <th className="text-right p-3 text-xs font-semibold text-n-muted uppercase">Actions</th>
                                </tr>
                            </thead>
                            <tbody>
                                {filtered.map((survey: any) => {
                                    const status = survey.effectiveStatus || survey.status;
                                    const cfg = STATUS_CONFIG[status] || STATUS_CONFIG.SCHEDULED;
                                    const StatusIcon = cfg.icon;
                                    const days = daysUntil(survey.dueDate);
                                    return (
                                        <motion.tr key={survey.id} initial={{ opacity: 0 }} animate={{ opacity: 1 }}
                                            className="border-b border-n-border/50 hover:bg-n-panel-alt transition-colors duration-200 ease-maritime">
                                            <td className="p-3">
                                                <div className="font-medium text-n-text">{SURVEY_TYPE_LABELS[survey.surveyType] || survey.surveyType}</div>
                                                {survey.description && <div className="text-xs text-n-muted truncate max-w-[200px]">{survey.description}</div>}
                                            </td>
                                            <td className="p-3 text-sm text-n-text-sub">
                                                <div className="flex items-center gap-1"><Building2 className="w-3.5 h-3.5" />{survey.facility?.name || '-'}</div>
                                            </td>
                                            <td className="p-3 text-sm">{CLASS_SOCIETY_LABELS[survey.classSociety] || survey.classSociety}</td>
                                            <td className="p-3 text-sm">
                                                <div>{format(new Date(survey.dueDate), 'dd MMM yyyy', { locale: enUS })}</div>
                                                <div className={`text-xs ${days < 0 ? 'text-n-crit font-semibold' : days <= 60 ? 'text-n-warn' : 'text-n-muted'}`}>
                                                    {days < 0 ? `${Math.abs(days)} days overdue` : `${days} days remaining`}
                                                </div>
                                            </td>
                                            <td className="p-3">
                                                <span className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium ${cfg.color}`}>
                                                    <StatusIcon className="w-3 h-3" />{cfg.label}
                                                </span>
                                            </td>
                                            <td className="p-3 text-right">
                                                <div className="flex items-center justify-end gap-1">
                                                    <button onClick={() => setShowDetail(survey)} className="p-1.5 hover:bg-n-panel-alt rounded-lg transition-colors duration-200 ease-maritime" title="Detail"><Eye className="w-4 h-4 text-n-muted" /></button>
                                                    {admin && (
                                                        <>
                                                            <button onClick={() => openEdit(survey)} className="p-1.5 hover:bg-n-panel-alt rounded-lg transition-colors duration-200 ease-maritime" title="Edit"><Edit className="w-4 h-4 text-n-muted" /></button>
                                                            <button onClick={() => { setShowPostpone(survey); setPostponeForm({ newDueDate: '', reason: '' }); }} className="p-1.5 hover:bg-n-panel-alt rounded-lg transition-colors duration-200 ease-maritime" title="Postpone"><Pause className="w-4 h-4 text-n-warn" /></button>
                                                            <button onClick={() => setDeleteId(survey.id)} className="p-1.5 hover:bg-n-crit/10 rounded-lg transition-colors duration-200 ease-maritime" title="Delete"><Trash2 className="w-4 h-4 text-n-crit" /></button>
                                                        </>
                                                    )}
                                                </div>
                                            </td>
                                        </motion.tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}

            {/* Create/Edit Modal */}
            <Modal isOpen={showCreate} onClose={() => { setShowCreate(false); resetForm(); }} title={editId ? 'Edit Survey' : 'New Survey'}>
                <form onSubmit={handleSubmit} className="space-y-4">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div>
                            <label className="label">Survey Type *</label>
                            <select required value={form.surveyType} onChange={(e) => setForm({ ...form, surveyType: e.target.value })} className="select w-full">
                                {Object.entries(SURVEY_TYPE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                            </select>
                        </div>
                        <div>
                            <label className="label">Classification Society *</label>
                            <select required value={form.classSociety} onChange={(e) => setForm({ ...form, classSociety: e.target.value })} className="select w-full">
                                {Object.entries(CLASS_SOCIETY_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                            </select>
                        </div>
                        {!editId && (
                            <div>
                                <label className="label">Facility *</label>
                                <select required value={form.facilityId} onChange={(e) => setForm({ ...form, facilityId: e.target.value })} className="select w-full">
                                    <option value="">Select Facility</option>
                                    {facilities.map((f: any) => <option key={f.id} value={f.id}>{f.name}</option>)}
                                </select>
                            </div>
                        )}
                        <div>
                            <label className="label">Due Date *</label>
                            <input type="date" required value={form.dueDate} onChange={(e) => setForm({ ...form, dueDate: e.target.value })} className="input w-full" />
                        </div>
                        <div>
                            <label className="label">Window Start</label>
                            <input type="date" value={form.windowStart} onChange={(e) => setForm({ ...form, windowStart: e.target.value })} className="input w-full" />
                        </div>
                        <div>
                            <label className="label">Window End</label>
                            <input type="date" value={form.windowEnd} onChange={(e) => setForm({ ...form, windowEnd: e.target.value })} className="input w-full" />
                        </div>
                        <div>
                            <label className="label">Surveyor Name</label>
                            <input type="text" value={form.surveyorName} onChange={(e) => setForm({ ...form, surveyorName: e.target.value })} className="input w-full" />
                        </div>
                        <div>
                            <label className="label">Surveyor Email</label>
                            <input type="email" value={form.surveyorEmail} onChange={(e) => setForm({ ...form, surveyorEmail: e.target.value })} className="input w-full" />
                        </div>
                        <div>
                            <label className="label">Estimated Cost (USD)</label>
                            <input type="number" step="0.01" value={form.estimatedCost} onChange={(e) => setForm({ ...form, estimatedCost: e.target.value })} className="input w-full" />
                        </div>
                    </div>
                    <div>
                        <label className="label">Description</label>
                        <textarea value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} className="input w-full" rows={2} />
                    </div>
                    <div>
                        <label className="label">Notes</label>
                        <textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} className="input w-full" rows={2} />
                    </div>
                    <div className="flex justify-end gap-3 pt-4 border-t border-n-border">
                        <button type="button" onClick={() => { setShowCreate(false); resetForm(); }} className="btn-secondary">Cancel</button>
                        <button type="submit" disabled={createMutation.isPending || updateMutation.isPending} className="btn-primary">
                            {(createMutation.isPending || updateMutation.isPending) ? 'Saving...' : editId ? 'Update' : 'Create'}
                        </button>
                    </div>
                </form>
            </Modal>

            {/* Detail Modal with Complete Action */}
            <Modal isOpen={!!showDetail} onClose={() => setShowDetail(null)} title="Survey Detail">
                {showDetail && (
                    <div className="space-y-4">
                        <div className="grid grid-cols-2 gap-4">
                            <DetailField label="Survey Type" value={SURVEY_TYPE_LABELS[showDetail.surveyType] || showDetail.surveyType} />
                            <DetailField label="Classification Society" value={CLASS_SOCIETY_LABELS[showDetail.classSociety] || showDetail.classSociety} />
                            <DetailField label="Facility" value={showDetail.facility?.name || '-'} />
                            <DetailField label="Due Date" value={format(new Date(showDetail.dueDate), 'dd MMM yyyy', { locale: enUS })} />
                            {showDetail.windowStart && <DetailField label="Window Start" value={format(new Date(showDetail.windowStart), 'dd MMM yyyy', { locale: enUS })} />}
                            {showDetail.windowEnd && <DetailField label="Window End" value={format(new Date(showDetail.windowEnd), 'dd MMM yyyy', { locale: enUS })} />}
                            {showDetail.surveyorName && <DetailField label="Surveyor" value={showDetail.surveyorName} />}
                            {showDetail.estimatedCost && <DetailField label="Estimated Cost" value={`$${Number(showDetail.estimatedCost).toLocaleString()}`} />}
                            {showDetail.actualCost && <DetailField label="Actual Cost" value={`$${Number(showDetail.actualCost).toLocaleString()}`} />}
                        </div>
                        {showDetail.description && <div><div className="text-xs font-medium text-n-muted mb-1">Description</div><div className="text-sm bg-n-panel-alt rounded-lg p-3">{showDetail.description}</div></div>}
                        {showDetail.findings && <div><div className="text-xs font-medium text-n-muted mb-1">Findings</div><div className="text-sm bg-n-panel-alt rounded-lg p-3">{showDetail.findings}</div></div>}
                        {showDetail.notes && <div><div className="text-xs font-medium text-n-muted mb-1">Notes</div><div className="text-sm bg-n-panel-alt rounded-lg p-3">{showDetail.notes}</div></div>}

                        {/* Complete Survey */}
                        {admin && showDetail.status !== 'COMPLETED' && (
                            <div className="border-t border-n-border pt-4">
                                <h4 className="text-sm font-semibold text-n-text mb-3">Complete Survey</h4>
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                                    <div>
                                        <label className="label">Completion Date</label>
                                        <input type="date" value={completionForm.completedDate} onChange={(e) => setCompletionForm({ ...completionForm, completedDate: e.target.value })} className="input w-full" />
                                    </div>
                                    <div>
                                        <label className="label">Actual Cost</label>
                                        <input type="number" step="0.01" value={completionForm.actualCost} onChange={(e) => setCompletionForm({ ...completionForm, actualCost: e.target.value })} className="input w-full" />
                                    </div>
                                </div>
                                <div className="mt-3">
                                    <label className="label">Findings</label>
                                    <textarea value={completionForm.findings} onChange={(e) => setCompletionForm({ ...completionForm, findings: e.target.value })} className="input w-full" rows={2} />
                                </div>
                                <button
                                    onClick={() => completeMutation.mutate({ id: showDetail.id, data: { completedDate: completionForm.completedDate || new Date().toISOString(), findings: completionForm.findings || undefined, actualCost: completionForm.actualCost ? Number(completionForm.actualCost) : undefined } })}
                                    disabled={completeMutation.isPending}
                                    className="btn-primary mt-3 flex items-center gap-2"
                                >
                                    <CheckCircle className="w-4 h-4" /> {completeMutation.isPending ? 'Completing...' : 'Complete'}
                                </button>
                            </div>
                        )}
                    </div>
                )}
            </Modal>

            {/* Postpone Modal */}
            <Modal isOpen={!!showPostpone} onClose={() => setShowPostpone(null)} title="Postpone Survey">
                {showPostpone && (
                    <form onSubmit={(e) => { e.preventDefault(); postponeMutation.mutate({ id: showPostpone.id, data: { ...postponeForm, reason: postponeForm.reason?.trim() || undefined } }); }} className="space-y-4">
                        <p className="text-sm text-n-text-sub">
                            <strong>{SURVEY_TYPE_LABELS[showPostpone.surveyType]}</strong> — you are postponing this survey.
                        </p>
                        <div>
                            <label className="label">New Date *</label>
                            <input type="date" required value={postponeForm.newDueDate} onChange={(e) => setPostponeForm({ ...postponeForm, newDueDate: e.target.value })} className="input w-full" />
                        </div>
                        <div>
                            <label className="label">Postponement Reason</label>
                            <textarea value={postponeForm.reason} onChange={(e) => setPostponeForm({ ...postponeForm, reason: e.target.value })} className="input w-full" rows={3} />
                        </div>
                        <div className="flex justify-end gap-3 pt-4 border-t border-n-border">
                            <button type="button" onClick={() => setShowPostpone(null)} className="btn-secondary">Cancel</button>
                            <button type="submit" disabled={postponeMutation.isPending} className="btn-primary">
                                {postponeMutation.isPending ? 'Postponing...' : 'Postpone'}
                            </button>
                        </div>
                    </form>
                )}
            </Modal>

            {/* Delete Confirm */}
            <ConfirmDialog isOpen={!!deleteId} onClose={() => setDeleteId(null)} onConfirm={() => deleteId && deleteMutation.mutate(deleteId)}
                title="Delete Survey" message="Are you sure you want to delete this survey?" confirmText="Delete" isDestructive isLoading={deleteMutation.isPending} />
        </div>
    );
}

function DetailField({ label, value }: { label: string; value: string }) {
    return (
        <div>
            <dt className="text-xs font-medium text-n-muted">{label}</dt>
            <dd className="text-sm text-n-text mt-0.5">{value}</dd>
        </div>
    );
}
