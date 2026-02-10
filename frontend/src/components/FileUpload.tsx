import { useState, useRef } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { Upload, FileText, Image, Loader2, Trash2, Download } from 'lucide-react';
import { documentsAPI } from '../services/api';

interface FileUploadProps {
    maintenanceRecordId: string;
    documents?: any[];
    canUpload?: boolean;
    canDelete?: boolean;
}

export default function FileUpload({
    maintenanceRecordId,
    documents = [],
    canUpload = true,
    canDelete = true
}: FileUploadProps) {
    const [isDragging, setIsDragging] = useState(false);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const queryClient = useQueryClient();

    const uploadMutation = useMutation({
        mutationFn: (file: File) => documentsAPI.upload(maintenanceRecordId, file),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['equipment'] });
            queryClient.invalidateQueries({ queryKey: ['maintenance'] });
            toast.success('File uploaded successfully');
        },
        onError: (error: any) => {
            toast.error(error.response?.data?.error || 'Upload failed');
        }
    });

    const deleteMutation = useMutation({
        mutationFn: (documentId: string) => documentsAPI.delete(documentId),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['equipment'] });
            queryClient.invalidateQueries({ queryKey: ['maintenance'] });
            toast.success('File deleted');
        },
        onError: (error: any) => {
            toast.error(error.response?.data?.error || 'Delete failed');
        }
    });

    const handleDragOver = (e: React.DragEvent) => {
        e.preventDefault();
        setIsDragging(true);
    };

    const handleDragLeave = (e: React.DragEvent) => {
        e.preventDefault();
        setIsDragging(false);
    };

    const handleDrop = (e: React.DragEvent) => {
        e.preventDefault();
        setIsDragging(false);

        const files = e.dataTransfer.files;
        if (files.length > 0) {
            handleFileUpload(files[0]);
        }
    };

    const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
        const files = e.target.files;
        if (files && files.length > 0) {
            handleFileUpload(files[0]);
        }
        // Reset input
        if (fileInputRef.current) {
            fileInputRef.current.value = '';
        }
    };

    const handleFileUpload = (file: File) => {
        // Validate file size (10MB)
        if (file.size > 10 * 1024 * 1024) {
            toast.error('File size must be less than 10MB');
            return;
        }

        uploadMutation.mutate(file);
    };

    const getFileIcon = (fileType: string) => {
        if (fileType.startsWith('image/')) {
            return <Image className="w-5 h-5 text-blue-500" />;
        }
        return <FileText className="w-5 h-5 text-orange-500" />;
    };

    const formatFileSize = (bytes: number) => {
        if (bytes < 1024) return `${bytes} B`;
        if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
        return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    };

    return (
        <div className="space-y-4">
            {/* Upload area */}
            {canUpload && (
                <div
                    onDragOver={handleDragOver}
                    onDragLeave={handleDragLeave}
                    onDrop={handleDrop}
                    onClick={() => fileInputRef.current?.click()}
                    className={`
                        border-2 border-dashed rounded-lg p-6 text-center cursor-pointer transition-colors
                        ${isDragging
                            ? 'border-primary-500 bg-primary-50 dark:bg-primary-900/20'
                            : 'border-stone-300 dark:border-zinc-600 hover:border-primary-400'
                        }
                        ${uploadMutation.isPending ? 'pointer-events-none opacity-50' : ''}
                    `}
                >
                    <input
                        ref={fileInputRef}
                        type="file"
                        className="hidden"
                        onChange={handleFileSelect}
                        accept=".pdf,.doc,.docx,.xls,.xlsx,.jpg,.jpeg,.png,.gif,.webp"
                    />

                    {uploadMutation.isPending ? (
                        <div className="flex flex-col items-center">
                            <Loader2 className="w-8 h-8 text-primary-600 animate-spin mb-2" />
                            <p className="text-sm text-stone-500">Uploading...</p>
                        </div>
                    ) : (
                        <div className="flex flex-col items-center">
                            <Upload className="w-8 h-8 text-stone-400 mb-2" />
                            <p className="text-sm text-stone-600 dark:text-zinc-300">
                                <span className="font-medium text-primary-600">Click to upload</span> or drag and drop
                            </p>
                            <p className="text-xs text-stone-400 mt-1">
                                PDF, images, Word, Excel (max 10MB)
                            </p>
                        </div>
                    )}
                </div>
            )}

            {/* Documents list */}
            {documents.length > 0 && (
                <div className="space-y-2">
                    <h4 className="text-sm font-medium text-stone-700 dark:text-zinc-300">
                        Attached Documents ({documents.length})
                    </h4>
                    <div className="divide-y divide-stone-200 dark:divide-zinc-700 border border-stone-200 dark:border-zinc-700 rounded-lg">
                        {documents.map((doc: any) => (
                            <div key={doc.id} className="flex items-center justify-between p-3 hover:bg-stone-50 dark:hover:bg-zinc-700/50">
                                <div className="flex items-center gap-3 min-w-0">
                                    {getFileIcon(doc.fileType)}
                                    <div className="min-w-0">
                                        <p className="text-sm font-medium text-stone-900 dark:text-white truncate">
                                            {doc.fileName}
                                        </p>
                                        <p className="text-xs text-stone-500">
                                            {formatFileSize(doc.fileSize)}
                                        </p>
                                    </div>
                                </div>
                                <div className="flex items-center gap-1">
                                    <a
                                        href={`/api/documents/${doc.id}/download`}
                                        className="p-2 text-stone-400 hover:text-primary-600 hover:bg-stone-100 dark:hover:bg-zinc-700 rounded-lg"
                                        title="Download"
                                    >
                                        <Download className="w-4 h-4" />
                                    </a>
                                    {canDelete && (
                                        <button
                                            onClick={() => deleteMutation.mutate(doc.id)}
                                            disabled={deleteMutation.isPending}
                                            className="p-2 text-stone-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-900/30 rounded-lg"
                                            title="Delete"
                                        >
                                            {deleteMutation.isPending ? (
                                                <Loader2 className="w-4 h-4 animate-spin" />
                                            ) : (
                                                <Trash2 className="w-4 h-4" />
                                            )}
                                        </button>
                                    )}
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            )}
        </div>
    );
}
