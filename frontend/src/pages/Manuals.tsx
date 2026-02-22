import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { manualsAPI, facilitiesAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import {
    Download,
    Trash2,
    Loader2,
    FileText,
    Upload
} from 'lucide-react';
import toast from 'react-hot-toast';
import HintButton from '../components/HintButton';
import SearchInput from '../components/SearchInput';
import { useTerminology } from '../hooks/useTerminology';
import Modal from '../components/Modal';
import ConfirmDialog from '../components/ConfirmDialog';
import { useForm } from 'react-hook-form';
import { format } from 'date-fns';
import { enUS } from 'date-fns/locale';

const CATEGORY_OPTIONS = [
    { value: '', label: 'All' },
    { value: 'TECHNICAL_MANUAL', label: 'Technical Manual' },
    { value: 'USER_GUIDE', label: 'User Guide' },
    { value: 'GENERAL', label: 'General' },
];

const CATEGORY_LABELS: Record<string, string> = {
    TECHNICAL_MANUAL: 'Technical Manual',
    USER_GUIDE: 'User Guide',
    GENERAL: 'General',
};

interface ManualForm {
    title: string;
    description: string;
    category: string;
    facilityId: string;
    systemId: string;
}

export default function Manuals() {
    const t = useTerminology();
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
        queryKey: queryKeys.manuals.all(categoryFilter, facilityFilter),
        queryFn: () => {
            const params: any = {};
            if (categoryFilter) params.category = categoryFilter;
            if (facilityFilter) params.facilityId = facilityFilter;
            return manualsAPI.getAll(params);
        }
    });

    const { data: facilitiesData } = useQuery({
        queryKey: queryKeys.facilities.all(),
        queryFn: () => facilitiesAPI.getAll()
    });

    const uploadMutation = useMutation({
        mutationFn: (formData: FormData) => manualsAPI.upload(formData),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.manuals.all() });
            toast.success('Manual uploaded');
            closeModal();
        },
        onError: () => toast.error('Upload failed')
    });

    const deleteMutation = useMutation({
        mutationFn: (id: string) => manualsAPI.delete(id),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.manuals.all() });
            toast.success('Deleted');
            setDeleteId(null);
        },
        onError: () => toast.error('Could not delete')
    });

    const closeModal = () => {
        setIsModalOpen(false);
        setSelectedFile(null);
        reset();
    };

    const onSubmit = (d: ManualForm) => {
        if (!selectedFile) {
            toast.error('Please select a file');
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
                        <h1 className="page-title">Manuals</h1>
                        <HintButton hint={`Upload and manage technical documents, user guides, and certificates here. You can filter documents by category, ${t.facility.toLowerCase()}, and ${t.system.toLowerCase()}.`} />
                    </div>
                    <p className="page-subtitle">Technical documents and user guides</p>
                </div>
                <button className="btn-primary" onClick={() => setIsModalOpen(true)}>
                    <Upload size={16} className="mr-2" /> Upload Manual
                </button>
            </div>

            {/* Filters */}
            <div className="flex flex-wrap gap-3">
                <SearchInput value={search} onChange={setSearch} placeholder="Search manuals..." className="flex-1 min-w-[200px]" />
                <select value={categoryFilter} onChange={e => setCategoryFilter(e.target.value)} className="select min-w-[160px]">
                    {CATEGORY_OPTIONS.map(o => (
                        <option key={o.value} value={o.value}>{o.label}</option>
                    ))}
                </select>
                <select value={facilityFilter} onChange={e => setFacilityFilter(e.target.value)} className="select min-w-[160px]">
                    <option value="">All {t.facilities}</option>
                    {facilities.map((f: any) => (
                        <option key={f.id} value={f.id}>{f.name}</option>
                    ))}
                </select>
            </div>

            {/* Manuals Grid */}
            {isLoading ? (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {[1, 2, 3].map(i => (
                        <div key={i} className="h-44 skeleton rounded-lg" />
                    ))}
                </div>
            ) : manuals.length === 0 ? (
                <div className="card flex flex-col items-center py-16">
                    <div className="p-4 rounded-lg bg-n-panel-alt mb-4 border border-n-border">
                        <FileText size={32} className="text-n-muted" />
                    </div>
                    <p className="text-base font-semibold text-n-text">No manuals uploaded yet</p>
                    <p className="text-sm text-n-muted mt-1">Start by uploading a manual</p>
                </div>
            ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {manuals.map((manual: any) => (
                        <div key={manual.id} className="card hover:shadow-panel-hover transition-all duration-200 ease-maritime group">
                            <div className="flex items-start gap-3">
                                <span className="text-2xl">{getFileIcon(manual.fileName)}</span>
                                <div className="flex-1 min-w-0">
                                    <h3 className="font-medium text-n-text truncate">{manual.title}</h3>
                                    {manual.description && (
                                        <p className="text-sm text-n-muted mt-0.5 line-clamp-2">{manual.description}</p>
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
                            <div className="mt-3 flex items-center justify-between text-xs text-n-muted">
                                <span>{manual.fileName} · {formatFileSize(manual.fileSize)}</span>
                                <span>{manual.createdAt && format(new Date(manual.createdAt), 'dd MMM yyyy', { locale: enUS })}</span>
                            </div>
                            <div className="mt-3 flex justify-end gap-2 border-t border-n-border pt-3">
                                <a
                                    href={manualsAPI.getDownloadUrl(manual.id)}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="btn-secondary btn-sm"
                                >
                                    <Download className="w-3.5 h-3.5 mr-1" /> Download
                                </a>
                                <button
                                    onClick={() => setDeleteId(manual.id)}
                                    className="btn-sm text-n-crit hover:bg-n-crit/10 rounded-lg transition-colors duration-200 ease-maritime"
                                >
                                    <Trash2 className="w-3.5 h-3.5" />
                                </button>
                            </div>
                        </div>
                    ))}
                </div>
            )}

            {/* Upload Modal */}
            <Modal isOpen={isModalOpen} onClose={closeModal} title="Upload Manual" size="md">
                <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
                    <div>
                        <label className="label">Title *</label>
                        <input {...register('title', { required: true })} className="input" placeholder="Engine Technical Manual" />
                    </div>
                    <div>
                        <label className="label">Description</label>
                        <textarea {...register('description')} className="input" rows={2} placeholder="Brief info about the manual..." />
                    </div>
                    <div>
                        <label className="label">Category</label>
                        <select {...register('category')} className="select">
                            <option value="GENERAL">General</option>
                            <option value="TECHNICAL_MANUAL">Technical Manual</option>
                            <option value="USER_GUIDE">User Guide</option>
                        </select>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                        <div>
                            <label className="label">{t.facility}</label>
                            <select {...register('facilityId')} className="select">
                                <option value="">General (not tied to a {t.facility})</option>
                                {facilities.map((f: any) => (
                                    <option key={f.id} value={f.id}>{f.name}</option>
                                ))}
                            </select>
                        </div>
                        <div>
                            <label className="label">{t.system}</label>
                            <select {...register('systemId')} className="select" disabled={!watchFacilityId}>
                                <option value="">Select</option>
                            </select>
                            <p className="text-xs text-n-muted mt-0.5">Select a {t.facility.toLowerCase()} first</p>
                        </div>
                    </div>
                    <div>
                        <label className="label">File *</label>
                        <div className="border-2 border-dashed border-n-border rounded-lg p-4 text-center">
                            {selectedFile ? (
                                <div className="flex items-center justify-center gap-2">
                                    <FileText className="w-5 h-5 text-n-accent" />
                                    <span className="text-sm font-medium text-n-text">{selectedFile.name}</span>
                                    <span className="text-xs text-n-muted">({formatFileSize(selectedFile.size)})</span>
                                    <button type="button" onClick={() => setSelectedFile(null)} className="text-n-crit hover:text-n-crit/80 ml-2 transition-colors duration-200 ease-maritime">✕</button>
                                </div>
                            ) : (
                                <label className="cursor-pointer">
                                    <Upload className="w-8 h-8 text-n-muted mx-auto mb-2" />
                                    <p className="text-sm text-n-muted">Click to select a file</p>
                                    <p className="text-xs text-n-muted mt-1">PDF, DOC, XLS, JPG vb. (max 50MB)</p>
                                    <input type="file" className="hidden" onChange={e => setSelectedFile(e.target.files?.[0] || null)} />
                                </label>
                            )}
                        </div>
                    </div>
                    <div className="flex justify-end gap-3 pt-2">
                        <button type="button" onClick={closeModal} className="btn-secondary">Cancel</button>
                        <button type="submit" disabled={uploadMutation.isPending} className="btn-primary">
                            {uploadMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : <Upload className="w-4 h-4 mr-2" />}
                            Upload
                        </button>
                    </div>
                </form>
            </Modal>

            <ConfirmDialog
                isOpen={!!deleteId}
                onClose={() => setDeleteId(null)}
                onConfirm={() => deleteId && deleteMutation.mutate(deleteId)}
                title="Delete Manual"
                message="Are you sure you want to delete this manual?"
                confirmText="Delete"
                isDestructive
            />
        </div>
    );
}
