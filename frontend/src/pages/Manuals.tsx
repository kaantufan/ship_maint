import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { manualsAPI, facilitiesAPI } from '../services/api';
import {
    Download,
    Trash2,
    Loader2,
    FileText,
    Search,
    Upload
} from 'lucide-react';
import toast from 'react-hot-toast';
import HintButton from '../components/HintButton';
import Modal from '../components/Modal';
import ConfirmDialog from '../components/ConfirmDialog';
import { useForm } from 'react-hook-form';
import { format } from 'date-fns';
import { tr } from 'date-fns/locale';

const CATEGORY_OPTIONS = [
    { value: '', label: 'Tümü' },
    { value: 'TECHNICAL_MANUAL', label: 'Teknik Kılavuz' },
    { value: 'USER_GUIDE', label: 'Kullanım Kılavuzu' },
    { value: 'GENERAL', label: 'Genel' },
];

const CATEGORY_LABELS: Record<string, string> = {
    TECHNICAL_MANUAL: 'Teknik Kılavuz',
    USER_GUIDE: 'Kullanım Kılavuzu',
    GENERAL: 'Genel',
};

interface ManualForm {
    title: string;
    description: string;
    category: string;
    facilityId: string;
    systemId: string;
}

export default function Manuals() {
    const queryClient = useQueryClient();
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [deleteId, setDeleteId] = useState<string | null>(null);
    const [search, setSearch] = useState('');
    const [categoryFilter, setCategoryFilter] = useState('');
    const [facilityFilter, setFacilityFilter] = useState('');
    const [selectedFile, setSelectedFile] = useState<File | null>(null);

    const { register, handleSubmit, reset, watch } = useForm<ManualForm>();
    const watchFacilityId = watch('facilityId');

    const { data: manualsData, isLoading } = useQuery({
        queryKey: ['manuals', categoryFilter, facilityFilter],
        queryFn: () => {
            const params: any = {};
            if (categoryFilter) params.category = categoryFilter;
            if (facilityFilter) params.facilityId = facilityFilter;
            return manualsAPI.getAll(params);
        }
    });

    const { data: facilitiesData } = useQuery({
        queryKey: ['facilities'],
        queryFn: () => facilitiesAPI.getAll()
    });

    const uploadMutation = useMutation({
        mutationFn: (formData: FormData) => manualsAPI.upload(formData),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['manuals'] });
            toast.success('Kılavuz yüklendi');
            closeModal();
        },
        onError: () => toast.error('Yükleme başarısız')
    });

    const deleteMutation = useMutation({
        mutationFn: (id: string) => manualsAPI.delete(id),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['manuals'] });
            toast.success('Silindi');
            setDeleteId(null);
        },
        onError: () => toast.error('Silinemedi')
    });

    const closeModal = () => {
        setIsModalOpen(false);
        setSelectedFile(null);
        reset();
    };

    const onSubmit = (d: ManualForm) => {
        if (!selectedFile) {
            toast.error('Lütfen bir dosya seçin');
            return;
        }
        const formData = new FormData();
        formData.append('file', selectedFile);
        formData.append('title', d.title);
        if (d.description) formData.append('description', d.description);
        formData.append('category', d.category || 'GENERAL');
        if (d.facilityId) formData.append('facilityId', d.facilityId);
        if (d.systemId) formData.append('systemId', d.systemId);
        uploadMutation.mutate(formData);
    };

    const manuals = (manualsData?.data || []).filter((m: any) =>
        !search || m.title?.toLowerCase().includes(search.toLowerCase()) || m.description?.toLowerCase().includes(search.toLowerCase())
    );

    const facilities = facilitiesData?.data || [];

    const getFileIcon = (fileName: string) => {
        const ext = fileName?.split('.').pop()?.toLowerCase();
        if (['pdf'].includes(ext || '')) return '📄';
        if (['doc', 'docx'].includes(ext || '')) return '📝';
        if (['xls', 'xlsx'].includes(ext || '')) return '📊';
        if (['jpg', 'jpeg', 'png', 'gif'].includes(ext || '')) return '🖼️';
        return '📎';
    };

    const formatFileSize = (bytes: number) => {
        if (!bytes) return '-';
        if (bytes < 1024) return bytes + ' B';
        if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(0) + ' KB';
        return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
    };

    return (
        <div className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div>
                    <div className="flex items-center gap-2">
                        <h1 className="page-title">Kılavuzlar</h1>
                        <HintButton hint="Teknik dokümanları, kullanım kılavuzlarını ve sertifikaları buradan yükleyip yönetirsiniz. Dokümanları kategoriye, tesise ve sisteme göre filtreleyebilirsiniz." />
                    </div>
                    <p className="page-subtitle">Teknik dokümanlar ve kullanım kılavuzları</p>
                </div>
                <button className="btn-primary" onClick={() => setIsModalOpen(true)}>
                    <Upload size={16} className="mr-2" /> Kılavuz Yükle
                </button>
            </div>

            {/* Filters */}
            <div className="flex flex-wrap gap-3">
                <div className="relative flex-1 min-w-[200px]">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-stone-400" />
                    <input
                        type="text"
                        value={search}
                        onChange={e => setSearch(e.target.value)}
                        placeholder="Kılavuz ara..."
                        className="input pl-10"
                    />
                </div>
                <select value={categoryFilter} onChange={e => setCategoryFilter(e.target.value)} className="select min-w-[160px]">
                    {CATEGORY_OPTIONS.map(o => (
                        <option key={o.value} value={o.value}>{o.label}</option>
                    ))}
                </select>
                <select value={facilityFilter} onChange={e => setFacilityFilter(e.target.value)} className="select min-w-[160px]">
                    <option value="">Tüm Tesisler</option>
                    {facilities.map((f: any) => (
                        <option key={f.id} value={f.id}>{f.name}</option>
                    ))}
                </select>
            </div>

            {/* Manuals Grid */}
            {isLoading ? (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {[1, 2, 3].map(i => (
                        <div key={i} className="h-44 skeleton rounded-xl" />
                    ))}
                </div>
            ) : manuals.length === 0 ? (
                <div className="card flex flex-col items-center py-16">
                    <div className="p-4 rounded-xl bg-stone-50 dark:bg-zinc-700/50 mb-4">
                        <FileText size={32} className="text-stone-300 dark:text-stone-500" />
                    </div>
                    <p className="text-base font-semibold text-stone-900 dark:text-white">Henüz kılavuz yüklenmemiş</p>
                    <p className="text-sm text-stone-400 mt-1">Bir kılavuz yükleyerek başlayın</p>
                </div>
            ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {manuals.map((manual: any) => (
                        <div key={manual.id} className="card hover:shadow-lg transition-all duration-200 group">
                            <div className="flex items-start gap-3">
                                <span className="text-2xl">{getFileIcon(manual.fileName)}</span>
                                <div className="flex-1 min-w-0">
                                    <h3 className="font-medium text-stone-900 dark:text-white truncate">{manual.title}</h3>
                                    {manual.description && (
                                        <p className="text-sm text-stone-500 mt-0.5 line-clamp-2">{manual.description}</p>
                                    )}
                                </div>
                            </div>
                            <div className="mt-3 flex flex-wrap gap-1.5">
                                <span className="badge badge-info text-xs">
                                    {CATEGORY_LABELS[manual.category] || manual.category}
                                </span>
                                {manual.facility && (
                                    <span className="badge badge-warning text-xs">{manual.facility.name}</span>
                                )}
                                {manual.system && (
                                    <span className="badge text-xs">{manual.system.name}</span>
                                )}
                            </div>
                            <div className="mt-3 flex items-center justify-between text-xs text-stone-400">
                                <span>{manual.fileName} · {formatFileSize(manual.fileSize)}</span>
                                <span>{manual.createdAt && format(new Date(manual.createdAt), 'dd MMM yyyy', { locale: tr })}</span>
                            </div>
                            <div className="mt-3 flex justify-end gap-2 border-t pt-3">
                                <a
                                    href={manualsAPI.getDownloadUrl(manual.id)}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="btn-secondary btn-sm"
                                >
                                    <Download className="w-3.5 h-3.5 mr-1" /> İndir
                                </a>
                                <button
                                    onClick={() => setDeleteId(manual.id)}
                                    className="btn-sm text-red-600 hover:bg-red-50 dark:hover:bg-red-900/20"
                                >
                                    <Trash2 className="w-3.5 h-3.5" />
                                </button>
                            </div>
                        </div>
                    ))}
                </div>
            )}

            {/* Upload Modal */}
            <Modal isOpen={isModalOpen} onClose={closeModal} title="Kılavuz Yükle" size="md">
                <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
                    <div>
                        <label className="label">Başlık *</label>
                        <input {...register('title', { required: true })} className="input" placeholder="Motor Teknik Kılavuzu" />
                    </div>
                    <div>
                        <label className="label">Açıklama</label>
                        <textarea {...register('description')} className="input" rows={2} placeholder="Kılavuz hakkında kısa bilgi..." />
                    </div>
                    <div>
                        <label className="label">Kategori</label>
                        <select {...register('category')} className="select">
                            <option value="GENERAL">Genel</option>
                            <option value="TECHNICAL_MANUAL">Teknik Kılavuz</option>
                            <option value="USER_GUIDE">Kullanım Kılavuzu</option>
                        </select>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                        <div>
                            <label className="label">Tesis</label>
                            <select {...register('facilityId')} className="select">
                                <option value="">Genel (Tesise bağlı değil)</option>
                                {facilities.map((f: any) => (
                                    <option key={f.id} value={f.id}>{f.name}</option>
                                ))}
                            </select>
                        </div>
                        <div>
                            <label className="label">Sistem</label>
                            <select {...register('systemId')} className="select" disabled={!watchFacilityId}>
                                <option value="">Seçiniz</option>
                            </select>
                            <p className="text-xs text-stone-400 mt-0.5">Önce tesis seçin</p>
                        </div>
                    </div>
                    <div>
                        <label className="label">Dosya *</label>
                        <div className="border-2 border-dashed border-stone-300 dark:border-zinc-600 rounded-lg p-4 text-center">
                            {selectedFile ? (
                                <div className="flex items-center justify-center gap-2">
                                    <FileText className="w-5 h-5 text-primary-700" />
                                    <span className="text-sm font-medium">{selectedFile.name}</span>
                                    <span className="text-xs text-stone-400">({formatFileSize(selectedFile.size)})</span>
                                    <button type="button" onClick={() => setSelectedFile(null)} className="text-red-400 hover:text-red-600 ml-2">✕</button>
                                </div>
                            ) : (
                                <label className="cursor-pointer">
                                    <Upload className="w-8 h-8 text-stone-400 mx-auto mb-2" />
                                    <p className="text-sm text-stone-500">Dosya seçmek için tıklayın</p>
                                    <p className="text-xs text-stone-400 mt-1">PDF, DOC, XLS, JPG vb. (max 50MB)</p>
                                    <input type="file" className="hidden" onChange={e => setSelectedFile(e.target.files?.[0] || null)} />
                                </label>
                            )}
                        </div>
                    </div>
                    <div className="flex justify-end gap-3 pt-2">
                        <button type="button" onClick={closeModal} className="btn-secondary">İptal</button>
                        <button type="submit" disabled={uploadMutation.isPending} className="btn-primary">
                            {uploadMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : <Upload className="w-4 h-4 mr-2" />}
                            Yükle
                        </button>
                    </div>
                </form>
            </Modal>

            <ConfirmDialog
                isOpen={!!deleteId}
                onClose={() => setDeleteId(null)}
                onConfirm={() => deleteId && deleteMutation.mutate(deleteId)}
                title="Kılavuz Sil"
                message="Bu kılavuzu silmek istediğinizden emin misiniz?"
                confirmText="Sil"
                isDestructive
            />
        </div>
    );
}
