import { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import {
    ClipboardList, Plus, Search, Calendar, Clock,
    AlertTriangle, XCircle, ChevronRight,
    User, Building2, Wrench, LayoutList, Kanban
} from 'lucide-react';
import { workOrdersAPI, facilitiesAPI, personnelAPI } from '../services/api';
import { useAuthStore, isAdmin, hasPermission } from '../store/authStore';
import Modal from '../components/Modal';
import EmptyState from '../components/EmptyState';
import HintButton from '../components/HintButton';

const STATUS_CONFIG: Record<string, { label: string; color: string; bg: string }> = {
    DRAFT: { label: 'Taslak', color: 'text-stone-500', bg: 'bg-stone-100 dark:bg-stone-800' },
    OPEN: { label: 'Açık', color: 'text-blue-600', bg: 'bg-blue-50 dark:bg-blue-900/30' },
    IN_PROGRESS: { label: 'Devam Ediyor', color: 'text-amber-600', bg: 'bg-amber-50 dark:bg-amber-900/30' },
    COMPLETED: { label: 'Tamamlandı', color: 'text-green-600', bg: 'bg-green-50 dark:bg-green-900/30' },
    CANCELLED: { label: 'İptal', color: 'text-red-500', bg: 'bg-red-50 dark:bg-red-900/30' }
};

const TYPE_CONFIG: Record<string, { label: string; color: string }> = {
    PLANNED: { label: 'Planlı', color: 'text-blue-600' },
    CORRECTIVE: { label: 'Düzeltici', color: 'text-amber-600' },
    EMERGENCY: { label: 'Acil', color: 'text-red-600' }
};

const PRIORITY_CONFIG: Record<string, { label: string; color: string; bg: string }> = {
    LOW: { label: 'Düşük', color: 'text-stone-500', bg: 'bg-stone-100 dark:bg-stone-800' },
    MEDIUM: { label: 'Orta', color: 'text-blue-600', bg: 'bg-blue-50 dark:bg-blue-900/30' },
    HIGH: { label: 'Yüksek', color: 'text-amber-600', bg: 'bg-amber-50 dark:bg-amber-900/30' },
    CRITICAL: { label: 'Kritik', color: 'text-red-600', bg: 'bg-red-50 dark:bg-red-900/30' }
};

interface WorkOrder {
    id: string;
    workOrderNumber: string;
    type: string;
    priority: string;
    status: string;
    title: string;
    description?: string;
    scheduledDate?: string;
    dueDate?: string;
    completedDate?: string;
    estimatedHours?: number;
    actualHours?: number;
    notes?: string;
    facility?: { id: string; name: string };
    system?: { id: string; name: string };
    part?: { id: string; name: string; partNumber?: string };
    assignedTo?: { id: string; name: string; rank?: { name: string } };
    createdBy?: { id: string; name: string };
    checklist: Array<{
        id: string;
        description: string;
        isCompleted: boolean;
        sortOrder: number;
    }>;
    _count?: { documents: number; stockMovements: number };
    createdAt: string;
}

export default function WorkOrders() {
    const { user } = useAuthStore();
    const navigate = useNavigate();
    const [workOrders, setWorkOrders] = useState<WorkOrder[]>([]);
    const [loading, setLoading] = useState(true);
    const [viewMode, setViewMode] = useState<'list' | 'kanban'>('list');
    const [searchQuery, setSearchQuery] = useState('');
    const [statusFilter, setStatusFilter] = useState('');
    const [typeFilter, setTypeFilter] = useState('');
    const [priorityFilter, setPriorityFilter] = useState('');
    const [facilityFilter, setFacilityFilter] = useState('');
    const [facilities, setFacilities] = useState<any[]>([]);
    const [personnel, setPersonnel] = useState<any[]>([]);
    const [showCreateModal, setShowCreateModal] = useState(false);
    const [stats, setStats] = useState<any>(null);

    // Create form state
    const [form, setForm] = useState({
        title: '', description: '', type: 'PLANNED', priority: 'MEDIUM',
        scheduledDate: '', dueDate: '', estimatedHours: '',
        facilityId: '', systemId: '', partId: '', assignedToId: '',
        notes: '', checklist: [] as string[]
    });
    const [systems, setSystems] = useState<any[]>([]);
    const [parts, setParts] = useState<any[]>([]);
    const [newChecklistItem, setNewChecklistItem] = useState('');
    const [submitting, setSubmitting] = useState(false);

    const canCreate = hasPermission(user, 'WORK_ORDER_CREATE') || isAdmin(user);

    const fetchWorkOrders = useCallback(async () => {
        try {
            setLoading(true);
            const params: Record<string, any> = {};
            if (statusFilter) params.status = statusFilter;
            if (typeFilter) params.type = typeFilter;
            if (priorityFilter) params.priority = priorityFilter;
            if (facilityFilter) params.facilityId = facilityFilter;
            if (searchQuery) params.search = searchQuery;

            const [woResponse, statsResponse] = await Promise.all([
                workOrdersAPI.getAll(params),
                workOrdersAPI.getStats()
            ]);

            setWorkOrders(woResponse.data || []);
            setStats(statsResponse.data);
        } catch (error) {
            console.error('Failed to fetch work orders:', error);
        } finally {
            setLoading(false);
        }
    }, [statusFilter, typeFilter, priorityFilter, facilityFilter, searchQuery]);

    useEffect(() => {
        fetchWorkOrders();
    }, [fetchWorkOrders]);

    useEffect(() => {
        const loadFacilities = async () => {
            try {
                const res = await facilitiesAPI.getAll();
                setFacilities(res.data || []);
            } catch (e) { console.error(e); }
        };
        const loadPersonnel = async () => {
            if (!isAdmin(user)) return;
            try {
                const res = await personnelAPI.getAll();
                setPersonnel(res.data || []);
            } catch (e) { console.error(e); }
        };
        loadFacilities();
        loadPersonnel();
    }, [user]);

    // Load systems when facility changes in form
    useEffect(() => {
        if (!form.facilityId) { setSystems([]); setParts([]); return; }
        const loadSystems = async () => {
            try {
                const { default: api } = await import('../services/api');
                const { data } = await api.get('/systems', { params: { facilityId: form.facilityId } });
                setSystems(data.data || []);
            } catch (e) { console.error(e); }
        };
        loadSystems();
    }, [form.facilityId]);

    // Load parts when system changes in form
    useEffect(() => {
        if (!form.systemId) { setParts([]); return; }
        const loadParts = async () => {
            try {
                const { default: api } = await import('../services/api');
                const { data } = await api.get('/parts', { params: { systemId: form.systemId } });
                setParts(data.data || []);
            } catch (e) { console.error(e); }
        };
        loadParts();
    }, [form.systemId]);

    const handleCreate = async () => {
        if (!form.title.trim()) return;
        try {
            setSubmitting(true);
            const payload: Record<string, any> = {
                title: form.title,
                type: form.type,
                priority: form.priority,
            };
            if (form.description) payload.description = form.description;
            if (form.scheduledDate) payload.scheduledDate = form.scheduledDate;
            if (form.dueDate) payload.dueDate = form.dueDate;
            if (form.estimatedHours) payload.estimatedHours = form.estimatedHours;
            if (form.facilityId) payload.facilityId = form.facilityId;
            if (form.systemId) payload.systemId = form.systemId;
            if (form.partId) payload.partId = form.partId;
            if (form.assignedToId) payload.assignedToId = form.assignedToId;
            if (form.notes) payload.notes = form.notes;
            if (form.checklist.length > 0) {
                payload.checklist = form.checklist.map(desc => ({ description: desc }));
            }

            await workOrdersAPI.create(payload);
            setShowCreateModal(false);
            setForm({
                title: '', description: '', type: 'PLANNED', priority: 'MEDIUM',
                scheduledDate: '', dueDate: '', estimatedHours: '',
                facilityId: '', systemId: '', partId: '', assignedToId: '',
                notes: '', checklist: []
            });
            fetchWorkOrders();
        } catch (error: any) {
            console.error('Failed to create work order:', error);
            alert(error.response?.data?.error || 'İş emri oluşturulamadı');
        } finally {
            setSubmitting(false);
        }
    };

    const isOverdue = (wo: WorkOrder) => {
        if (!wo.dueDate) return false;
        if (['COMPLETED', 'CANCELLED'].includes(wo.status)) return false;
        return new Date(wo.dueDate) < new Date();
    };

    const formatDate = (dateStr?: string) => {
        if (!dateStr) return '-';
        return new Date(dateStr).toLocaleDateString('tr-TR', { day: '2-digit', month: '2-digit', year: 'numeric' });
    };

    const getChecklistProgress = (checklist: WorkOrder['checklist']) => {
        if (!checklist || checklist.length === 0) return null;
        const completed = checklist.filter(c => c.isCompleted).length;
        return { completed, total: checklist.length, percent: Math.round((completed / checklist.length) * 100) };
    };

    // Kanban columns
    const kanbanColumns = ['OPEN', 'IN_PROGRESS', 'COMPLETED'];

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div>
                    <div className="flex items-center gap-2">
                        <h1 className="text-2xl font-bold text-stone-900 dark:text-white">İş Emirleri</h1>
                        <HintButton hint="Planlı ve düzeltici bakım iş emirlerini buradan yönetirsiniz. İş emirleri Taslak → Açık → Devam Ediyor → Tamamlandı akışını izler. Kanban görünümüyle iş emirlerinizi kolayca takip edebilirsiniz. Parçalara tanımlanan bakım aralıklarına göre otomatik iş emirleri oluşturulur." />
                    </div>
                    <p className="text-sm text-stone-500 dark:text-stone-400 mt-1">Planlı ve düzeltici bakım iş emirleri</p>
                </div>
                <div className="flex items-center gap-2">
                    {/* View toggle */}
                    <div className="flex rounded-lg border border-stone-200 dark:border-zinc-700 overflow-hidden">
                        <button
                            onClick={() => setViewMode('list')}
                            className={`p-2 ${viewMode === 'list' ? 'bg-primary-50 dark:bg-primary-900/30 text-primary-600' : 'text-stone-500 hover:bg-stone-50 dark:hover:bg-zinc-800'}`}
                            title="Liste görünümü"
                        >
                            <LayoutList size={18} />
                        </button>
                        <button
                            onClick={() => setViewMode('kanban')}
                            className={`p-2 ${viewMode === 'kanban' ? 'bg-primary-50 dark:bg-primary-900/30 text-primary-600' : 'text-stone-500 hover:bg-stone-50 dark:hover:bg-zinc-800'}`}
                            title="Kanban görünümü"
                        >
                            <Kanban size={18} />
                        </button>
                    </div>
                    {canCreate && (
                        <button
                            onClick={() => setShowCreateModal(true)}
                            className="btn-primary flex items-center gap-2"
                        >
                            <Plus size={18} />
                            <span className="hidden sm:inline">Yeni İş Emri</span>
                        </button>
                    )}
                </div>
            </div>

            {/* Stats */}
            {stats && (
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                    {[
                        { label: 'Taslak', value: stats.draft, color: 'text-stone-600' },
                        { label: 'Açık', value: stats.open, color: 'text-blue-600' },
                        { label: 'Devam Eden', value: stats.inProgress, color: 'text-amber-600' },
                        { label: 'Tamamlanan (30g)', value: stats.completed, color: 'text-green-600' },
                        { label: 'Gecikmiş', value: stats.overdue, color: 'text-red-600' },
                    ].map((s) => (
                        <div key={s.label} className="bg-white dark:bg-zinc-900 rounded-xl border border-stone-200 dark:border-zinc-800 p-3 text-center">
                            <p className={`text-2xl font-bold ${s.color}`}>{s.value}</p>
                            <p className="text-xs text-stone-500 dark:text-stone-400 mt-0.5">{s.label}</p>
                        </div>
                    ))}
                </div>
            )}

            {/* Filters */}
            <div className="flex flex-wrap gap-3">
                <div className="relative flex-1 min-w-[200px]">
                    <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-stone-400" />
                    <input
                        type="text"
                        placeholder="İş emri ara..."
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        className="input pl-9 w-full"
                    />
                </div>
                <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="input min-w-[130px]">
                    <option value="">Tüm Durumlar</option>
                    {Object.entries(STATUS_CONFIG).map(([k, v]) => (
                        <option key={k} value={k}>{v.label}</option>
                    ))}
                </select>
                <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} className="input min-w-[120px]">
                    <option value="">Tüm Tipler</option>
                    {Object.entries(TYPE_CONFIG).map(([k, v]) => (
                        <option key={k} value={k}>{v.label}</option>
                    ))}
                </select>
                <select value={priorityFilter} onChange={(e) => setPriorityFilter(e.target.value)} className="input min-w-[120px]">
                    <option value="">Tüm Öncelikler</option>
                    {Object.entries(PRIORITY_CONFIG).map(([k, v]) => (
                        <option key={k} value={k}>{v.label}</option>
                    ))}
                </select>
                <select value={facilityFilter} onChange={(e) => setFacilityFilter(e.target.value)} className="input min-w-[140px]">
                    <option value="">Tüm Tesisler</option>
                    {facilities.map((f: any) => (
                        <option key={f.id} value={f.id}>{f.name}</option>
                    ))}
                </select>
            </div>

            {/* Content */}
            {loading ? (
                <div className="flex justify-center py-16">
                    <div className="w-8 h-8 border-2 border-primary-500 border-t-transparent rounded-full animate-spin" />
                </div>
            ) : workOrders.length === 0 ? (
                <EmptyState
                    icon={ClipboardList}
                    title="İş emri bulunamadı"
                    description="Henüz iş emri oluşturulmamış veya filtrelere uygun kayıt yok."
                />
            ) : viewMode === 'list' ? (
                /* LIST VIEW */
                <div className="space-y-3">
                    {workOrders.map((wo) => {
                        const progress = getChecklistProgress(wo.checklist);
                        const overdue = isOverdue(wo);
                        return (
                            <motion.div
                                key={wo.id}
                                initial={{ opacity: 0, y: 8 }}
                                animate={{ opacity: 1, y: 0 }}
                                className={`bg-white dark:bg-zinc-900 rounded-xl border ${overdue ? 'border-red-300 dark:border-red-800' : 'border-stone-200 dark:border-zinc-800'} p-4 hover:shadow-md transition-shadow cursor-pointer`}
                                onClick={() => navigate(`/work-orders/${wo.id}`)}
                            >
                                <div className="flex items-start gap-4">
                                    <div className="flex-1 min-w-0">
                                        <div className="flex items-center gap-2 flex-wrap">
                                            <span className="text-xs font-mono text-stone-400">{wo.workOrderNumber}</span>
                                            <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${STATUS_CONFIG[wo.status]?.bg} ${STATUS_CONFIG[wo.status]?.color}`}>
                                                {STATUS_CONFIG[wo.status]?.label}
                                            </span>
                                            <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${PRIORITY_CONFIG[wo.priority]?.bg} ${PRIORITY_CONFIG[wo.priority]?.color}`}>
                                                {PRIORITY_CONFIG[wo.priority]?.label}
                                            </span>
                                            <span className={`text-xs ${TYPE_CONFIG[wo.type]?.color}`}>
                                                {TYPE_CONFIG[wo.type]?.label}
                                            </span>
                                            {overdue && (
                                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-red-100 dark:bg-red-900/30 text-red-600">
                                                    <AlertTriangle size={12} /> Gecikmiş
                                                </span>
                                            )}
                                        </div>
                                        <h3 className="text-sm font-semibold text-stone-900 dark:text-white mt-1.5">{wo.title}</h3>
                                        <div className="flex items-center gap-4 mt-2 text-xs text-stone-500 dark:text-stone-400">
                                            {wo.facility && (
                                                <span className="flex items-center gap-1">
                                                    <Building2 size={12} /> {wo.facility.name}
                                                </span>
                                            )}
                                            {wo.part && (
                                                <span className="flex items-center gap-1">
                                                    <Wrench size={12} /> {wo.part.name}
                                                </span>
                                            )}
                                            {wo.assignedTo && (
                                                <span className="flex items-center gap-1">
                                                    <User size={12} /> {wo.assignedTo.name}
                                                </span>
                                            )}
                                            {wo.dueDate && (
                                                <span className={`flex items-center gap-1 ${overdue ? 'text-red-500 font-medium' : ''}`}>
                                                    <Calendar size={12} /> {formatDate(wo.dueDate)}
                                                </span>
                                            )}
                                            {wo.estimatedHours && (
                                                <span className="flex items-center gap-1">
                                                    <Clock size={12} /> {wo.estimatedHours}s
                                                </span>
                                            )}
                                        </div>
                                    </div>
                                    {progress && (
                                        <div className="text-right flex-shrink-0">
                                            <p className="text-xs text-stone-500 mb-1">{progress.completed}/{progress.total}</p>
                                            <div className="w-20 h-1.5 bg-stone-200 dark:bg-zinc-700 rounded-full overflow-hidden">
                                                <div
                                                    className="h-full bg-primary-500 rounded-full transition-all"
                                                    style={{ width: `${progress.percent}%` }}
                                                />
                                            </div>
                                        </div>
                                    )}
                                    <ChevronRight size={18} className="text-stone-300 flex-shrink-0 mt-1" />
                                </div>
                            </motion.div>
                        );
                    })}
                </div>
            ) : (
                /* KANBAN VIEW */
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    {kanbanColumns.map((colStatus) => {
                        const colWOs = workOrders.filter(wo => wo.status === colStatus);
                        const sc = STATUS_CONFIG[colStatus];
                        return (
                            <div key={colStatus} className="space-y-3">
                                <div className={`flex items-center justify-between px-3 py-2 rounded-lg ${sc.bg}`}>
                                    <span className={`text-sm font-semibold ${sc.color}`}>{sc.label}</span>
                                    <span className={`text-xs font-medium ${sc.color}`}>{colWOs.length}</span>
                                </div>
                                <div className="space-y-2 min-h-[100px]">
                                    {colWOs.map((wo) => {
                                        const overdue = isOverdue(wo);
                                        const progress = getChecklistProgress(wo.checklist);
                                        return (
                                            <motion.div
                                                key={wo.id}
                                                initial={{ opacity: 0 }}
                                                animate={{ opacity: 1 }}
                                                className={`bg-white dark:bg-zinc-900 rounded-lg border ${overdue ? 'border-red-300 dark:border-red-800' : 'border-stone-200 dark:border-zinc-800'} p-3 cursor-pointer hover:shadow-md transition-shadow`}
                                                onClick={() => navigate(`/work-orders/${wo.id}`)}
                                            >
                                                <div className="flex items-center gap-2 mb-1.5">
                                                    <span className="text-[10px] font-mono text-stone-400">{wo.workOrderNumber}</span>
                                                    <span className={`text-[10px] px-1.5 py-0.5 rounded ${PRIORITY_CONFIG[wo.priority]?.bg} ${PRIORITY_CONFIG[wo.priority]?.color}`}>
                                                        {PRIORITY_CONFIG[wo.priority]?.label}
                                                    </span>
                                                </div>
                                                <p className="text-sm font-medium text-stone-900 dark:text-white line-clamp-2">{wo.title}</p>
                                                <div className="flex items-center justify-between mt-2">
                                                    <div className="flex items-center gap-2 text-[11px] text-stone-500">
                                                        {wo.assignedTo && (
                                                            <span className="flex items-center gap-1">
                                                                <User size={10} /> {wo.assignedTo.name.split(' ')[0]}
                                                            </span>
                                                        )}
                                                        {wo.dueDate && (
                                                            <span className={overdue ? 'text-red-500' : ''}>
                                                                {formatDate(wo.dueDate)}
                                                            </span>
                                                        )}
                                                    </div>
                                                    {progress && (
                                                        <span className="text-[10px] text-stone-400">{progress.completed}/{progress.total}</span>
                                                    )}
                                                </div>
                                                {progress && (
                                                    <div className="w-full h-1 bg-stone-200 dark:bg-zinc-700 rounded-full mt-2 overflow-hidden">
                                                        <div className="h-full bg-primary-500 rounded-full" style={{ width: `${progress.percent}%` }} />
                                                    </div>
                                                )}
                                            </motion.div>
                                        );
                                    })}
                                    {colWOs.length === 0 && (
                                        <div className="text-center py-8 text-xs text-stone-400">
                                            Bu sütunda iş emri yok
                                        </div>
                                    )}
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}

            {/* CREATE MODAL */}
            <Modal
                isOpen={showCreateModal}
                onClose={() => setShowCreateModal(false)}
                title="Yeni İş Emri"
                size="lg"
            >
                <div className="space-y-4 max-h-[70vh] overflow-y-auto pr-1">
                    {/* Title */}
                    <div>
                        <label className="block text-sm font-medium text-stone-700 dark:text-stone-300 mb-1">Başlık *</label>
                        <input
                            type="text"
                            value={form.title}
                            onChange={(e) => setForm({ ...form, title: e.target.value })}
                            className="input w-full"
                            placeholder="İş emri başlığı"
                        />
                    </div>

                    {/* Type + Priority */}
                    <div className="grid grid-cols-2 gap-3">
                        <div>
                            <label className="block text-sm font-medium text-stone-700 dark:text-stone-300 mb-1">Tip</label>
                            <select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })} className="input w-full">
                                {Object.entries(TYPE_CONFIG).map(([k, v]) => (
                                    <option key={k} value={k}>{v.label}</option>
                                ))}
                            </select>
                        </div>
                        <div>
                            <label className="block text-sm font-medium text-stone-700 dark:text-stone-300 mb-1">Öncelik</label>
                            <select value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })} className="input w-full">
                                {Object.entries(PRIORITY_CONFIG).map(([k, v]) => (
                                    <option key={k} value={k}>{v.label}</option>
                                ))}
                            </select>
                        </div>
                    </div>

                    {/* Description */}
                    <div>
                        <label className="block text-sm font-medium text-stone-700 dark:text-stone-300 mb-1">Açıklama</label>
                        <textarea
                            value={form.description}
                            onChange={(e) => setForm({ ...form, description: e.target.value })}
                            className="input w-full"
                            rows={3}
                            placeholder="İş emri açıklaması"
                        />
                    </div>

                    {/* Facility → System → Part cascade */}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div>
                            <label className="block text-sm font-medium text-stone-700 dark:text-stone-300 mb-1">Tesis</label>
                            <select
                                value={form.facilityId}
                                onChange={(e) => setForm({ ...form, facilityId: e.target.value, systemId: '', partId: '' })}
                                className="input w-full"
                            >
                                <option value="">Seçiniz</option>
                                {facilities.map((f: any) => (
                                    <option key={f.id} value={f.id}>{f.name}</option>
                                ))}
                            </select>
                        </div>
                        <div>
                            <label className="block text-sm font-medium text-stone-700 dark:text-stone-300 mb-1">Sistem</label>
                            <select
                                value={form.systemId}
                                onChange={(e) => setForm({ ...form, systemId: e.target.value, partId: '' })}
                                className="input w-full"
                                disabled={!form.facilityId}
                            >
                                <option value="">Seçiniz</option>
                                {systems.map((s: any) => (
                                    <option key={s.id} value={s.id}>{s.name}</option>
                                ))}
                            </select>
                        </div>
                        <div>
                            <label className="block text-sm font-medium text-stone-700 dark:text-stone-300 mb-1">Parça</label>
                            <select
                                value={form.partId}
                                onChange={(e) => setForm({ ...form, partId: e.target.value })}
                                className="input w-full"
                                disabled={!form.systemId}
                            >
                                <option value="">Seçiniz</option>
                                {parts.map((p: any) => (
                                    <option key={p.id} value={p.id}>{p.name}</option>
                                ))}
                            </select>
                        </div>
                    </div>

                    {/* Dates + Hours */}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div>
                            <label className="block text-sm font-medium text-stone-700 dark:text-stone-300 mb-1">Planlanan Tarih</label>
                            <input type="date" value={form.scheduledDate} onChange={(e) => setForm({ ...form, scheduledDate: e.target.value })} className="input w-full" />
                        </div>
                        <div>
                            <label className="block text-sm font-medium text-stone-700 dark:text-stone-300 mb-1">Son Tarih</label>
                            <input type="date" value={form.dueDate} onChange={(e) => setForm({ ...form, dueDate: e.target.value })} className="input w-full" />
                        </div>
                        <div>
                            <label className="block text-sm font-medium text-stone-700 dark:text-stone-300 mb-1">Tahmini Süre (saat)</label>
                            <input type="number" step="0.5" min="0" value={form.estimatedHours} onChange={(e) => setForm({ ...form, estimatedHours: e.target.value })} className="input w-full" />
                        </div>
                    </div>

                    {/* Assigned To */}
                    {isAdmin(user) && (
                        <div>
                            <label className="block text-sm font-medium text-stone-700 dark:text-stone-300 mb-1">Atanan Kişi</label>
                            <select value={form.assignedToId} onChange={(e) => setForm({ ...form, assignedToId: e.target.value })} className="input w-full">
                                <option value="">Atanmadı</option>
                                {personnel.map((p: any) => (
                                    <option key={p.id} value={p.id}>{p.name} {p.rank ? `(${p.rank.name})` : ''}</option>
                                ))}
                            </select>
                        </div>
                    )}

                    {/* Checklist */}
                    <div>
                        <label className="block text-sm font-medium text-stone-700 dark:text-stone-300 mb-1">Kontrol Listesi</label>
                        <div className="space-y-2">
                            {form.checklist.map((item, idx) => (
                                <div key={idx} className="flex items-center gap-2">
                                    <span className="text-xs text-stone-400 w-5">{idx + 1}.</span>
                                    <span className="text-sm text-stone-700 dark:text-stone-300 flex-1">{item}</span>
                                    <button
                                        onClick={() => setForm({ ...form, checklist: form.checklist.filter((_, i) => i !== idx) })}
                                        className="text-red-400 hover:text-red-600 text-xs"
                                    >
                                        <XCircle size={14} />
                                    </button>
                                </div>
                            ))}
                            <div className="flex gap-2">
                                <input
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
                                    placeholder="Yeni adım ekle..."
                                />
                                <button
                                    onClick={() => {
                                        if (newChecklistItem.trim()) {
                                            setForm({ ...form, checklist: [...form.checklist, newChecklistItem.trim()] });
                                            setNewChecklistItem('');
                                        }
                                    }}
                                    className="btn-secondary px-3"
                                >
                                    <Plus size={16} />
                                </button>
                            </div>
                        </div>
                    </div>

                    {/* Notes */}
                    <div>
                        <label className="block text-sm font-medium text-stone-700 dark:text-stone-300 mb-1">Notlar</label>
                        <textarea
                            value={form.notes}
                            onChange={(e) => setForm({ ...form, notes: e.target.value })}
                            className="input w-full"
                            rows={2}
                            placeholder="Ek notlar..."
                        />
                    </div>
                </div>

                <div className="flex justify-end gap-3 mt-6 pt-4 border-t border-stone-200 dark:border-zinc-700">
                    <button onClick={() => setShowCreateModal(false)} className="btn-secondary">İptal</button>
                    <button onClick={handleCreate} disabled={submitting || !form.title.trim()} className="btn-primary">
                        {submitting ? 'Oluşturuluyor...' : 'Oluştur'}
                    </button>
                </div>
            </Modal>
        </div>
    );
}
