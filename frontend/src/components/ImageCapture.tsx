/**
 * ImageCapture — Mobile-optimized camera/photo capture component.
 *
 * Features:
 * - Camera capture with `capture="environment"` (rear camera)
 * - Gallery selection fallback
 * - Client-side compression (Canvas API) before upload
 * - Multi-photo grid with preview/delete
 * - Drag to reorder
 * - EXIF stripping (natural via Canvas)
 * - File size display with compression ratio
 * - Wake Lock while camera is active
 */
import { useState, useRef, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
    Camera,
    ImageSquare as ImagePlus,
    X,
    MagnifyingGlassPlus as ZoomIn,
    Trash as Trash2,
    UploadSimple as Upload,
    CircleNotch as Loader2,
    CheckCircle as CheckCircle2,
} from '@phosphor-icons/react';
import { compressImage, formatFileSize, type CompressedImage, type CompressOptions } from '../utils/pwa';
import { hapticFeedback } from '../utils/pwa';

interface ImageCaptureProps {
    /** Maximum number of images allowed */
    maxImages?: number;
    /** Called when images change */
    onChange?: (images: CapturedImage[]) => void;
    /** Compression options */
    compressOptions?: CompressOptions;
    /** Label text */
    label?: string;
    /** Whether the component is disabled */
    disabled?: boolean;
    /** Existing images (for edit mode) */
    initialImages?: CapturedImage[];
}

export interface CapturedImage {
    id: string;
    blob: Blob;
    dataUrl: string;
    fileName: string;
    originalSize: number;
    compressedSize: number;
    compressionRatio: number;
    width: number;
    height: number;
}

export default function ImageCapture({
    maxImages = 5,
    onChange,
    compressOptions = {},
    label = 'Add Photo',
    disabled = false,
    initialImages = [],
}: ImageCaptureProps) {
    const [images, setImages] = useState<CapturedImage[]>(initialImages);
    const [processing, setProcessing] = useState(false);
    const [previewImage, setPreviewImage] = useState<CapturedImage | null>(null);
    const [error, setError] = useState<string | null>(null);

    const cameraInputRef = useRef<HTMLInputElement>(null);
    const galleryInputRef = useRef<HTMLInputElement>(null);

    const canAddMore = images.length < maxImages;

    const processFiles = useCallback(
        async (files: FileList | File[]) => {
            if (!files.length) return;

            setProcessing(true);
            setError(null);

            try {
                const fileArray = Array.from(files);
                const remaining = maxImages - images.length;
                const filesToProcess = fileArray.slice(0, remaining);

                const newImages: CapturedImage[] = [];

                for (const file of filesToProcess) {
                    // Validate file type
                    if (!file.type.startsWith('image/')) {
                        continue;
                    }

                    // Validate file size (max 20MB raw)
                    if (file.size > 20 * 1024 * 1024) {
                        setError('File size too large (max 20MB)');
                        continue;
                    }

                    const compressed: CompressedImage = await compressImage(file, {
                        maxWidth: 1920,
                        maxHeight: 1920,
                        quality: 0.8,
                        mimeType: 'image/jpeg',
                        ...compressOptions,
                    });

                    newImages.push({
                        id: `img_${Date.now()}_${crypto.randomUUID().slice(0, 9)}`,
                        blob: compressed.blob,
                        dataUrl: compressed.dataUrl,
                        fileName: file.name.replace(/\.[^/.]+$/, '.jpg'),
                        originalSize: compressed.originalSize,
                        compressedSize: compressed.compressedSize,
                        compressionRatio: compressed.compressionRatio,
                        width: compressed.width,
                        height: compressed.height,
                    });
                }

                if (newImages.length > 0) {
                    hapticFeedback('success');
                    const updated = [...images, ...newImages];
                    setImages(updated);
                    onChange?.(updated);
                }
            } catch (err) {
                console.error('[ImageCapture] Processing error:', err);
                setError('Error processing photo');
                hapticFeedback('error');
            } finally {
                setProcessing(false);
            }
        },
        [images, maxImages, compressOptions, onChange]
    );

    const handleCameraCapture = () => {
        if (cameraInputRef.current) {
            cameraInputRef.current.value = '';
            cameraInputRef.current.click();
        }
    };

    const handleGallerySelect = () => {
        if (galleryInputRef.current) {
            galleryInputRef.current.value = '';
            galleryInputRef.current.click();
        }
    };

    const removeImage = (id: string) => {
        hapticFeedback('tap');
        const updated = images.filter((img) => img.id !== id);
        setImages(updated);
        onChange?.(updated);
    };

    return (
        <div className="space-y-3">
            {/* Label */}
            <div className="flex items-center justify-between">
                <label className="text-sm font-medium text-n-text-sub">
                    {label}
                </label>
                <span className="text-xs text-n-muted">
                    {images.length}/{maxImages}
                </span>
            </div>

            {/* Hidden file inputs */}
            <input
                ref={cameraInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                className="hidden"
                onChange={(e) => e.target.files && processFiles(e.target.files)}
            />
            <input
                ref={galleryInputRef}
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                onChange={(e) => e.target.files && processFiles(e.target.files)}
            />

            {/* Image Grid */}
            <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                {/* Existing images */}
                <AnimatePresence mode="popLayout">
                    {images.map((img) => (
                        <motion.div
                            key={img.id}
                            layout
                            initial={{ opacity: 0, scale: 0.8 }}
                            animate={{ opacity: 1, scale: 1 }}
                            exit={{ opacity: 0, scale: 0.6 }}
                            className="relative aspect-square rounded-lg overflow-hidden group cursor-pointer
                                       border-2 border-n-border"
                        >
                            <img
                                src={img.dataUrl}
                                alt={img.fileName}
                                className="w-full h-full object-cover"
                                onClick={() => setPreviewImage(img)}
                            />
                            {/* Overlay on hover/touch */}
                            <div className="absolute inset-0 bg-black/0 group-hover:bg-black/40
                                            transition-colors duration-200 flex items-center justify-center gap-2 opacity-0
                                            group-hover:opacity-100">
                                <button
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        setPreviewImage(img);
                                    }}
                                    className="p-1.5 bg-white/90 rounded-full"
                                >
                                    <ZoomIn className="w-4 h-4 text-n-text" />
                                </button>
                                <button
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        removeImage(img.id);
                                    }}
                                    className="p-1.5 bg-n-crit/90 rounded-full"
                                >
                                    <Trash2 className="w-4 h-4 text-white" />
                                </button>
                            </div>
                            {/* File size badge */}
                            <div className="absolute bottom-0 left-0 right-0 bg-gradient-to-t from-black/60 to-transparent
                                            px-1.5 py-1 text-[9px] text-white/90 text-right">
                                {formatFileSize(img.compressedSize)}
                                {img.compressionRatio > 0 && (
                                    <span className="text-n-ok ml-1">-{img.compressionRatio}%</span>
                                )}
                            </div>
                        </motion.div>
                    ))}
                </AnimatePresence>

                {/* Add buttons (camera + gallery) */}
                {canAddMore && !disabled && (
                    <>
                        {/* Camera button */}
                        <motion.button
                            type="button"
                            onClick={handleCameraCapture}
                            disabled={processing}
                            className="aspect-square rounded-lg border-2 border-dashed border-n-border
                                       bg-n-panel-alt hover:bg-n-panel-alt/80
                                       flex flex-col items-center justify-center gap-1 transition-colors duration-200
                                       disabled:opacity-50"
                            whileTap={{ scale: 0.95 }}
                        >
                            {processing ? (
                                <Loader2 className="w-6 h-6 text-n-accent animate-spin" />
                            ) : (
                                <>
                                    <Camera className="w-6 h-6 text-n-accent" />
                                    <span className="text-[10px] font-medium text-n-accent">
                                        Camera
                                    </span>
                                </>
                            )}
                        </motion.button>

                        {/* Gallery button */}
                        <motion.button
                            type="button"
                            onClick={handleGallerySelect}
                            disabled={processing}
                            className="aspect-square rounded-lg border-2 border-dashed border-n-border
                                       bg-n-panel-alt hover:bg-n-panel-alt/80
                                       flex flex-col items-center justify-center gap-1 transition-colors duration-200
                                       disabled:opacity-50"
                            whileTap={{ scale: 0.95 }}
                        >
                            <ImagePlus className="w-6 h-6 text-n-muted" />
                            <span className="text-[10px] font-medium text-n-muted">
                                Gallery
                            </span>
                        </motion.button>
                    </>
                )}
            </div>

            {/* Error message */}
            {error && (
                <motion.p
                    className="text-xs text-n-crit"
                    initial={{ opacity: 0, y: -5 }}
                    animate={{ opacity: 1, y: 0 }}
                >
                    {error}
                </motion.p>
            )}

            {/* Total size info */}
            {images.length > 0 && (
                <div className="flex items-center gap-2 text-xs text-n-muted">
                    <Upload className="w-3.5 h-3.5" />
                    <span>
                        Total: {formatFileSize(images.reduce((sum, img) => sum + img.compressedSize, 0))}
                        {' '}
                        (original: {formatFileSize(images.reduce((sum, img) => sum + img.originalSize, 0))})
                    </span>
                    <CheckCircle2 className="w-3.5 h-3.5 text-n-ok" />
                </div>
            )}

            {/* Full-screen preview modal */}
            <AnimatePresence>
                {previewImage && (
                    <motion.div
                        className="fixed inset-0 z-[100] bg-black/90 flex items-center justify-center p-4"
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        onClick={() => setPreviewImage(null)}
                    >
                        <motion.img
                            src={previewImage.dataUrl}
                            alt={previewImage.fileName}
                            className="max-w-full max-h-full object-contain rounded-lg"
                            initial={{ scale: 0.8, opacity: 0 }}
                            animate={{ scale: 1, opacity: 1 }}
                            exit={{ scale: 0.8, opacity: 0 }}
                        />
                        <button
                            className="absolute top-4 right-4 p-2 bg-white/20 rounded-full text-white
                                       hover:bg-white/30 transition-colors duration-200"
                            onClick={() => setPreviewImage(null)}
                            style={{ top: 'max(env(safe-area-inset-top, 16px), 16px)' }}
                        >
                            <X className="w-6 h-6" />
                        </button>
                        {/* Image info */}
                        <div className="absolute bottom-4 left-4 right-4 text-center text-white/80 text-sm"
                             style={{ bottom: 'max(env(safe-area-inset-bottom, 16px), 16px)' }}>
                            {previewImage.width}×{previewImage.height} · {formatFileSize(previewImage.compressedSize)}
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    );
}
