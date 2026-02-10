import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { facilityTypesAPI, ranksAPI, maintenanceTypesAPI } from '../services/api';
import {
    Plus,
    Edit,
    Trash2,
    Loader2,
    Building2,
    Shield,
    Wrench
} from 'lucide-react';
import HintButton from '../components/HintButton';
import toast from 'react-hot-toast';
import Modal from '../components/Modal';
import ConfirmDialog from '../components/ConfirmDialog';
import { useForm } from 'react-hook-form';

type ActiveTab = 'facilityTypes' | 'ranks' | 'maintenanceTypes';

export default function SettingsPage() {
    const [activeTab, setActiveTab] = useState<ActiveTab>('facilityTypes');

    const tabs = [
        { id: 'facilityTypes' as ActiveTab, label: 'Tesis Tipleri', icon: Building2 },
        { id: 'ranks' as ActiveTab, label: 'Rütbeler', icon: Shield },
        { id: 'maintenanceTypes' as ActiveTab, label: 'Bakım Tipleri', icon: Wrench },
    ];

    return (
        <div className="space-y-6">
            <div>
                <div className="flex items-center gap-2">
                    <h1 className="page-title">Ayarlar</h1>
                    <HintButton hint="Sistem genelinde kullanılan temel tanımlamaları buradan yapılandırın." />
                </div>
                <p className="page-subtitle">Sistem yapılandırma ve tanımlama</p>
            </div>

            {/* Tabs */}
            <div className="flex gap-1 bg-stone-100 dark:bg-zinc-800 rounded-lg p-1 border border-stone-200/60 dark:border-zinc-700/40">
                {tabs.map(tab => (
                    <button
                        key={tab.id}
                        onClick={() => setActiveTab(tab.id)}
                        className={`flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-medium transition-all flex-1 justify-center ${
                            activeTab === tab.id
                                ? 'bg-white dark:bg-zinc-700 text-stone-900 dark:text-white shadow-sm ring-1 ring-stone-200/60 dark:ring-zinc-600/30'
                                : 'text-stone-500 hover:text-stone-700 dark:hover:text-stone-300'
                        }`}
                    >
                        <tab.icon size={16} />
                        {tab.label}
                    </button>
                ))}
            </div>

            {/* Tab Content */}
            {activeTab === 'facilityTypes' && <FacilityTypesTab />}
            {activeTab === 'ranks' && <RanksTab />}
            {activeTab === 'maintenanceTypes' && <MaintenanceTypesTab />}
        </div>
    );
}

// ==========================================
// FACILITY TYPES TAB
// ==========================================
function FacilityTypesTab() {
    const queryClient = useQueryClient();
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [editing, setEditing] = useState<any>(null);
    const [deleteId, setDeleteId] = useState<string | null>(null);
    const { register, handleSubmit, reset } = useForm<{ name: string; description?: string }>();

    const { data, isLoading } = useQuery({
        queryKey: ['facility-types'],
        queryFn: () => facilityTypesAPI.getAll()
    });

    const createMutation = useMutation({
        mutationFn: (d: { name: string; description?: string }) => facilityTypesAPI.create(d),
        onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['facility-types'] }); toast.success('Eklendi'); close(); },
        onError: () => toast.error('Eklenemedi')
    });

    const updateMutation = useMutation({
        mutationFn: ({ id, data }: { id: string; data: any }) => facilityTypesAPI.update(id, data),
        onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['facility-types'] }); toast.success('Güncellendi'); close(); },
        onError: () => toast.error('Güncellenemedi')
    });

    const deleteMutation = useMutation({
        mutationFn: (id: string) => facilityTypesAPI.delete(id),
        onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['facility-types'] }); toast.success('Silindi'); setDeleteId(null); },
        onError: () => toast.error('Silinemedi')
    });

    const open = (item?: any) => {
        if (item) { setEditing(item); reset({ name: item.name, description: item.description || '' }); }
        else { setEditing(null); reset({ name: '', description: '' }); }
        setIsModalOpen(true);
    };
    const close = () => { setIsModalOpen(false); setEditing(null); reset(); };

    const onSubmit = (d: { name: string; description?: string }) => {
        if (editing) updateMutation.mutate({ id: editing.id, data: d });
        else createMutation.mutate(d);
    };

    const items = data?.data || [];

    return (
        <>
            <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                    <p className="text-sm text-stone-500">{items.length} tesis tipi tanımlı</p>
                    <HintButton hint="Gemi, Atölye, Tesis gibi tesis kategorileri tanımlayın. Bu tipler yeni tesis oluştururken seçenek olarak sunulur." />
                </div>
                <button className="btn-primary btn-sm" onClick={() => open()}>
                    <Plus className="w-4 h-4 mr-1" /> Yeni Tip
                </button>
            </div>

            {isLoading ? (
                <div className="flex justify-center py-8"><Loader2 className="w-6 h-6 animate-spin text-primary-700" /></div>
            ) : (
                <div className="card overflow-hidden">
                    <table className="w-full">
                        <thead>
                            <tr className="bg-stone-50 dark:bg-zinc-800 border-b">
                                <th className="text-left px-4 py-3 text-sm font-medium text-stone-500">Ad</th>
                                <th className="text-left px-4 py-3 text-sm font-medium text-stone-500">Açıklama</th>
                                <th className="text-right px-4 py-3 text-sm font-medium text-stone-500">İşlemler</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y">
                            {items.map((item: any) => (
                                <tr key={item.id} className="hover:bg-stone-50 dark:hover:bg-zinc-700/50">
                                    <td className="px-4 py-3 font-medium text-stone-900 dark:text-white">{item.name}</td>
                                    <td className="px-4 py-3 text-sm text-stone-500">{item.description || '-'}</td>
                                    <td className="px-4 py-3">
                                        <div className="flex justify-end gap-2">
                                            <button onClick={() => open(item)} className="p-1.5 text-stone-400 hover:text-primary-700"><Edit className="w-4 h-4" /></button>
                                            <button onClick={() => setDeleteId(item.id)} className="p-1.5 text-stone-400 hover:text-red-600"><Trash2 className="w-4 h-4" /></button>
                                        </div>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}

            <Modal isOpen={isModalOpen} onClose={close} title={editing ? 'Tip Düzenle' : 'Yeni Tesis Tipi'} size="sm">
                <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
                    <div>
                        <label className="label">Ad *</label>
                        <input {...register('name', { required: true })} className="input" placeholder="Gemi, Workshop, vb." />
                    </div>
                    <div>
                        <label className="label">Açıklama</label>
                        <input {...register('description')} className="input" />
                    </div>
                    <div className="flex justify-end gap-3 pt-2">
                        <button type="button" onClick={close} className="btn-secondary">İptal</button>
                        <button type="submit" className="btn-primary">{editing ? 'Güncelle' : 'Ekle'}</button>
                    </div>
                </form>
            </Modal>

            <ConfirmDialog isOpen={!!deleteId} onClose={() => setDeleteId(null)} onConfirm={() => deleteId && deleteMutation.mutate(deleteId)} title="Tesis Tipi Sil" message="Bu tipi silmek istediğinizden emin misiniz?" confirmText="Sil" isDestructive />
        </>
    );
}

// ==========================================
// RANKS TAB
// ==========================================
function RanksTab() {
    const queryClient = useQueryClient();
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [editing, setEditing] = useState<any>(null);
    const [deleteId, setDeleteId] = useState<string | null>(null);
    const { register, handleSubmit, reset } = useForm<{ name: string; level: number; canApprove: boolean }>();

    const { data, isLoading } = useQuery({
        queryKey: ['ranks'],
        queryFn: () => ranksAPI.getAll()
    });

    const createMutation = useMutation({
        mutationFn: (d: { name: string; level: number; canApprove?: boolean }) => ranksAPI.create(d),
        onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['ranks'] }); toast.success('Eklendi'); close(); },
        onError: () => toast.error('Eklenemedi')
    });

    const updateMutation = useMutation({
        mutationFn: ({ id, data }: { id: string; data: any }) => ranksAPI.update(id, data),
        onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['ranks'] }); toast.success('Güncellendi'); close(); },
        onError: () => toast.error('Güncellenemedi')
    });

    const deleteMutation = useMutation({
        mutationFn: (id: string) => ranksAPI.delete(id),
        onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['ranks'] }); toast.success('Silindi'); setDeleteId(null); },
        onError: () => toast.error('Silinemedi')
    });

    const open = (item?: any) => {
        if (item) { setEditing(item); reset({ name: item.name, level: item.level, canApprove: item.canApprove }); }
        else { setEditing(null); reset({ name: '', level: 1, canApprove: false }); }
        setIsModalOpen(true);
    };
    const close = () => { setIsModalOpen(false); setEditing(null); reset(); };

    const onSubmit = (d: { name: string; level: number; canApprove: boolean }) => {
        const payload = { ...d, level: Number(d.level) };
        if (editing) updateMutation.mutate({ id: editing.id, data: payload });
        else createMutation.mutate(payload);
    };

    const items = (data?.data || []).sort((a: any, b: any) => a.level - b.level);

    return (
        <>
            <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                    <p className="text-sm text-stone-500">{items.length} rütbe tanımlı</p>
                    <HintButton hint="Personel rütbelerini ve yetki seviyelerini tanımlayın. 'Onay yetkisi' aktif olan rütbeler bakım kayıtlarını onaylayabilir." />
                </div>
                <button className="btn-primary btn-sm" onClick={() => open()}>
                    <Plus className="w-4 h-4 mr-1" /> Yeni Rütbe
                </button>
            </div>

            {isLoading ? (
                <div className="flex justify-center py-8"><Loader2 className="w-6 h-6 animate-spin text-primary-700" /></div>
            ) : (
                <div className="card overflow-hidden">
                    <table className="w-full">
                        <thead>
                            <tr className="bg-stone-50 dark:bg-zinc-800 border-b">
                                <th className="text-left px-4 py-3 text-sm font-medium text-stone-500">Ad</th>
                                <th className="text-center px-4 py-3 text-sm font-medium text-stone-500">Seviye</th>
                                <th className="text-center px-4 py-3 text-sm font-medium text-stone-500">Onay Yetkisi</th>
                                <th className="text-right px-4 py-3 text-sm font-medium text-stone-500">İşlemler</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y">
                            {items.map((item: any) => (
                                <tr key={item.id} className="hover:bg-stone-50 dark:hover:bg-zinc-700/50">
                                    <td className="px-4 py-3 font-medium text-stone-900 dark:text-white">{item.name}</td>
                                    <td className="px-4 py-3 text-center text-sm text-stone-500">{item.level}</td>
                                    <td className="px-4 py-3 text-center">
                                        <span className={`badge ${item.canApprove ? 'badge-success' : 'badge-danger'}`}>
                                            {item.canApprove ? 'Evet' : 'Hayır'}
                                        </span>
                                    </td>
                                    <td className="px-4 py-3">
                                        <div className="flex justify-end gap-2">
                                            <button onClick={() => open(item)} className="p-1.5 text-stone-400 hover:text-primary-700"><Edit className="w-4 h-4" /></button>
                                            <button onClick={() => setDeleteId(item.id)} className="p-1.5 text-stone-400 hover:text-red-600"><Trash2 className="w-4 h-4" /></button>
                                        </div>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}

            <Modal isOpen={isModalOpen} onClose={close} title={editing ? 'Rütbe Düzenle' : 'Yeni Rütbe'} size="sm">
                <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
                    <div>
                        <label className="label">Ad *</label>
                        <input {...register('name', { required: true })} className="input" placeholder="Baş Mühendis" />
                    </div>
                    <div>
                        <label className="label">Seviye *</label>
                        <input type="number" {...register('level', { required: true, valueAsNumber: true })} className="input" min={1} max={100} />
                        <p className="text-xs text-stone-400 mt-1">Düşük sayı = yüksek yetki</p>
                    </div>
                    <div className="flex items-center gap-2">
                        <input type="checkbox" {...register('canApprove')} id="canApprove" className="rounded" />
                        <label htmlFor="canApprove" className="text-sm text-stone-700 dark:text-stone-300">Bakım kayıtlarını onaylayabilir</label>
                    </div>
                    <div className="flex justify-end gap-3 pt-2">
                        <button type="button" onClick={close} className="btn-secondary">İptal</button>
                        <button type="submit" className="btn-primary">{editing ? 'Güncelle' : 'Ekle'}</button>
                    </div>
                </form>
            </Modal>

            <ConfirmDialog isOpen={!!deleteId} onClose={() => setDeleteId(null)} onConfirm={() => deleteId && deleteMutation.mutate(deleteId)} title="Rütbe Sil" message="Bu rütbeyi silmek istediğinizden emin misiniz?" confirmText="Sil" isDestructive />
        </>
    );
}

// ==========================================
// MAINTENANCE TYPES TAB
// ==========================================
function MaintenanceTypesTab() {
    const queryClient = useQueryClient();
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [editing, setEditing] = useState<any>(null);
    const [deleteId, setDeleteId] = useState<string | null>(null);
    const { register, handleSubmit, reset } = useForm<{ name: string; description?: string; color?: string }>();

    const { data, isLoading } = useQuery({
        queryKey: ['maintenance-types'],
        queryFn: () => maintenanceTypesAPI.getAll()
    });

    const createMutation = useMutation({
        mutationFn: (d: { name: string; description?: string; color?: string }) => maintenanceTypesAPI.create(d),
        onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['maintenance-types'] }); toast.success('Eklendi'); close(); },
        onError: () => toast.error('Eklenemedi')
    });

    const updateMutation = useMutation({
        mutationFn: ({ id, data }: { id: string; data: any }) => maintenanceTypesAPI.update(id, data),
        onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['maintenance-types'] }); toast.success('Güncellendi'); close(); },
        onError: () => toast.error('Güncellenemedi')
    });

    const deleteMutation = useMutation({
        mutationFn: (id: string) => maintenanceTypesAPI.delete(id),
        onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['maintenance-types'] }); toast.success('Silindi'); setDeleteId(null); },
        onError: () => toast.error('Silinemedi')
    });

    const open = (item?: any) => {
        if (item) { setEditing(item); reset({ name: item.name, description: item.description || '', color: item.color || '#3B82F6' }); }
        else { setEditing(null); reset({ name: '', description: '', color: '#3B82F6' }); }
        setIsModalOpen(true);
    };
    const close = () => { setIsModalOpen(false); setEditing(null); reset(); };

    const onSubmit = (d: { name: string; description?: string; color?: string }) => {
        if (editing) updateMutation.mutate({ id: editing.id, data: d });
        else createMutation.mutate(d);
    };

    const items = data?.data || [];

    return (
        <>
            <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                    <p className="text-sm text-stone-500">{items.length} bakım tipi tanımlı</p>
                    <HintButton hint="Periyodik Bakım, Arıza Giderme, Revizyon gibi bakım kategorilerini tanımlayın. Bakım kaydı oluştururken bu tipler seçilebilir." />
                </div>
                <button className="btn-primary btn-sm" onClick={() => open()}>
                    <Plus className="w-4 h-4 mr-1" /> Yeni Bakım Tipi
                </button>
            </div>

            {isLoading ? (
                <div className="flex justify-center py-8"><Loader2 className="w-6 h-6 animate-spin text-primary-700" /></div>
            ) : (
                <div className="card overflow-hidden">
                    <table className="w-full">
                        <thead>
                            <tr className="bg-stone-50 dark:bg-zinc-800 border-b">
                                <th className="text-left px-4 py-3 text-sm font-medium text-stone-500">Ad</th>
                                <th className="text-left px-4 py-3 text-sm font-medium text-stone-500">Açıklama</th>
                                <th className="text-center px-4 py-3 text-sm font-medium text-stone-500">Renk</th>
                                <th className="text-right px-4 py-3 text-sm font-medium text-stone-500">İşlemler</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y">
                            {items.map((item: any) => (
                                <tr key={item.id} className="hover:bg-stone-50 dark:hover:bg-zinc-700/50">
                                    <td className="px-4 py-3 font-medium text-stone-900 dark:text-white">{item.name}</td>
                                    <td className="px-4 py-3 text-sm text-stone-500">{item.description || '-'}</td>
                                    <td className="px-4 py-3 text-center">
                                        <span className="inline-block w-5 h-5 rounded-full border" style={{ backgroundColor: item.color || '#3B82F6' }} />
                                    </td>
                                    <td className="px-4 py-3">
                                        <div className="flex justify-end gap-2">
                                            <button onClick={() => open(item)} className="p-1.5 text-stone-400 hover:text-primary-700"><Edit className="w-4 h-4" /></button>
                                            <button onClick={() => setDeleteId(item.id)} className="p-1.5 text-stone-400 hover:text-red-600"><Trash2 className="w-4 h-4" /></button>
                                        </div>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}

            <Modal isOpen={isModalOpen} onClose={close} title={editing ? 'Bakım Tipi Düzenle' : 'Yeni Bakım Tipi'} size="sm">
                <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
                    <div>
                        <label className="label">Ad *</label>
                        <input {...register('name', { required: true })} className="input" placeholder="Periyodik Bakım" />
                    </div>
                    <div>
                        <label className="label">Açıklama</label>
                        <input {...register('description')} className="input" />
                    </div>
                    <div>
                        <label className="label">Renk</label>
                        <div className="flex items-center gap-2">
                            <input type="color" {...register('color')} className="w-10 h-10 rounded cursor-pointer" />
                            <span className="text-sm text-stone-500">Bakım takviminde kullanılır</span>
                        </div>
                    </div>
                    <div className="flex justify-end gap-3 pt-2">
                        <button type="button" onClick={close} className="btn-secondary">İptal</button>
                        <button type="submit" className="btn-primary">{editing ? 'Güncelle' : 'Ekle'}</button>
                    </div>
                </form>
            </Modal>

            <ConfirmDialog isOpen={!!deleteId} onClose={() => setDeleteId(null)} onConfirm={() => deleteId && deleteMutation.mutate(deleteId)} title="Bakım Tipi Sil" message="Bu bakım tipini silmek istediğinizden emin misiniz?" confirmText="Sil" isDestructive />
        </>
    );
}
