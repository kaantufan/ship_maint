import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { WarningCircle } from '@phosphor-icons/react';
import NerythLogo from '../components/NerythLogo';
import { authAPI } from '../services/api';
import { useAuthStore } from '../store/authStore';
import { useAdminStore } from '../store/adminStore';

/** Tenant-app landing for an admin impersonation link: spends the one-time code and opens the session. */
export default function ImpersonationHandoff() {
    const { t } = useTranslation();
    const location = useLocation();
    const navigate = useNavigate();
    const codeRef = useRef<string>();
    if (codeRef.current === undefined) {
        codeRef.current = new URLSearchParams(location.hash.slice(1)).get('code') ?? '';
    }
    // The code is single-use; StrictMode's double effect must not spend it twice.
    const exchangeRef = useRef<ReturnType<typeof authAPI.exchangeImpersonation> | null>(null);
    const [failed, setFailed] = useState(false);

    // Drop the code from the address bar and the current history entry.
    useEffect(() => {
        if (location.hash) navigate({ pathname: location.pathname, hash: '' }, { replace: true });
    }, [location.hash, location.pathname, navigate]);

    useEffect(() => {
        if (!codeRef.current) {
            setFailed(true);
            return;
        }
        exchangeRef.current ??= authAPI.exchangeImpersonation(codeRef.current);
        let active = true;
        exchangeRef.current
            .then(({ token, user, companyName }) => {
                if (!active) return;
                useAdminStore.getState().startImpersonation(token, companyName);
                useAuthStore.getState().login(token, { ...user, companyName });
                navigate('/', { replace: true });
            })
            .catch(() => {
                if (active) setFailed(true);
            });
        return () => { active = false; };
    }, [navigate]);

    return (
        <main className="flex min-h-screen items-center justify-center bg-n-bg px-6 text-n-text">
            <div className="card w-full max-w-md p-6 text-center">
                <NerythLogo size={32} className="mx-auto mb-4 text-n-accent" aria-hidden="true" />
                {failed ? (
                    <div role="alert">
                        <WarningCircle size={22} className="mx-auto text-n-crit" aria-hidden="true" />
                        <p className="mt-3 text-sm font-semibold">{t('impersonation.handoffFailed')}</p>
                        <Link to="/login" className="mt-4 inline-block text-sm font-semibold text-n-accent underline">{t('auth.login')}</Link>
                    </div>
                ) : (
                    <p className="text-sm text-n-muted" role="status">{t('impersonation.handoffStarting')}</p>
                )}
            </div>
        </main>
    );
}
