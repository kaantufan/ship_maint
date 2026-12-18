import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { CheckCircle, CircleNotch as Loader2 } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import toast from 'react-hot-toast';
import NerythLogo from '../components/NerythLogo';
import { authAPI } from '../services/api';
import { apiErrorCode } from '../lib/apiError';
import { safeNavigationPath } from '../lib/safeNavigation';
import { useAuthStore } from '../store/authStore';

export default function WorkspaceSelect() {
    const { t } = useTranslation();
    const navigate = useNavigate();
    // Where Login was asked to return (protected deep link or expired-session page), checked again here.
    const returnTo = safeNavigationPath((useLocation().state as { returnTo?: unknown } | null)?.returnTo) ?? '/';
    const headingRef = useRef<HTMLHeadingElement>(null);
    const submittingRef = useRef(false);
    const pending = useAuthStore((state) => state.pendingWorkspaceSelection);
    const clearWorkspaceSelection = useAuthStore((state) => state.clearWorkspaceSelection);
    const login = useAuthStore((state) => state.login);
    const [isLoading, setIsLoading] = useState(false);

    useEffect(() => {
        headingRef.current?.focus();
        if (!pending || pending.expiresAt <= Date.now()) {
            clearWorkspaceSelection();
            navigate('/login', { replace: true });
            return undefined;
        }
        const timeout = window.setTimeout(() => {
            clearWorkspaceSelection();
            navigate('/login', { replace: true });
        }, pending.expiresAt - Date.now());
        return () => window.clearTimeout(timeout);
    }, [clearWorkspaceSelection, navigate, pending]);

    if (!pending || pending.expiresAt <= Date.now()) return null;

    const selectWorkspace = async (workspaceOpaqueId: string) => {
        if (submittingRef.current) return;
        submittingRef.current = true;
        setIsLoading(true);
        try {
            const response = await authAPI.selectWorkspace(
                pending.workspaceSelectionToken,
                workspaceOpaqueId,
            );
            if (!response.success || !response.data || response.data.status !== 'authenticated') {
                clearWorkspaceSelection();
                toast.error(t('auth.workspaceSelectionExpired'));
                navigate('/login', { replace: true });
                return;
            }
            login(response.data.accessToken, response.data.user);
            toast.success(t('auth.welcomeMessage'));
            navigate(returnTo, { replace: true });
        } catch (error: unknown) {
            clearWorkspaceSelection();
            toast.error(t(apiErrorCode(error) === 'DEVICE_LIMIT_REACHED'
                ? 'errors.DEVICE_LIMIT_REACHED'
                : 'auth.workspaceSelectionExpired'));
            navigate('/login', { replace: true });
        } finally {
            submittingRef.current = false;
            setIsLoading(false);
        }
    };

    return (
        <main className="auth-light min-h-screen flex items-center justify-center bg-n-bg p-6">
            <section className="card w-full max-w-md p-7" aria-labelledby="workspace-select-title">
                <div className="mb-7 flex items-center gap-3">
                    <div className="rounded-card flex h-10 w-10 items-center justify-center bg-n-accent text-[rgb(var(--n-on-accent))]">
                        <NerythLogo size={24} />
                    </div>
                    <div>
                        <h1
                            ref={headingRef}
                            id="workspace-select-title"
                            tabIndex={-1}
                            className="text-xl font-bold text-n-text outline-none"
                        >
                            {t('auth.selectWorkspace')}
                        </h1>
                        <p className="mt-1 text-sm text-n-muted">{t('auth.selectWorkspaceDescription')}</p>
                    </div>
                </div>

                <ul className="space-y-3" aria-label={t('auth.availableWorkspaces')}>
                    {pending.workspaces.map((workspace) => (
                        <li key={workspace.opaqueId}>
                            <button
                                type="button"
                                disabled={isLoading}
                                onClick={() => void selectWorkspace(workspace.opaqueId)}
                                className="flex w-full items-center gap-3 rounded-btn border border-n-border bg-n-bg p-4 text-start transition hover:border-n-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-n-accent disabled:cursor-wait disabled:opacity-60"
                            >
                                <span className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-card bg-n-accent/10 text-n-accent">
                                    {workspace.logoUrl ? (
                                        <img src={workspace.logoUrl} alt="" className="h-full w-full object-contain" />
                                    ) : (
                                        <NerythLogo size={22} />
                                    )}
                                </span>
                                <span className="min-w-0 flex-1 truncate font-semibold text-n-text">{workspace.displayName}</span>
                                {isLoading ? <Loader2 size={20} className="animate-spin" aria-label={t('common.loading')} /> : <CheckCircle size={20} aria-hidden="true" />}
                            </button>
                        </li>
                    ))}
                </ul>

                <button
                    type="button"
                    disabled={isLoading}
                    onClick={() => {
                        clearWorkspaceSelection();
                        navigate('/login', { replace: true });
                    }}
                    className="mt-6 text-sm font-medium text-n-accent hover:underline disabled:opacity-60"
                >
                    {t('auth.useDifferentEmail')}
                </button>
            </section>
        </main>
    );
}
