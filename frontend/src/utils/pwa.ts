/**
 * PWA Utility Functions
 * Haptic feedback, image compression, storage management, and more.
 */

// ─── Haptic Feedback ─────────────────────────────────────────────
// Uses the Vibration API (widely supported on Android, ignored on iOS)
type HapticPattern = 'success' | 'warning' | 'error' | 'tap' | 'selection' | 'heavy';

const HAPTIC_PATTERNS: Record<HapticPattern, number | number[]> = {
    tap: 10,
    selection: 15,
    success: [10, 30, 10],
    warning: [30, 50, 30],
    error: [50, 100, 50, 100, 50],
    heavy: 80,
};

export function hapticFeedback(pattern: HapticPattern = 'tap'): void {
    if (!('vibrate' in navigator)) return;
    try {
        navigator.vibrate(HAPTIC_PATTERNS[pattern]);
    } catch {
        // Silently fail — some browsers block without user gesture
    }
}

// ─── Image Compression ──────────────────────────────────────────
export interface CompressedImage {
    blob: Blob;
    dataUrl: string;
    width: number;
    height: number;
    originalSize: number;
    compressedSize: number;
    compressionRatio: number;
}

export interface CompressOptions {
    maxWidth?: number;     // Default: 1920
    maxHeight?: number;    // Default: 1920
    quality?: number;      // 0-1, default: 0.8
    mimeType?: string;     // Default: 'image/jpeg'
    stripExif?: boolean;   // Default: true (Canvas naturally strips EXIF)
}

export function compressImage(
    file: File,
    options: CompressOptions = {}
): Promise<CompressedImage> {
    const {
        maxWidth = 1920,
        maxHeight = 1920,
        quality = 0.8,
        mimeType = 'image/jpeg',
    } = options;

    return new Promise((resolve, reject) => {
        const img = new Image();
        const url = URL.createObjectURL(file);

        img.onload = () => {
            URL.revokeObjectURL(url);

            // Calculate dimensions maintaining aspect ratio
            let { width, height } = img;
            if (width > maxWidth) {
                height = Math.round((height * maxWidth) / width);
                width = maxWidth;
            }
            if (height > maxHeight) {
                width = Math.round((width * maxHeight) / height);
                height = maxHeight;
            }

            // Draw to canvas (this naturally strips EXIF including GPS data)
            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = height;

            const ctx = canvas.getContext('2d');
            if (!ctx) {
                reject(new Error('Canvas 2D context not available'));
                return;
            }

            // Use high-quality downscaling
            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = 'high';
            ctx.drawImage(img, 0, 0, width, height);

            canvas.toBlob(
                (blob) => {
                    if (!blob) {
                        reject(new Error('Failed to compress image'));
                        return;
                    }

                    // Generate data URL for preview
                    const reader = new FileReader();
                    reader.onloadend = () => {
                        resolve({
                            blob,
                            dataUrl: reader.result as string,
                            width,
                            height,
                            originalSize: file.size,
                            compressedSize: blob.size,
                            compressionRatio: Math.round((1 - blob.size / file.size) * 100),
                        });
                    };
                    reader.readAsDataURL(blob);
                },
                mimeType,
                quality
            );
        };

        img.onerror = () => {
            URL.revokeObjectURL(url);
            reject(new Error('Failed to load image'));
        };

        img.src = url;
    });
}

/**
 * Compress multiple images in parallel with progress callback
 */
export async function compressImages(
    files: File[],
    options: CompressOptions = {},
    onProgress?: (completed: number, total: number) => void
): Promise<CompressedImage[]> {
    const results: CompressedImage[] = [];
    let completed = 0;

    // Process in batches of 3 to avoid memory pressure
    const batchSize = 3;
    for (let i = 0; i < files.length; i += batchSize) {
        const batch = files.slice(i, i + batchSize);
        const batchResults = await Promise.all(
            batch.map((file) => compressImage(file, options))
        );
        results.push(...batchResults);
        completed += batch.length;
        onProgress?.(completed, files.length);
    }

    return results;
}

// ─── File Size Formatting ────────────────────────────────────────
export function formatFileSize(bytes: number): string {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}

// ─── Persistent Storage Request ──────────────────────────────────
// Asks the browser to never evict this origin's storage
export async function requestPersistentStorage(): Promise<boolean> {
    if (!navigator.storage?.persist) return false;
    try {
        const granted = await navigator.storage.persist();
        if (granted) {
            console.log('[PWA] Persistent storage granted');
        }
        return granted;
    } catch {
        return false;
    }
}

// ─── Storage Estimate ────────────────────────────────────────────
export interface StorageInfo {
    usage: number;
    quota: number;
    usagePercent: number;
    usageFormatted: string;
    quotaFormatted: string;
}

export async function getStorageEstimate(): Promise<StorageInfo | null> {
    if (!navigator.storage?.estimate) return null;
    try {
        const { usage = 0, quota = 0 } = await navigator.storage.estimate();
        return {
            usage,
            quota,
            usagePercent: quota > 0 ? Math.round((usage / quota) * 100) : 0,
            usageFormatted: formatFileSize(usage),
            quotaFormatted: formatFileSize(quota),
        };
    } catch {
        return null;
    }
}

// ─── Web Share API ───────────────────────────────────────────────
export interface ShareData {
    title?: string;
    text?: string;
    url?: string;
    files?: File[];
}

export function canShare(data?: ShareData): boolean {
    if (!navigator.share) return false;
    if (data?.files && !navigator.canShare?.({ files: data.files })) return false;
    return true;
}

export async function share(data: ShareData): Promise<boolean> {
    if (!navigator.share) return false;
    try {
        await navigator.share(data);
        return true;
    } catch (err) {
        // User cancelled sharing — not an error
        if ((err as DOMException).name === 'AbortError') return false;
        throw err;
    }
}

// ─── Badging API (notification count on app icon) ────────────────
export async function setAppBadge(count: number): Promise<void> {
    if ('setAppBadge' in navigator) {
        try {
            if (count > 0) {
                await (navigator as any).setAppBadge(count);
            } else {
                await (navigator as any).clearAppBadge();
            }
        } catch {
            // Badging API not fully supported
        }
    }
}

// ─── Network Quality Detection ───────────────────────────────────
export type ConnectionQuality = 'excellent' | 'good' | 'fair' | 'poor' | 'offline';

export function getConnectionQuality(): ConnectionQuality {
    if (!navigator.onLine) return 'offline';

    const conn = (navigator as any).connection;
    if (!conn) return 'good'; // Unknown, assume decent

    const effectiveType = conn.effectiveType as string;
    switch (effectiveType) {
        case '4g': return 'excellent';
        case '3g': return 'good';
        case '2g': return 'fair';
        case 'slow-2g': return 'poor';
        default: return 'good';
    }
}

export function getConnectionInfo() {
    const conn = (navigator as any).connection;
    if (!conn) return null;

    return {
        effectiveType: conn.effectiveType as string,
        downlink: conn.downlink as number, // Mbps
        rtt: conn.rtt as number, // ms
        saveData: conn.saveData as boolean,
    };
}

// ─── Screen Orientation Lock ─────────────────────────────────────
export async function lockOrientation(orientation: string = 'portrait-primary'): Promise<boolean> {
    try {
        if ((screen.orientation as any)?.lock) {
            await (screen.orientation as any).lock(orientation);
            return true;
        }
    } catch {
        // Not supported or requires fullscreen
    }
    return false;
}

export function unlockOrientation(): void {
    try {
        (screen.orientation as any)?.unlock?.();
    } catch {
        // Ignore
    }
}

// ─── Fullscreen API ──────────────────────────────────────────────
export async function enterFullscreen(element?: HTMLElement): Promise<boolean> {
    const el = element || document.documentElement;
    try {
        await el.requestFullscreen?.();
        return true;
    } catch {
        return false;
    }
}

export function exitFullscreen(): void {
    try {
        document.exitFullscreen?.();
    } catch {
        // Ignore
    }
}

export function isFullscreen(): boolean {
    return !!document.fullscreenElement;
}
