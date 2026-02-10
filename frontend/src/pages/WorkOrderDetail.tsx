import { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import {
    ArrowLeft, Calendar, Clock, User, Building2, Wrench, Settings2,
    CheckCircle2, Circle, Plus, Trash2, Play, XCircle,
    AlertTriangle, FileText, Package
} from 'lucide-react';
import { workOrdersAPI } from '../services/api';
import { useAuthStore, isAdmin, hasPermission } from '../store/authStore';
import ConfirmDialog from '../components/ConfirmDialog';
import HintButton from '../components/HintButton';

const STATUS_CONFIG: Record<string, { label: string; color: string; bg: string }> = {
    DRAFT: { label: 'Taslak', color: 'text-stone-500', bg: 'bg-stone-100 dark:bg-stone-800' },
    OPEN: { label: 'Açık', color: 'text-blue-600', bg: 'bg-blue-50 dark:bg-blue-900/30' },
    IN_PROGRESS: { label: 'Devam Ediyor', color: 'text-amber-600', bg: 'bg-amber-50 dark:bg-amber-900/30' },
    COMPLETED: { label: 'Tamamlandı', color: 'text-green-600', bg: 'bg-green-50 dark:bg-green-900/30' },
    CANCELLED: { label: 'İptal', color: 'text-red-500', bg: 'bg-red-50 dark:bg-red-900/30' }
};

const TYPE_CONFIG: Record<string, { label: string; color: string }> = {
    PLANNED: { label: 'Planlı Bakım', color: 'text-blue-600' },
    CORRECTIVE: { label: 'Düzeltici Bakım', color: 'text-amber-600' },
    EMERGENCY: { label: 'Acil Müdahale', color: 'text-red-600' }
};

const PRIORITY_CONFIG: Record<string, { label: string; color: string; bg: string }> = {
    LOW: { label: 'Düşük', color: 'text-stone-500', bg: 'bg-stone-100 dark:bg-stone-800' },
    MEDIUM: { label: 'Orta', color: 'text-blue-600', bg: 'bg-blue-50 dark:bg-blue-900/30' },
    HIGH: { label: 'Yüksek', color: 'text-amber-600', bg: 'bg-amber-50 dark:bg-amber-900/30' },
    CRITICAL: { label: 'Kritik', color: 'text-red-600', bg: 'bg-red-50 dark:bg-red-900/30' }
};

export default function WorkOrderDetail() {
    const { id } = useParams<{ id: string }>();
    const navigate = useNavigate();
    const { user } = useAuthStore();
    const [workOrder, setWorkOrder] = useState<any>(null);
    const [loading, setLoading] = useState(true);
    const [newChecklistItem, setNewChecklistItem] = useState('');
    const [showCompleteModal, setShowCompleteModal] = useState(false);
    const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
    const [completionForm, setCompletionForm] = useState({ workDescription: '', actualHours: '', notes: '' });
    const [submitting, setSubmitting] = useState(false);

    const canManage = hasPermission(user, 'WORK_ORDER_MANAGE') || isAdmin(user);
    const isAssignee = workOrder?.assignedToId === user?.id;
    const canEdit = canManage || isAssignee;
    const isFinished = workOrder?.status === 'COMPLETED' || workOrder?.status === 'CANCELLED';

    const fetchWorkOrder = async () => {
        if (!id) return;
        try {
            setLoading(true);
            const res = await workOrdersAPI.getById(id);
            setWorkOrder(res.data);
        } catch (error) {
            console.error('Failed to fetch work order:', error);
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        fetchWorkOrder();
    }, [id]);

    const handleStatusChange = async (newStatus: string) => {
        try {
            await workOrdersAPI.changeStatus(id!, newStatus);
            fetchWorkOrder();
        } catch (error: any) {
            alert(error.response?.data?.error || 'Durum değiştirilemedi');
        }
    };

    const handleComplete = async () => {
        try {
            setSubmitting(true);
            await workOrdersAPI.complete(id!, {
                workDescription: completionForm.workDescription || workOrder.title,
                actualHours: completionForm.actualHours || undefined,
                notes: completionForm.notes || undefined
            });
            setShowCompleteModal(false);
            fetchWorkOrder();
        } catch (error: any) {
            alert(error.response?.data?.error || 'İş emri tamamlanamadı');
        } finally {
            setSubmitting(false);
        }
    };

    const handleAddChecklistItem = async () => {
        if (!newChecklistItem.trim()) return;
        try {
            await workOrdersAPI.addChecklistItem(id!, newChecklistItem.trim());
            setNewChecklistItem('');
            fetchWorkOrder();
        } catch (error) {
            console.error('Failed to add checklist item:', error);
        }
    };

    const handleToggleChecklist = async (checklistId: string) => {
        try {
            await workOrdersAPI.toggleChecklistItem(id!, checklistId);
            fetchWorkOrder();
        } catch (error) {
            console.error('Failed to toggle checklist item:', error);
        }
    };

    const handleDeleteChecklist = async (checklistId: string) => {
        try {
            await workOrdersAPI.deleteChecklistItem(id!, checklistId);
            fetchWorkOrder();
        } catch (error) {
            console.error('Failed to delete checklist item:', error);
        }
    };

    const handleDelete = async () => {
        try {
            await workOrdersAPI.delete(id!);
            navigate('/work-orders');
        } catch (error: any) {
            alert(error.response?.data?.error || 'İş emri silinemedi');
        }
    };

    const formatDate = (dateStr?: string) => {
        if (!dateStr) return '-';
        return new Date(dateStr).toLocaleDateString('tr-TR', { day: '2-digit', month: 'long', year: 'numeric' });
    };

    const formatDateTime = (dateStr?: string) => {
        if (!dateStr) return '-';
        return new Date(dateStr).toLocaleString('tr-TR', {
            day: '2-digit', month: '2-digit', year: 'numeric',
            hour: '2-digit', minute: '2-digit'
        });
    };

    const isOverdue = workOrder?.dueDate && !isFinished && new Date(workOrder.dueDate) < new Date();

    if (loading) {
        return (
            <div className="flex justify-center py-16">
                <div className="w-8 h-8 border-2 border-primary-500 border-t-transparent rounded-full animate-spin" />
            </div>
        );
    }

    if (!workOrder) {
        return (
            <div className="text-center py-16">
                <p className="text-stone-500">İş emri bulunamadı</p>
                <button onClick={() => navigate('/work-orders')} className="btn-primary mt-4">Geri Dön</button>
            </div>
        );
    }

    const checklistTotal = workOrder.checklist?.length || 0;
    const checklistCompleted = workOrder.checklist?.filter((c: any) => c.isCompleted).length || 0;
    const checklistPercent = checklistTotal > 0 ? Math.round((checklistCompleted / checklistTotal) * 100) : 0;

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="flex items-start justify-between gap-4">
                <div className="flex items-start gap-3">
                    <button
                        onClick={() => navigate('/work-orders')}
                        className="p-2 rounded-lg hover:bg-stone-100 dark:hover:bg-zinc-800 text-stone-500 mt-0.5"
                    >
                        <ArrowLeft size={20} />
                    </button>
                    <div>
                        <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-sm font-mono text-stone-400">{workOrder.workOrderNumber}</span>
                            <span className={`inline-flex items-center px-2.5 py-1 rounded-full text-xs font-medium ${STATUS_CONFIG[workOrder.status]?.bg} ${STATUS_CONFIG[workOrder.status]?.color}`}>
                                {STATUS_CONFIG[workOrder.status]?.label}
                            </span>
                            <span className={`inline-flex items-center px-2.5 py-1 rounded-full text-xs font-medium ${PRIORITY_CONFIG[workOrder.priority]?.bg} ${PRIORITY_CONFIG[workOrder.priority]?.color}`}>
                                {PRIORITY_CONFIG[workOrder.priority]?.label}
                            </span>
                            {isOverdue && (
                                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium bg-red-100 dark:bg-red-900/30 text-red-600">
                                    <AlertTriangle size={12} /> Gecikmiş
                                </span>
                            )}
                        </div>
                        <h1 className="text-xl font-bold text-stone-900 dark:text-white mt-1">{workOrder.title}</h1>
                        <p className={`text-sm mt-0.5 ${TYPE_CONFIG[workOrder.type]?.color}`}>
                            {TYPE_CONFIG[workOrder.type]?.label}
                        </p>
                    </div>
                </div>

                {/* Action buttons */}
                {canEdit && !isFinished && (
                    <div className="flex items-center gap-2 flex-shrink-0">
                        {workOrder.status === 'DRAFT' && (
                            <button onClick={() => handleStatusChange('OPEN')} className="btn-primary flex items-center gap-1.5 text-sm">
                                <Play size={14} /> Başlat
                            </button>
                        )}
                        {workOrder.status === 'OPEN' && (
                            <button onClick={() => handleStatusChange('IN_PROGRESS')} className="btn-primary flex items-center gap-1.5 text-sm">
                                <Play size={14} /> Devam Et
                            </button>
                        )}
                        {workOrder.status === 'IN_PROGRESS' && (
                            <button onClick={() => setShowCompleteModal(true)} className="btn-primary flex items-center gap-1.5 text-sm bg-green-600 hover:bg-green-700">
                                <CheckCircle2 size={14} /> Tamamla
                            </button>
                        )}
                        {workOrder.status !== 'CANCELLED' && canManage && (
                            <button onClick={() => handleStatusChange('CANCELLED')} className="btn-secondary text-red-500 flex items-center gap-1.5 text-sm">
                                <XCircle size={14} /> İptal
                            </button>
                        )}
                        {canManage && (
                            <button onClick={() => setShowDeleteConfirm(true)} className="p-2 rounded-lg text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20">
                                <Trash2 size={16} />
                            </button>
                        )}
                    </div>
                )}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                {/* Main content */}
                <div className="lg:col-span-2 space-y-6">
                    {/* Description */}
                    {workOrder.description && (
                        <div className="bg-white dark:bg-zinc-900 rounded-xl border border-stone-200 dark:border-zinc-800 p-5">
                            <h3 className="text-sm font-semibold text-stone-900 dark:text-white mb-2">Açıklama</h3>
                            <p className="text-sm text-stone-600 dark:text-stone-400 whitespace-pre-line">{workOrder.description}</p>
                        </div>
                    )}

                    {/* Checklist */}
                    <div className="bg-white dark:bg-zinc-900 rounded-xl border border-stone-200 dark:border-zinc-800 p-5">
                        <div className="flex items-center justify-between mb-4">
                            <h3 className="text-sm font-semibold text-stone-900 dark:text-white flex items-center gap-1.5">
                                Kontrol Listesi
                                <HintButton hint="İş emrinin adım adım kontrol listesidir. Her adımı tamamladıkça işaretleyin. İlerleme yüzdesi iş emrinin ne kadarının tamamlandığını takip etmenizi sağlar." />
                                {checklistTotal > 0 && (
                                    <span className="ml-2 text-xs font-normal text-stone-500">
                                        {checklistCompleted}/{checklistTotal} ({checklistPercent}%)
                                    </span>
                                )}
                            </h3>
                        </div>

                        {/* Progress bar */}
                        {checklistTotal > 0 && (
                            <div className="w-full h-2 bg-stone-200 dark:bg-zinc-700 rounded-full mb-4 overflow-hidden">
                                <motion.div
                                    className="h-full bg-primary-500 rounded-full"
                                    initial={{ width: 0 }}
                                    animate={{ width: `${checklistPercent}%` }}
                                    transition={{ duration: 0.5 }}
                                />
                            </div>
                        )}

                        {/* Items */}
                        <div className="space-y-2">
                            {workOrder.checklist?.map((item: any) => (
                                <div key={item.id} className="flex items-center gap-3 group">
                                    <button
                                        onClick={() => !isFinished && handleToggleChecklist(item.id)}
                                        disabled={isFinished}
                                        className={`flex-shrink-0 ${isFinished ? 'cursor-default' : 'cursor-pointer'}`}
                                    >
                                        {item.isCompleted ? (
                                            <CheckCircle2 size={20} className="text-green-500" />
                                        ) : (
                                            <Circle size={20} className="text-stone-300 dark:text-zinc-600 group-hover:text-primary-400" />
                                        )}
                                    </button>
                                    <span className={`text-sm flex-1 ${item.isCompleted ? 'line-through text-stone-400 dark:text-stone-500' : 'text-stone-700 dark:text-stone-300'}`}>
                                        {item.description}
                                    </span>
                                    {item.isCompleted && item.completedBy && (
                                        <span className="text-[10px] text-stone-400">{item.completedBy.name}</span>
                                    )}
                                    {!isFinished && canEdit && (
                                        <button
                                            onClick={() => handleDeleteChecklist(item.id)}
                                            className="opacity-0 group-hover:opacity-100 text-red-400 hover:text-red-600 transition-opacity"
                                        >
                                            <Trash2 size={14} />
                                        </button>
                                    )}
                                </div>
                            ))}
                        </div>

                        {/* Add new item */}
                        {!isFinished && canEdit && (
                            <div className="flex gap-2 mt-3 pt-3 border-t border-stone-100 dark:border-zinc-800">
                                <input
                                    type="text"
                                    value={newChecklistItem}
                                    onChange={(e) => setNewChecklistItem(e.target.value)}
                                    onKeyDown={(e) => e.key === 'Enter' && handleAddChecklistItem()}
                                    className="input flex-1"
                                    placeholder="Yeni adım ekle..."
                                />
                                <button onClick={handleAddChecklistItem} className="btn-secondary px-3">
                                    <Plus size={16} />
                                </button>
                            </div>
                        )}

                        {checklistTotal === 0 && (
                            <p className="text-sm text-stone-400 dark:text-stone-500 text-center py-4">
                                Kontrol listesi boş
                            </p>
                        )}
                    </div>

                    {/* Stock Movements */}
                    {workOrder.stockMovements?.length > 0 && (
                        <div className="bg-white dark:bg-zinc-900 rounded-xl border border-stone-200 dark:border-zinc-800 p-5">
                            <h3 className="text-sm font-semibold text-stone-900 dark:text-white mb-3 flex items-center gap-2">
                                <Package size={16} /> Kullanılan Malzemeler
                            </h3>
                            <div className="space-y-2">
                                {workOrder.stockMovements.map((sm: any) => (
                                    <div key={sm.id} className="flex items-center justify-between text-sm p-2 rounded-lg bg-stone-50 dark:bg-zinc-800/50">
                                        <span className="text-stone-700 dark:text-stone-300">{sm.inventoryItem?.name}</span>
                                        <span className="text-stone-500">{sm.quantity} {sm.inventoryItem?.unit}</span>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* Notes */}
                    {workOrder.notes && (
                        <div className="bg-white dark:bg-zinc-900 rounded-xl border border-stone-200 dark:border-zinc-800 p-5">
                            <h3 className="text-sm font-semibold text-stone-900 dark:text-white mb-2">Notlar</h3>
                            <p className="text-sm text-stone-600 dark:text-stone-400 whitespace-pre-line">{workOrder.notes}</p>
                        </div>
                    )}
                </div>

                {/* Sidebar */}
                <div className="space-y-4">
                    {/* Details card */}
                    <div className="bg-white dark:bg-zinc-900 rounded-xl border border-stone-200 dark:border-zinc-800 p-5 space-y-4">
                        <h3 className="text-sm font-semibold text-stone-900 dark:text-white flex items-center gap-1.5">Detaylar <HintButton hint="İş emrinin tesis, sistem, parça, tarih ve atama bilgilerini gösterir. İş emri tamamlandığında otomatik olarak bir bakım kaydı oluşturulur." /></h3>

                        <div className="space-y-3">
                            {workOrder.facility && (
                                <DetailRow icon={<Building2 size={14} />} label="Tesis" value={workOrder.facility.name} />
                            )}
                            {workOrder.system && (
                                <DetailRow icon={<Settings2 size={14} />} label="Sistem" value={workOrder.system.name} />
                            )}
                            {workOrder.part && (
                                <DetailRow icon={<Wrench size={14} />} label="Parça" value={`${workOrder.part.name}${workOrder.part.partNumber ? ` (${workOrder.part.partNumber})` : ''}`} />
                            )}
                            <DetailRow icon={<User size={14} />} label="Oluşturan" value={workOrder.createdBy?.name || '-'} />
                            {workOrder.assignedTo && (
                                <DetailRow icon={<User size={14} />} label="Atanan" value={`${workOrder.assignedTo.name}${workOrder.assignedTo.rank ? ` · ${workOrder.assignedTo.rank.name}` : ''}`} />
                            )}
                            {workOrder.completedBy && (
                                <DetailRow icon={<CheckCircle2 size={14} />} label="Tamamlayan" value={workOrder.completedBy.name} />
                            )}
                        </div>

                        <div className="border-t border-stone-100 dark:border-zinc-800 pt-3 space-y-3">
                            <DetailRow icon={<Calendar size={14} />} label="Planlanan" value={formatDate(workOrder.scheduledDate)} />
                            <DetailRow
                                icon={<Calendar size={14} />}
                                label="Son Tarih"
                                value={formatDate(workOrder.dueDate)}
                                valueClass={isOverdue ? 'text-red-500 font-medium' : undefined}
                            />
                            {workOrder.completedDate && (
                                <DetailRow icon={<Calendar size={14} />} label="Tamamlanma" value={formatDate(workOrder.completedDate)} />
                            )}
                            {workOrder.estimatedHours && (
                                <DetailRow icon={<Clock size={14} />} label="Tahmini" value={`${workOrder.estimatedHours} saat`} />
                            )}
                            {workOrder.actualHours && (
                                <DetailRow icon={<Clock size={14} />} label="Gerçek" value={`${workOrder.actualHours} saat`} />
                            )}
                        </div>

                        <div className="border-t border-stone-100 dark:border-zinc-800 pt-3">
                            <DetailRow icon={<FileText size={14} />} label="Oluşturulma" value={formatDateTime(workOrder.createdAt)} />
                        </div>
                    </div>

                    {/* Linked maintenance record */}
                    {workOrder.maintenanceRecord && (
                        <div className="bg-white dark:bg-zinc-900 rounded-xl border border-stone-200 dark:border-zinc-800 p-5">
                            <h3 className="text-sm font-semibold text-stone-900 dark:text-white mb-2">Bakım Kaydı</h3>
                            <p className="text-sm text-stone-600 dark:text-stone-400">
                                Tarih: {formatDate(workOrder.maintenanceRecord.performedDate)}
                            </p>
                            <p className="text-sm">
                                <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium mt-1 ${workOrder.maintenanceRecord.status === 'APPROVED' ? 'bg-green-50 text-green-600' : workOrder.maintenanceRecord.status === 'REJECTED' ? 'bg-red-50 text-red-600' : 'bg-amber-50 text-amber-600'}`}>
                                    {workOrder.maintenanceRecord.status === 'APPROVED' ? 'Onaylı' : workOrder.maintenanceRecord.status === 'REJECTED' ? 'Reddedildi' : 'Onay Bekliyor'}
                                </span>
                            </p>
                        </div>
                    )}
                </div>
            </div>

            {/* Complete Modal */}
            {showCompleteModal && (
                <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm">
                    <motion.div
                        initial={{ opacity: 0, scale: 0.95 }}
                        animate={{ opacity: 1, scale: 1 }}
                        className="bg-white dark:bg-zinc-900 rounded-xl border border-stone-200 dark:border-zinc-800 shadow-xl max-w-lg w-full p-6"
                    >
                        <h3 className="text-lg font-semibold text-stone-900 dark:text-white mb-4">İş Emrini Tamamla</h3>
                        <div className="space-y-4">
                            <div>
                                <label className="block text-sm font-medium text-stone-700 dark:text-stone-300 mb-1">Yapılan İşlem Açıklaması</label>
                                <textarea
                                    value={completionForm.workDescription}
                                    onChange={(e) => setCompletionForm({ ...completionForm, workDescription: e.target.value })}
                                    className="input w-full"
                                    rows={3}
                                    placeholder={workOrder.title}
                                />
                            </div>
                            <div>
                                <label className="block text-sm font-medium text-stone-700 dark:text-stone-300 mb-1">Gerçek Süre (saat)</label>
                                <input
                                    type="number"
                                    step="0.5"
                                    min="0"
                                    value={completionForm.actualHours}
                                    onChange={(e) => setCompletionForm({ ...completionForm, actualHours: e.target.value })}
                                    className="input w-full"
                                />
                            </div>
                            <div>
                                <label className="block text-sm font-medium text-stone-700 dark:text-stone-300 mb-1">Notlar</label>
                                <textarea
                                    value={completionForm.notes}
                                    onChange={(e) => setCompletionForm({ ...completionForm, notes: e.target.value })}
                                    className="input w-full"
                                    rows={2}
                                />
                            </div>
                        </div>
                        <div className="flex justify-end gap-3 mt-6 pt-4 border-t border-stone-200 dark:border-zinc-700">
                            <button onClick={() => setShowCompleteModal(false)} className="btn-secondary">İptal</button>
                            <button onClick={handleComplete} disabled={submitting} className="btn-primary bg-green-600 hover:bg-green-700">
                                {submitting ? 'Tamamlanıyor...' : 'Tamamla'}
                            </button>
                        </div>
                    </motion.div>
                </div>
            )}

            {/* Delete Confirm */}
            <ConfirmDialog
                isOpen={showDeleteConfirm}
                onClose={() => setShowDeleteConfirm(false)}
                onConfirm={handleDelete}
                title="İş Emrini Sil"
                message={`"${workOrder.workOrderNumber} - ${workOrder.title}" iş emrini silmek istediğinizden emin misiniz?`}
                confirmText="Sil"
                isDestructive
            />
        </div>
    );
}

function DetailRow({ icon, label, value, valueClass }: {
    icon: React.ReactNode;
    label: string;
    value: string;
    valueClass?: string;
}) {
    return (
        <div className="flex items-center gap-2">
            <span className="text-stone-400 flex-shrink-0">{icon}</span>
            <span className="text-xs text-stone-500 dark:text-stone-400 min-w-[70px]">{label}</span>
            <span className={`text-sm text-stone-700 dark:text-stone-300 ${valueClass || ''}`}>{value}</span>
        </div>
    );
}
