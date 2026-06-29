import { useState, useCallback } from 'react';
import { useDropzone } from 'react-dropzone';
import { motion } from 'framer-motion';
import { X, UploadSimple as Upload, CircleNotch as Loader2 } from '@phosphor-icons/react';
import toast from 'react-hot-toast';

interface PhotoUploadProps {
  _maintenanceId: string;
  existingPhotos: number;
  onUpload: (files: File[]) => Promise<void>;
  onDelete: (photoId: string) => Promise<void>;
  photos: Array<{
    id: string;
    filePath: string;
    caption?: string;
    createdAt: string;
  }>;
  isUploading?: boolean;
}

export default function PhotoUpload({ 
  _maintenanceId,
  existingPhotos, 
  onUpload, 
  onDelete,
  photos,
  isUploading = false
}: PhotoUploadProps) {
  // maintenanceId is kept for API consistency but not used directly
  void _maintenanceId;
  const [previewFiles, setPreviewFiles] = useState<Array<{ file: File; preview: string }>>([]);
  const MAX_PHOTOS = 5;
  const remainingSlots = MAX_PHOTOS - existingPhotos;

  const onDrop = useCallback((acceptedFiles: File[]) => {
    if (acceptedFiles.length > remainingSlots) {
      toast.error(`Maximum ${MAX_PHOTOS} photos allowed. You can upload ${remainingSlots} more.`);
      return;
    }

    const newPreviews = acceptedFiles.map(file => ({
      file,
      preview: URL.createObjectURL(file)
    }));

    setPreviewFiles(prev => [...prev, ...newPreviews]);
  }, [remainingSlots]);

  const { getRootProps, getInputProps, isDragActive, fileRejections } = useDropzone({
    onDrop,
    accept: {
      'image/jpeg': ['.jpg', '.jpeg'],
      'image/png': ['.png'],
      'image/webp': ['.webp']
    },
    maxSize: 10 * 1024 * 1024, // 10MB
    maxFiles: remainingSlots,
    disabled: remainingSlots === 0 || isUploading
  });

  const removePreview = (index: number) => {
    setPreviewFiles(prev => {
      const newPreviews = [...prev];
      URL.revokeObjectURL(newPreviews[index].preview);
      newPreviews.splice(index, 1);
      return newPreviews;
    });
  };

  const handleUpload = async () => {
    if (previewFiles.length === 0) return;
    
    const files = previewFiles.map(p => p.file);
    await onUpload(files);
    
    // Clear previews
    previewFiles.forEach(p => URL.revokeObjectURL(p.preview));
    setPreviewFiles([]);
  };

  const handleDelete = async (photoId: string) => {
    try {
      await onDelete(photoId);
      toast.success('Photo deleted');
    } catch (error) {
      toast.error('Failed to delete photo');
    }
  };

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-medium text-n-text">
          Photos ({existingPhotos}/{MAX_PHOTOS})
        </h3>
        <span className="text-xs text-n-muted">
          {remainingSlots > 0 ? `${remainingSlots} slots remaining` : 'Maximum reached'}
        </span>
      </div>

      {/* Existing Photos Grid */}
      {photos.length > 0 && (
        <div className="grid grid-cols-3 gap-2">
          {photos.map((photo) => (
            <motion.div
              key={photo.id}
              layout
              initial={{ opacity: 0, scale: 0.8 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.8 }}
              className="relative aspect-square rounded-lg overflow-hidden group"
            >
              <img
                src={`${import.meta.env.VITE_API_URL}${photo.filePath}`}
                alt={photo.caption || 'Maintenance photo'}
                className="w-full h-full object-cover"
                loading="lazy"
              />
              <button
                onClick={() => handleDelete(photo.id)}
                className="absolute top-1 right-1 p-1 rounded-full bg-n-crit/80 text-white 
                  opacity-0 group-hover:opacity-100 transition-opacity"
                aria-label="Delete photo"
              >
                <X size={14} />
              </button>
              {photo.caption && (
                <div className="absolute bottom-0 left-0 right-0 bg-black/50 text-white 
                  text-xs p-1 truncate">
                  {photo.caption}
                </div>
              )}
            </motion.div>
          ))}
        </div>
      )}

      {/* Upload Area */}
      {remainingSlots > 0 && (
        <>
          <div
            {...getRootProps()}
            className={`border-2 border-dashed rounded-card p-6 text-center transition-colors cursor-pointer
              ${isDragActive 
                ? 'border-n-accent bg-n-accent/5' 
                : 'border-n-border hover:border-n-accent/50 hover:bg-n-panel-alt/50'
              }
              ${isUploading ? 'opacity-50 cursor-not-allowed' : ''}
            `}
          >
            <input {...getInputProps()} />
            <Upload className="w-8 h-8 mx-auto mb-2 text-n-muted" />
            <p className="text-sm text-n-muted">
              {isDragActive ? 'Drop photos here...' : 'Drag & drop photos, or click to select'}
            </p>
            <p className="text-xs text-n-muted mt-1">
              JPEG, PNG, WebP up to 10MB
            </p>
          </div>

          {/* File Rejection Errors */}
          {fileRejections.length > 0 && (
            <div className="text-xs text-n-crit bg-n-crit/10 p-2 rounded">
              {fileRejections.map(({ file, errors }) => (
                <div key={file.name}>
                  {file.name}: {errors.map(e => e.message).join(', ')}
                </div>
              ))}
            </div>
          )}

          {/* Preview Grid */}
          {previewFiles.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs text-n-muted">Preview ({previewFiles.length} selected)</p>
              <div className="grid grid-cols-3 gap-2">
                {previewFiles.map((preview, index) => (
                  <div key={index} className="relative aspect-square rounded-lg overflow-hidden">
                    <img
                      src={preview.preview}
                      alt="Preview"
                      className="w-full h-full object-cover"
                    />
                    <button
                      onClick={() => removePreview(index)}
                      className="absolute top-1 right-1 p-1 rounded-full bg-n-crit/80 text-white"
                      aria-label="Remove preview"
                    >
                      <X size={14} />
                    </button>
                  </div>
                ))}
              </div>

              {/* Upload Button */}
              <button
                onClick={handleUpload}
                disabled={isUploading}
                className="w-full btn-accent py-2 text-sm"
              >
                {isUploading ? (
                  <span className="flex items-center justify-center gap-2">
                    <Loader2 size={16} className="animate-spin" />
                    Uploading...
                  </span>
                ) : (
                  <span className="flex items-center justify-center gap-2">
                    <Upload size={16} />
                    Upload {previewFiles.length} photo{previewFiles.length > 1 ? 's' : ''}
                  </span>
                )}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
