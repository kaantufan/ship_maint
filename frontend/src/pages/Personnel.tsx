import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { personnelAPI, ranksAPI, facilitiesAPI } from '../services/api';
import {
    Users,
    Plus,
    Edit,
    Trash2,
    Loader2,
    Search,
    KeyRound,
    Shield,
    Building2
} from 'lucide-react';
import toast from 'react-hot-toast';
import HintButton from '../components/HintButton';
import Modal from '../components/Modal';
import ConfirmDialog from '../components/ConfirmDialog';
import { useForm } from 'react-hook-form';

interface PersonnelForm {
    name: string;
    email: string;
    rankId: string;
    facilityIds: string[];
}

export default function Personnel() {
    const queryClient = useQueryClient();
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [editing, setEditing] = useState<any>(null);
    const [deleteId, setDeleteId] = useState<string | null>(null);
    const [search, setSearch] = useState('');
    const [selectedFacilities, setSelectedFacilities] = useState<string[]>([]);

    const { register, handleSubmit, reset } = useForm<PersonnelForm>();

    const { data: personnelData, isLoading } = useQuery({
        queryKey: ['personnel'],
        queryFn: () => personnelAPI.getAll()
    });

    const { data: ranksData } = useQuery({
        queryKey: ['ranks'],
        queryFn: () => ranksAPI.getAll()
    });

    const { data: facilitiesData } = useQuery({
        queryKey: ['facilities'],
        queryFn: () => facilitiesAPI.getAll()
    });

    const createMutation = useMutation({
        mutationFn: (d: any) => personnelAPI.create(d),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['personnel'] });
            toast.success('Personel eklendi');
            closeModal();
        },
        onError: (err: any) => toast.error(err.response?.data?.error || 'Eklenemedi')
    });

    const updateMutation = useMutation({
        mutationFn: ({ id, data }: { id: string; data: any }) => personnelAPI.update(id, data),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['personnel'] });
            toast.success('Güncellendi');
            closeModal();
        },
        onError: () => toast.error('Güncellenemedi')
    });

    const deleteMutation = useMutation({
        mutationFn: (id: string) => personnelAPI.delete(id),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['personnel'] });
            toast.success('Silindi');
            setDeleteId(null);
        },
        onError: () => toast.error('Silinemedi')
    });

    const resetPasswordMutation = useMutation({
        mutationFn: (id: string) => personnelAPI.resetPassword(id),
        onSuccess: (data: any) => {
            toast.success(`Yeni şifre: ${data.data?.tempPassword || 'Gönderildi'}`, { duration: 10000 });
        },
        onError: () => toast.error('Şifre sıfırlanamadı')
    });

    const openModal = (person?: any) => {
        if (person) {
            setEditing(person);
            reset({
                name: person.name,
                email: person.email,
                rankId: person.rankId || '',
            });
            const fIds = (person.facilityAssignments || []).map((fa: any) => fa.facilityId || fa.facility?.id).filter(Boolean);
            setSelectedFacilities(fIds);
        } else {
            setEditing(null);
            reset({ name: '', email: '', rankId: '' });
            setSelectedFacilities([]);
        }
        setIsModalOpen(true);
    };

    const closeModal = () => {
        setIsModalOpen(false);
        setEditing(null);
        setSelectedFacilities([]);
        reset();
    };

    const onSubmit = (d: PersonnelForm) => {
        const payload = {
            name: d.name,
            email: d.email,
            rankId: d.rankId || undefined,
            facilityIds: selectedFacilities,
        };
        if (editing) updateMutation.mutate({ id: editing.id, data: payload });
        else createMutation.mutate(payload);
    };

    const toggleFacility = (fId: string) => {
        setSelectedFacilities(prev =>
            prev.includes(fId) ? prev.filter(id => id !== fId) : [...prev, fId]
        );
    };

    const personnel = (personnelData?.data || []).filter((p: any) => {
        if (!search) return true;
        const q = search.toLowerCase();
        return p.name?.toLowerCase().includes(q) || p.email?.toLowerCase().includes(q);
    });

    const ranks = ((ranksData?.data || []) as any[]).sort((a: any, b: any) => a.level - b.level);
    const facilities = facilitiesData?.data || [];

    const getRankName = (person: any) => {
        if (person.rank?.name) return person.rank.name;
        if (person.rankId) {
            const r = ranks.find((r: any) => r.id === person.rankId);
            return r?.name || '-';
        }
        return '-';
    };

    return (
        <div className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div>
                    <div className="flex items-center gap-2">
                        <h1 className="page-title">Personel Yönetimi</h1>
                        <HintButton hint="Sistem kullanıcılarını buradan yönetin. Her personele rütbe atayarak yetki seviyesini belirleyebilir, tesis atamalarıyla erişim kapsamını sınırlayabilirsiniz. Sadece Sistem Yöneticisi bu sayfaya erişebilir." />
                    </div>
                    <p className="page-subtitle">Kullanıcılar ve yetkilendirme</p>
                </div>
                <button className="btn-primary" onClick={() => openModal()}>
                    <Plus size={16} className="mr-2" /> Yeni Personel
                </button>
            </div>

            {/* Search */}
            <div className="relative max-w-md">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-stone-400" />
                <input type="text" value={search} onChange={e => setSearch(e.target.value)} placeholder="İsim veya email ile ara..." className="input pl-10" />
            </div>

            {/* List */}
            {isLoading ? (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {[1, 2, 3].map(i => (
                        <div key={i} className="h-48 skeleton rounded-xl" />
                    ))}
                </div>
            ) : personnel.length === 0 ? (
                <div className="card flex flex-col items-center py-16">
                    <div className="p-4 rounded-xl bg-stone-50 dark:bg-zinc-700/50 mb-4">
                        <Users size={32} className="text-stone-300 dark:text-stone-500" />
                    </div>
                    <p className="text-base font-semibold text-stone-900 dark:text-white">Personel bulunamadı</p>
                    <p className="text-sm text-stone-400 mt-1">Yeni personel ekleyerek başlayın</p>
                </div>
            ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {personnel.map((person: any) => (
                        <div key={person.id} className="card group hover:shadow-lg transition-all duration-200">
                            <div className="flex items-start justify-between">
                                <div className="flex items-center gap-3">
                                    <div className="w-10 h-10 rounded-full bg-primary-100 dark:bg-primary-900/30 flex items-center justify-center text-primary-700 dark:text-primary-300 font-bold text-sm">
                                        {person.name?.charAt(0)?.toUpperCase() || '?'}
                                    </div>
                                    <div>
                                        <h3 className="font-medium text-stone-900 dark:text-white">{person.name}</h3>
                                        <p className="text-sm text-stone-500">{person.email}</p>
                                    </div>
                                </div>
                                <div className="flex gap-1">
                                    <button onClick={() => openModal(person)} className="p-1.5 text-stone-400 hover:text-primary-700">
                                        <Edit className="w-4 h-4" />
                                    </button>
                                    <button onClick={() => setDeleteId(person.id)} className="p-1.5 text-stone-400 hover:text-red-600">
                                        <Trash2 className="w-4 h-4" />
                                    </button>
                                </div>
                            </div>

                            <div className="mt-3 space-y-2">
                                <div className="flex items-center gap-2">
                                    <Shield className="w-3.5 h-3.5 text-stone-400" />
                                    <span className="text-sm text-stone-600 dark:text-stone-400">{getRankName(person)}</span>
                                    {(person.rank?.canApprove) && (
                                        <span className="badge badge-success text-xs">Onay Yetkili</span>
                                    )}
                                </div>
                                <div className="flex items-center gap-2">
                                    <Building2 className="w-3.5 h-3.5 text-stone-400" />
                                    <div className="flex flex-wrap gap-1">
                                        {(person.facilityAssignments || []).length > 0 ?
                                            (person.facilityAssignments || []).slice(0, 3).map((fa: any) => (
                                                <span key={fa.facilityId || fa.facility?.id} className="badge badge-info text-xs">
                                                    {fa.facility?.name || 'Tesis'}
                                                </span>
                                            ))
                                            : <span className="text-xs text-stone-400">Atanmamış</span>
                                        }
                                        {(person.facilityAssignments || []).length > 3 && (
                                            <span className="text-xs text-stone-400">+{(person.facilityAssignments || []).length - 3}</span>
                                        )}
                                    </div>
                                </div>
                                <div className="flex items-center gap-2 text-xs text-stone-400">
                                    <span className={`badge ${person.role === 'SYSTEM_ADMIN' ? 'badge-danger' : 'badge-info'} text-xs`}>
                                        {person.role === 'SYSTEM_ADMIN' ? 'Admin' : 'Personel'}
                                    </span>
                                </div>
                            </div>

                            <div className="mt-3 pt-3 border-t border-stone-100 dark:border-zinc-700/50">
                                <button
                                    onClick={() => resetPasswordMutation.mutate(person.id)}
                                    className="text-xs text-stone-400 hover:text-primary-600 dark:hover:text-primary-400 flex items-center gap-1 transition-colors"
                                    disabled={resetPasswordMutation.isPending}
                                >
                                    <KeyRound className="w-3 h-3" /> Şifre Sıfırla
                                </button>
                            </div>
                        </div>
                    ))}
                </div>
            )}

            {/* Create/Edit Modal */}
            <Modal isOpen={isModalOpen} onClose={closeModal} title={editing ? 'Personel Düzenle' : 'Yeni Personel'} size="md">
                <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
                    <div>
                        <label className="label">Ad Soyad *</label>
                        <input {...register('name', { required: true })} className="input" placeholder="Ahmet Yılmaz" />
                    </div>
                    <div>
                        <label className="label">Email *</label>
                        <input type="email" {...register('email', { required: true })} className="input" placeholder="ahmet@example.com" />
                        {!editing && <p className="text-xs text-stone-400 mt-1">İlk giriş şifresi: password123</p>}
                    </div>
                    <div>
                        <label className="label">Rütbe</label>
                        <select {...register('rankId')} className="select">
                            <option value="">Seçiniz</option>
                            {ranks.map((r: any) => (
                                <option key={r.id} value={r.id}>
                                    {r.name} (Seviye {r.level}{r.canApprove ? ' ✓ Onay' : ''})
                                </option>
                            ))}
                        </select>
                    </div>
                    <div>
                        <label className="label">Tesis Atamaları</label>
                        <div className="grid grid-cols-2 gap-2 max-h-40 overflow-y-auto border rounded-lg p-3">
                            {facilities.map((f: any) => (
                                <label key={f.id} className="flex items-center gap-2 text-sm cursor-pointer hover:bg-stone-50 dark:hover:bg-zinc-700/50 p-1 rounded">
                                    <input
                                        type="checkbox"
                                        checked={selectedFacilities.includes(f.id)}
                                        onChange={() => toggleFacility(f.id)}
                                        className="rounded"
                                    />
                                    <span className="text-stone-700 dark:text-stone-300">{f.name}</span>
                                </label>
                            ))}
                            {facilities.length === 0 && <p className="text-xs text-stone-400 col-span-2">Henüz tesis eklenmemiş</p>}
                        </div>
                    </div>
                    <div className="flex justify-end gap-3 pt-2">
                        <button type="button" onClick={closeModal} className="btn-secondary">İptal</button>
                        <button type="submit" disabled={createMutation.isPending || updateMutation.isPending} className="btn-primary">
                            {(createMutation.isPending || updateMutation.isPending) ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : null}
                            {editing ? 'Güncelle' : 'Ekle'}
                        </button>
                    </div>
                </form>
            </Modal>

            <ConfirmDialog
                isOpen={!!deleteId}
                onClose={() => setDeleteId(null)}
                onConfirm={() => deleteId && deleteMutation.mutate(deleteId)}
                title="Personel Sil"
                message="Bu personeli silmek istediğinizden emin misiniz?"
                confirmText="Sil"
                isDestructive
            />
        </div>
    );
}
