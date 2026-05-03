import { useState, useRef } from "react";
import { Upload, CircleNotch as Loader2, CheckCircle, X } from "@phosphor-icons/react";
import { useTranslation } from "react-i18next";

/**
 * CSVImportButton — Generic CSV upload trigger (Audit S4-T39).
 * Caller provides parse + submit handler. Component handles file picker + UI states.
 */
interface CSVImportButtonProps {
    onImport: (file: File) => Promise<{ success: number; errors: string[] }>;
    label?: string;
    accept?: string; // default ".csv"
}

export default function CSVImportButton({ onImport, label, accept = ".csv,text/csv" }: CSVImportButtonProps) {
    const { t } = useTranslation();
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState<{ success: number; errors: string[] } | null>(null);
    const inputRef = useRef<HTMLInputElement>(null);

    const handleFile = async (file: File) => {
        setBusy(true);
        setResult(null);
        try {
            const r = await onImport(file);
            setResult(r);
        } catch (e: any) {
            setResult({ success: 0, errors: [e.message || "Import failed"] });
        } finally {
            setBusy(false);
        }
    };

    return (
        <>
            <input
                ref={inputRef}
                type="file"
                accept={accept}
                hidden
                onChange={(e) => { const f = e.target.files?.[0]; if (f) handleFile(f); e.target.value = ""; }}
            />
            <button
                onClick={() => inputRef.current?.click()}
                disabled={busy}
                className="btn-secondary inline-flex items-center gap-2 min-h-[40px]"
            >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
                {label || t("common.csvImport", "CSV ile İçe Aktar")}
            </button>
            {result && (
                <div className={`mt-2 p-3 rounded-lg border text-sm ${result.errors.length === 0 ? "border-n-ok/30 bg-n-ok/5" : "border-n-warn/30 bg-n-warn/5"}`}>
                    <div className="flex items-start gap-2">
                        {result.errors.length === 0 ? <CheckCircle className="w-4 h-4 text-n-ok flex-shrink-0 mt-0.5" /> : <X className="w-4 h-4 text-n-warn flex-shrink-0 mt-0.5" />}
                        <div className="flex-1 min-w-0">
                            <p className="text-n-text font-medium">{t("common.csvResult", "{{success}} kayıt eklendi", { success: result.success })}</p>
                            {result.errors.length > 0 && (
                                <ul className="mt-1 text-xs text-n-warn space-y-0.5 max-h-32 overflow-y-auto">
                                    {result.errors.slice(0, 5).map((err, i) => <li key={i}>• {err}</li>)}
                                    {result.errors.length > 5 && <li>... {t("common.moreCount", "+{{count}} daha", { count: result.errors.length - 5 })}</li>}
                                </ul>
                            )}
                        </div>
                    </div>
                </div>
            )}
        </>
    );
}
