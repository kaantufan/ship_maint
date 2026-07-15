import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation } from '@tanstack/react-query';
import { formatDistanceToNow } from 'date-fns';
import { ArrowClockwise, Key, ShieldCheck, Trash, WarningCircle } from '@phosphor-icons/react';
import { Button } from '../ui/button';
import {
    adminSecurityAPI,
    type AdminPasskeyRecord,
} from '../../services/adminApi';
import {
    useAdminStore,
    type AdminAuthLevel,
} from '../../store/adminStore';
import { getDateLocale } from '../../lib/dateLocale';
import AdminDialog from '../../pages/admin/AdminDialog';

interface PasskeyEnrollmentProps {
    passkeys: AdminPasskeyRecord[];
    authLevel: AdminAuthLevel | null;
    readyForEnforcement: boolean;
    onChanged: () => Promise<void> | void;
}

function relativeTime(value: string | null | undefined, fallback: string) {
    if (!value) return fallback;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return fallback;
    return formatDistanceToNow(date, { addSuffix: true, locale: getDateLocale() });
}

export default function PasskeyEnrollment({
    passkeys,
    authLevel,
    readyForEnforcement,
    onChanged,
}: PasskeyEnrollmentProps) {
    const { t } = useTranslation();
    const adminSyncSession = useAdminStore((state) => state.adminSyncSession);
    const [dialogOpen, setDialogOpen] = useState(false);
    const [deleteTarget, setDeleteTarget] = useState<AdminPasskeyRecord | null>(null);
    const [passkeyName, setPasskeyName] = useState('');
    const canEnroll = authLevel === 'PASSWORD_WEBAUTHN' || authLevel === 'RECOVERY';
    const canStepUp = authLevel === 'PASSWORD_WEBAUTHN';

    const enrollMutation = useMutation({
        mutationFn: async () => {
            return adminSecurityAPI.enrollPasskey(passkeyName.trim() || t('admin.security.passkeys.defaultName'));
        },
        onSuccess: async (payload) => {
            adminSyncSession({
                adminToken: payload.accessToken,
                adminAuthLevel: 'PASSWORD_WEBAUTHN',
                isRecoveryRestricted: false,
            });
            setDialogOpen(false);
            setPasskeyName('');
            await onChanged();
        },
    });

    const deleteMutation = useMutation({
        mutationFn: async (credentialId: string) => adminSecurityAPI.deletePasskey(credentialId),
        onSuccess: async () => {
            setDeleteTarget(null);
            await onChanged();
        },
    });

    const requirementTone = useMemo(() => {
        if (readyForEnforcement) return 'border-n-ok/35 bg-n-ok/10 text-n-ok';
        return 'border-n-warn/35 bg-n-warn/10 text-n-warn';
    }, [readyForEnforcement]);

    return (
        <section className="card overflow-hidden">
            <div className="flex flex-col gap-4 border-b border-n-border px-5 py-4 lg:flex-row lg:items-start lg:justify-between">
                <div>
                    <h2 className="text-sm font-semibold text-n-text">{t('admin.security.passkeys.title')}</h2>
                    <p className="mt-1 text-xs text-n-muted">{t('admin.security.passkeys.description')}</p>
                </div>
                <div className="flex flex-col items-stretch gap-2 sm:flex-row sm:items-center">
                    <span className={`badge border ${requirementTone}`}>
                        <ShieldCheck size={12} aria-hidden="true" />
                        {readyForEnforcement
                            ? t('admin.security.passkeys.readyForEnforcement')
                            : t('admin.security.passkeys.needMore', { count: Math.max(0, 2 - passkeys.length) })}
                    </span>
                    <Button disabled={!canEnroll} leftIcon={<Key size={16} aria-hidden="true" />} onClick={() => setDialogOpen(true)}>
                        {t('admin.security.passkeys.enroll')}
                    </Button>
                </div>
            </div>

            {!canStepUp && (
                <div className="border-b border-n-border bg-n-warn/5 px-5 py-3 text-xs text-n-warn">
                    {t('admin.security.passkeys.stepUpHint')}
                </div>
            )}

            {!passkeys.length ? (
                <div className="px-5 py-8 text-sm text-n-muted">{t('admin.security.passkeys.empty')}</div>
            ) : (
                <div className="divide-y divide-n-border">
                    {passkeys.map((passkey) => (
                        <div key={passkey.credentialId} className="flex flex-col gap-4 px-5 py-4 lg:flex-row lg:items-start lg:justify-between">
                            <div className="space-y-2">
                                <div className="flex flex-wrap items-center gap-2">
                                    <p className="text-sm font-semibold text-n-text">{passkey.name || t('admin.security.passkeys.defaultName')}</p>
                                    {passkey.backedUp && <span className="badge badge-success">{t('admin.security.passkeys.backedUp')}</span>}
                                    {passkey.deviceType && <span className="badge badge-neutral">{passkey.deviceType}</span>}
                                </div>
                                <div className="grid gap-2 text-xs text-n-muted sm:grid-cols-2">
                                    <p>{t('admin.security.passkeys.lastUsed', { time: relativeTime(passkey.lastUsedAt, t('admin.security.passkeys.neverUsed')) })}</p>
                                    <p>{t('admin.security.passkeys.createdAt', { time: relativeTime(passkey.createdAt, t('common.unknownUser')) })}</p>
                                    <p className="sm:col-span-2">
                                        {t('admin.security.passkeys.transport', {
                                            value: passkey.transports?.length ? passkey.transports.join(', ') : t('admin.security.passkeys.transportUnknown'),
                                        })}
                                    </p>
                                </div>
                            </div>
                            <div className="flex items-center gap-2">
                                <Button
                                    variant="ghost"
                                    className="text-n-crit"
                                    disabled={!canStepUp}
                                    onClick={() => setDeleteTarget(passkey)}
                                    aria-label={t('admin.security.passkeys.remove')}
                                >
                                    <Trash size={16} aria-hidden="true" />
                                    {t('admin.security.passkeys.remove')}
                                </Button>
                            </div>
                        </div>
                    ))}
                </div>
            )}

            <AdminDialog
                open={dialogOpen}
                title={t('admin.security.passkeys.enrollDialogTitle')}
                closeLabel={t('common.closeDialog')}
                onClose={() => {
                    if (!enrollMutation.isPending) {
                        setDialogOpen(false);
                    }
                }}
            >
                <div className="space-y-4">
                    <div className="rounded-card border border-n-border bg-n-bg p-4 text-sm text-n-text-sub">
                        <p className="font-semibold text-n-text">{t('admin.security.passkeys.enrollDialogBody')}</p>
                        <p className="mt-1 text-xs text-n-muted">{t('admin.security.passkeys.enrollDialogHint')}</p>
                    </div>
                    {enrollMutation.isError && (
                        <div className="flex items-start gap-3 rounded-btn border border-n-crit/30 bg-n-crit/10 p-3 text-sm text-n-crit" role="alert">
                            <WarningCircle size={18} className="mt-0.5 shrink-0" aria-hidden="true" />
                            <span>{t('admin.security.passkeys.enrollFailed')}</span>
                        </div>
                    )}
                    <div>
                        <label className="label" htmlFor="admin-passkey-name">{t('common.name')}</label>
                        <input
                            id="admin-passkey-name"
                            className="input mt-2"
                            value={passkeyName}
                            onChange={(event) => setPasskeyName(event.target.value)}
                            placeholder={t('admin.security.passkeys.defaultName')}
                            maxLength={120}
                        />
                    </div>
                    <div className="flex justify-end gap-2 border-t border-n-border pt-4">
                        <Button variant="ghost" disabled={enrollMutation.isPending} onClick={() => setDialogOpen(false)}>
                            {t('common.cancel')}
                        </Button>
                        <Button
                            loading={enrollMutation.isPending}
                            leftIcon={!enrollMutation.isPending ? <ArrowClockwise size={16} aria-hidden="true" /> : undefined}
                            onClick={() => enrollMutation.mutate()}
                        >
                            {enrollMutation.isPending ? t('admin.security.passkeys.enrolling') : t('admin.security.passkeys.confirmEnroll')}
                        </Button>
                    </div>
                </div>
            </AdminDialog>

            <AdminDialog
                open={Boolean(deleteTarget)}
                title={t('admin.security.passkeys.remove')}
                closeLabel={t('common.closeDialog')}
                onClose={() => {
                    if (!deleteMutation.isPending) {
                        setDeleteTarget(null);
                    }
                }}
                size="sm"
            >
                <div className="space-y-4">
                    <p className="text-sm text-n-text-sub">
                        {t('admin.security.passkeys.removeConfirm', {
                            name: deleteTarget?.name || t('admin.security.passkeys.defaultName'),
                        })}
                    </p>
                    <div className="flex justify-end gap-2 border-t border-n-border pt-4">
                        <Button variant="ghost" disabled={deleteMutation.isPending} onClick={() => setDeleteTarget(null)}>
                            {t('common.cancel')}
                        </Button>
                        <Button
                            variant="destructive"
                            loading={deleteMutation.isPending}
                            onClick={() => {
                                if (!deleteTarget) return;
                                deleteMutation.mutate(deleteTarget.credentialId);
                            }}
                        >
                            {t('common.delete')}
                        </Button>
                    </div>
                </div>
            </AdminDialog>
        </section>
    );
}
