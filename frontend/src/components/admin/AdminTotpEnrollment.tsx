import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { CheckCircle, DeviceMobile, QrCode, WarningCircle } from '@phosphor-icons/react';
import { adminSecurityAPI, type AdminAuthenticatorStatus } from '../../services/adminApi';
import { useAdminStore } from '../../store/adminStore';
import { Button } from '../ui/button';

interface Props {
    status: AdminAuthenticatorStatus;
    onEnabled: (codes: string[]) => Promise<void> | void;
}

export default function AdminTotpEnrollment({ status, onEnabled }: Props) {
    const { t } = useTranslation();
    const adminSyncSession = useAdminStore((state) => state.adminSyncSession);
    const [setup, setSetup] = useState<Awaited<ReturnType<typeof adminSecurityAPI.startTotpSetup>> | null>(null);
    const [code, setCode] = useState('');

    const setupMutation = useMutation({
        mutationFn: () => adminSecurityAPI.startTotpSetup(),
        onSuccess: setSetup,
    });
    const enableMutation = useMutation({
        mutationFn: () => adminSecurityAPI.enableTotp(code),
        onSuccess: async (payload) => {
            adminSyncSession({
                adminToken: payload.accessToken,
                adminAuthLevel: 'PASSWORD_TOTP',
                isRecoveryRestricted: false,
            });
            setSetup(null);
            setCode('');
            await onEnabled(payload.recoveryCodes);
        },
    });

    return (
        <section className="card overflow-hidden">
            <div className="flex flex-col gap-4 border-b border-n-border px-5 py-4 sm:flex-row sm:items-start sm:justify-between">
                <div>
                    <h2 className="text-sm font-semibold text-n-text">{t('admin.security.authenticator.title')}</h2>
                    <p className="mt-1 text-xs text-n-muted">{t('admin.security.authenticator.description')}</p>
                </div>
                {status.enabled ? (
                    <span className="badge badge-success"><CheckCircle size={13} aria-hidden="true" />{t('admin.security.authenticator.enabled')}</span>
                ) : (
                    <Button onClick={() => setupMutation.mutate()} loading={setupMutation.isPending} leftIcon={<DeviceMobile size={16} aria-hidden="true" />}>
                        {t('admin.security.authenticator.startSetup')}
                    </Button>
                )}
            </div>

            {status.enabled && !setup && (
                <div className="flex flex-col gap-3 px-5 py-5 sm:flex-row sm:items-center sm:justify-between">
                    <p className="text-sm text-n-text-sub">{t('admin.security.authenticator.enabledHint')}</p>
                    <Button variant="outline" onClick={() => setupMutation.mutate()} loading={setupMutation.isPending}>
                        {t('admin.security.authenticator.replace')}
                    </Button>
                </div>
            )}

            {setupMutation.isError && (
                <div className="m-5 flex items-start gap-3 rounded-btn border border-n-crit/30 bg-n-crit/10 p-3 text-sm text-n-crit" role="alert">
                    <WarningCircle size={18} className="mt-0.5 shrink-0" aria-hidden="true" />
                    <span>{t('admin.security.authenticator.setupFailed')}</span>
                </div>
            )}

            {setup && (
                <div className="grid gap-6 px-5 py-5 lg:grid-cols-[280px_minmax(0,1fr)]">
                    <div className="flex flex-col items-center rounded-card border border-n-border bg-white p-4">
                        <img src={setup.qrDataUrl} alt={t('admin.security.authenticator.qrAlt')} width={256} height={256} className="h-64 w-64 max-w-full" />
                        <span className="mt-3 inline-flex items-center gap-2 text-xs text-n-muted"><QrCode size={15} aria-hidden="true" />{t('admin.security.authenticator.scanQr')}</span>
                    </div>
                    <div className="space-y-5">
                        <div>
                            <p className="text-sm font-semibold text-n-text">{t('admin.security.authenticator.manualTitle')}</p>
                            <p className="mt-1 text-xs text-n-muted">{t('admin.security.authenticator.manualHint')}</p>
                            <code className="mt-3 block break-all rounded-btn border border-n-border bg-n-bg px-3 py-3 font-mono text-sm text-n-text">{setup.secret}</code>
                        </div>
                        <div>
                            <label className="label" htmlFor="admin-enable-totp">{t('admin.login.authenticatorCode')}<span className="text-n-crit" aria-hidden="true"> *</span></label>
                            <input
                                id="admin-enable-totp"
                                className="input mt-2 max-w-xs text-center font-mono text-xl tracking-[0.35em]"
                                value={code}
                                onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                                inputMode="numeric"
                                autoComplete="one-time-code"
                                pattern="[0-9]{6}"
                                maxLength={6}
                            />
                        </div>
                        {enableMutation.isError && <p className="text-sm text-n-crit" role="alert">{t('admin.security.authenticator.verifyFailed')}</p>}
                        <div className="flex flex-wrap gap-3">
                            <Button disabled={code.length !== 6} loading={enableMutation.isPending} onClick={() => enableMutation.mutate()}>
                                {t('admin.security.authenticator.enable')}
                            </Button>
                            <Button variant="ghost" disabled={enableMutation.isPending} onClick={() => { setSetup(null); setCode(''); }}>
                                {t('common.cancel')}
                            </Button>
                        </div>
                    </div>
                </div>
            )}
        </section>
    );
}
