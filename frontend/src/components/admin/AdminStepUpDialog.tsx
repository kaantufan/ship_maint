import { type FormEvent, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { WarningCircle } from '@phosphor-icons/react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../ui/dialog';
import { Button } from '../ui/button';
import { adminErrorMessage, adminSecurityAPI, registerAdminStepUpPrompt } from '../../services/adminApi';
import { useAdminStore } from '../../store/adminStore';

// In-session code checks have no short window, so a 429 is the 24-hour cap; near its end a minute count is still honest.
const MINUTE_COUNTDOWN_MAX_MS = 15 * 60_000;

type StepUpFailure = { response?: { status?: number; data?: { error?: { code?: unknown }; retryAfterMs?: unknown } } };

function stepUpFailureMessage(error: unknown, t: TFunction): string {
    const response = (error as StepUpFailure)?.response;
    const retryAfterMs = response?.data?.retryAfterMs;
    if (response?.status === 429 && typeof retryAfterMs === 'number' && retryAfterMs > 0) {
        return retryAfterMs > MINUTE_COUNTDOWN_MAX_MS
            ? t('admin.stepUp.dailyLimit')
            : t('admin.stepUp.retryInMinutes', { minutes: Math.ceil(retryAfterMs / 60_000) });
    }
    if (response?.status === 503) return t('admin.stepUp.unavailable');
    return adminErrorMessage(error, t, t('admin.login.errors.authenticatorFailed'));
}

/**
 * In-place authenticator step-up. The admin API asks for it when a
 * step-up-gated call answers ADMIN_STEP_UP_REQUIRED; only the server's new
 * token is stored, and the blocked call is sent again for the server to judge.
 */
export default function AdminStepUpDialog() {
    const { t } = useTranslation();
    const [open, setOpen] = useState(false);
    const [code, setCode] = useState('');
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(false);
    const resolveRef = useRef<((confirmed: boolean) => void) | null>(null);

    const settle = (confirmed: boolean) => {
        resolveRef.current?.(confirmed);
        resolveRef.current = null;
        setOpen(false);
        setCode('');
        setError('');
    };

    useEffect(() => {
        const unregister = registerAdminStepUpPrompt(() => new Promise<boolean>((resolve) => {
            resolveRef.current = resolve;
            setCode('');
            setError('');
            setOpen(true);
        }));
        return () => {
            unregister();
            resolveRef.current?.(false);
            resolveRef.current = null;
        };
    }, []);

    const submit = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        if (code.length !== 6 || loading) return;
        setLoading(true);
        setError('');
        try {
            const { accessToken } = await adminSecurityAPI.stepUpTotp(code);
            useAdminStore.getState().adminSyncSession({ adminToken: accessToken });
            settle(true);
        } catch (stepUpError: unknown) {
            // The API client has already signed out and is loading the login page; the blocked call is dropped.
            if ((stepUpError as StepUpFailure)?.response?.data?.error?.code === 'ADMIN_MFA_SESSION_ENDED') {
                settle(false);
                return;
            }
            setCode('');
            setError(stepUpFailureMessage(stepUpError, t));
        } finally {
            setLoading(false);
        }
    };

    return (
        <Dialog open={open} onOpenChange={(next) => { if (!next && !loading) settle(false); }}>
            <DialogContent aria-labelledby="admin-step-up-title" aria-describedby="admin-step-up-description">
                <form onSubmit={submit} className="space-y-5 p-6">
                    <DialogHeader className="p-0 pe-8">
                        <DialogTitle id="admin-step-up-title">{t('admin.stepUp.title')}</DialogTitle>
                        <DialogDescription id="admin-step-up-description">{t('admin.stepUp.description')}</DialogDescription>
                    </DialogHeader>
                    {error && (
                        <div className="flex items-start gap-3 rounded-btn border border-n-crit/30 bg-n-crit/10 p-3 text-sm text-n-crit" role="alert">
                            <WarningCircle size={18} className="mt-0.5 shrink-0" aria-hidden="true" />
                            <span>{error}</span>
                        </div>
                    )}
                    <div>
                        <label className="label" htmlFor="admin-step-up-code">{t('admin.login.authenticatorCode')}</label>
                        <input
                            id="admin-step-up-code"
                            value={code}
                            onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                            className="input mt-2 text-center font-mono text-xl tracking-[0.35em]"
                            inputMode="numeric"
                            autoComplete="one-time-code"
                            pattern="[0-9]{6}"
                            minLength={6}
                            maxLength={6}
                            required
                        />
                    </div>
                    <div className="flex flex-wrap justify-end gap-3">
                        <Button type="button" variant="ghost" onClick={() => settle(false)} disabled={loading}>
                            {t('common.cancel')}
                        </Button>
                        <Button type="submit" loading={loading} disabled={code.length !== 6}>
                            {t('admin.stepUp.confirm')}
                        </Button>
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}
