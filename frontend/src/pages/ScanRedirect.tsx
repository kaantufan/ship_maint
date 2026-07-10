import { useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import toast from 'react-hot-toast';
import { CircleNotch as Loader2 } from '@phosphor-icons/react';
import { parseScanCode, resolveScanPath, type ScanEntityType } from '../lib/scanResolver';

/**
 * ScanRedirect — SPA landing page for QR-code deep links (/scan/:entityType/:entityId).
 * QR labels encode this path (see qrCodeService.ts buildScanUrl); without this route
 * the phone-camera → app flow has nowhere to land in the client-side router.
 */
export default function ScanRedirect() {
    const { entityType, entityId } = useParams<{ entityType: string; entityId: string }>();
    const navigate = useNavigate();
    const { t: i18t } = useTranslation();

    useEffect(() => {
        let cancelled = false;

        const run = async () => {
            const parsed = entityType && entityId
                ? parseScanCode(`/scan/${entityType}/${entityId}`)
                : null;

            if (!parsed) {
                toast.error(i18t('scan.invalid'));
                navigate('/dashboard', { replace: true });
                return;
            }

            try {
                const path = await resolveScanPath(parsed.entityType as ScanEntityType, parsed.entityId);
                if (!cancelled) {
                    navigate(path, { replace: true });
                }
            } catch {
                if (!cancelled) {
                    toast.error(i18t('scan.notFound'));
                    navigate('/dashboard', { replace: true });
                }
            }
        };

        run();

        return () => {
            cancelled = true;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [entityType, entityId]);

    return (
        <div className="min-h-[100dvh] flex items-center justify-center bg-n-bg">
            <div className="text-center">
                <Loader2 size={48} className="mx-auto text-n-accent animate-spin mb-4" />
                <p className="text-sm text-n-muted">{i18t('scan.resolving')}</p>
            </div>
        </div>
    );
}
