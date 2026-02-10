import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { maintenanceAPI, facilitiesAPI, systemsAPI, partsAPI, maintenanceTypesAPI } from '../services/api';
import { useAuthStore } from '../store/authStore';
import { canApprove } from '../store/authStore';
import {
    Wrench,
    Plus,
    Search,
    Loader2,
    CheckCircle,
    XCircle,
    Eye,
    Trash2,
    Calendar,
    User,
    Clock,
    FileText,
} from 'lucide-react';
import toast from 'react-hot-toast';
import Modal from '../components/Modal';
import ConfirmDialog from '../components/ConfirmDialog';
import HintButton from '../components/HintButton';
import { useForm } from 'react-hook-form';
import { format } from 'date-fns';
import { tr } from 'date-fns/locale';
import { motion } from 'framer-motion';

const STATUS_LABELS: Record<string, string> = {
    PENDING: 'Onay Bekliyor',
    APPROVED: 'Onaylı',
    REJECTED: 'Reddedildi',
};

const STATUS_COLORS: Record<string, string> = {
    PENDING: 'badge-warning',
    APPROVED: 'badge-success',
    REJECTED: 'badge-danger',
};

const STATUS_DOT: Record<string, string> = {
    PENDING: 'bg-amber-500',
    APPROVED: 'bg-emerald-500',
    REJECTED: 'bg-red-500',
};

interface MaintenanceForm {
    partId: string;
    performedDate: string;
    performedTime: string;
    workDescription: string;
    notes: string;
    maintenanceTypeId: string;
}

export default function Maintenance() {
    const queryClient = useQueryClient();
    const { user } = useAuthStore();
    const [isCreateOpen, setIsCreateOpen] = useState(false);
    const [viewingRecord, setViewingRecord] = useState<any>(null);
    const [deleteId, setDeleteId] = useState<string | null>(null);
    const [statusFilter, setStatusFilter] = useState('');
    const [facilityFilter, setFacilityFilter] = useState('');
    const [search, setSearch] = useState('');

    // For cascading selects in create form
    const [selectedFacilityId, setSelectedFacilityId] = useState('');
    const [selectedSystemId, setSelectedSystemId] = useState('');

    const { register, handleSubmit, reset, setValue } = useForm<MaintenanceForm>();

    const { data: recordsData, isLoading } = useQuery({
        queryKey: ['maintenance', statusFilter, facilityFilter],
        queryFn: () => {
            const params: any = {};
            if (statusFilter) params.status = statusFilter;
            if (facilityFilter) params.facilityId = facilityFilter;
            return maintenanceAPI.getAll(params);
        }
    });

    const { data: facilitiesData } = useQuery({
        queryKey: ['facilities'],
        queryFn: () => facilitiesAPI.getAll()
    });

    const { data: maintenanceTypesData } = useQuery({
        queryKey: ['maintenance-types'],
        queryFn: () => maintenanceTypesAPI.getAll()
    });

    const { data: systemsData } = useQuery({
        queryKey: ['systems', selectedFacilityId],
        queryFn: () => systemsAPI.getAll(selectedFacilityId),
        enabled: !!selectedFacilityId
    });

    const { data: partsData } = useQuery({
        queryKey: ['parts', selectedSystemId],
        queryFn: () => partsAPI.getAll({ systemId: selectedSystemId }),
        enabled: !!selectedSystemId
    });

    const createMutation = useMutation({
        mutationFn: (d: any) => maintenanceAPI.create(d),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['maintenance'] });
            queryClient.invalidateQueries({ queryKey: ['dashboard'] });
            toast.success('Bakım kaydı oluşturuldu');
            closeCreate();
        },
        onError: () => toast.error('Kayıt oluşturulamadı')
    });

    const reviewMutation = useMutation({
        mutationFn: ({ id, status, comment }: { id: string; status: 'APPROVED' | 'REJECTED'; comment?: string }) =>
            maintenanceAPI.review(id, status, comment),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['maintenance'] });
            queryClient.invalidateQueries({ queryKey: ['dashboard'] });
            toast.success('Güncellendi');
            setViewingRecord(null);
        },
        onError: () => toast.error('İşlem başarısız')
    });

    const deleteMutation = useMutation({
        mutationFn: (id: string) => maintenanceAPI.delete(id),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['maintenance'] });
            toast.success('Silindi');
            setDeleteId(null);
        },
        onError: () => toast.error('Silinemedi')
    });

    const closeCreate = () => {
        setIsCreateOpen(false);
        setSelectedFacilityId('');
        setSelectedSystemId('');
        reset();
    };

    const onSubmit = (d: MaintenanceForm) => {
        const payload: any = {
            partId: d.partId,
            performedDate: d.performedDate,
            workDescription: d.workDescription,
        };
        if (d.performedTime) payload.performedTime = d.performedTime;
        if (d.notes) payload.notes = d.notes;
        if (d.maintenanceTypeId) payload.maintenanceTypeId = d.maintenanceTypeId;
        createMutation.mutate(payload);
    };

    const records = (recordsData?.data || []).filter((r: any) => {
        if (!search) return true;
        const q = search.toLowerCase();
        return (
            r.workDescription?.toLowerCase().includes(q) ||
            r.part?.name?.toLowerCase().includes(q) ||
            r.part?.system?.name?.toLowerCase().includes(q) ||
            r.part?.system?.facility?.name?.toLowerCase().includes(q) ||
            r.performedBy?.name?.toLowerCase().includes(q)
        );
    });

    const facilities = facilitiesData?.data || [];
    const maintenanceTypes = maintenanceTypesData?.data || [];
    const systems = systemsData?.data || [];
    const parts = partsData?.data || [];

    const statusCounts = {
        all: recordsData?.data?.length || 0,
        PENDING: recordsData?.data?.filter((r: any) => r.status === 'PENDING').length || 0,
        APPROVED: recordsData?.data?.filter((r: any) => r.status === 'APPROVED').length || 0,
        REJECTED: recordsData?.data?.filter((r: any) => r.status === 'REJECTED').length || 0,
    };

    return (
        <div className="space-y-6">
            {/* Page Header */}
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div>
                    <div className="flex items-center gap-2">
                        <h1 className="page-title">Bakım Kayıtları</h1>
                        <HintButton hint="Yapılan tüm bakım işlemlerinin kayıtlarını buradan takip edebilirsiniz. Yeni bakım kaydı oluşturabilir, mevcut kayıtları filtreleyebilir ve yetkili kullanıcılar kayıtları onaylayabilir veya reddedebilir." />
                    </div>
                    <p className="page-subtitle">Bakım geçmişi ve onay süreçleri</p>
                </div>
                <motion.button
                    whileHover={{ scale: 1.02 }}
                    whileTap={{ scale: 0.98 }}
                    className="btn-primary"
                    onClick={() => setIsCreateOpen(true)}
                >
                    <Plus size={16} className="mr-2" /> Yeni Kayıt
                </motion.button>
            </div>

            {/* Filters Bar */}
            <div className="card p-4">
                <div className="flex flex-col md:flex-row gap-3">
                    <div className="relative flex-1">
                        <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-stone-400" />
                        <input
                            type="text"
                            value={search}
                            onChange={e => setSearch(e.target.value)}
                            placeholder="Parça, tesis veya açıklama ile ara..."
                            className="input pl-10"
                        />
                    </div>
                    <div className="flex gap-2">
                        <div className="relative">
                            <select
                                value={statusFilter}
                                onChange={e => setStatusFilter(e.target.value)}
                                className="select min-w-[160px]"
                            >
                                <option value="">Tüm Durumlar ({statusCounts.all})</option>
                                <option value="PENDING">Onay Bekliyor ({statusCounts.PENDING})</option>
                                <option value="APPROVED">Onaylı ({statusCounts.APPROVED})</option>
                                <option value="REJECTED">Reddedildi ({statusCounts.REJECTED})</option>
                            </select>
                        </div>
                        <select
                            value={facilityFilter}
                            onChange={e => setFacilityFilter(e.target.value)}
                            className="select min-w-[160px]"
                        >
                            <option value="">Tüm Tesisler</option>
                            {facilities.map((f: any) => (
                                <option key={f.id} value={f.id}>{f.name}</option>
                            ))}
                        </select>
                    </div>
                </div>
            </div>

            {/* Records */}
            {isLoading ? (
                <div className="card">
                    <div className="space-y-3 p-6">
                        {[1, 2, 3, 4, 5].map(i => (
                            <div key={i} className="flex items-center gap-4">
                                <div className="h-10 w-10 skeleton rounded-lg" />
                                <div className="flex-1 space-y-2">
                                    <div className="h-3.5 w-1/3 skeleton" />
                                    <div className="h-3 w-1/4 skeleton" />
                                </div>
                                <div className="h-6 w-20 skeleton rounded-full" />
                            </div>
                        ))}
                    </div>
                </div>
            ) : records.length === 0 ? (
                <div className="card flex flex-col items-center py-16">
                    <div className="p-4 rounded-xl bg-stone-50 dark:bg-zinc-700/50 mb-4">
                        <Wrench size={32} className="text-stone-300 dark:text-stone-500" />
                    </div>
                    <p className="text-base font-semibold text-stone-900 dark:text-white">Bakım kaydı bulunamadı</p>
                    <p className="text-sm text-stone-400 mt-1 mb-6">Yeni bir bakım kaydı oluşturarak başlayın</p>
                    <button className="btn-primary btn-sm" onClick={() => setIsCreateOpen(true)}>
                        <Plus size={14} className="mr-1.5" /> Yeni Kayıt Oluştur
                    </button>
                </div>
            ) : (
                <div className="card overflow-hidden">
                    <div className="overflow-x-auto">
                        <table className="w-full">
                            <thead>
                                <tr className="border-b border-stone-100 dark:border-zinc-700/60">
                                    <th className="text-left px-5 py-3.5 text-xs font-semibold text-stone-500 dark:text-stone-400 uppercase tracking-wider">Tarih</th>
                                    <th className="text-left px-5 py-3.5 text-xs font-semibold text-stone-500 dark:text-stone-400 uppercase tracking-wider">Tesis / Sistem</th>
                                    <th className="text-left px-5 py-3.5 text-xs font-semibold text-stone-500 dark:text-stone-400 uppercase tracking-wider">Parça</th>
                                    <th className="text-left px-5 py-3.5 text-xs font-semibold text-stone-500 dark:text-stone-400 uppercase tracking-wider">İşlem</th>
                                    <th className="text-left px-5 py-3.5 text-xs font-semibold text-stone-500 dark:text-stone-400 uppercase tracking-wider">Yapan</th>
                                    <th className="text-center px-5 py-3.5 text-xs font-semibold text-stone-500 dark:text-stone-400 uppercase tracking-wider">Durum</th>
                                    <th className="text-right px-5 py-3.5 text-xs font-semibold text-stone-500 dark:text-stone-400 uppercase tracking-wider"></th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-stone-50 dark:divide-zinc-700/30">
                                {records.map((record: any, i: number) => (
                                    <motion.tr
                                        key={record.id}
                                        initial={{ opacity: 0 }}
                                        animate={{ opacity: 1 }}
                                        transition={{ delay: i * 0.02 }}
                                        className="group hover:bg-stone-50/80 dark:hover:bg-zinc-700/20 transition-colors"
                                    >
                                        <td className="px-5 py-3.5 text-sm whitespace-nowrap">
                                            <div className="flex items-center gap-2 text-stone-900 dark:text-white">
                                                <Calendar size={14} className="text-stone-400" />
                                                {record.performedDate && format(new Date(record.performedDate), 'dd MMM yyyy', { locale: tr })}
                                            </div>
                                        </td>
                                        <td className="px-5 py-3.5">
                                            <div className="text-sm font-medium text-stone-900 dark:text-white">
                                                {record.part?.system?.facility?.name || '-'}
                                            </div>
                                            <div className="text-xs text-stone-400 mt-0.5">
                                                {record.part?.system?.name || '-'}
                                            </div>
                                        </td>
                                        <td className="px-5 py-3.5 text-sm font-medium text-stone-900 dark:text-white">
                                            {record.part?.name || '-'}
                                        </td>
                                        <td className="px-5 py-3.5 text-sm text-stone-500 dark:text-stone-400 max-w-[200px] truncate">
                                            {record.workDescription}
                                        </td>
                                        <td className="px-5 py-3.5">
                                            <div className="flex items-center gap-2 text-sm text-stone-500 dark:text-stone-400">
                                                <div className="w-6 h-6 rounded-full bg-stone-100 dark:bg-zinc-700/40 flex items-center justify-center text-[10px] font-bold text-primary-700 dark:text-primary-400">
                                                    {record.performedBy?.name?.charAt(0) || '?'}
                                                </div>
                                                {record.performedBy?.name || '-'}
                                            </div>
                                        </td>
                                        <td className="px-5 py-3.5 text-center">
                                            <span className={`badge ${STATUS_COLORS[record.status] || ''}`}>
                                                <span className={`w-1.5 h-1.5 rounded-full mr-1.5 ${STATUS_DOT[record.status] || 'bg-stone-400'}`} />
                                                {STATUS_LABELS[record.status] || record.status}
                                            </span>
                                        </td>
                                        <td className="px-5 py-3.5">
                                            <div className="flex justify-end gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
                                                <button
                                                    onClick={() => setViewingRecord(record)}
                                                    className="p-2 rounded-lg text-stone-400 hover:text-primary-700 hover:bg-stone-100 dark:hover:bg-zinc-700/40 transition-colors"
                                                    title="Detay"
                                                >
                                                    <Eye size={15} />
                                                </button>
                                                <button
                                                    onClick={() => setDeleteId(record.id)}
                                                    className="p-2 rounded-lg text-stone-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-500/10 transition-colors"
                                                    title="Sil"
                                                >
                                                    <Trash2 size={15} />
                                                </button>
                                            </div>
                                        </td>
                                    </motion.tr>
                                ))}
                            </tbody>
                        </table>
                    </div>

                    <div className="px-5 py-3 border-t border-stone-100 dark:border-zinc-700/60 flex items-center justify-between">
                        <p className="text-xs text-stone-400">
                            Toplam {records.length} kayıt
                        </p>
                    </div>
                </div>
            )}

            {/* Create Modal */}
            <Modal isOpen={isCreateOpen} onClose={closeCreate} title="Yeni Bakım Kaydı" size="lg">
                <form onSubmit={handleSubmit(onSubmit)} className="space-y-5">
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                        <div>
                            <label className="label">Tesis *</label>
                            <select
                                className="select"
                                value={selectedFacilityId}
                                onChange={e => { setSelectedFacilityId(e.target.value); setSelectedSystemId(''); setValue('partId', ''); }}
                            >
                                <option value="">Seçiniz</option>
                                {facilities.map((f: any) => <option key={f.id} value={f.id}>{f.name}</option>)}
                            </select>
                        </div>
                        <div>
                            <label className="label">Sistem *</label>
                            <select
                                className="select"
                                value={selectedSystemId}
                                onChange={e => { setSelectedSystemId(e.target.value); setValue('partId', ''); }}
                                disabled={!selectedFacilityId}
                            >
                                <option value="">Seçiniz</option>
                                {systems.map((s: any) => <option key={s.id} value={s.id}>{s.name}</option>)}
                            </select>
                        </div>
                        <div>
                            <label className="label">Parça *</label>
                            <select {...register('partId', { required: true })} className="select" disabled={!selectedSystemId}>
                                <option value="">Seçiniz</option>
                                {parts.map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}
                            </select>
                        </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                        <div>
                            <label className="label">Tarih *</label>
                            <input type="date" {...register('performedDate', { required: true })} className="input" />
                        </div>
                        <div>
                            <label className="label">Saat</label>
                            <input type="time" {...register('performedTime')} className="input" />
                        </div>
                        <div>
                            <label className="label">Bakım Tipi</label>
                            <select {...register('maintenanceTypeId')} className="select">
                                <option value="">Seçiniz</option>
                                {maintenanceTypes.map((t: any) => (
                                    <option key={t.id} value={t.id}>{t.name}</option>
                                ))}
                            </select>
                        </div>
                    </div>

                    <div>
                        <label className="label">Yapılan İş *</label>
                        <textarea {...register('workDescription', { required: true })} className="input" rows={3} placeholder="Yapılan işlemin detayları..." />
                    </div>

                    <div>
                        <label className="label">Notlar</label>
                        <textarea {...register('notes')} className="input" rows={2} placeholder="Ek notlar..." />
                    </div>

                    <div className="flex justify-end gap-3 pt-3 border-t border-stone-100 dark:border-zinc-700/50">
                        <button type="button" onClick={closeCreate} className="btn-secondary">İptal</button>
                        <button type="submit" disabled={createMutation.isPending} className="btn-primary">
                            {createMutation.isPending ? <Loader2 size={16} className="animate-spin mr-2" /> : null}
                            Kaydet
                        </button>
                    </div>
                </form>
            </Modal>

            {/* View / Review Modal */}
            <Modal isOpen={!!viewingRecord} onClose={() => setViewingRecord(null)} title="Bakım Detayı" size="lg">
                {viewingRecord && (
                    <div className="space-y-5">
                        {/* Status Banner */}
                        <div className={`flex items-center gap-2 px-4 py-3 rounded-xl ${
                            viewingRecord.status === 'APPROVED' ? 'bg-emerald-50 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-400' :
                            viewingRecord.status === 'REJECTED' ? 'bg-red-50 dark:bg-red-500/10 text-red-700 dark:text-red-400' :
                            'bg-amber-50 dark:bg-amber-500/10 text-amber-700 dark:text-amber-400'
                        }`}>
                            <span className={`w-2 h-2 rounded-full ${STATUS_DOT[viewingRecord.status]}`} />
                            <span className="text-sm font-medium">{STATUS_LABELS[viewingRecord.status] || viewingRecord.status}</span>
                        </div>

                        <div className="grid grid-cols-2 gap-x-6 gap-y-4">
                            <DetailField label="Tesis" value={viewingRecord.part?.system?.facility?.name} icon={FileText} />
                            <DetailField label="Sistem" value={viewingRecord.part?.system?.name} icon={Wrench} />
                            <DetailField label="Parça" value={viewingRecord.part?.name} icon={Wrench} />
                            <DetailField
                                label="Tarih"
                                value={
                                    viewingRecord.performedDate
                                        ? format(new Date(viewingRecord.performedDate), 'dd MMMM yyyy', { locale: tr }) +
                                          (viewingRecord.performedTime ? ` - ${viewingRecord.performedTime}` : '')
                                        : '-'
                                }
                                icon={Calendar}
                            />
                            <DetailField label="Yapan" value={viewingRecord.performedBy?.name} icon={User} />
                            <DetailField label="Bakım Tipi" value={viewingRecord.maintenanceType?.name} icon={Clock} />
                        </div>

                        <div>
                            <p className="text-xs font-semibold text-stone-500 dark:text-stone-400 uppercase tracking-wider mb-2">Yapılan İş</p>
                            <p className="text-sm bg-stone-50 dark:bg-zinc-700/40 rounded-xl p-4 leading-relaxed text-stone-700 dark:text-stone-300">{viewingRecord.workDescription}</p>
                        </div>

                        {viewingRecord.notes && (
                            <div>
                                <p className="text-xs font-semibold text-stone-500 dark:text-stone-400 uppercase tracking-wider mb-2">Notlar</p>
                                <p className="text-sm bg-stone-50 dark:bg-zinc-700/40 rounded-xl p-4 leading-relaxed text-stone-700 dark:text-stone-300">{viewingRecord.notes}</p>
                            </div>
                        )}

                        {viewingRecord.reviewComment && (
                            <div>
                                <p className="text-xs font-semibold text-stone-500 dark:text-stone-400 uppercase tracking-wider mb-2">İnceleme Notu</p>
                                <p className="text-sm bg-stone-50 dark:bg-zinc-700/40 rounded-xl p-4 leading-relaxed text-stone-700 dark:text-stone-300">{viewingRecord.reviewComment}</p>
                            </div>
                        )}

                        {/* Review buttons */}
                        {canApprove(user) && viewingRecord.status === 'PENDING' && (
                            <div className="flex gap-3 pt-4 border-t border-stone-100 dark:border-zinc-700/50">
                                <button
                                    onClick={() => reviewMutation.mutate({ id: viewingRecord.id, status: 'APPROVED' })}
                                    className="flex-1 btn-success"
                                    disabled={reviewMutation.isPending}
                                >
                                    <CheckCircle size={16} className="mr-2" /> Onayla
                                </button>
                                <button
                                    onClick={() => {
                                        const comment = prompt('Red sebebi:');
                                        if (comment !== null) {
                                            reviewMutation.mutate({ id: viewingRecord.id, status: 'REJECTED', comment });
                                        }
                                    }}
                                    className="flex-1 btn-secondary text-red-600 dark:text-red-400 border-red-200 dark:border-red-800/50 hover:bg-red-50 dark:hover:bg-red-500/10"
                                    disabled={reviewMutation.isPending}
                                >
                                    <XCircle size={16} className="mr-2" /> Reddet
                                </button>
                            </div>
                        )}
                    </div>
                )}
            </Modal>

            <ConfirmDialog
                isOpen={!!deleteId}
                onClose={() => setDeleteId(null)}
                onConfirm={() => deleteId && deleteMutation.mutate(deleteId)}
                title="Bakım Kaydı Sil"
                message="Bu kaydı silmek istediğinizden emin misiniz? Bu işlem geri alınamaz."
                confirmText="Sil"
                isDestructive
            />
        </div>
    );
}

function DetailField({ label, value, icon: Icon }: { label: string; value?: string; icon: any }) {
    return (
        <div className="flex items-start gap-2.5">
            <div className="p-1.5 rounded-lg bg-stone-50 dark:bg-zinc-700/40 mt-0.5">
                <Icon size={14} className="text-stone-400" />
            </div>
            <div>
                <p className="text-[11px] text-stone-400 dark:text-stone-500 uppercase tracking-wider font-medium">{label}</p>
                <p className="text-sm font-medium text-stone-900 dark:text-white mt-0.5">{value || '-'}</p>
            </div>
        </div>
    );
}
