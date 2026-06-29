import * as React from 'react';
import { cn } from '../../lib/utils';
import { UploadSimple as Upload, X, File, Image, FileText } from '@phosphor-icons/react';

/**
 * Neryth 4.0 File Upload Dropzone
 * Drag & drop file upload with preview
 */

export interface FileUploadProps {
    accept?: string;
    multiple?: boolean;
    maxSize?: number; // in bytes
    maxFiles?: number;
    onFilesSelected?: (files: File[]) => void;
    onFileRemove?: (file: File) => void;
    value?: File[];
    disabled?: boolean;
    label?: string;
    description?: string;
    className?: string;
}

export function FileUpload({
    accept,
    multiple = false,
    maxSize = 10 * 1024 * 1024, // 10MB default
    maxFiles = 5,
    onFilesSelected,
    onFileRemove,
    value = [],
    disabled = false,
    label = 'Upload files',
    description = 'Drag and drop files here, or click to browse',
    className,
}: FileUploadProps) {
    const [isDragging, setIsDragging] = React.useState(false);
    const [errors, setErrors] = React.useState<string[]>([]);
    const inputRef = React.useRef<HTMLInputElement>(null);

    const handleDragEnter = (e: React.DragEvent) => {
        e.preventDefault();
        e.stopPropagation();
        if (!disabled) setIsDragging(true);
    };

    const handleDragLeave = (e: React.DragEvent) => {
        e.preventDefault();
        e.stopPropagation();
        setIsDragging(false);
    };

    const handleDragOver = (e: React.DragEvent) => {
        e.preventDefault();
        e.stopPropagation();
    };

    const validateFile = (file: File): string | null => {
        if (file.size > maxSize) {
            return `${file.name} exceeds maximum size of ${formatFileSize(maxSize)}`;
        }
        if (accept && !file.type.match(accept.replace(/,/g, '|').replace(/\*/g, '.*'))) {
            return `${file.name} is not an accepted file type`;
        }
        return null;
    };

    const handleFiles = (files: FileList | null) => {
        if (!files) return;

        const newFiles = Array.from(files);
        const newErrors: string[] = [];
        const validFiles: File[] = [];

        // Check max files
        const totalFiles = value.length + newFiles.length;
        if (totalFiles > maxFiles) {
            newErrors.push(`Maximum ${maxFiles} files allowed`);
            return;
        }

        // Validate each file
        for (const file of newFiles) {
            const error = validateFile(file);
            if (error) {
                newErrors.push(error);
            } else {
                validFiles.push(file);
            }
        }

        setErrors(newErrors);
        if (validFiles.length > 0) {
            onFilesSelected?.(validFiles);
        }

        // Clear errors after 5 seconds
        if (newErrors.length > 0) {
            setTimeout(() => setErrors([]), 5000);
        }
    };

    const handleDrop = (e: React.DragEvent) => {
        e.preventDefault();
        e.stopPropagation();
        setIsDragging(false);
        handleFiles(e.dataTransfer.files);
    };

    const handleClick = () => {
        if (!disabled) {
            inputRef.current?.click();
        }
    };

    const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        handleFiles(e.target.files);
        // Reset input so same file can be selected again
        e.target.value = '';
    };

    const formatFileSize = (bytes: number): string => {
        if (bytes === 0) return '0 Bytes';
        const k = 1024;
        const sizes = ['Bytes', 'KB', 'MB', 'GB'];
        const i = Math.floor(Math.log(bytes) / Math.log(k));
        return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
    };

    const getFileIcon = (file: File) => {
        if (file.type.startsWith('image/')) {
            return <Image size={20} className="text-[rgb(var(--n-accent))]" />;
        }
        if (file.type.includes('pdf') || file.type.includes('document')) {
            return <FileText size={20} className="text-[rgb(var(--n-warn))]" />;
        }
        return <File size={20} className="text-[rgb(var(--n-muted))]" />;
    };

    const isAtMaxFiles = value.length >= maxFiles;

    return (
        <div className={cn('space-y-3', className)}>
            {label && (
                <label className="block text-sm font-medium text-[rgb(var(--n-text-1))]">
                    {label}
                </label>
            )}

            {/* Dropzone */}
            <div
                onClick={handleClick}
                onDragEnter={handleDragEnter}
                onDragLeave={handleDragLeave}
                onDragOver={handleDragOver}
                onDrop={handleDrop}
                className={cn(
                    'relative rounded-[var(--n-radius-card)] border-2 border-dashed',
                    'p-8 text-center cursor-pointer',
                    'transition-all duration-200',
                    'bg-[rgb(var(--n-panel-alt))]/50',
                    isDragging
                        ? 'border-[rgb(var(--n-accent))] bg-[rgb(var(--n-accent))]/5'
                        : 'border-[rgb(var(--n-border))]/50 hover:border-[rgb(var(--n-accent))]/30',
                    (disabled || isAtMaxFiles) && 'opacity-50 cursor-not-allowed'
                )}
            >
                <input
                    ref={inputRef}
                    type="file"
                    accept={accept}
                    multiple={multiple}
                    onChange={handleInputChange}
                    className="hidden"
                    disabled={disabled || isAtMaxFiles}
                />

                <div className="flex flex-col items-center gap-3">
                    <div
                        className={cn(
                            'p-3 rounded-full',
                            'bg-[rgb(var(--n-panel))]',
                            'transition-colors',
                            isDragging && 'bg-[rgb(var(--n-accent))]/10'
                        )}
                    >
                        <Upload
                            size={24}
                            className={cn(
                                'text-[rgb(var(--n-muted))]',
                                'transition-colors',
                                isDragging && 'text-[rgb(var(--n-accent))]'
                            )}
                        />
                    </div>
                    <div>
                        <p className="text-sm font-medium text-[rgb(var(--n-text-0))]">
                            {isAtMaxFiles ? `Maximum ${maxFiles} files reached` : 'Click to upload or drag and drop'}
                        </p>
                        <p className="text-xs text-[rgb(var(--n-muted))] mt-1">
                            {description}
                            {maxSize && ` • Max ${formatFileSize(maxSize)} per file`}
                        </p>
                    </div>
                </div>
            </div>

            {/* Errors */}
            {errors.length > 0 && (
                <div className="space-y-1">
                    {errors.map((error, index) => (
                        <p key={index} className="text-xs text-[rgb(var(--n-crit))]">
                            {error}
                        </p>
                    ))}
                </div>
            )}

            {/* File list */}
            {value.length > 0 && (
                <div className="space-y-2">
                    {value.map((file, index) => (
                        <div
                            key={`${file.name}-${index}`}
                            className={cn(
                                'flex items-center gap-3 p-3',
                                'rounded-lg',
                                'bg-[rgb(var(--n-panel-alt))]/50',
                                'border border-[rgb(var(--n-border))]/30'
                            )}
                        >
                            {getFileIcon(file)}
                            <div className="flex-1 min-w-0">
                                <p className="text-sm font-medium text-[rgb(var(--n-text-0))] truncate">
                                    {file.name}
                                </p>
                                <p className="text-xs text-[rgb(var(--n-muted))]">
                                    {formatFileSize(file.size)}
                                </p>
                            </div>
                            <button
                                onClick={() => onFileRemove?.(file)}
                                disabled={disabled}
                                className={cn(
                                    'p-1.5 rounded-lg',
                                    'text-[rgb(var(--n-muted))]',
                                    'hover:text-[rgb(var(--n-crit))] hover:bg-[rgb(var(--n-crit))]/10',
                                    'transition-colors',
                                    disabled && 'opacity-50 cursor-not-allowed'
                                )}
                            >
                                <X size={16} />
                            </button>
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
}

// Image upload with preview
export interface ImageUploadProps extends Omit<FileUploadProps, 'onFilesSelected' | 'value'> {
    onImageSelected?: (file: File | null) => void;
    onImageRemove?: () => void;
    value?: File | null;
    previewUrl?: string;
    aspectRatio?: 'square' | 'video' | 'wide' | 'auto';
    maxSize?: number;
}

export function ImageUpload({
    onImageSelected,
    onImageRemove,
    value,
    previewUrl,
    aspectRatio = 'auto',
    maxSize = 5 * 1024 * 1024, // 5MB
    label = 'Upload image',
    description = 'Drag and drop or click to upload',
    disabled = false,
    className,
}: ImageUploadProps) {
    const [preview, setPreview] = React.useState<string | null>(previewUrl || null);
    const [error, setError] = React.useState<string | null>(null);
    const inputRef = React.useRef<HTMLInputElement>(null);

    React.useEffect(() => {
        if (value) {
            const url = URL.createObjectURL(value);
            setPreview(url);
            return () => URL.revokeObjectURL(url);
        } else {
            setPreview(previewUrl || null);
        }
    }, [value, previewUrl]);

    const aspectRatioClasses = {
        square: 'aspect-square',
        video: 'aspect-video',
        wide: 'aspect-[21/9]',
        auto: '',
    };

    const handleFile = (file: File | null) => {
        setError(null);

        if (!file) {
            onImageSelected?.(null);
            return;
        }

        if (!file.type.startsWith('image/')) {
            setError('Please select an image file');
            return;
        }

        if (file.size > maxSize) {
            setError(`Image must be smaller than ${(maxSize / 1024 / 1024).toFixed(0)}MB`);
            return;
        }

        onImageSelected?.(file);
    };

    const handleDrop = (e: React.DragEvent) => {
        e.preventDefault();
        const file = e.dataTransfer.files[0];
        handleFile(file);
    };

    const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0] || null;
        handleFile(file);
        e.target.value = '';
    };

    const handleRemove = () => {
        onImageRemove?.();
        onImageSelected?.(null);
    };

    return (
        <div className={cn('space-y-3', className)}>
            {label && (
                <label className="block text-sm font-medium text-[rgb(var(--n-text-1))]">
                    {label}
                </label>
            )}

            {preview ? (
                <div className={cn('relative group overflow-hidden rounded-[var(--n-radius-card)]', aspectRatioClasses[aspectRatio])}>
                    <img
                        src={preview}
                        alt="Preview"
                        className="w-full h-full object-cover"
                    />
                    <div className="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-2">
                        <button
                            onClick={() => inputRef.current?.click()}
                            disabled={disabled}
                            className="px-4 py-2 rounded-lg bg-white/20 text-white text-sm font-medium hover:bg-white/30 transition-colors"
                        >
                            Change
                        </button>
                        <button
                            onClick={handleRemove}
                            disabled={disabled}
                            className="px-4 py-2 rounded-lg bg-[rgb(var(--n-crit))]/80 text-white text-sm font-medium hover:bg-[rgb(var(--n-crit))] transition-colors"
                        >
                            Remove
                        </button>
                    </div>
                </div>
            ) : (
                <div
                    onClick={() => !disabled && inputRef.current?.click()}
                    onDrop={handleDrop}
                    onDragOver={(e) => e.preventDefault()}
                    className={cn(
                        'relative rounded-[var(--n-radius-card)] border-2 border-dashed',
                        'flex flex-col items-center justify-center gap-3',
                        'p-8 cursor-pointer',
                        'transition-all duration-200',
                        'bg-[rgb(var(--n-panel-alt))]/50',
                        'border-[rgb(var(--n-border))]/50 hover:border-[rgb(var(--n-accent))]/30',
                        aspectRatioClasses[aspectRatio],
                        disabled && 'opacity-50 cursor-not-allowed'
                    )}
                >
                    <input
                        ref={inputRef}
                        type="file"
                        accept="image/*"
                        onChange={handleInputChange}
                        className="hidden"
                        disabled={disabled}
                    />
                    <div className="p-3 rounded-full bg-[rgb(var(--n-panel))]">
                        <Image size={24} className="text-[rgb(var(--n-accent))]" />
                    </div>
                    <div className="text-center">
                        <p className="text-sm font-medium text-[rgb(var(--n-text-0))]">
                            Click to upload image
                        </p>
                        <p className="text-xs text-[rgb(var(--n-muted))] mt-1">
                            {description}
                            {maxSize && ` • Max ${(maxSize / 1024 / 1024).toFixed(0)}MB`}
                        </p>
                    </div>
                </div>
            )}

            {error && (
                <p className="text-xs text-[rgb(var(--n-crit))]">{error}</p>
            )}
        </div>
    );
}
