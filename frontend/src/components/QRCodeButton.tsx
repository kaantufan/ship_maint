import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { qrAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import { QrCode, DownloadSimple as Download, X, Copy, Check } from '@phosphor-icons/react';
import { motion, AnimatePresence } from 'framer-motion';
import toast from 'react-hot-toast';

interface QRCodeButtonProps {
    entityType: 'facility' | 'system' | 'part';
    entityId: string;
    entityName?: string;
    size?: 'sm' | 'md';
    variant?: 'button' | 'icon';
}

export default function QRCodeButton({
    entityType,
    entityId,
    entityName,
    size = 'sm',
    variant = 'button',
}: QRCodeButtonProps) {
    const { t } = useTranslation();
    const [open, setOpen] = useState(false);
    const [copied, setCopied] = useState(false);

    const { data: qrInfo, isLoading } = useQuery({
        queryKey: queryKeys.qr.info(entityType, entityId),
        queryFn: () => qrAPI.getQRInfo(entityType, entityId),
        enabled: open,
        staleTime: 5 * 60 * 1000,
    });

    const handleDownloadPng = () => {
        if (!qrInfo?.pngDataUrl) return;
        const link = document.createElement('a');
        link.href = qrInfo.pngDataUrl;
        link.download = `${entityType}-${qrInfo.entityName || entityId}.png`;
        link.click();
        toast.success(t('qr.downloaded', { format: 'PNG' }));
    };

    const handleDownloadSvg = () => {
        if (!qrInfo?.svgContent) return;
        const blob = new Blob([qrInfo.svgContent], { type: 'image/svg+xml' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `${entityType}-${qrInfo.entityName || entityId}.svg`;
        link.click();
        URL.revokeObjectURL(url);
        toast.success(t('qr.downloaded', { format: 'SVG' }));
    };

    const handleCopyUrl = async () => {
        if (!qrInfo?.scanUrl) return;
        try {
            await navigator.clipboard.writeText(qrInfo.scanUrl);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
            toast.success(t('qr.urlCopied'));
        } catch {
            toast.error(t('qr.copyFailed'));
        }
    };

    const handlePrint = () => {
        if (!qrInfo?.pngDataUrl) return;
        const printWindow = window.open('', '_blank', 'width=400,height=500');
        if (!printWindow) return;
        printWindow.document.write(`
            <html>
            <head><title>${t('qr.title')} - ${qrInfo.entityName || entityId}</title></head>
            <body style="display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:100vh;margin:0;font-family:sans-serif;">
                <img src="${qrInfo.pngDataUrl}" style="width:250px;height:250px;" />
                <p style="margin-top:16px;font-size:14px;font-weight:bold;">${qrInfo.entityName || ''}</p>
                <p style="font-size:11px;color:#666;">${entityType.toUpperCase()}</p>
            </body>
            </html>
        `);
        printWindow.document.close();
        printWindow.onload = () => {
            printWindow.print();
        };
    };

    return (
        <>
            {variant === 'button' ? (
                <button
                    onClick={() => setOpen(true)}
                    className={`inline-flex min-h-11 items-center gap-1.5 rounded-[var(--n-radius-btn)] border border-n-border transition-colors duration-150 hover:bg-n-panel-alt ${
                        size === 'sm' ? 'text-xs px-2.5 py-1.5' : 'text-sm px-3 py-2'
                    }`}
                    aria-label={entityName ? `${t('qr.title')}: ${entityName}` : t('qr.title')}
                >
                    <QrCode className={size === 'sm' ? 'h-3.5 w-3.5' : 'h-4 w-4'} />
                    {t('qr.title')}
                </button>
            ) : (
                <button
                    onClick={() => setOpen(true)}
                    className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-[var(--n-radius-btn)] text-n-muted transition-colors duration-150 hover:bg-n-panel-alt"
                    title={t('qr.title')}
                    aria-label={entityName ? `${t('qr.title')}: ${entityName}` : t('qr.title')}
                >
                    <QrCode className="h-4 w-4" />
                </button>
            )}

            <AnimatePresence>
                {open && (
                    <div className="fixed inset-0 z-50 overflow-y-auto">
                        <div className="flex items-center justify-center min-h-screen px-4">
                            {/* Backdrop */}
                            <motion.div
                                initial={{ opacity: 0 }}
                                animate={{ opacity: 1 }}
                                exit={{ opacity: 0 }}
                                className="fixed inset-0 bg-black/50"
                                onClick={() => setOpen(false)}
                            />

                            {/* Modal */}
                            <motion.div
                                initial={{ opacity: 0, scale: 0.95 }}
                                animate={{ opacity: 1, scale: 1 }}
                                exit={{ opacity: 0, scale: 0.95 }}
                                className="relative bg-n-panel border border-n-border rounded-lg shadow-elevated w-full max-w-sm p-6 z-10"
                            >
                                {/* Close */}
                                <button
                                    onClick={() => setOpen(false)}
                                    className="absolute top-3 right-3 p-1 rounded-lg hover:bg-n-panel-alt text-n-muted"
                                    aria-label={t('common.close')}
                                >
                                    <X className="h-5 w-5" />
                                </button>

                                <h3 className="text-lg font-semibold text-n-text mb-1">
                                    {t('qr.title')}
                                </h3>
                                <p className="text-sm text-n-muted mb-4">
                                    {entityName || qrInfo?.entityName || entityId}
                                </p>

                                {isLoading ? (
                                    <div className="bg-n-panel-alt rounded-lg h-64 flex items-center justify-center animate-pulse">
                                        <QrCode className="h-12 w-12 text-n-muted/40" />
                                    </div>
                                ) : qrInfo ? (
                                    <>
                                        {/* QR Image */}
                                        <div className="bg-white rounded-lg p-4 flex justify-center mb-4 border border-n-border">
                                            <img
                                                src={qrInfo.pngDataUrl}
                                                alt={t('qr.title')}
                                                className="w-48 h-48"
                                            />
                                        </div>

                                        {/* Scan URL */}
                                        <div className="flex items-center gap-2 mb-4 p-2 bg-n-panel-alt rounded-lg">
                                            <code className="flex-1 text-xs text-n-text-sub truncate">
                                                {qrInfo.scanUrl}
                                            </code>
                                            <button
                                                onClick={handleCopyUrl}
                                                className="p-1 rounded hover:bg-n-panel-alt text-n-muted flex-shrink-0"
                                                title={t('qr.copyUrl')}
                                                aria-label={t('qr.copyUrl')}
                                            >
                                                {copied ? <Check className="h-4 w-4 text-n-ok" /> : <Copy className="h-4 w-4" />}
                                            </button>
                                        </div>

                                        {/* Actions */}
                                        <div className="grid grid-cols-3 gap-2">
                                            <button
                                                onClick={handleDownloadPng}
                                                className="flex flex-col items-center gap-1 p-2 rounded-lg bg-n-accent/10 hover:bg-n-accent/20 text-n-accent transition-colors duration-200"
                                            >
                                                <Download className="h-4 w-4" />
                                                <span className="text-xs">PNG</span>
                                            </button>
                                            <button
                                                onClick={handleDownloadSvg}
                                                className="flex flex-col items-center gap-1 p-2 rounded-lg bg-n-ok/10 hover:bg-n-ok/20 text-n-ok transition-colors duration-200"
                                            >
                                                <Download className="h-4 w-4" />
                                                <span className="text-xs">SVG</span>
                                            </button>
                                            <button
                                                onClick={handlePrint}
                                                className="flex flex-col items-center gap-1 p-2 rounded-lg bg-n-panel-alt hover:bg-n-panel-alt/80 text-n-text-sub transition-colors duration-200"
                                            >
                                                <QrCode className="h-4 w-4" />
                                                <span className="text-xs">{t('qr.print')}</span>
                                            </button>
                                        </div>
                                    </>
                                ) : (
                                    <p className="text-sm text-n-muted text-center py-8">{t('qr.loadError')}</p>
                                )}
                            </motion.div>
                        </div>
                    </div>
                )}
            </AnimatePresence>
        </>
    );
}
