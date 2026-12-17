import { type FormEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { CheckCircle, Clock, Info, WarningCircle } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import LanguageSelector from '../components/LanguageSelector';
import NerythLogo from '../components/NerythLogo';
import PublicTurnstile from '../components/PublicTurnstile';
import { authAPI } from '../services/api';
import { SELF_REGISTRATION_TURNSTILE_ACTION } from '../lib/turnstile';
import type { VerifyEmailResponse } from '../services/api/auth';
import { apiErrorCode } from '../lib/apiError';
import { satisfiesPasswordPolicy } from '../lib/passwordPolicy';

type ResultState = 'verifying' | 'success' | 'workspace-ready' | 'pending-approval' | 'expired' | 'already-used' | 'link-used-or-expired' | 'unavailable' | 'setup' | 'saving' | 'setup-closed';
type ResendStatus = 'idle' | 'sending' | 'queued' | 'failed';
const DEFAULT_SETUP_EXPIRY_SECONDS = 30 * 60;

/**
 * States where the account is still unverified and the visible copy tells the
 * user to request a new link. Without a resend action these are dead ends: the
 * owner can never activate the workspace and login stays closed.
 */
const RESENDABLE_STATES: ReadonlySet<ResultState> = new Set(['expired', 'link-used-or-expired', 'unavailable']);

/**
 * The email is verified but this setup token can no longer set the password
 * (expired, used, superseded, or the account changed). A new verification link
 * cannot help; the way forward is sign-in or forgot-password.
 */
const SETUP_CLOSED_CODES: ReadonlySet<string> = new Set(['INVALID_TOKEN', 'SETUP_CHALLENGE_STALE', 'ALREADY_SET', 'SETUP_NOT_AVAILABLE']);

function errorState(error: unknown): ResultState {
    const code = apiErrorCode(error);
    if (code === 'VERIFICATION_TOKEN_EXPIRED') return 'expired';
    // One answer for a used, expired or unknown link, so the copy must not claim which.
    if (code === 'VERIFICATION_TOKEN_INVALID_OR_EXPIRED') return 'link-used-or-expired';
    if (code === 'VERIFICATION_TOKEN_ALREADY_USED' || code === 'ALREADY_SET') return 'already-used';
    return 'unavailable';
}

export default function VerifyEmailResult() {
    const { t } = useTranslation();
    const location = useLocation();
    const navigate = useNavigate();
    const initialRequestRef = useRef<{
        token: string;
        purpose: 'email-change' | 'verification';
    }>();
    if (!initialRequestRef.current) {
        const params = new URLSearchParams(location.search);
        initialRequestRef.current = {
            token: params.get('token')?.trim() || '',
            purpose: params.get('purpose') === 'email-change' ? 'email-change' : 'verification',
        };
    }

    const requestPromiseRef = useRef<Promise<VerifyEmailResponse | { success: boolean }> | null>(null);
    const [state, setState] = useState<ResultState>('verifying');
    const [setupToken, setSetupToken] = useState('');
    const [setupExpiresAt, setSetupExpiresAt] = useState<number | null>(null);
    const [awaitingApproval, setAwaitingApproval] = useState(false);
    const [password, setPassword] = useState('');
    const [confirmPassword, setConfirmPassword] = useState('');
    const [formError, setFormError] = useState('');
    const [resendEmail, setResendEmail] = useState('');
    const [resendSubdomain, setResendSubdomain] = useState('');
    const [resendStatus, setResendStatus] = useState<ResendStatus>('idle');
    const [resendError, setResendError] = useState('');
    const [resendTurnstileToken, setResendTurnstileToken] = useState('');
    const [resendTurnstileResetKey, setResendTurnstileResetKey] = useState(0);
    const turnstileRequired = Boolean(String(import.meta.env.VITE_TURNSTILE_SITE_KEY || '').trim());

    useLayoutEffect(() => {
        if (location.search) navigate(location.pathname, { replace: true });
    }, [location.pathname, location.search, navigate]);

    useEffect(() => {
        const request = initialRequestRef.current!;
        if (!request.token) {
            setState('unavailable');
            return;
        }
        if (!requestPromiseRef.current) {
            requestPromiseRef.current = request.purpose === 'email-change'
                ? authAPI.confirmEmailChange(request.token)
                : authAPI.verifyEmail(request.token);
        }

        let active = true;
        requestPromiseRef.current
            .then((response) => {
                if (!active) return;
                if (!response.success) {
                    setState('unavailable');
                    return;
                }
                if (request.purpose === 'email-change') {
                    setState('success');
                    return;
                }
                const verification = response as VerifyEmailResponse;
                // Structured fields decide; message text is never inspected.
                const pendingApproval = verification.registrationOutcome === 'PENDING_ADMIN_APPROVAL'
                    || verification.status === 'PENDING_ADMIN_APPROVAL';
                if (verification.active === true && !pendingApproval) {
                    setState('success');
                    return;
                }
                const nextSetupToken = typeof verification.setupToken === 'string'
                    ? verification.setupToken.trim()
                    : '';
                if (nextSetupToken.length < 20) {
                    setState(pendingApproval ? 'pending-approval' : 'unavailable');
                    return;
                }
                // Self-registered owners (open and evaluation) set their password here, like invited users.
                setAwaitingApproval(pendingApproval);
                const expiresInSeconds = typeof verification.expiresIn === 'number'
                    && Number.isFinite(verification.expiresIn)
                    && verification.expiresIn > 0
                    ? verification.expiresIn
                    : DEFAULT_SETUP_EXPIRY_SECONDS;
                setSetupToken(nextSetupToken);
                setSetupExpiresAt(Date.now() + expiresInSeconds * 1000);
                setState('setup');
            })
            .catch((error) => {
                if (active) setState(errorState(error));
            });

        return () => { active = false; };
    }, []);

    useEffect(() => {
        if (state !== 'setup' || setupExpiresAt === null) return undefined;
        const remainingMs = setupExpiresAt - Date.now();
        const expire = () => {
            setSetupToken('');
            setSetupExpiresAt(null);
            setPassword('');
            setConfirmPassword('');
            setFormError('');
            setState('setup-closed');
        };
        if (remainingMs <= 0) {
            expire();
            return undefined;
        }
        const timeoutId = window.setTimeout(expire, remainingMs);
        return () => window.clearTimeout(timeoutId);
    }, [setupExpiresAt, state]);

    const onResendToken = useCallback((token: string) => setResendTurnstileToken(token), []);

    const submitResend = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        if (resendStatus === 'sending') return;
        const email = resendEmail.trim();
        const subdomain = resendSubdomain.trim().toLowerCase();
        if (!email || !subdomain) {
            setResendError(t('register.requiredFields'));
            return;
        }
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            setResendError(t('register.emailInvalid'));
            return;
        }
        if (!/^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])?$/.test(subdomain)) {
            setResendError(t('register.subdomainPattern'));
            return;
        }
        if (turnstileRequired && !resendTurnstileToken) {
            setResendError(t('register.captchaRequired'));
            return;
        }
        setResendError('');
        setResendStatus('sending');
        try {
            await authAPI.resendVerification({ email, subdomain, turnstileToken: resendTurnstileToken });
            // The envelope is target-independent, so the confirmation must stay
            // conditional and must never imply that the account exists.
            setResendStatus('queued');
        } catch {
            setResendTurnstileToken('');
            setResendTurnstileResetKey((value) => value + 1);
            setResendError(t('verifyEmailResult.resendFailed'));
            setResendStatus('failed');
        }
    };

    const submitPassword = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        setFormError('');
        if (!satisfiesPasswordPolicy(password)) {
            setFormError(t('auth.passwordPolicy'));
            return;
        }
        if (password !== confirmPassword) {
            setFormError(t('auth.verifyEmail.passwordsDoNotMatch'));
            return;
        }
        if (!setupToken) {
            setState('unavailable');
            return;
        }
        if (setupExpiresAt !== null && Date.now() >= setupExpiresAt) {
            setSetupToken('');
            setSetupExpiresAt(null);
            setPassword('');
            setConfirmPassword('');
            setState('setup-closed');
            return;
        }
        setState('saving');
        try {
            const response = await authAPI.setPassword(setupToken, password);
            if (!response.success) {
                setState('setup');
                setFormError(t('auth.verifyEmail.setupFailed'));
                return;
            }
            setSetupToken('');
            setSetupExpiresAt(null);
            setPassword('');
            setConfirmPassword('');
            setState(awaitingApproval ? 'pending-approval' : 'workspace-ready');
        } catch (error) {
            const code = apiErrorCode(error);
            if (code && (SETUP_CLOSED_CODES.has(code) || code === 'NOT_VERIFIED')) {
                setSetupToken('');
                setSetupExpiresAt(null);
                setPassword('');
                setConfirmPassword('');
                setState(code === 'NOT_VERIFIED' ? 'expired' : 'setup-closed');
                return;
            }
            setState('setup');
            setFormError(t('auth.verifyEmail.setupFailed'));
        }
    };

    const content = (() => {
        if (state === 'verifying' || state === 'saving') {
            return (
                <div role="status" aria-live="polite" className="py-8 text-center">
                    <div aria-hidden="true" className="mx-auto mb-4 h-9 w-9 animate-spin rounded-full border-2 border-n-border border-t-n-accent motion-reduce:animate-none" />
                    <h1 className="text-xl font-semibold text-n-text">{t(state === 'saving' ? 'auth.verifyEmail.savingPassword' : 'auth.verifyEmail.verifying')}</h1>
                </div>
            );
        }
        if (state === 'setup') {
            return (
                <>
                    <h1 className="text-2xl font-bold text-n-text">{t('auth.verifyEmail.passwordTitle')}</h1>
                    <p className="mt-2 text-sm text-n-muted">{t('verifyEmailResult.setupDescription')}</p>
                    <form className="mt-6 space-y-4" onSubmit={submitPassword} noValidate>
                        {formError && <div role="alert" className="text-sm text-n-crit">{formError}</div>}
                        <div>
                            <label htmlFor="verification-password" className="label">{t('auth.verifyEmail.newPassword')}</label>
                            <input id="verification-password" className="input" type="password" autoComplete="new-password" value={password} onChange={(event) => { setPassword(event.target.value); setFormError(''); }} required />
                        </div>
                        <div>
                            <label htmlFor="verification-confirm-password" className="label">{t('auth.verifyEmail.confirmPassword')}</label>
                            <input id="verification-confirm-password" className="input" type="password" autoComplete="new-password" value={confirmPassword} onChange={(event) => { setConfirmPassword(event.target.value); setFormError(''); }} required />
                        </div>
                        <button type="submit" className="btn-accent min-h-11 w-full">{t('auth.verifyEmail.completeSetup')}</button>
                    </form>
                </>
            );
        }

        const config = {
            success: { icon: CheckCircle, color: 'text-n-ok', title: 'verifyEmailResult.successTitle', body: 'verifyEmailResult.successBody' },
            'workspace-ready': { icon: CheckCircle, color: 'text-n-ok', title: 'verifyEmailResult.readyTitle', body: 'verifyEmailResult.readyBody' },
            'pending-approval': { icon: Clock, color: 'text-n-warn', title: 'verifyEmailResult.pendingApprovalTitle', body: 'verifyEmailResult.pendingApprovalBody' },
            expired: { icon: Clock, color: 'text-n-warn', title: 'verifyEmailResult.expiredTitle', body: 'verifyEmailResult.expiredBody' },
            'setup-closed': { icon: Info, color: 'text-n-warn', title: 'verifyEmailResult.setupClosedTitle', body: 'verifyEmailResult.setupClosedBody' },
            'already-used': { icon: Info, color: 'text-n-accent', title: 'verifyEmailResult.alreadyUsedTitle', body: 'verifyEmailResult.alreadyUsedBody' },
            'link-used-or-expired': { icon: Info, color: 'text-n-warn', title: 'verifyEmailResult.linkUsedOrExpiredTitle', body: 'verifyEmailResult.linkUsedOrExpiredBody' },
            unavailable: { icon: WarningCircle, color: 'text-n-crit', title: 'verifyEmailResult.unavailableTitle', body: 'verifyEmailResult.unavailableBody' },
        }[state];
        const Icon = config.icon;
        return (
            <>
                <div className="py-6 text-center" role="status" aria-live="polite">
                    <Icon size={44} className={`mx-auto mb-4 ${config.color}`} aria-hidden="true" />
                    <h1 className="text-2xl font-bold text-n-text">{t(config.title)}</h1>
                    <p className="mt-3 text-sm leading-relaxed text-n-muted">{t(config.body)}</p>
                    {state === 'workspace-ready' ? (
                        <Link to="/login" className="btn-accent mt-6 inline-flex min-h-11 items-center justify-center px-6 text-sm font-medium">
                            {t('verifyEmailResult.readyAction')}
                        </Link>
                    ) : state === 'setup-closed' ? (
                        <div className="mt-6 flex flex-col items-center gap-2">
                            <Link to="/forgot-password" className="btn-accent inline-flex min-h-11 items-center justify-center px-6 text-sm font-medium">
                                {t('auth.forgotPassword')}
                            </Link>
                            <Link to="/login" className="inline-flex min-h-11 items-center text-sm font-medium text-n-accent hover:underline">
                                {t('auth.verifyEmail.goToLogin')}
                            </Link>
                        </div>
                    ) : (
                        <Link to="/login" className="mt-6 inline-flex min-h-11 items-center text-sm font-medium text-n-accent hover:underline">
                            {t('auth.verifyEmail.goToLogin')}
                        </Link>
                    )}
                </div>

                {RESENDABLE_STATES.has(state) && (
                    <section className="mt-6 border-t border-n-border pt-6" aria-labelledby="resend-verification-title">
                        <h2 id="resend-verification-title" className="text-base font-semibold text-n-text">
                            {t('verifyEmailResult.resendTitle')}
                        </h2>
                        {resendStatus === 'queued' ? (
                            <p className="mt-3 text-sm leading-relaxed text-n-text-sub" role="status" aria-live="polite">
                                {t('verifyEmailResult.resendQueued')}
                            </p>
                        ) : (
                            <>
                                <p className="mt-2 text-sm leading-relaxed text-n-muted">
                                    {t('verifyEmailResult.resendDescription')}
                                </p>
                                <form className="mt-4 space-y-4" onSubmit={submitResend} noValidate>
                                    {resendError && (
                                        <div role="alert" className="rounded-lg border border-n-crit/30 bg-n-crit/10 p-3 text-sm text-n-crit">
                                            {resendError}
                                        </div>
                                    )}
                                    <div>
                                        <label htmlFor="resend-email" className="label">{t('register.email')}</label>
                                        <input
                                            id="resend-email"
                                            className="input"
                                            type="email"
                                            autoComplete="email"
                                            autoCapitalize="none"
                                            spellCheck={false}
                                            dir="ltr"
                                            value={resendEmail}
                                            onChange={(event) => { setResendEmail(event.target.value); setResendError(''); }}
                                            required
                                        />
                                    </div>
                                    <div>
                                        <label htmlFor="resend-subdomain" className="label">{t('register.subdomain')}</label>
                                        <input
                                            id="resend-subdomain"
                                            className="input"
                                            type="text"
                                            autoComplete="off"
                                            autoCapitalize="none"
                                            spellCheck={false}
                                            dir="ltr"
                                            value={resendSubdomain}
                                            onChange={(event) => { setResendSubdomain(event.target.value); setResendError(''); }}
                                            required
                                        />
                                    </div>
                                    <PublicTurnstile
                                        action={SELF_REGISTRATION_TURNSTILE_ACTION}
                                        onToken={onResendToken}
                                        resetKey={resendTurnstileResetKey}
                                    />
                                    <button
                                        type="submit"
                                        disabled={resendStatus === 'sending'}
                                        className="btn-accent min-h-11 w-full text-sm font-medium disabled:cursor-wait disabled:opacity-60"
                                    >
                                        {resendStatus === 'sending'
                                            ? <span role="status">{t('verifyEmailResult.resendSending')}</span>
                                            : t('verifyEmailResult.resendAction')}
                                    </button>
                                </form>
                            </>
                        )}
                    </section>
                )}
            </>
        );
    })();

    return (
        <main className="auth-light min-h-screen bg-n-bg px-4 py-12">
            <div className="fixed top-4 end-4 sm:top-6 sm:end-6"><LanguageSelector /></div>
            <div className="mx-auto w-full max-w-md">
                <div className="mb-7 flex justify-center"><NerythLogo size={56} className="text-n-accent" /></div>
                <section className="rounded-card border border-n-border bg-n-panel p-6 shadow-subtle sm:p-8">
                    {content}
                </section>
            </div>
        </main>
    );
}
