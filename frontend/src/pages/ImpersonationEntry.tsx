import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { authAPI } from '../services/api';
import { useAuthStore, type User } from '../store/authStore';
import { replaceBrowserLocation } from '../lib/browserNavigation';

export default function ImpersonationEntry() {
    const { t } = useTranslation();
    const login = useAuthStore((state) => state.login);
    const logout = useAuthStore((state) => state.logout);

    useEffect(() => {
        let active = true;

        const rejectShadowSession = async () => {
            try {
                await authAPI.logout();
            } catch {
                // Local cleanup remains mandatory when the network is unavailable.
            }
            logout();
            try {
                localStorage.removeItem('auth-storage');
            } catch {
                // Private browsing can make localStorage unavailable.
            }
            replaceBrowserLocation('/login');
        };

        void authAPI.me()
            .then((response) => {
                if (!active) return;
                const current = response?.data;
                if (!current || current.sessionType !== 'impersonation') {
                    void rejectShadowSession();
                    return;
                }

                login({
                    ...current,
                    companyName: current.company?.name,
                    terminology: current.company?.terminology,
                } as User);
                replaceBrowserLocation('/');
            })
            .catch(() => {
                void rejectShadowSession();
            });

        return () => {
            active = false;
        };
    }, [login, logout]);

    return (
        <div className="flex min-h-screen items-center justify-center bg-n-bg" aria-busy="true">
            <div role="status" aria-label={t('auth.signingIn')} className="h-9 w-9 animate-spin rounded-full border-2 border-n-accent/25 border-t-n-accent" />
        </div>
    );
}
