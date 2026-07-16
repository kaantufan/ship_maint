import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Copy, DownloadSimple, Key, ShieldCheck, WarningCircle } from '@phosphor-icons/react';
import { adminSecurityAPI, type AdminRecoveryCodesPayload } from '../../services/adminApi';
import { useAdminStore } from '../../store/adminStore';
import { Button } from '../../components/ui/button';
import PasskeyEnrollment from '../../components/admin/PasskeyEnrollment';
import AdminSessions from '../../components/admin/AdminSessions';

export default function AdminSecurity() {
    const { t } = useTranslation();
    const authLevel = useAdminStore((state) => state.adminAuthLevel);
    const sessionId = useAdminStore((state) => state.adminSessionId);
    const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
    const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');

    const inventory = useQuery({
        queryKey: ['admin', 'security', 'inventory'],
        queryFn: () => adminSecurityAPI.listPasskeys(),
    });
    const sessions = useQuery({
        queryKey: ['admin', 'security', 'sessions'],
        queryFn: () => adminSecurityAPI.listSessions(),
    });
    const recoveryMutation = useMutation<AdminRecoveryCodesPayload>({
        mutationFn: () => adminSecurityAPI.regenerateRecoveryCodes(),
        onSuccess: (payload) => {
            setRecoveryCodes(payload.codes);
            setCopyState('idle');
            void inventory.refetch();
        },
    });

    const refresh = async () => {
        await Promise.all([inventory.refetch(), sessions.refetch()]);
    };

    const copyCodes = async () => {
        if (!recoveryCodes) return;
        try {
            await navigator.clipboard.writeText(recoveryCodes.join('\n'));
            setCopyState('copied');
        } catch {
            setCopyState('failed');
        }
    };

    const downloadCodes = () => {
        if (!recoveryCodes) return;
        const blob = new Blob([recoveryCodes.join('\n') + '\n'], { type: 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = 'neryth-admin-recovery-codes.txt';
        anchor.click();
        URL.revokeObjectURL(url);
    };

    if (inventory.isLoading || sessions.isLoading) {
        return <div className="card p-6 text-sm text-n-muted">{t('common.loading')}</div>;
    }

    if (inventory.isError || sessions.isError) {
        return (
            <section className="card p-6" role="alert">
                <div className="flex items-start gap-3 text-sm text-n-crit">
                    <WarningCircle size={20} className="mt-0.5 shrink-0" aria-hidden="true" />
                    <div>
                        <p className="font-semibold">{t('admin.security.loadFailed')}</p>
                        <Button className="mt-4" variant="outline" onClick={() => void refresh()}>{t('common.retry')}</Button>
                    </div>
                </div>
            </section>
        );
    }

    const passkeys = inventory.data?.passkeys ?? [];
    const recovery = inventory.data?.recovery;
    const readyForEnforcement = passkeys.length >= 2 && Boolean(recovery?.hasCodes);

    return (
        <div className="space-y-6">
            <header className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
                <div>
                    <p className="nav-section mb-2">{t('admin.security.navGroup')}</p>
                    <h1 className="text-2xl font-semibold tracking-tight text-n-text sm:text-3xl">{t('admin.security.title')}</h1>
                    <p className="mt-1 max-w-2xl text-sm text-n-muted">{t('admin.security.subtitle')}</p>
                </div>
                <span className={`badge border ${readyForEnforcement ? 'border-n-ok/35 bg-n-ok/10 text-n-ok' : 'border-n-warn/35 bg-n-warn/10 text-n-warn'}`}>
                    <ShieldCheck size={13} aria-hidden="true" />
                    {readyForEnforcement ? t('admin.security.ready') : t('admin.security.notReady')}
                </span>
            </header>

            <section className="grid gap-4 md:grid-cols-3">
                <div className="card p-5"><p className="nav-section">{t('admin.security.summary.mode')}</p><p className="mt-2 text-xl font-semibold text-n-text">{inventory.data?.enforcementMode === 'required' ? t('admin.security.summary.required') : t('admin.security.summary.observe')}</p></div>
                <div className="card p-5"><p className="nav-section">{t('admin.security.summary.passkeys')}</p><p className="mt-2 text-xl font-semibold text-n-text">{passkeys.length} / 2</p></div>
                <div className="card p-5"><p className="nav-section">{t('admin.security.summary.recovery')}</p><p className="mt-2 text-xl font-semibold text-n-text">{recovery?.remainingCodes ?? 0}</p></div>
            </section>

            <PasskeyEnrollment passkeys={passkeys} authLevel={authLevel} readyForEnforcement={readyForEnforcement} onChanged={refresh} />

            <section className="card overflow-hidden">
                <div className="flex flex-col gap-3 border-b border-n-border px-5 py-4 md:flex-row md:items-center md:justify-between">
                    <div>
                        <h2 className="text-sm font-semibold text-n-text">{t('admin.security.recovery.title')}</h2>
                        <p className="mt-1 text-xs text-n-muted">{t('admin.security.recovery.description')}</p>
                    </div>
                    <Button variant="outline" disabled={authLevel !== 'PASSWORD_WEBAUTHN'} loading={recoveryMutation.isPending} leftIcon={<Key size={16} aria-hidden="true" />} onClick={() => recoveryMutation.mutate()}>
                        {t('admin.security.recovery.regenerate')}
                    </Button>
                </div>
                <div className="px-5 py-4">
                    {authLevel !== 'PASSWORD_WEBAUTHN' && <p className="mb-3 text-xs text-n-warn">{t('admin.security.recovery.stepUpHint')}</p>}
                    <p className="text-sm text-n-text-sub">{recovery?.remainingCodes ?? 0} / {recovery?.totalCodes ?? 0} {t('admin.security.recovery.remaining')}</p>
                    {recoveryCodes && (
                        <div className="mt-4 rounded-card border border-n-warn/30 bg-n-warn/10 p-4">
                            <p className="text-sm font-semibold text-n-text">{t('admin.security.recovery.oneTimeTitle')}</p>
                            <p className="mt-1 text-xs text-n-muted">{t('admin.security.recovery.oneTimeBody')}</p>
                            <pre className="mt-4 grid grid-cols-2 gap-2 rounded-btn bg-n-bg p-4 font-mono text-xs text-n-text sm:grid-cols-5">{recoveryCodes.map((code) => <code key={code}>{code}</code>)}</pre>
                            <div className="mt-4 flex flex-wrap gap-2">
                                <Button size="sm" variant="outline" leftIcon={<Copy size={15} aria-hidden="true" />} onClick={() => void copyCodes()}>{copyState === 'copied' ? t('admin.security.recovery.copied') : t('admin.security.recovery.copy')}</Button>
                                <Button size="sm" variant="outline" leftIcon={<DownloadSimple size={15} aria-hidden="true" />} onClick={downloadCodes}>{t('admin.security.recovery.download')}</Button>
                                {copyState === 'failed' && <span className="self-center text-xs text-n-crit">{t('admin.security.recovery.copyFailed')}</span>}
                            </div>
                        </div>
                    )}
                </div>
            </section>

            <AdminSessions sessions={sessions.data?.sessions ?? []} currentSessionId={sessionId} currentAuthLevel={authLevel} onSessionRevoked={refresh} />
        </div>
    );
}
