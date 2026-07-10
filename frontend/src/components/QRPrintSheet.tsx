import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { qrAPI, facilitiesAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import { Printer, QrCode, X, CheckSquare, Square, Buildings, Gear as Cog, Wrench } from '@phosphor-icons/react';
import toast from 'react-hot-toast';

interface QRPrintSheetProps {
    facilityId?: string;
    onClose?: () => void;
}

const TYPE_ICONS: Record<string, any> = {
    facility: Buildings,
    system: Cog,
    part: Wrench,
};

export default function QRPrintSheet({ facilityId: propFacilityId, onClose }: QRPrintSheetProps) {
    const { t: i18t } = useTranslation();
    const [selectedFacilityId, setSelectedFacilityId] = useState(propFacilityId || '');
    const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
    const [printing, setPrinting] = useState(false);

    const TYPE_LABELS: Record<string, string> = {
        facility: i18t('qrPrint.typeFacility'),
        system: i18t('qrPrint.typeSystem'),
        part: i18t('qrPrint.typePart'),
    };

    const activeFacilityId = selectedFacilityId || propFacilityId || '';

    // Get facilities for selector
    const { data: facilitiesResponse } = useQuery({
        queryKey: queryKeys.facilities.all(),
        queryFn: () => facilitiesAPI.getAll(),
        enabled: !propFacilityId,
    });
    const facilities = facilitiesResponse?.data || [];

    // Get labels data
    const { data: labelsData, isLoading } = useQuery({
        queryKey: queryKeys.qr.labels(activeFacilityId),
        queryFn: () => qrAPI.getLabels(activeFacilityId),
        enabled: !!activeFacilityId,
    });

    const labels = labelsData?.labels || [];

    const toggleSelect = (id: string) => {
        setSelectedIds((prev) => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    };

    const toggleAll = () => {
        if (selectedIds.size === labels.length) {
            setSelectedIds(new Set());
        } else {
            setSelectedIds(new Set(labels.map((l: any) => l.id)));
        }
    };

    const selectedLabels = labels.filter((l: any) => selectedIds.has(l.id));
    const printLabels = selectedLabels.length > 0 ? selectedLabels : labels;

    const handlePrint = async () => {
        setPrinting(true);

        try {
            // run-8c — jsdelivr CDN script is blocked by prod CSP (Caddyfile script-src
            // 'self' ...). Generate QR data URLs client-side with the bundled `qrcode`
            // package instead and embed them as <img> (CSP img-src 'self' data: blob:).
            const QRCode = (await import('qrcode')).default;
            const dataUrls = await Promise.all(
                printLabels.map((l: any) => QRCode.toDataURL(l.scanUrl, { width: 160, margin: 1 }))
            );

            const printWindow = window.open('', '_blank', 'width=800,height=1000');
            if (!printWindow) {
                toast.error(i18t('qrPrint.popupBlocked'));
                setPrinting(false);
                return;
            }

            const labelsHtml = printLabels.map((label: any, i: number) => `
                <div class="label">
                    <img src="${dataUrls[i]}" width="80" height="80" alt="${(label.name || '').replace(/"/g, '&quot;')}" />
                    <div class="label-name">${label.name}</div>
                    <div class="label-subtitle">${label.subtitle || label.type.toUpperCase()}</div>
                </div>
            `).join('');

            printWindow.document.write(`
                <html>
                <head>
                    <title>QR Labels - ${labelsData?.facility?.name || ''}</title>
                    <style>
                        @page { margin: 10mm; size: A4; }
                        body { font-family: Arial, sans-serif; margin: 0; padding: 0; }
                        .header { text-align: center; margin-bottom: 16px; border-bottom: 1px solid #ddd; padding-bottom: 8px; }
                        .header h1 { font-size: 16px; margin: 0; }
                        .header p { font-size: 11px; color: #666; margin: 4px 0 0; }
                        .grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; }
                        .label {
                            border: 1px solid #ddd; border-radius: 4px; padding: 8px;
                            text-align: center; page-break-inside: avoid;
                        }
                        .label img { width: 80px; height: 80px; }
                        .label-name { font-size: 9px; font-weight: bold; margin-top: 4px; word-break: break-word; line-height: 1.2; }
                        .label-subtitle { font-size: 8px; color: #888; margin-top: 2px; }
                        @media print { .no-print { display: none; } }
                    </style>
                </head>
                <body onload="window.print()">
                    <div class="header">
                        <h1>QR Labels — ${labelsData?.facility?.name || ''}</h1>
                        <p>${printLabels.length} labels • ${new Date().toLocaleDateString('en-US')}</p>
                    </div>
                    <div class="grid" id="label-grid">${labelsHtml}</div>
                </body>
                </html>
            `);
            printWindow.document.close();
        } catch {
            toast.error(i18t('qrPrint.popupBlocked'));
        } finally {
            setPrinting(false);
        }
    };

    const handleDownloadZip = async () => {
        if (printLabels.length === 0) return;
        try {
            const items = printLabels.map((l: any) => ({ entityType: l.type, entityId: l.id }));
            const blob = await qrAPI.batchGenerate(items);
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = `qr-labels-${labelsData?.facility?.name || 'facility'}.zip`;
            link.click();
            URL.revokeObjectURL(url);
            toast.success(i18t('qrPrint.downloadSuccess', { count: printLabels.length }));
        } catch {
            toast.error(i18t('qrPrint.downloadFailed'));
        }
    };

    return (
        <div className="bg-n-panel border border-n-border rounded-lg overflow-hidden">
            {/* Header */}
            <div className="flex items-center justify-between px-4 py-3 border-b border-n-border">
                <div className="flex items-center gap-2">
                    <QrCode className="h-5 w-5 text-n-accent" />
                    <h3 className="text-sm font-semibold text-n-text">
                        {i18t('qrPrint.title')}
                    </h3>
                </div>
                {onClose && (
                    <button onClick={onClose} className="p-1 rounded hover:bg-n-panel-alt text-n-muted">
                        <X className="h-4 w-4" />
                    </button>
                )}
            </div>

            <div className="p-4 space-y-4">
                {/* Facility selector */}
                {!propFacilityId && (
                    <select
                        value={selectedFacilityId}
                        onChange={(e) => {
                            setSelectedFacilityId(e.target.value);
                            setSelectedIds(new Set());
                        }}
                        className="select w-full text-sm"
                    >
                        <option value="">{i18t('qrPrint.selectFacility')}</option>
                        {facilities.map((f: any) => (
                            <option key={f.id} value={f.id}>{f.name}</option>
                        ))}
                    </select>
                )}

                {isLoading ? (
                    <div className="space-y-2">
                        {[1, 2, 3].map((i) => (
                            <div key={i} className="h-10 bg-n-panel-alt rounded animate-pulse" />
                        ))}
                    </div>
                ) : labels.length > 0 ? (
                    <>
                        {/* Select all */}
                        <div className="flex items-center justify-between">
                            <button
                                onClick={toggleAll}
                                className="flex items-center gap-2 text-xs text-n-accent hover:text-n-accent-light"
                            >
                                {selectedIds.size === labels.length ? (
                                    <CheckSquare className="h-4 w-4 text-n-accent" />
                                ) : (
                                    <Square className="h-4 w-4" />
                                )}
                                {i18t('qrPrint.selectAll', { count: labels.length })}
                            </button>
                            <span className="text-xs text-n-muted">
                                {selectedIds.size > 0 ? i18t('qrPrint.selectedCount', { count: selectedIds.size }) : i18t('qrPrint.allWillBePrint')}
                            </span>
                        </div>

                        {/* Labels list */}
                        <div className="max-h-64 overflow-y-auto space-y-1 border border-n-border rounded-lg p-1">
                            {labels.map((label: any) => {
                                const Icon = TYPE_ICONS[label.type] || QrCode;
                                return (
                                    <div
                                        key={label.id}
                                        onClick={() => toggleSelect(label.id)}
                                        className={`flex items-center gap-2 px-2 py-1.5 rounded cursor-pointer transition-colors duration-200 ${
                                            selectedIds.has(label.id)
                                                ? 'bg-n-accent/10'
                                                : 'hover:bg-n-panel-alt'
                                        }`}
                                    >
                                        {selectedIds.has(label.id) ? (
                                            <CheckSquare className="h-3.5 w-3.5 text-n-accent flex-shrink-0" />
                                        ) : (
                                            <Square className="h-3.5 w-3.5 text-n-muted/40 flex-shrink-0" />
                                        )}
                                        <Icon className="h-3.5 w-3.5 text-n-muted flex-shrink-0" />
                                        <span className="text-xs text-n-text-sub truncate flex-1">
                                            {label.name}
                                        </span>
                                        <span className="text-[10px] text-n-muted flex-shrink-0">
                                            {TYPE_LABELS[label.type] || label.type}
                                        </span>
                                    </div>
                                );
                            })}
                        </div>

                        {/* Actions */}
                        <div className="flex items-center gap-2">
                            <button
                                onClick={handlePrint}
                                disabled={printing}
                                className="flex-1 flex items-center justify-center gap-2 text-sm bg-n-accent text-white px-4 py-2 rounded-lg hover:bg-n-accent/90 disabled:opacity-50 transition-colors duration-200"
                            >
                                <Printer className="h-4 w-4" />
                                {printing ? i18t('qrPrint.preparing') : i18t('qrPrint.printCount', { count: printLabels.length })}
                            </button>
                            <button
                                onClick={handleDownloadZip}
                                className="flex items-center justify-center gap-2 text-sm border border-n-border px-4 py-2 rounded-lg hover:bg-n-panel-alt text-n-text-sub transition-colors duration-200"
                            >
                                {i18t('qrPrint.downloadZip')}
                            </button>
                        </div>
                    </>
                ) : activeFacilityId ? (
                    <p className="text-sm text-n-muted text-center py-6">{i18t('qrPrint.noLabelData')}</p>
                ) : null}
            </div>
        </div>
    );
}
