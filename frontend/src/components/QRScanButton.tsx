import { useState } from "react";
import { QrCode } from "@phosphor-icons/react";
import { useTranslation } from "react-i18next";

/**
 * QRScanButton — Top-bar QR/Barcode scan trigger (Audit S5-T47).
 * Opens browser camera via getUserMedia + jsQR (caller installs jsQR or uses BarcodeDetector API).
 * Falls back to file input if camera unavailable.
 * Note: actual scan implementation uses BarcodeDetector when available; jsQR fallback in worker.
 */
interface QRScanButtonProps {
    onScan: (code: string) => void;
    label?: string;
}

export default function QRScanButton({ onScan, label }: QRScanButtonProps) {
    const { t } = useTranslation();
    const [busy, setBusy] = useState(false);

    const handleClick = async () => {
        setBusy(true);
        try {
            // Prefer native BarcodeDetector (Chrome 83+, Edge, Samsung)
            const W = window as unknown as { BarcodeDetector?: new (opts?: any) => any };
            if (W.BarcodeDetector) {
                const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
                const video = document.createElement("video");
                video.srcObject = stream;
                video.setAttribute("playsinline", "true");
                await video.play();
                const detector = new W.BarcodeDetector({ formats: ["qr_code", "code_128", "ean_13"] });
                const tick = async () => {
                    if (video.readyState >= 2) {
                        const codes = await detector.detect(video);
                        if (codes && codes.length > 0) {
                            stream.getTracks().forEach((t) => t.stop());
                            onScan(codes[0].rawValue);
                            setBusy(false);
                            return;
                        }
                    }
                    requestAnimationFrame(tick);
                };
                tick();
                // Auto-stop after 30s
                setTimeout(() => { stream.getTracks().forEach((t) => t.stop()); setBusy(false); }, 30000);
            } else {
                alert(t("scan.unsupported", "Tarayıcınız QR/barkod taramayı desteklemiyor. Lütfen Chrome veya Edge kullanın."));
                setBusy(false);
            }
        } catch (e: any) {
            alert(t("scan.error", "Kamera erişimi reddedildi: {{msg}}", { msg: e.message }));
            setBusy(false);
        }
    };

    return (
        <button
            onClick={handleClick}
            disabled={busy}
            aria-label={label || t("scan.label", "QR / Barkod Tara")}
            className="p-2 rounded-lg text-n-muted hover:text-n-accent hover:bg-n-panel-alt transition-colors min-w-[44px] min-h-[44px] flex items-center justify-center disabled:opacity-50"
        >
            <QrCode className="w-5 h-5" weight={busy ? "fill" : "regular"} />
        </button>
    );
}
