import { useState } from "react";
import { useTranslation } from "react-i18next";
import { FilePdf, FileXls, FileCsv } from "@phosphor-icons/react";
import Modal from "./Modal";

/**
 * ReportPreviewModal — Report preview + format selector (Audit S4-T42).
 * Shows generated report metadata + export buttons (PDF/Excel/CSV).
 */
interface ReportPreviewModalProps {
    isOpen: boolean;
    onClose: () => void;
    reportTitle: string;
    summary?: { label: string; value: string | number }[];
    onExport: (format: "pdf" | "excel" | "csv") => void | Promise<void>;
    previewContent?: React.ReactNode;
}

export default function ReportPreviewModal({ isOpen, onClose, reportTitle, summary, onExport, previewContent }: ReportPreviewModalProps) {
    const { t } = useTranslation();
    const [exporting, setExporting] = useState<string | null>(null);

    const handleExport = async (fmt: "pdf" | "excel" | "csv") => {
        setExporting(fmt);
        try { await onExport(fmt); } finally { setExporting(null); }
    };

    return (
        <Modal isOpen={isOpen} onClose={onClose} title={reportTitle} size="lg">
            {summary && summary.length > 0 && (
                <div className="grid grid-cols-2 md:grid-cols-3 gap-3 mb-4">
                    {summary.map((s, i) => (
                        <div key={i} className="p-3 rounded-lg bg-n-panel-alt">
                            <p className="text-xs text-n-muted">{s.label}</p>
                            <p className="text-lg font-semibold text-n-text mt-0.5">{s.value}</p>
                        </div>
                    ))}
                </div>
            )}
            {previewContent && (
                <div className="border border-n-border rounded-lg p-4 mb-4 max-h-64 overflow-y-auto bg-n-panel-alt/30">
                    {previewContent}
                </div>
            )}
            <div className="flex flex-wrap gap-2 pt-3 border-t border-n-border">
                <button
                    onClick={() => handleExport("pdf")}
                    disabled={!!exporting}
                    className="btn-primary inline-flex items-center gap-2 min-h-[40px]"
                >
                    <FilePdf className="w-4 h-4" />
                    {t("reports.exportPdf", "PDF İndir")}
                    {exporting === "pdf" && <span className="text-xs opacity-70">...</span>}
                </button>
                <button
                    onClick={() => handleExport("excel")}
                    disabled={!!exporting}
                    className="btn-secondary inline-flex items-center gap-2 min-h-[40px]"
                >
                    <FileXls className="w-4 h-4" />
                    {t("reports.exportExcel", "Excel İndir")}
                </button>
                <button
                    onClick={() => handleExport("csv")}
                    disabled={!!exporting}
                    className="btn-secondary inline-flex items-center gap-2 min-h-[40px]"
                >
                    <FileCsv className="w-4 h-4" />
                    {t("reports.exportCsv", "CSV İndir")}
                </button>
            </div>
        </Modal>
    );
}
