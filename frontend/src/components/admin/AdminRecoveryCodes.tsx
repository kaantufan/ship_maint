import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Copy, DownloadSimple, Key, WarningCircle } from '@phosphor-icons/react';
import { adminSecurityAPI, type AdminRecoveryStatus } from '../../services/adminApi';
import { useAdminStore } from '../../store/adminStore';
import { Button } from '../ui/button';

interface Props {
    status: AdminRecoveryStatus & { requiredCodes: number };
    revealedCodes: string[];
    onCodesChanged: (codes: string[]) => Promise<void> | void;
}

export default function AdminRecoveryCodes({ status, revealedCodes, onCodesChanged }: Props) {
    const { t } = useTranslation();
    const [totpCode, setTotpCode] = useState('');
    const [copied, setCopied] = useState(false);
    const [copyFailed, setCopyFailed] = useState(false);
    const adminSyncSession = useAdminStore((state) => state.adminSyncSession);
    const regenerate = useMutation({
        mutationFn: () => adminSecurityAPI.regenerateTotpRecoveryCodes(totpCode),
        onSuccess: async ({ codes }) => {
            // Only full authenticator sessions may regenerate, and a full code set completes enrollment.
            adminSyncSession({ isRecoveryRestricted: false });
            setTotpCode('');
            await onCodesChanged(codes);
        },
    });
    const text = revealedCodes.join('\n');

    const copyCodes = async () => {
        try {
            await navigator.clipboard.writeText(text);
            setCopied(true);
            setCopyFailed(false);
        } catch {
            setCopied(false);
            setCopyFailed(true);
        }
    };
    const downloadCodes = () => {
        const url = URL.createObjectURL(new Blob([`${text}\n`], { type: 'text/plain;charset=utf-8' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = 'neryth-admin-recovery-codes.txt';
        link.click();
        URL.revokeObjectURL(url);
    };

    return (
        <section className="card overflow-hidden">
            <div className="border-b border-n-border px-5 py-4">
                <h2 className="text-sm font-semibold text-n-text">{t('admin.security.recovery.title')}</h2>
                <p className="mt-1 text-xs text-n-muted">{t('admin.security.recovery.description')}</p>
            </div>
            <div className="space-y-5 px-5 py-5">
                <div className="flex flex-wrap items-center gap-3">
                    <span className="badge badge-info"><Key size={13} aria-hidden="true" />{status.remainingCodes ?? 0} / {status.requiredCodes} {t('admin.security.recovery.remaining')}</span>
                    <p className="text-xs text-n-muted">{t('admin.security.recovery.oneTimeBody')}</p>
                </div>

                {revealedCodes.length > 0 && (
                    <div className="rounded-card border border-n-warn/35 bg-n-warn/5 p-4">
                        <h3 className="text-sm font-semibold text-n-text">{t('admin.security.recovery.oneTimeTitle')}</h3>
                        <div className="mt-4 grid gap-2 font-mono text-sm sm:grid-cols-2 lg:grid-cols-4">
                            {revealedCodes.map((code) => <code key={code} className="rounded-btn border border-n-border bg-n-bg px-3 py-2 text-center">{code}</code>)}
                        </div>
                        <div className="mt-4 flex flex-wrap gap-2">
                            <Button variant="outline" onClick={() => void copyCodes()} leftIcon={<Copy size={16} aria-hidden="true" />}>{copied ? t('admin.security.recovery.copied') : t('admin.security.recovery.copy')}</Button>
                            <Button variant="outline" onClick={downloadCodes} leftIcon={<DownloadSimple size={16} aria-hidden="true" />}>{t('admin.security.recovery.download')}</Button>
                        </div>
                        {copyFailed && <p className="mt-3 text-sm text-n-crit" role="alert">{t('admin.security.recovery.copyFailed')}</p>}
                    </div>
                )}

                {status.hasCodes && (
                    <div className="max-w-md space-y-3">
                        <label className="label" htmlFor="admin-recovery-regenerate-code">{t('admin.security.recovery.regenerateHint')}</label>
                        <input
                            id="admin-recovery-regenerate-code"
                            className="input text-center font-mono tracking-[0.25em]"
                            value={totpCode}
                            onChange={(event) => setTotpCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                            inputMode="numeric"
                            autoComplete="one-time-code"
                            maxLength={6}
                        />
                        {regenerate.isError && <p className="flex items-center gap-2 text-sm text-n-crit" role="alert"><WarningCircle size={16} aria-hidden="true" />{t('admin.security.recovery.regenerateFailed')}</p>}
                        <Button variant="outline" disabled={totpCode.length !== 6} loading={regenerate.isPending} onClick={() => regenerate.mutate()}>
                            {t('admin.security.recovery.regenerate')}
                        </Button>
                    </div>
                )}
            </div>
        </section>
    );
}
