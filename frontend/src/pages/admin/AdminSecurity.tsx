import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { WarningCircle } from '@phosphor-icons/react';
import { adminSecurityAPI } from '../../services/adminApi';
import { useAdminStore } from '../../store/adminStore';
import { Button } from '../../components/ui/button';
import AdminSessions from '../../components/admin/AdminSessions';

export default function AdminSecurity() {
    const { t } = useTranslation();
    const authLevel = useAdminStore((state) => state.adminAuthLevel);
    const sessionId = useAdminStore((state) => state.adminSessionId);
    const sessions = useQuery({
        queryKey: ['admin', 'security', 'sessions'],
        queryFn: () => adminSecurityAPI.listSessions(),
    });

    const refresh = async () => {
        await sessions.refetch();
    };

    if (sessions.isLoading) {
        return <div className="card p-6 text-sm text-n-muted">{t('common.loading')}</div>;
    }

    if (sessions.isError) {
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

    return (
        <div className="space-y-6">
            <header>
                <p className="nav-section mb-2">{t('admin.security.navGroup')}</p>
                <h1 className="text-2xl font-semibold tracking-tight text-n-text sm:text-3xl">{t('admin.security.title')}</h1>
                <p className="mt-1 max-w-2xl text-sm text-n-muted">{t('admin.security.sessions.description')}</p>
            </header>

            <AdminSessions
                sessions={sessions.data?.sessions ?? []}
                currentSessionId={sessionId}
                currentAuthLevel={authLevel}
                onSessionRevoked={refresh}
            />
        </div>
    );
}
