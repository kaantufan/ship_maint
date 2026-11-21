import { useState, useRef, useCallback, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { motion, AnimatePresence } from 'framer-motion';
import {
    Camera,
    ImageSquare as ImagePlus,
    X,
    MagnifyingGlassPlus as ZoomIn,
    Trash as Trash2,
    CircleNotch as Loader2,
    UploadSimple as Upload,
} from '@phosphor-icons/react';
import { maintenanceAPI } from '../services/api';
import CameraCapture from './CameraCapture';
import toast from 'react-hot-toast';

interface PhotoUploaderProps {
    /** Maintenance record ID */
    recordId: string;
    /** Maximum photos allowed */
    maxPhotos?: number;
    /** Whether the component is read-only */
    disabled?: boolean;
}

interface PhotoRecord {
    id: string;
    fileName: string;
    caption?: string;
    url: string;
    createdAt: string;
}

export default function PhotoUploader({
    recordId,
    maxPhotos = 5,
    disabled = false,
}: PhotoUploaderProps) {
    const { t } = useTranslation();
    const queryClient = useQueryClient();
    const [uploading, setUploading] = useState(false);
    const [previewUrl, setPreviewUrl] = useState<string | null>(null);
    const [isCameraOpen, setIsCameraOpen] = useState(false);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const cameraInputRef = useRef<HTMLInputElement>(null);

    // Full-screen preview closes with Escape (keyboard users cannot click the backdrop).
    useEffect(() => {
        if (!previewUrl) return undefined;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') setPreviewUrl(null);
        };
        document.addEventListener('keydown', onKeyDown);
        return () => document.removeEventListener('keydown', onKeyDown);
    }, [previewUrl]);

    const queryKey = useMemo(
        () => ['maintenance', recordId, 'photos'] as const,
        [recordId]
    );

    const { data: photosData, isLoading } = useQuery({
        queryKey,
        queryFn: () => maintenanceAPI.getPhotos(recordId),
        enabled: !!recordId,
    });

    const deleteMutation = useMutation({
        mutationFn: (photoId: string) => maintenanceAPI.deletePhoto(recordId, photoId),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey });
            toast.success('Photo deleted');
        },
        onError: () => toast.error('Failed to delete photo'),
    });

    const photos: PhotoRecord[] = photosData?.data || [];
    const canAddMore = photos.length < maxPhotos && !disabled;

    const handleFiles = useCallback(async (files: FileList | null) => {
        if (!files || files.length === 0) return;

        const validFiles: File[] = [];
        const allowedTypes = ['image/jpeg', 'image/png', 'image/webp'];

        for (const file of Array.from(files)) {
            if (!allowedTypes.includes(file.type)) {
                toast.error(t('photos.invalidType', { name: file.name }));
                continue;
            }
            if (file.size > 10 * 1024 * 1024) {
                toast.error(`${file.name}: Too large. Maximum 10MB.`);
                continue;
            }
            validFiles.push(file);
        }

        const remaining = maxPhotos - photos.length;
        if (validFiles.length > remaining) {
            toast.error(`Can only add ${remaining} more photo(s)`);
            validFiles.splice(remaining);
        }

        if (validFiles.length === 0) return;

        setUploading(true);
        try {
            await maintenanceAPI.uploadPhotos(recordId, validFiles);
            queryClient.invalidateQueries({ queryKey });
            toast.success(`${validFiles.length} photo(s) uploaded`);
        } catch {
            toast.error('Failed to upload photos');
        } finally {
            setUploading(false);
        }
    }, [recordId, photos.length, maxPhotos, queryClient, queryKey, t]);

    const handleCameraCapture = useCallback(async (file: File) => {
        setIsCameraOpen(false);
        setUploading(true);
        try {
            await maintenanceAPI.uploadPhotos(recordId, [file]);
            queryClient.invalidateQueries({ queryKey });
            toast.success('Photo captured and uploaded');
        } catch {
            toast.error('Failed to upload captured photo');
        } finally {
            setUploading(false);
        }
    }, [recordId, queryClient, queryKey]);

    return (
        <div className="space-y-3">
            {/* Header */}
            <div className="flex items-center justify-between">
                <label className="text-sm font-medium text-n-text-sub">
                    {t('maintenance.photos')}
                </label>
                <span className="text-xs text-n-muted">
                    {photos.length}/{maxPhotos}
                </span>
            </div>

            {/* Hidden file inputs */}
            <input
                ref={cameraInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                capture="environment"
                className="hidden"
                onChange={e => { handleFiles(e.target.files); e.target.value = ''; }}
            />
            <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                multiple
                className="hidden"
                onChange={e => { handleFiles(e.target.files); e.target.value = ''; }}
            />

            {/* Photo Grid */}
            {isLoading ? (
                <div className="flex items-center justify-center py-8">
                    <Loader2 className="w-6 h-6 text-n-accent animate-spin" />
                </div>
            ) : (
                <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                    <AnimatePresence mode="popLayout">
                        {photos.map((photo) => (
                            <motion.div
                                key={photo.id}
                                layout
                                initial={{ opacity: 0, scale: 0.8 }}
                                animate={{ opacity: 1, scale: 1 }}
                                exit={{ opacity: 0, scale: 0.6 }}
                                className="relative aspect-square rounded-lg overflow-hidden group cursor-pointer border-2 border-n-border"
                            >
                                <img
                                    src={photo.url}
                                    alt={photo.fileName}
                                    className="w-full h-full object-cover"
                                    onClick={() => setPreviewUrl(photo.url)}
                                />
                                {/* Overlay */}
                                <div className="absolute inset-0 bg-black/0 group-hover:bg-black/40 transition-colors duration-200 flex items-center justify-center gap-2 opacity-0 group-hover:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100">
                                    <button
                                        type="button"
                                        onClick={(e) => { e.stopPropagation(); setPreviewUrl(photo.url); }}
                                        aria-label={`${t('common.preview')}: ${photo.fileName}`}
                                        className="p-3 bg-white/90 rounded-full"
                                    >
                                        <ZoomIn className="w-4 h-4 text-n-text" />
                                    </button>
                                    {!disabled && (
                                        <button
                                            type="button"
                                            onClick={(e) => { e.stopPropagation(); deleteMutation.mutate(photo.id); }}
                                            aria-label={`${t('common.delete')}: ${photo.fileName}`}
                                            className="p-3 bg-n-crit/90 rounded-full"
                                            disabled={deleteMutation.isPending}
                                        >
                                            <Trash2 className="w-4 h-4 text-[rgb(var(--n-on-crit))]" />
                                        </button>
                                    )}
                                </div>
                            </motion.div>
                        ))}
                    </AnimatePresence>

                    {/* Upload buttons */}
                    {canAddMore && (
                        <>
                            <motion.button
                                type="button"
                                onClick={() => setIsCameraOpen(true)}
                                disabled={uploading}
                                className="aspect-square rounded-lg border-2 border-dashed border-n-border bg-n-panel-alt hover:bg-n-panel-alt/80 flex flex-col items-center justify-center gap-1 transition-colors duration-200 disabled:opacity-50"
                                whileTap={{ scale: 0.95 }}
                            >
                                {uploading ? (
                                    <Loader2 className="w-6 h-6 text-n-accent animate-spin" />
                                ) : (
                                    <>
                                        <Camera className="w-6 h-6 text-n-accent" />
                                        <span className="text-[10px] font-medium text-n-accent">{t('photos.camera')}</span>
                                    </>
                                )}
                            </motion.button>
                            <motion.button
                                type="button"
                                onClick={() => fileInputRef.current?.click()}
                                disabled={uploading}
                                className="aspect-square rounded-lg border-2 border-dashed border-n-border bg-n-panel-alt hover:bg-n-panel-alt/80 flex flex-col items-center justify-center gap-1 transition-colors duration-200 disabled:opacity-50"
                                whileTap={{ scale: 0.95 }}
                            >
                                <ImagePlus className="w-6 h-6 text-n-muted" />
                                <span className="text-[10px] font-medium text-n-muted">{t('photos.gallery')}</span>
                            </motion.button>
                        </>
                    )}
                </div>
            )}

            {/* Upload progress indicator */}
            {uploading && (
                <div className="flex items-center gap-2 text-xs text-n-accent">
                    <Upload className="w-3.5 h-3.5" />
                    <span>{t('workOrders.documents.uploading')}</span>
                </div>
            )}

            {/* Full-screen preview */}
            <AnimatePresence>
                {previewUrl && (
                    <motion.div
                        className="fixed inset-0 z-[100] bg-black/90 flex items-center justify-center p-4"
                        role="dialog"
                        aria-modal="true"
                        aria-label={t('common.preview')}
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        onClick={() => setPreviewUrl(null)}
                    >
                        <motion.img
                            src={previewUrl}
                            alt={t('common.preview')}
                            className="max-w-full max-h-full object-contain rounded-lg"
                            initial={{ scale: 0.8, opacity: 0 }}
                            animate={{ scale: 1, opacity: 1 }}
                            exit={{ scale: 0.8, opacity: 0 }}
                        />
                        <button
                            type="button"
                            aria-label={t('common.close')}
                            className="absolute top-4 right-4 p-3 bg-white/20 rounded-full text-white hover:bg-white/30 transition-colors duration-200"
                            onClick={() => setPreviewUrl(null)}
                        >
                            <X className="w-6 h-6" />
                        </button>
                    </motion.div>
                )}
            </AnimatePresence>

            {/* Live Camera Capture */}
            <CameraCapture
                isOpen={isCameraOpen}
                onCapture={handleCameraCapture}
                onClose={() => setIsCameraOpen(false)}
            />
        </div>
    );
}
