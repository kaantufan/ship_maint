import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '../store/authStore';
import { useNetworkStore } from '../store/networkStore';
import { authorizationPrincipalQueryOptions } from '../services/authorizationPrincipal';
import { useSecureSignOut } from '../hooks/useSecureSignOut';
import Layout from './Layout';

function BootstrapFallback({
    failed,
    online,
    retry,
    signOut,
    isSigningOut,
}: {
    failed: boolean;
    online: boolean;
    retry: () => void;
    signOut: () => Promise<void>;
    isSigningOut: boolean;
}) {
    const { t } = useTranslation();
    if (!failed && online) {
        return (
            <div
                className="flex min-h-[100dvh] items-center justify-center bg-n-bg text-n-muted"
                role="status"
                aria-live="polite"
            >
                <span>{t('common.loading')}</span>
            </div>
        );
    }

    return (
        <div className="flex min-h-[100dvh] items-center justify-center bg-n-bg px-4">
            <div className="w-full max-w-sm rounded-card border border-n-border bg-n-panel p-6 text-center shadow-sm">
                <p className="text-sm text-n-text-sub" role="alert">
                    {t('common.connectionError')}
                </p>
                <div className="mt-5 flex justify-center gap-3">
                    {online && (
                        <button type="button" className="btn-secondary min-h-11" onClick={retry}>
                            {t('common.retry')}
                        </button>
                    )}
                    <button
                        type="button"
                        className="btn-ghost min-h-11"
                        onClick={() => void signOut()}
                        disabled={isSigningOut}
                        aria-busy={isSigningOut}
                        aria-label={isSigningOut ? t('common.loading') : t('auth.logout')}
                    >
                        {isSigningOut ? t('common.loading') : t('auth.logout')}
                    </button>
                </div>
            </div>
        </div>
    );
}

/**
 * Authorization changes must discard all shell-local state, while an
 * equivalent /auth/me reconciliation must preserve it. A sanitized persisted
 * principal never reaches the interactive shell until this runtime validates
 * a complete server authorization snapshot.
 */
export default function SessionBoundLayout() {
    const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
    const user = useAuthStore((state) => state.user);
    const isAuthorizationReady = useAuthStore((state) => state.isAuthorizationReady);
    const sessionEpoch = useAuthStore((state) => state.sessionEpoch);
    const applyValidatedPrincipal = useAuthStore((state) => state.applyValidatedPrincipal);
    const isOnline = useNetworkStore((state) => state.isOnline);
    const onlineGeneration = useNetworkStore((state) => state.onlineGeneration);
    const { signOut, isSigningOut } = useSecureSignOut();
    const principalQuery = useQuery(authorizationPrincipalQueryOptions({
        actorId: user?.id ?? null,
        companyId: user?.companyId ?? null,
        onlineGeneration,
        enabled: isAuthenticated && isOnline,
    }));

    useEffect(() => {
        if (!principalQuery.data) return;
        applyValidatedPrincipal(
            principalQuery.data.principal,
            principalQuery.data.expectedEpoch,
        );
    }, [applyValidatedPrincipal, principalQuery.data]);

    if (!isAuthenticated || !user) return null;
    if (!isAuthorizationReady) {
        return (
            <BootstrapFallback
                failed={principalQuery.isError}
                online={isOnline}
                retry={() => {
                    void principalQuery.refetch();
                }}
                signOut={signOut}
                isSigningOut={isSigningOut}
            />
        );
    }
    return <Layout key={sessionEpoch} />;
}
