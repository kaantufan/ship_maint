import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { certificatesAPI, facilitiesAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import { useAuthStore, isAdmin } from '../store/authStore';
import { Award, Plus, RefreshCw, Trash2, Edit, Eye, AlertTriangle, CheckCircle, Clock, XCircle, Building2 } from 'lucide-react';
import SearchInput from '../components/SearchInput';
import { format } from 'date-fns';
import { enUS } from 'date-fns/locale';
import { motion } from 'framer-motion';
import toast from 'react-hot-toast';
import Modal from '../components/Modal';
import ConfirmDialog from '../components/ConfirmDialog';

const CATEGORY_LABELS: Record<string, string> = {
    statutory: 'Statutory',
    class: 'Class',
    flag_state: 'Flag State',
    p_and_i: 'P&I',
};

const STATUS_CONFIG: Record<string, { label: string; color: string; icon: any }> = {
    ACTIVE: { label: 'Active', color: 'bg-n-ok/10 text-n-ok', icon: CheckCircle },
    EXPIRING_SOON: { label: 'Expiring Soon', color: 'bg-n-warn/10 text-n-warn', icon: Clock },
    EXPIRED: { label: 'Expired', color: 'bg-n-crit/10 text-n-crit', icon: XCircle },
    RENEWED: { label: 'Renewed', color: 'bg-n-accent/10 text-n-accent-light', icon: RefreshCw },
    SUSPENDED: { label: 'Suspended', color: 'bg-n-panel-alt text-n-muted', icon: AlertTriangle },
};

const CLASS_SOCIETY_LABELS: Record<string, string> = {
    DNV: 'DNV',
    LLOYDS_REGISTER: "Lloyd's Register",
    BUREAU_VERITAS: 'Bureau Veritas',
    ABS: 'ABS',
    NIPPON_KAIJI: 'Nippon Kaiji',
    CCS: 'CCS',
    RINA: 'RINA',
    KOREAN_REGISTER: 'Korean Register',
    INDIAN_REGISTER: 'Indian Register',
    TURKISH_LLOYD: 'Turkish Lloyd',
    OTHER: 'Other',
};

export default function Certificates() {
    const queryClient = useQueryClient();
    const user = useAuthStore((s) => s.user);
    const admin = isAdmin(user);

    const [showCreate, setShowCreate] = useState(false);
    const [showDetail, setShowDetail] = useState<any>(null);
    const [showRenew, setShowRenew] = useState<any>(null);
    const [deleteId, setDeleteId] = useState<string | null>(null);
    const [editId, setEditId] = useState<string | null>(null);

    const [search, setSearch] = useState('');
    const [statusFilter, setStatusFilter] = useState('');
    const [categoryFilter, setCategoryFilter] = useState('');
    const [facilityFilter, setFacilityFilter] = useState('');

    // Form state
    const [form, setForm] = useState({
        name: '', certificateNo: '', category: 'statutory', issuedBy: '', classSociety: '',
        issuedDate: '', expiryDate: '', lastEndorsement: '', nextEndorsement: '',
        facilityId: '', documentUrl: '', notes: '',
    });
    const [renewForm, setRenewForm] = useState({ expiryDate: '', issuedDate: '', certificateNo: '', documentUrl: '' });

    const { data: certsData, isLoading } = useQuery({
        queryKey: queryKeys.certificates.all(statusFilter, categoryFilter, facilityFilter),
        queryFn: () => certificatesAPI.getAll({
            ...(statusFilter && { status: statusFilter }),
            ...(categoryFilter && { category: categoryFilter }),
            ...(facilityFilter && { facilityId: facilityFilter }),
            limit: 200,
        }),
    });

    const { data: facilitiesData } = useQuery({ queryKey: queryKeys.facilities.all(), queryFn: facilitiesAPI.getAll });
    const { data: summaryData } = useQuery({ queryKey: queryKeys.certificates.summary(), queryFn: () => certificatesAPI.getSummary() });

    const createMutation = useMutation({
        mutationFn: (data: any) => certificatesAPI.create(data),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.certificates.all() });
            queryClient.invalidateQueries({ queryKey: queryKeys.certificates.summary() });
            toast.success('Certificate created');
            setShowCreate(false);
            resetForm();
        },
        onError: (err: any) => toast.error(err.response?.data?.error || 'An error occurred'),
    });

    const updateMutation = useMutation({
        mutationFn: ({ id, data }: { id: string; data: any }) => certificatesAPI.update(id, data),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.certificates.all() });
            queryClient.invalidateQueries({ queryKey: queryKeys.certificates.summary() });
            toast.success('Certificate updated');
            setEditId(null);
            setShowCreate(false);
            resetForm();
        },
        onError: (err: any) => toast.error(err.response?.data?.error || 'An error occurred'),
    });

    const renewMutation = useMutation({
        mutationFn: ({ id, data }: { id: string; data: any }) => certificatesAPI.renew(id, data),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.certificates.all() });
            queryClient.invalidateQueries({ queryKey: queryKeys.certificates.summary() });
            toast.success('Certificate renewed');
            setShowRenew(null);
        },
        onError: (err: any) => toast.error(err.response?.data?.error || 'An error occurred'),
    });

    const deleteMutation = useMutation({
        mutationFn: (id: string) => certificatesAPI.delete(id),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.certificates.all() });
            queryClient.invalidateQueries({ queryKey: queryKeys.certificates.summary() });
            toast.success('Certificate deleted');
            setDeleteId(null);
        },
        onError: (err: any) => toast.error(err.response?.data?.error || 'An error occurred'),
    });

    const certificates = certsData?.data || [];
    const facilities = facilitiesData?.data || [];
    const summary = summaryData?.data || { total: 0, active: 0, expiringSoon: 0, expired: 0 };

    const filtered = certificates.filter((c: any) => {
        if (!search) return true;
        const q = search.toLowerCase();
        return c.name?.toLowerCase().includes(q) || c.certificateNo?.toLowerCase().includes(q) || c.issuedBy?.toLowerCase().includes(q);
    });

    const resetForm = () => {
        setForm({ name: '', certificateNo: '', category: 'statutory', issuedBy: '', classSociety: '', issuedDate: '', expiryDate: '', lastEndorsement: '', nextEndorsement: '', facilityId: '', documentUrl: '', notes: '' });
        setEditId(null);
    };

    const openEdit = (cert: any) => {
        setForm({
            name: cert.name || '', certificateNo: cert.certificateNo || '', category: cert.category || 'statutory',
            issuedBy: cert.issuedBy || '', classSociety: cert.classSociety || '',
            issuedDate: cert.issuedDate ? format(new Date(cert.issuedDate), 'yyyy-MM-dd') : '',
            expiryDate: cert.expiryDate ? format(new Date(cert.expiryDate), 'yyyy-MM-dd') : '',
            lastEndorsement: cert.lastEndorsement ? format(new Date(cert.lastEndorsement), 'yyyy-MM-dd') : '',
            nextEndorsement: cert.nextEndorsement ? format(new Date(cert.nextEndorsement), 'yyyy-MM-dd') : '',
            facilityId: cert.facilityId || '', documentUrl: cert.documentUrl || '', notes: cert.notes || '',
        });
        setEditId(cert.id);
        setShowCreate(true);
    };

    const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        const cleaned = {
            ...form,
            certificateNo: form.certificateNo?.trim() || undefined,
            issuedBy: form.issuedBy?.trim() || undefined,
            classSociety: form.classSociety || undefined,
            issuedDate: form.issuedDate || undefined,
            expiryDate: form.expiryDate || undefined,
            lastEndorsement: form.lastEndorsement || undefined,
            nextEndorsement: form.nextEndorsement || undefined,
            documentUrl: form.documentUrl?.trim() || undefined,
            notes: form.notes?.trim() || undefined,
            facilityId: form.facilityId || undefined,
        };
        if (editId) {
            const { facilityId, ...rest } = cleaned;
            updateMutation.mutate({ id: editId, data: rest });
        } else {
            createMutation.mutate(cleaned);
        }
    };

    const handleRenew = (e: React.FormEvent) => {
        e.preventDefault();
        if (showRenew) {
            const cleaned = {
                expiryDate: renewForm.expiryDate || undefined,
                issuedDate: renewForm.issuedDate || undefined,
                certificateNo: renewForm.certificateNo?.trim() || undefined,
                documentUrl: renewForm.documentUrl?.trim() || undefined,
            };
            renewMutation.mutate({ id: showRenew.id, data: cleaned });
        }
    };

    const daysUntil = (date: string) => {
        const d = Math.ceil((new Date(date).getTime() - Date.now()) / (1000 * 60 * 60 * 24));
        return d;
    };

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                    <div className="p-2 bg-n-accent rounded-lg text-white">
                        <Award className="w-6 h-6" />
                    </div>
                    <div>
                        <h1 className="text-2xl font-bold text-n-text">Certificates</h1>
                        <p className="text-sm text-n-muted">Vessel certificate and document management</p>
                    </div>
                </div>
                {admin && (
                    <button onClick={() => { resetForm(); setShowCreate(true); }} className="btn-primary flex items-center gap-2">
                        <Plus className="w-4 h-4" /> New Certificate
                    </button>
                )}
            </div>

            {/* Summary Cards */}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                <div className="card p-4">
                    <div className="text-sm text-n-muted">Total</div>
                    <div className="text-2xl font-bold text-n-text">{summary.total}</div>
                </div>
                <div className="card p-4">
                    <div className="text-sm text-n-ok">Active</div>
                    <div className="text-2xl font-bold text-n-ok">{summary.active}</div>
                </div>
                <div className="card p-4">
                    <div className="text-sm text-n-warn">Expiring Soon</div>
                    <div className="text-2xl font-bold text-n-warn">{summary.expiringSoon}</div>
                </div>
                <div className="card p-4">
                    <div className="text-sm text-n-crit">Expired</div>
                    <div className="text-2xl font-bold text-n-crit">{summary.expired}</div>
                </div>
            </div>

            {/* Filters */}
            <div className="card p-4">
                <div className="flex flex-wrap gap-3">
                    <SearchInput value={search} onChange={setSearch} placeholder="Search certificates..." className="flex-1 min-w-[200px]" />
                    <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="select min-w-[160px]">
                        <option value="">All Statuses</option>
                        <option value="ACTIVE">Active</option>
                        <option value="EXPIRING_SOON">Expiring Soon</option>
                        <option value="EXPIRED">Expired</option>
                        <option value="RENEWED">Renewed</option>
                    </select>
                    <select value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)} className="select min-w-[160px]">
                        <option value="">All Categories</option>
                        {Object.entries(CATEGORY_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                    </select>
                    <select value={facilityFilter} onChange={(e) => setFacilityFilter(e.target.value)} className="select min-w-[160px]">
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
                    <Award className="w-12 h-12 mx-auto text-n-muted mb-3" />
                    <p className="text-n-muted">No certificates found</p>
                    {admin && (
                        <button onClick={() => { resetForm(); setShowCreate(true); }} className="btn-primary mt-4">
                            <Plus className="w-4 h-4 inline mr-1" /> Add the first certificate
                        </button>
                    )}
                </div>
            ) : (
                <div className="card overflow-hidden">
                    <div className="overflow-x-auto">
                        <table className="w-full">
                            <thead>
                                <tr className="border-b border-n-border bg-n-panel-alt">
                                    <th className="text-left p-3 text-xs font-semibold text-n-muted uppercase">Certificate</th>
                                    <th className="text-left p-3 text-xs font-semibold text-n-muted uppercase">Facility</th>
                                    <th className="text-left p-3 text-xs font-semibold text-n-muted uppercase">Category</th>
                                    <th className="text-left p-3 text-xs font-semibold text-n-muted uppercase">Issuing Authority</th>
                                    <th className="text-left p-3 text-xs font-semibold text-n-muted uppercase">Expiry Date</th>
                                    <th className="text-left p-3 text-xs font-semibold text-n-muted uppercase">Status</th>
                                    <th className="text-right p-3 text-xs font-semibold text-n-muted uppercase">Actions</th>
                                </tr>
                            </thead>
                            <tbody>
                                {filtered.map((cert: any) => {
                                    const status = cert.effectiveStatus || cert.status;
                                    const cfg = STATUS_CONFIG[status] || STATUS_CONFIG.ACTIVE;
                                    const StatusIcon = cfg.icon;
                                    const days = daysUntil(cert.expiryDate);

                                    return (
                                        <motion.tr key={cert.id} initial={{ opacity: 0 }} animate={{ opacity: 1 }}
                                            className="border-b border-n-border/50 hover:bg-n-panel-alt transition-colors duration-200 ease-maritime">
                                            <td className="p-3">
                                                <div className="font-medium text-n-text">{cert.name}</div>
                                                {cert.certificateNo && <div className="text-xs text-n-muted">No: {cert.certificateNo}</div>}
                                            </td>
                                            <td className="p-3 text-sm text-n-text-sub">
                                                <div className="flex items-center gap-1">
                                                    <Building2 className="w-3.5 h-3.5" />
                                                    {cert.facility?.name || '-'}
                                                </div>
                                            </td>
                                            <td className="p-3 text-sm">{CATEGORY_LABELS[cert.category] || cert.category}</td>
                                            <td className="p-3 text-sm text-n-text-sub">
                                                {cert.issuedBy}
                                                {cert.classSociety && <div className="text-xs text-n-muted">{CLASS_SOCIETY_LABELS[cert.classSociety] || cert.classSociety}</div>}
                                            </td>
                                            <td className="p-3 text-sm">
                                                <div>{format(new Date(cert.expiryDate), 'dd MMM yyyy', { locale: enUS })}</div>
                                                <div className={`text-xs ${days <= 0 ? 'text-n-crit font-semibold' : days <= 90 ? 'text-n-warn' : 'text-n-muted'}`}>
                                                    {days <= 0 ? `${Math.abs(days)} days overdue` : `${days} days remaining`}
                                                </div>
                                            </td>
                                            <td className="p-3">
                                                <span className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium ${cfg.color}`}>
                                                    <StatusIcon className="w-3 h-3" />
                                                    {cfg.label}
                                                </span>
                                            </td>
                                            <td className="p-3 text-right">
                                                <div className="flex items-center justify-end gap-1">
                                                    <button onClick={() => setShowDetail(cert)} className="p-1.5 hover:bg-n-panel-alt rounded-lg transition-colors duration-200 ease-maritime" title="Detail">
                                                        <Eye className="w-4 h-4 text-n-muted" />
                                                    </button>
                                                    {admin && (
                                                        <>
                                                            <button onClick={() => openEdit(cert)} className="p-1.5 hover:bg-n-panel-alt rounded-lg transition-colors duration-200 ease-maritime" title="Edit">
                                                                <Edit className="w-4 h-4 text-n-muted" />
                                                            </button>
                                                            <button onClick={() => { setShowRenew(cert); setRenewForm({ expiryDate: '', issuedDate: format(new Date(), 'yyyy-MM-dd'), certificateNo: '', documentUrl: '' }); }} className="p-1.5 hover:bg-n-panel-alt rounded-lg transition-colors duration-200 ease-maritime" title="Renew">
                                                                <RefreshCw className="w-4 h-4 text-n-accent" />
                                                            </button>
                                                            <button onClick={() => setDeleteId(cert.id)} className="p-1.5 hover:bg-n-crit/10 rounded-lg transition-colors duration-200 ease-maritime" title="Delete">
                                                                <Trash2 className="w-4 h-4 text-n-crit" />
                                                            </button>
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
            <Modal isOpen={showCreate} onClose={() => { setShowCreate(false); resetForm(); }} title={editId ? 'Edit Certificate' : 'New Certificate'}>
                <form onSubmit={handleSubmit} className="space-y-4">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div>
                            <label className="label">Certificate Name *</label>
                            <input type="text" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className="input w-full" />
                        </div>
                        <div>
                            <label className="label">Certificate No.</label>
                            <input type="text" value={form.certificateNo} onChange={(e) => setForm({ ...form, certificateNo: e.target.value })} className="input w-full" />
                        </div>
                        <div>
                            <label className="label">Category</label>
                            <select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} className="select w-full">
                                {Object.entries(CATEGORY_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                            </select>
                        </div>
                        <div>
                            <label className="label">Issuing Authority *</label>
                            <input type="text" required value={form.issuedBy} onChange={(e) => setForm({ ...form, issuedBy: e.target.value })} className="input w-full" />
                        </div>
                        <div>
                            <label className="label">Classification Society</label>
                            <select value={form.classSociety} onChange={(e) => setForm({ ...form, classSociety: e.target.value })} className="select w-full">
                                <option value="">Select</option>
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
                            <label className="label">Issue Date *</label>
                            <input type="date" required value={form.issuedDate} onChange={(e) => setForm({ ...form, issuedDate: e.target.value })} className="input w-full" />
                        </div>
                        <div>
                            <label className="label">Expiry Date *</label>
                            <input type="date" required value={form.expiryDate} onChange={(e) => setForm({ ...form, expiryDate: e.target.value })} className="input w-full" />
                        </div>
                        <div>
                            <label className="label">Last Endorsement Date</label>
                            <input type="date" value={form.lastEndorsement} onChange={(e) => setForm({ ...form, lastEndorsement: e.target.value })} className="input w-full" />
                        </div>
                        <div>
                            <label className="label">Next Endorsement Date</label>
                            <input type="date" value={form.nextEndorsement} onChange={(e) => setForm({ ...form, nextEndorsement: e.target.value })} className="input w-full" />
                        </div>
                    </div>
                    <div>
                        <label className="label">Notes</label>
                        <textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} className="input w-full" rows={3} />
                    </div>
                    <div className="flex justify-end gap-3 pt-4 border-t border-n-border">
                        <button type="button" onClick={() => { setShowCreate(false); resetForm(); }} className="btn-secondary">Cancel</button>
                        <button type="submit" disabled={createMutation.isPending || updateMutation.isPending} className="btn-primary">
                            {(createMutation.isPending || updateMutation.isPending) ? 'Saving...' : editId ? 'Update' : 'Create'}
                        </button>
                    </div>
                </form>
            </Modal>

            {/* Detail Modal */}
            <Modal isOpen={!!showDetail} onClose={() => setShowDetail(null)} title="Certificate Detail">
                {showDetail && (
                    <div className="space-y-4">
                        <div className="grid grid-cols-2 gap-4">
                            <DetailField label="Certificate Name" value={showDetail.name} />
                            <DetailField label="Certificate No." value={showDetail.certificateNo || '-'} />
                            <DetailField label="Category" value={CATEGORY_LABELS[showDetail.category] || showDetail.category} />
                            <DetailField label="Issuing Authority" value={showDetail.issuedBy} />
                            <DetailField label="Classification Society" value={CLASS_SOCIETY_LABELS[showDetail.classSociety] || showDetail.classSociety || '-'} />
                            <DetailField label="Facility" value={showDetail.facility?.name || '-'} />
                            <DetailField label="Issue Date" value={format(new Date(showDetail.issuedDate), 'dd MMM yyyy', { locale: enUS })} />
                            <DetailField label="Expiry Date" value={format(new Date(showDetail.expiryDate), 'dd MMM yyyy', { locale: enUS })} />
                            {showDetail.lastEndorsement && <DetailField label="Last Endorsement" value={format(new Date(showDetail.lastEndorsement), 'dd MMM yyyy', { locale: enUS })} />}
                            {showDetail.nextEndorsement && <DetailField label="Next Endorsement" value={format(new Date(showDetail.nextEndorsement), 'dd MMM yyyy', { locale: enUS })} />}
                        </div>
                        {showDetail.notes && (
                            <div>
                                <div className="text-xs font-medium text-n-muted mb-1">Notes</div>
                                <div className="text-sm text-n-text-sub bg-n-panel-alt rounded-lg p-3">{showDetail.notes}</div>
                            </div>
                        )}
                    </div>
                )}
            </Modal>

            {/* Renew Modal */}
            <Modal isOpen={!!showRenew} onClose={() => setShowRenew(null)} title="Renew Certificate">
                {showRenew && (
                    <form onSubmit={handleRenew} className="space-y-4">
                        <p className="text-sm text-n-text-sub">
                            <strong>{showRenew.name}</strong> certificate will be renewed. The old certificate will be marked as "Renewed".
                        </p>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                            <div>
                                <label className="label">New Expiry Date *</label>
                                <input type="date" required value={renewForm.expiryDate} onChange={(e) => setRenewForm({ ...renewForm, expiryDate: e.target.value })} className="input w-full" />
                            </div>
                            <div>
                                <label className="label">New Issue Date</label>
                                <input type="date" value={renewForm.issuedDate} onChange={(e) => setRenewForm({ ...renewForm, issuedDate: e.target.value })} className="input w-full" />
                            </div>
                            <div>
                                <label className="label">New Certificate No.</label>
                                <input type="text" value={renewForm.certificateNo} onChange={(e) => setRenewForm({ ...renewForm, certificateNo: e.target.value })} className="input w-full" />
                            </div>
                        </div>
                        <div className="flex justify-end gap-3 pt-4 border-t border-n-border">
                            <button type="button" onClick={() => setShowRenew(null)} className="btn-secondary">Cancel</button>
                            <button type="submit" disabled={renewMutation.isPending} className="btn-primary">
                                {renewMutation.isPending ? 'Renewing...' : 'Renew'}
                            </button>
                        </div>
                    </form>
                )}
            </Modal>

            {/* Delete Confirm */}
            <ConfirmDialog
                isOpen={!!deleteId}
                onClose={() => setDeleteId(null)}
                onConfirm={() => deleteId && deleteMutation.mutate(deleteId)}
                title="Delete Certificate"
                message="Are you sure you want to delete this certificate? This action cannot be undone."
                confirmText="Delete"
                isDestructive
                isLoading={deleteMutation.isPending}
            />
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
