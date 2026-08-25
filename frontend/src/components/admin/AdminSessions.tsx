import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation } from '@tanstack/react-query';
import { formatDistanceToNow } from 'date-fns';
import { Monitor, ShieldCheck, Trash, WarningCircle } from '@phosphor-icons/react';
import { Button } from '../ui/button';
import {
    adminSecurityAPI,
    type AdminSessionRecord,
} from '../../services/adminApi';
import { getDateLocale } from '../../lib/dateLocale';
import type { AdminAuthLevel } from '../../store/adminStore';
import AdminDialog from '../../pages/admin/AdminDialog';

interface AdminSessionsProps {
    sessions: AdminSessionRecord[];
    currentSessionId: string | null;
    currentAuthLevel: AdminAuthLevel | null;
    onSessionRevoked: (session: AdminSessionRecord) => Promise<void> | void;
}

function relativeTime(value: string | null | undefined, fallback: string) {
    if (!value) return fallback;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return fallback;
    return formatDistanceToNow(date, { addSuffix: true, locale: getDateLocale() });
}

export default function AdminSessions({
    sessions,
    currentSessionId,
    currentAuthLevel,
    onSessionRevoked,
}: AdminSessionsProps) {
    const { t } = useTranslation();
    const [targetSession, setTargetSession] = useState<AdminSessionRecord | null>(null);
    const canStepUp = currentAuthLevel === 'PASSWORD'
        || currentAuthLevel === 'PASSWORD_TOTP'
        || currentAuthLevel === 'PASSWORD_WEBAUTHN';

    const revokeMutation = useMutation({
        mutationFn: async (sessionId: string) => adminSecurityAPI.revokeSession(sessionId),
        onSuccess: async () => {
            if (!targetSession) return;
            const revoked = targetSession;
            setTargetSession(null);
            await onSessionRevoked(revoked);
        },
    });

    const authLevelLabels = useMemo<Record<AdminAuthLevel, string>>(() => ({
        PASSWORD: t('auth.password'),
        PASSWORD_TOTP: t('admin.security.authLevels.PASSWORD_TOTP'),
        PASSWORD_WEBAUTHN: t('admin.security.authLevels.PASSWORD_WEBAUTHN'),
        RECOVERY: t('admin.security.authLevels.RECOVERY'),
    }), [t]);

    return (
        <section className="card overflow-hidden">
            <div className="flex flex-col gap-2 border-b border-n-border px-5 py-4">
                <h2 className="text-sm font-semibold text-n-text">{t('admin.security.sessions.title')}</h2>
                <p className="text-xs text-n-muted">{t('admin.security.sessions.description')}</p>
            </div>

            {!canStepUp && (
                <div className="border-b border-n-border bg-n-warn/5 px-5 py-3 text-xs text-n-warn">
                    {t('admin.security.sessions.stepUpRequired')}
                </div>
            )}

            {!sessions.length ? (
                <div className="px-5 py-8 text-sm text-n-muted">{t('admin.security.sessions.empty')}</div>
            ) : (
                <div className="divide-y divide-n-border">
                    {sessions.map((session) => {
                        const isCurrent = session.id === currentSessionId || session.current;
                        const disableCurrentRevoke = isCurrent && !canStepUp;
                        return (
                            <div key={session.id} className="flex flex-col gap-4 px-5 py-4 lg:flex-row lg:items-start lg:justify-between">
                                <div className="space-y-2">
                                    <div className="flex flex-wrap items-center gap-2">
                                        <p className="text-sm font-semibold text-n-text">
                                            {session.userAgent || t('admin.security.sessions.unknownDevice')}
                                        </p>
                                        {isCurrent && <span className="badge badge-info">{t('admin.security.sessions.current')}</span>}
                                        <span className={`badge ${session.authLevel === 'RECOVERY' ? 'badge-warning' : 'badge-success'}`}>
                                            <ShieldCheck size={12} aria-hidden="true" />
                                            {authLevelLabels[session.authLevel]}
                                        </span>
                                    </div>
                                    <div className="grid gap-2 text-xs text-n-muted sm:grid-cols-2">
                                        <p>{t('admin.security.sessions.lastSeen', { time: relativeTime(session.lastSeenAt, t('common.unknownUser')) })}</p>
                                        <p>{t('admin.security.sessions.createdAt', { time: relativeTime(session.createdAt, t('common.unknownUser')) })}</p>
                                        <p>{t('admin.security.sessions.stepUpAt', { time: relativeTime(session.stepUpAt, t('admin.security.sessions.noRecentStepUp')) })}</p>
                                        <p>{t('admin.security.sessions.sessionId', { id: session.id })}</p>
                                    </div>
                                    {disableCurrentRevoke && (
                                        <p className="text-xs text-n-warn">{t('admin.security.sessions.currentNeedsStepUp')}</p>
                                    )}
                                </div>
                                <div className="flex items-center gap-2">
                                    <Button
                                        variant="ghost"
                                        className="text-n-crit"
                                        disabled={disableCurrentRevoke}
                                        onClick={() => setTargetSession(session)}
                                        aria-label={isCurrent ? t('admin.security.sessions.revokeCurrent') : t('admin.security.sessions.revoke')}
                                    >
                                        <Trash size={16} aria-hidden="true" />
                                        {isCurrent ? t('admin.security.sessions.revokeCurrent') : t('admin.security.sessions.revoke')}
                                    </Button>
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}

            <AdminDialog
                open={Boolean(targetSession)}
                title={t('admin.security.sessions.revokeDialogTitle')}
                closeLabel={t('common.closeDialog')}
                onClose={() => {
                    if (!revokeMutation.isPending) {
                        setTargetSession(null);
                    }
                }}
                size="sm"
            >
                <div className="space-y-4">
                    {revokeMutation.isError && (
                        <div className="flex items-start gap-3 rounded-btn border border-n-crit/30 bg-n-crit/10 p-3 text-sm text-n-crit" role="alert">
                            <WarningCircle size={18} className="mt-0.5 shrink-0" aria-hidden="true" />
                            <span>{t('admin.security.sessions.revokeFailed')}</span>
                        </div>
                    )}
                    <div className="rounded-card border border-n-border bg-n-bg p-4 text-sm text-n-text-sub">
                        <div className="flex items-start gap-3">
                            <Monitor size={18} className="mt-0.5 shrink-0 text-n-accent" aria-hidden="true" />
                            <div>
                                <p className="font-semibold text-n-text">
                                    {targetSession?.id === currentSessionId
                                        ? t('admin.security.sessions.revokeCurrent')
                                        : t('admin.security.sessions.revoke')}
                                </p>
                                <p className="mt-1 text-xs text-n-muted">
                                    {targetSession?.id === currentSessionId
                                        ? t('admin.security.sessions.revokeCurrentConfirm')
                                        : t('admin.security.sessions.revokeConfirm')}
                                </p>
                            </div>
                        </div>
                    </div>
                    <div className="flex justify-end gap-2 border-t border-n-border pt-4">
                        <Button variant="ghost" disabled={revokeMutation.isPending} onClick={() => setTargetSession(null)}>
                            {t('common.cancel')}
                        </Button>
                        <Button
                            variant="destructive"
                            loading={revokeMutation.isPending}
                            onClick={() => {
                                if (!targetSession) return;
                                revokeMutation.mutate(targetSession.id);
                            }}
                        >
                            {t('admin.security.sessions.confirmRevoke')}
                        </Button>
                    </div>
                </div>
            </AdminDialog>
        </section>
    );
}
