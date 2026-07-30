import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
    isAuthoritativeAuthorizationPrincipal,
    useAuthStore,
    type User,
    type UserRole,
} from '../store/authStore';
import { useNetworkStore } from '../store/networkStore';
import { authAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import Layout from './Layout';

const USER_ROLES: ReadonlySet<string> = new Set<UserRole>([
    'SUPER_ADMIN',
    'ADMIN',
    'MANAGER',
    'TECHNICIAN',
    'VIEWER',
    'REQUESTER',
]);

interface BootstrapResult {
    principal: User;
    expectedEpoch: number;
}

function normalizePrincipal(payload: unknown): User | null {
    if (!payload || typeof payload !== 'object') return null;
    const candidate = payload as Partial<User>;
    if (
        typeof candidate.id !== 'string'
        || typeof candidate.email !== 'string'
        || typeof candidate.name !== 'string'
        || typeof candidate.role !== 'string'
        || !USER_ROLES.has(candidate.role)
        || typeof candidate.companyId !== 'string'
    ) {
        return null;
    }
    const companyName = candidate.companyName ?? candidate.company?.name;
    const principal: User = {
        ...candidate,
        id: candidate.id,
        email: candidate.email,
        name: candidate.name,
        role: candidate.role as UserRole,
        companyId: candidate.companyId,
        companyName: typeof companyName === 'string' ? companyName : '',
        terminology: candidate.terminology ?? candidate.company?.terminology ?? undefined,
    };
    return isAuthoritativeAuthorizationPrincipal(principal) ? principal : null;
}

async function fetchAuthorizationPrincipal(): Promise<BootstrapResult> {
    const expectedEpoch = useAuthStore.getState().sessionEpoch;
    const response = await authAPI.me();
    const principal = normalizePrincipal(response?.data);
    if (!principal) {
        throw new Error('Invalid authorization principal response');
    }
    return { principal, expectedEpoch };
}

function BootstrapFallback({
    failed,
    online,
    retry,
    logout,
}: {
    failed: boolean;
    online: boolean;
    retry: () => void;
    logout: () => void;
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
                    <button type="button" className="btn-ghost min-h-11" onClick={logout}>
                        {t('auth.logout')}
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
    const logout = useAuthStore((state) => state.logout);
    const isOnline = useNetworkStore((state) => state.isOnline);
    const principalQuery = useQuery({
        queryKey: queryKeys.auth.me(),
        queryFn: fetchAuthorizationPrincipal,
        enabled: isAuthenticated && Boolean(user) && isOnline,
        retry: false,
        staleTime: 5 * 60 * 1000,
    });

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
                logout={logout}
            />
        );
    }
    return <Layout key={sessionEpoch} />;
}
