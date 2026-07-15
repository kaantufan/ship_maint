import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '../store/authStore';
import {
    createPreAuthDeviceResetController,
    type LegacyQuarantineReason,
} from '../db/offlineDatabase';

/**
 * Pre-authenticated device recovery surface for data left by the retired V1
 * offline queue. It intentionally renders no tenant/user/entity payload and
 * refuses to inspect the local summary once an authenticated principal exists.
 */
export default function DeviceReset() {
    const { t } = useTranslation();
    const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
    const controller = useMemo(
        () => isAuthenticated ? null : createPreAuthDeviceResetController(),
        [isAuthenticated],
    );
    const [summary, setSummary] = useState<Record<LegacyQuarantineReason, number> | null>(null);
    const [working, setWorking] = useState(false);
    const [message, setMessage] = useState<string | null>(null);

    useEffect(() => {
        if (isAuthenticated) {
            // Do not retain a pre-auth count in memory after authentication.
            setSummary(null);
            setMessage(null);
        }
    }, [isAuthenticated]);

    const inspect = async () => {
        if (isAuthenticated || !controller) return;
        setWorking(true);
        setMessage(null);
        try {
            setSummary(await controller.getSummary());
        } catch {
            setSummary(null);
            setMessage(t('offline.deviceResetUnavailable'));
        } finally {
            setWorking(false);
        }
    };

    const clear = async () => {
        if (isAuthenticated || !controller) return;
        setWorking(true);
        setMessage(null);
        try {
            await controller.clear();
            setSummary(null);
            setMessage(t('offline.deviceResetComplete'));
        } catch {
            setMessage(t('offline.deviceResetUnavailable'));
        } finally {
            setWorking(false);
        }
    };

    if (isAuthenticated) {
        return (
            <main className="min-h-screen flex items-center justify-center p-6 bg-n-bg">
                <section role="alert" className="max-w-md rounded-xl border border-n-border bg-n-panel p-6 text-center">
                    <h1 className="text-lg font-semibold text-n-text">{t('offline.deviceResetUnavailable')}</h1>
                </section>
            </main>
        );
    }

    const total = summary
        ? summary.LEGACY_ACTION_UNSUPPORTED + summary.LEGACY_OWNER_UNKNOWN
        : null;

    return (
        <main className="min-h-screen flex items-center justify-center p-6 bg-n-bg">
            <section className="w-full max-w-md rounded-xl border border-n-border bg-n-panel p-6 space-y-4" aria-labelledby="device-reset-title">
                <div>
                    <h1 id="device-reset-title" className="text-lg font-semibold text-n-text">{t('offline.deviceResetTitle')}</h1>
                    <p className="mt-1 text-sm text-n-muted">{t('offline.deviceResetBody')}</p>
                </div>
                {summary && (
                    <p role="status" data-testid="device-reset-summary" className="text-sm text-n-text-sub">
                        {t('offline.deviceResetCount', { count: total ?? 0 })}
                    </p>
                )}
                {message && <p role="status" className="text-sm text-n-ok">{message}</p>}
                <div className="flex flex-wrap gap-2">
                    <button type="button" className="btn-secondary" onClick={inspect} disabled={working}>
                        {t('offline.deviceResetInspect')}
                    </button>
                    <button type="button" className="btn-primary" onClick={clear} disabled={working}>
                        {t('offline.deviceResetClear')}
                    </button>
                </div>
            </section>
        </main>
    );
}
