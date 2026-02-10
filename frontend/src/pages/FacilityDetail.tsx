import { useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { facilitiesAPI, systemsAPI, partsAPI } from '../services/api';
import { useAuthStore, isAdmin } from '../store/authStore';
import {
    ArrowLeft,
    Building2,
    Plus,
    Edit,
    Trash2,
    ChevronDown,
    ChevronRight,
    Settings,
    Wrench
} from 'lucide-react';
import toast from 'react-hot-toast';
import Modal from '../components/Modal';
import ConfirmDialog from '../components/ConfirmDialog';
import HintButton from '../components/HintButton';
import { useForm } from 'react-hook-form';
import { format } from 'date-fns';

export default function FacilityDetail() {
    const { id } = useParams<{ id: string }>();
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const user = useAuthStore((state) => state.user);
    const canManage = isAdmin(user);

    // Expansion states
    const [expandedSystems, setExpandedSystems] = useState<Set<string>>(new Set());

    // Modal states
    const [systemModal, setSystemModal] = useState<{ isOpen: boolean; editing?: any }>({ isOpen: false });
    const [partModal, setPartModal] = useState<{ isOpen: boolean; editing?: any; systemId?: string }>({ isOpen: false });
    const [deleteDialog, setDeleteDialog] = useState<{ isOpen: boolean; type: string; id: string } | null>(null);

    // Form hooks
    const systemForm = useForm<{ name: string; description?: string }>();
    const partForm = useForm<{ name: string; partNumber?: string; description?: string; criticality?: string; maintenanceIntervalDays?: number; warningDaysBefore?: number }>();

    // Queries
    const { data: facility, isLoading, isError } = useQuery({
        queryKey: ['facility', id],
        queryFn: () => facilitiesAPI.getById(id!),
        enabled: !!id
    });

    // Mutations
    const systemMutations = {
        create: useMutation({
            mutationFn: (data: any) => systemsAPI.create({ ...data, facilityId: id }),
            onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['facility', id] }); toast.success('Sistem eklendi'); setSystemModal({ isOpen: false }); },
            onError: () => toast.error('Sistem eklenemedi')
        }),
        update: useMutation({
            mutationFn: ({ systemId, data }: { systemId: string; data: any }) => systemsAPI.update(systemId, data),
            onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['facility', id] }); toast.success('Sistem güncellendi'); setSystemModal({ isOpen: false }); },
            onError: () => toast.error('Sistem güncellenemedi')
        }),
        delete: useMutation({
            mutationFn: (systemId: string) => systemsAPI.delete(systemId),
            onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['facility', id] }); toast.success('Sistem silindi'); setDeleteDialog(null); },
            onError: () => toast.error('Sistem silinemedi')
        })
    };

    const partMutations = {
        create: useMutation({
            mutationFn: (data: any) => partsAPI.create(data),
            onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['facility', id] }); toast.success('Parça eklendi'); setPartModal({ isOpen: false }); },
            onError: () => toast.error('Parça eklenemedi')
        }),
        update: useMutation({
            mutationFn: ({ partId, data }: { partId: string; data: any }) => partsAPI.update(partId, data),
            onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['facility', id] }); toast.success('Parça güncellendi'); setPartModal({ isOpen: false }); },
            onError: () => toast.error('Parça güncellenemedi')
        }),
        delete: useMutation({
            mutationFn: (partId: string) => partsAPI.delete(partId),
            onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['facility', id] }); toast.success('Parça silindi'); setDeleteDialog(null); },
            onError: () => toast.error('Parça silinemedi')
        })
    };

    // Toggle functions
    const toggleSystem = (systemId: string) => {
        setExpandedSystems(prev => {
            const next = new Set(prev);
            if (next.has(systemId)) next.delete(systemId);
            else next.add(systemId);
            return next;
        });
    };

    // Modal handlers
    const openSystemModal = (system?: any) => {
        if (system) {
            systemForm.reset({ name: system.name, description: system.description || '' });
            setSystemModal({ isOpen: true, editing: system });
        } else {
            systemForm.reset({ name: '', description: '' });
            setSystemModal({ isOpen: true });
        }
    };

    const openPartModal = (systemId: string, part?: any) => {
        if (part) {
            partForm.reset(part);
            setPartModal({ isOpen: true, editing: part, systemId });
        } else {
            partForm.reset({ name: '', partNumber: '', description: '', criticality: 'MEDIUM', maintenanceIntervalDays: 90, warningDaysBefore: 7 });
            setPartModal({ isOpen: true, systemId });
        }
    };

    // Submit handlers
    const handleSystemSubmit = (data: any) => {
        if (systemModal.editing) {
            systemMutations.update.mutate({ systemId: systemModal.editing.id, data });
        } else {
            systemMutations.create.mutate(data);
        }
    };

    const handlePartSubmit = (data: any) => {
        if (partModal.editing) {
            partMutations.update.mutate({ partId: partModal.editing.id, data });
        } else {
            partMutations.create.mutate({ ...data, systemId: partModal.systemId });
        }
    };

    const handleDelete = () => {
        if (!deleteDialog) return;
        const { type, id } = deleteDialog;
        if (type === 'system') systemMutations.delete.mutate(id);
        else if (type === 'part') partMutations.delete.mutate(id);
    };

    if (isLoading) {
        return (
            <div className="space-y-6">
                <div className="flex items-center gap-4">
                    <div className="h-10 w-10 skeleton rounded-lg" />
                    <div className="space-y-2">
                        <div className="h-6 w-48 skeleton" />
                        <div className="h-4 w-32 skeleton" />
                    </div>
                </div>
                <div className="h-64 skeleton rounded-xl" />
            </div>
        );
    }

    if (!facility?.data) {
        return (
            <div className="flex flex-col items-center justify-center py-20">
                <div className="p-4 rounded-xl bg-stone-50 dark:bg-zinc-700/50 mb-4">
                    <Building2 size={32} className="text-stone-300 dark:text-stone-500" />
                </div>
                <p className="text-base font-semibold text-stone-900 dark:text-white">{isError ? 'Tesis verileri yüklenmedi' : 'Tesis bulunamadı'}</p>
                <button onClick={() => navigate('/facilities')} className="btn-primary mt-6">
                    Tesislere Dön
                </button>
            </div>
        );
    }

    const f = facility.data;

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="flex items-center gap-4">
                <button onClick={() => navigate('/facilities')} className="p-2 rounded-lg hover:bg-stone-100 dark:hover:bg-zinc-700/50 transition-colors">
                    <ArrowLeft size={20} />
                </button>
                <div className="flex items-center gap-3">
                    <div className="w-12 h-12 rounded-lg bg-stone-100 dark:bg-zinc-700/40 flex items-center justify-center">
                        <Building2 size={24} className="text-primary-600 dark:text-primary-400" />
                    </div>
                    <div>
                        <h1 className="page-title">{f.name}</h1>
                        <p className="page-subtitle">
                            {f.facilityType?.name || 'Genel'}
                            {f.identifier && ` • ${f.identifier}`}
                            {f.flag && ` • ${f.flag}`}
                        </p>
                    </div>
                </div>
            </div>

            {/* Systems - 2 level hierarchy: System → Part */}
            <div className="card overflow-hidden">
                <div className="px-5 py-4 border-b border-stone-100 dark:border-zinc-700/60 flex items-center justify-between">
                    <h2 className="font-semibold text-stone-900 dark:text-white flex items-center gap-2">
                        <Settings size={18} />
                        Sistemler ({f.systems?.length || 0})
                        <HintButton hint="Tesise ait teknik sistemleri (Ana Makine, Jeneratör vb.) ve her sistemin parçalarını buradan yönetirsiniz. Parçalara bakım aralığı ve kritiklik seviyesi tanımlayarak otomatik bakım takibi başlatabilirsiniz." />
                    </h2>
                    {canManage && (
                        <button onClick={() => openSystemModal()} className="btn-primary btn-sm">
                            <Plus className="w-4 h-4 mr-1" />
                            Sistem Ekle
                        </button>
                    )}
                </div>

                <div className="divide-y divide-stone-50 dark:divide-zinc-700/30">
                    {(!f.systems || f.systems.length === 0) ? (
                        <div className="flex flex-col items-center py-12">
                            <div className="p-3 rounded-lg bg-stone-50 dark:bg-zinc-700/50 mb-3">
                                <Settings size={24} className="text-stone-300 dark:text-stone-500" />
                            </div>
                            <p className="text-sm font-medium text-stone-900 dark:text-white">Henüz sistem eklenmedi</p>
                        </div>
                    ) : (
                        f.systems.map((system: any) => (
                            <div key={system.id} className="px-5 py-4">
                                {/* System Row */}
                                <div className="flex items-center justify-between">
                                    <button
                                        onClick={() => toggleSystem(system.id)}
                                        className="flex items-center gap-2 text-left flex-1 group"
                                    >
                                        {expandedSystems.has(system.id) ? (
                                            <ChevronDown size={18} className="text-stone-400 group-hover:text-primary-500 transition-colors" />
                                        ) : (
                                            <ChevronRight size={18} className="text-stone-400 group-hover:text-primary-500 transition-colors" />
                                        )}
                                        <span className="font-medium text-stone-900 dark:text-white">{system.name}</span>
                                        <span className="text-xs text-stone-400 bg-stone-100 dark:bg-zinc-700/50 px-2 py-0.5 rounded-full">({system.parts?.length || 0} parça)</span>
                                    </button>
                                    {canManage && (
                                        <div className="flex gap-1">
                                            <button onClick={() => openPartModal(system.id)} className="p-1.5 rounded-lg text-stone-400 hover:text-primary-600 hover:bg-primary-50 dark:hover:bg-primary-500/10 transition-colors" title="Parça Ekle">
                                                <Plus size={16} />
                                            </button>
                                            <button onClick={() => openSystemModal(system)} className="p-1.5 rounded-lg text-stone-400 hover:text-stone-600 hover:bg-stone-100 dark:hover:bg-zinc-700/50 transition-colors" title="Düzenle">
                                                <Edit size={16} />
                                            </button>
                                            <button onClick={() => setDeleteDialog({ isOpen: true, type: 'system', id: system.id })} className="p-1.5 rounded-lg text-stone-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-500/10 transition-colors" title="Sil">
                                                <Trash2 size={16} />
                                            </button>
                                        </div>
                                    )}
                                </div>

                                {/* Parts (expanded) - directly under system */}
                                {expandedSystems.has(system.id) && system.parts && (
                                    <div className="mt-3 ml-7 space-y-1">
                                        {system.parts.length === 0 ? (
                                            <p className="text-sm text-stone-400 py-2">Henüz parça eklenmedi</p>
                                        ) : (
                                            system.parts.map((part: any) => (
                                                <div key={part.id} className="flex items-center justify-between py-2 px-3 bg-stone-50 dark:bg-zinc-700/50 rounded">
                                                    <div className="flex items-center gap-2">
                                                        <Wrench className="w-4 h-4 text-green-600" />
                                                        <span className={`w-2 h-2 rounded-full ${
                                                            part.criticality === 'CRITICAL' ? 'bg-purple-600' :
                                                            part.criticality === 'HIGH' ? 'bg-red-500' :
                                                            part.criticality === 'MEDIUM' ? 'bg-yellow-500' :
                                                                'bg-green-500'
                                                            }`} />
                                                        <span className="text-sm text-stone-900 dark:text-white">{part.name}</span>
                                                        {part.partNumber && (
                                                            <span className="text-xs text-stone-400">#{part.partNumber}</span>
                                                        )}
                                                        {part.nextMaintenanceDate && (
                                                            <span className="text-xs text-stone-500">
                                                                Sonraki: {format(new Date(part.nextMaintenanceDate), 'd MMM yyyy')}
                                                            </span>
                                                        )}
                                                    </div>
                                                    {canManage && (
                                                        <div className="flex gap-1">
                                                            <button onClick={() => openPartModal(system.id, part)} className="text-stone-400 hover:text-stone-600">
                                                                <Edit className="w-3 h-3" />
                                                            </button>
                                                            <button onClick={() => setDeleteDialog({ isOpen: true, type: 'part', id: part.id })} className="text-stone-400 hover:text-red-600">
                                                                <Trash2 className="w-3 h-3" />
                                                            </button>
                                                        </div>
                                                    )}
                                                </div>
                                            ))
                                        )}
                                    </div>
                                )}
                            </div>
                        ))
                    )}
                </div>
            </div>

            {/* System Modal */}
            <Modal isOpen={systemModal.isOpen} onClose={() => setSystemModal({ isOpen: false })} title={systemModal.editing ? 'Sistem Düzenle' : 'Yeni Sistem'}>
                <form onSubmit={systemForm.handleSubmit(handleSystemSubmit)} className="space-y-4">
                    <div>
                        <label className="label">Sistem Adı *</label>
                        <input {...systemForm.register('name', { required: true })} className="input" placeholder="Ana Motor Sistemi" />
                    </div>
                    <div>
                        <label className="label">Açıklama</label>
                        <textarea {...systemForm.register('description')} className="input" rows={3} />
                    </div>
                    <div className="flex justify-end gap-3 pt-4">
                        <button type="button" onClick={() => setSystemModal({ isOpen: false })} className="btn-secondary">İptal</button>
                        <button type="submit" className="btn-primary">{systemModal.editing ? 'Güncelle' : 'Ekle'}</button>
                    </div>
                </form>
            </Modal>

            {/* Part Modal */}
            <Modal isOpen={partModal.isOpen} onClose={() => setPartModal({ isOpen: false })} title={partModal.editing ? 'Parça Düzenle' : 'Yeni Parça'}>
                <form onSubmit={partForm.handleSubmit(handlePartSubmit)} className="space-y-4">
                    <div>
                        <label className="label">Parça Adı *</label>
                        <input {...partForm.register('name', { required: true })} className="input" placeholder="Silindir Kapağı" />
                    </div>
                    <div className="grid grid-cols-2 gap-4">
                        <div>
                            <label className="label">Parça Numarası</label>
                            <input {...partForm.register('partNumber')} className="input" />
                        </div>
                        <div>
                            <label className="label">Kritiklik</label>
                            <select {...partForm.register('criticality')} className="input">
                                <option value="LOW">Düşük</option>
                                <option value="MEDIUM">Orta</option>
                                <option value="HIGH">Yüksek</option>
                                <option value="CRITICAL">Kritik</option>
                            </select>
                        </div>
                    </div>
                    <div className="grid grid-cols-2 gap-4">
                        <div>
                            <label className="label">Bakım Aralığı (gün)</label>
                            <input type="number" {...partForm.register('maintenanceIntervalDays', { valueAsNumber: true })} className="input" />
                        </div>
                        <div>
                            <label className="label">Uyarı Günü</label>
                            <input type="number" {...partForm.register('warningDaysBefore', { valueAsNumber: true })} className="input" />
                        </div>
                    </div>
                    <div>
                        <label className="label">Açıklama</label>
                        <textarea {...partForm.register('description')} className="input" rows={2} />
                    </div>
                    <div className="flex justify-end gap-3 pt-4">
                        <button type="button" onClick={() => setPartModal({ isOpen: false })} className="btn-secondary">İptal</button>
                        <button type="submit" className="btn-primary">{partModal.editing ? 'Güncelle' : 'Ekle'}</button>
                    </div>
                </form>
            </Modal>

            {/* Delete Confirmation */}
            <ConfirmDialog
                isOpen={!!deleteDialog}
                onClose={() => setDeleteDialog(null)}
                onConfirm={handleDelete}
                title="Öğeyi Sil"
                message="Bu öğeyi silmek istediğinizden emin misiniz? Alt öğeler de silinecektir."
                confirmText="Sil"
                isDestructive
            />
        </div>
    );
}
