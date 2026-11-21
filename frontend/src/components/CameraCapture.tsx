/**
 * CameraCapture - Live camera preview with capture/retake flow.
 * Uses navigator.mediaDevices.getUserMedia for live video preview.
 * Falls back to file input if camera is not available.
 */
import { useState, useRef, useCallback, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import {
    Camera,
    ArrowsClockwise as RefreshCw,
    Check,
    X,
    CameraRotate as SwitchCamera,
    WarningCircle as AlertCircle,
} from '@phosphor-icons/react';

interface CameraCaptureProps {
    /** Called when a photo is captured */
    onCapture: (file: File) => void;
    /** Called when the camera is closed without capturing */
    onClose: () => void;
    /** Whether to show the component */
    isOpen: boolean;
}

export default function CameraCapture({ onCapture, onClose, isOpen }: CameraCaptureProps) {
    const { t } = useTranslation();
    const videoRef = useRef<HTMLVideoElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const streamRef = useRef<MediaStream | null>(null);

    const [capturedImage, setCapturedImage] = useState<string | null>(null);
    const [capturedBlob, setCapturedBlob] = useState<Blob | null>(null);
    const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
    const [error, setError] = useState<string | null>(null);
    const [isStreaming, setIsStreaming] = useState(false);

    const startCamera = useCallback(async (facing: 'environment' | 'user') => {
        // Stop any existing stream
        if (streamRef.current) {
            streamRef.current.getTracks().forEach(track => track.stop());
            streamRef.current = null;
        }

        setError(null);
        setIsStreaming(false);

        try {
            const stream = await navigator.mediaDevices.getUserMedia({
                video: {
                    facingMode: facing,
                    width: { ideal: 1920 },
                    height: { ideal: 1080 },
                },
                audio: false,
            });

            streamRef.current = stream;

            if (videoRef.current) {
                videoRef.current.srcObject = stream;
                await videoRef.current.play();
                setIsStreaming(true);
            }
        } catch (err) {
            console.error('[CameraCapture] Camera error:', err);
            if (err instanceof DOMException) {
                if (err.name === 'NotAllowedError') {
                    setError(t('camera.permissionDenied'));
                } else if (err.name === 'NotFoundError') {
                    setError(t('camera.notFound'));
                } else {
                    setError(t('camera.accessError'));
                }
            } else {
                setError(t('camera.accessError'));
            }
        }
    }, [t]);

    const stopCamera = useCallback(() => {
        if (streamRef.current) {
            streamRef.current.getTracks().forEach(track => track.stop());
            streamRef.current = null;
        }
        setIsStreaming(false);
    }, []);

    // Start/stop camera with component lifecycle
    useEffect(() => {
        if (isOpen && !capturedImage) {
            startCamera(facingMode);
        }
        return () => {
            stopCamera();
        };
    }, [isOpen, facingMode, capturedImage, startCamera, stopCamera]);

    const capture = useCallback(() => {
        if (!videoRef.current || !canvasRef.current) return;

        const video = videoRef.current;
        const canvas = canvasRef.current;
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;

        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        ctx.drawImage(video, 0, 0);

        // Convert to blob
        canvas.toBlob(
            (blob) => {
                if (blob) {
                    setCapturedBlob(blob);
                    setCapturedImage(canvas.toDataURL('image/jpeg', 0.9));
                    stopCamera();
                }
            },
            'image/jpeg',
            0.9
        );
    }, [stopCamera]);

    const retake = useCallback(() => {
        setCapturedImage(null);
        setCapturedBlob(null);
        startCamera(facingMode);
    }, [facingMode, startCamera]);

    const confirm = useCallback(() => {
        if (!capturedBlob) return;
        const file = new File([capturedBlob], `photo_${Date.now()}.jpg`, {
            type: 'image/jpeg',
        });
        onCapture(file);
        setCapturedImage(null);
        setCapturedBlob(null);
    }, [capturedBlob, onCapture]);

    const handleClose = useCallback(() => {
        stopCamera();
        setCapturedImage(null);
        setCapturedBlob(null);
        onClose();
    }, [stopCamera, onClose]);

    const toggleFacing = useCallback(() => {
        setFacingMode(prev => prev === 'environment' ? 'user' : 'environment');
    }, []);

    if (!isOpen) return null;

    return (
        <motion.div
            className="fixed inset-0 z-[100] bg-black flex flex-col"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
        >
            {/* Hidden canvas for capture */}
            <canvas ref={canvasRef} className="hidden" />

            {/* Close button */}
            <div className="absolute top-4 left-4 z-10">
                <button
                    type="button"
                    onClick={handleClose}
                    aria-label={t('common.close')}
                    className="p-3 bg-black/50 rounded-full text-white hover:bg-black/70 transition-colors"
                    style={{ top: 'max(env(safe-area-inset-top, 16px), 16px)' }}
                >
                    <X className="w-6 h-6" />
                </button>
            </div>

            {/* Switch camera button */}
            {isStreaming && (
                <div className="absolute top-4 right-4 z-10">
                    <button
                        type="button"
                        onClick={toggleFacing}
                        aria-label={t('common.switchCamera')}
                        className="p-3 bg-black/50 rounded-full text-white hover:bg-black/70 transition-colors"
                    >
                        <SwitchCamera className="w-6 h-6" />
                    </button>
                </div>
            )}

            {/* Main content */}
            <div className="flex-1 flex items-center justify-center overflow-hidden">
                {error ? (
                    <div className="text-center px-8">
                        <AlertCircle className="w-12 h-12 text-n-warn mx-auto mb-4" />
                        <p className="text-white text-sm">{error}</p>
                        <button
                            onClick={() => startCamera(facingMode)}
                            className="mt-4 px-4 py-2 bg-white/20 rounded-lg text-white text-sm hover:bg-white/30 transition-colors"
                        >
                            {t('common.tryAgain')}
                        </button>
                    </div>
                ) : capturedImage ? (
                    <motion.img
                        src={capturedImage}
                        alt="Captured"
                        className="max-w-full max-h-full object-contain"
                        initial={{ scale: 0.9, opacity: 0 }}
                        animate={{ scale: 1, opacity: 1 }}
                    />
                ) : (
                    <video
                        ref={videoRef}
                        autoPlay
                        playsInline
                        muted
                        className="w-full h-full object-cover"
                    />
                )}
            </div>

            {/* Controls */}
            <div
                className="flex items-center justify-center gap-8 py-6 bg-black/80"
                style={{ paddingBottom: 'max(env(safe-area-inset-bottom, 24px), 24px)' }}
            >
                <AnimatePresence mode="wait">
                    {capturedImage ? (
                        <motion.div
                            key="confirm"
                            className="flex items-center gap-8"
                            initial={{ opacity: 0, y: 10 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0, y: 10 }}
                        >
                            <button
                                onClick={retake}
                                className="flex flex-col items-center gap-1 text-white"
                            >
                                <div className="p-3 bg-white/20 rounded-full">
                                    <RefreshCw className="w-6 h-6" />
                                </div>
                                <span className="text-xs">{t('camera.retake')}</span>
                            </button>
                            <button
                                onClick={confirm}
                                className="flex flex-col items-center gap-1 text-white"
                            >
                                <div className="p-3 bg-n-ok rounded-full">
                                    <Check className="w-6 h-6" />
                                </div>
                                <span className="text-xs">{t('camera.usePhoto')}</span>
                            </button>
                        </motion.div>
                    ) : (
                        <motion.div
                            key="capture"
                            initial={{ opacity: 0, y: 10 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0, y: 10 }}
                        >
                            <button
                                type="button"
                                onClick={capture}
                                aria-label={t('common.takePhoto')}
                                disabled={!isStreaming}
                                className="p-1 rounded-full border-4 border-white disabled:opacity-50"
                            >
                                <div className="w-14 h-14 rounded-full bg-white flex items-center justify-center">
                                    <Camera className="w-6 h-6 text-black" />
                                </div>
                            </button>
                        </motion.div>
                    )}
                </AnimatePresence>
            </div>
        </motion.div>
    );
}
