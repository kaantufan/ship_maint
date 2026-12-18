import { useState, useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { authAPI } from '../services/api';
import { apiErrorCode, localizeApiErrorMessage } from '../lib/apiError';
import { useAuthStore } from '../store/authStore';
import { usePublicBranding } from '../hooks/useBranding';
import { Eye, EyeSlash as EyeOff, CircleNotch as Loader2, ArrowRight } from '@phosphor-icons/react';
import NerythLogo from '../components/NerythLogo';
import AuthTip from '../components/AuthTip';
import LanguageSelector from '../components/LanguageSelector';
import toast from 'react-hot-toast';
import { Link } from 'react-router-dom';
import { createTurnstileOptions, USER_TURNSTILE_ACTION } from '../lib/turnstile';
import { getTenantBrandingSubdomain, isSharedApplicationHost } from '../lib/authHost';
import { safeNavigationPath } from '../lib/safeNavigation';
import { createSupportMailto } from '../config/contact';

// Cloudflare Turnstile global type
declare global {
    interface Window {
        turnstile?: {
            render: (container: string | HTMLElement, opts: any) => string;
            reset: (widgetId?: string) => void;
            getResponse: (widgetId?: string) => string | undefined;
        };
        onTurnstileLoad?: () => void;
    }
}

const TURNSTILE_SITE_KEY = (import.meta as any).env?.VITE_TURNSTILE_SITE_KEY || '';

interface LoginForm {
    identifier: string;
    password: string;
}

type LoginSubmissionError = { key: 'register.captchaRequired' | 'auth.loginFailed' } | { message: string; deviceLimit?: boolean; companyInactive?: boolean };

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null;
}

function readLoginErrorMessage(error: unknown, fallback: string): string {
    if (!isRecord(error) || !isRecord(error.response) || !isRecord(error.response.data)) {
        return fallback;
    }

    const responseError = error.response.data.error;
    // Login 401s skip the client normalizer, so localize structured errors here.
    const message = typeof responseError === 'string'
        ? responseError
        : isRecord(responseError) && typeof responseError.message === 'string'
            ? localizeApiErrorMessage(responseError.code, responseError.message)
            : '';
    const normalized = message.trim();
    return normalized.length > 0 && normalized.length <= 512 ? normalized : fallback;
}

export default function Login() {
    const navigate = useNavigate();
    const location = useLocation();
    const { t } = useTranslation();
    const login = useAuthStore((state) => state.login);
    const beginWorkspaceSelection = useAuthStore((state) => state.beginWorkspaceSelection);
    const clearWorkspaceSelection = useAuthStore((state) => state.clearWorkspaceSelection);
    const [showPassword, setShowPassword] = useState(false);
    const [isLoading, setIsLoading] = useState(false);
    const [submissionError, setSubmissionError] = useState<LoginSubmissionError | null>(null);
    const submissionInFlightRef = useRef(false);
    const { branding } = usePublicBranding(getTenantBrandingSubdomain());
    const isSharedHost = isSharedApplicationHost();
    // reason/next come from the session refresh code (endExpiredSession); state.from/reason from ProtectedRoute.
    const loginParams = new URLSearchParams(location.search);
    const routeState = location.state as { from?: { pathname: string; search?: string; hash?: string }; reason?: string } | null;
    const sessionExpired = loginParams.get('reason') === 'expired' || routeState?.reason === 'expired';
    const returnTo = routeState?.from
        ? `${routeState.from.pathname}${routeState.from.search ?? ''}${routeState.from.hash ?? ''}`
        : safeNavigationPath(loginParams.get('next'));
    // Filled after the first paint: a live region that is already full when the page loads is not announced.
    const [showExpiredNotice, setShowExpiredNotice] = useState(false);
    useEffect(() => setShowExpiredNotice(sessionExpired), [sessionExpired]);

    const appTitle = branding.appTitle || 'Neryth';
    const logoUrl = branding.logoUrl;
    const loginBgImage = branding.loginBgImage;

    const { register, handleSubmit, reset, formState: { errors } } = useForm<LoginForm>({
        defaultValues: { identifier: '', password: '' },
    });
    const turnstileRef = useRef<HTMLDivElement>(null);
    const turnstileWidgetIdRef = useRef<string>();
    const [turnstileToken, setTurnstileToken] = useState<string>('');

    // S0-T2: Clear any cached form state on mount (post-logout autofill leak fix).
    // RHF reset() clears in-memory form state on every fresh mount. Standard
    // autocomplete tokens remain enabled so password managers can distinguish fields.
    useEffect(() => {
        reset({ identifier: '', password: '' });
        clearWorkspaceSelection();
    }, [clearWorkspaceSelection, reset]);

    // Load + render Cloudflare Turnstile widget. The action is intentionally
    // distinct from admin-login so the backend can enforce the correct flow.
    useEffect(() => {
        if (!TURNSTILE_SITE_KEY) return undefined;

        let mounted = true;

        const renderWidget = () => {
            if (!mounted || !turnstileRef.current || !window.turnstile || turnstileWidgetIdRef.current) return;
            turnstileWidgetIdRef.current = window.turnstile.render(
                turnstileRef.current,
                createTurnstileOptions(
                    TURNSTILE_SITE_KEY,
                    USER_TURNSTILE_ACTION,
                    (token: string) => setTurnstileToken(token),
                    () => setTurnstileToken(''),
                    () => setTurnstileToken(''),
                ),
            );
        };

        if (window.turnstile) {
            renderWidget();
        } else {
            const script = document.createElement('script');
            script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
            script.async = true;
            script.defer = true;
            script.onload = renderWidget;
            document.head.appendChild(script);
        }

        return () => {
            mounted = false;
            const turnstile = window.turnstile as typeof window.turnstile & { remove?: (widgetId?: string) => void };
            if (turnstileWidgetIdRef.current && turnstile?.remove) turnstile.remove(turnstileWidgetIdRef.current);
            turnstileWidgetIdRef.current = undefined;
        };
    }, []);

    const onSubmit = async (data: LoginForm) => {
        if (submissionInFlightRef.current) return;
        if (TURNSTILE_SITE_KEY && !turnstileToken) {
            const message = t('register.captchaRequired');
            setSubmissionError({ key: 'register.captchaRequired' });
            toast.error(message);
            return;
        }
        // React state updates do not block same-tick submit callbacks.
        submissionInFlightRef.current = true;
        setSubmissionError(null);
        setIsLoading(true);
        try {
            const response = await authAPI.login(
                data.identifier,
                data.password,
                turnstileToken || undefined,
            );

            if (response.success && response.data) {
                if (response.data.status === 'workspace_selection_required') {
                    beginWorkspaceSelection(
                        response.data.workspaceSelectionToken,
                        response.data.workspaces,
                        response.data.expiresInSeconds,
                    );
                    navigate('/select-workspace', { replace: true, state: { returnTo } });
                } else {
                    login(response.data.accessToken, response.data.user);
                    toast.success(t('auth.welcomeMessage'));
                    // Return to the protected deep link (QR scan, notification) or the page the session ended on.
                    navigate(returnTo ?? '/');
                }
            } else {
                const message = t('auth.loginFailed');
                setSubmissionError({ key: 'auth.loginFailed' });
                toast.error(message);
            }
        } catch (error: unknown) {
            const serverMessage = readLoginErrorMessage(error, '');
            const message = serverMessage || t('auth.loginFailed');
            setSubmissionError(serverMessage
                ? { message: serverMessage, deviceLimit: apiErrorCode(error) === 'DEVICE_LIMIT_REACHED', companyInactive: apiErrorCode(error) === 'COMPANY_INACTIVE' }
                : { key: 'auth.loginFailed' });
            toast.error(message);
            // Reset Turnstile on auth error to prevent token reuse
            if (window.turnstile) window.turnstile.reset(turnstileWidgetIdRef.current);
            setTurnstileToken('');
        } finally {
            submissionInFlightRef.current = false;
            setIsLoading(false);
        }
    };

    // Called as a function (not <Brand/>) so the intro lockup keeps its identity across re-renders and plays once.
    const Brand = ({ size = 40, text = true }: { size?: number; text?: boolean }) => (!logoUrl && appTitle === 'Neryth') ? (
        <NerythLogo state="intro" size={size} className="text-n-accent" />
    ) : (
        <div className="flex items-center gap-3">
            <div
                className="rounded-card flex items-center justify-center bg-n-accent flex-shrink-0 text-[rgb(var(--n-on-accent))]"
                style={{ width: size, height: size }}
            >
                {logoUrl ? (
                    <img src={logoUrl} alt={appTitle} className="object-contain" style={{ width: size * 0.55, height: size * 0.55 }} />
                ) : (
                    <NerythLogo size={Math.round(size * 0.62)} />
                )}
            </div>
            {text && (
                <span className="text-lg font-semibold text-n-text tracking-tight">{appTitle}</span>
            )}
        </div>
    );

    return (
        <main className="auth-light min-h-screen flex bg-n-bg">
            {/* ── Left — minimal brand panel ── */}
            <div
                className="hidden lg:flex lg:w-[400px] xl:w-[460px] flex-col p-12 relative border-e border-n-border bg-n-bg-deep overflow-hidden"
                style={loginBgImage
                    ? { backgroundImage: `url(${loginBgImage})`, backgroundSize: 'cover', backgroundPosition: 'center' }
                    : undefined}
            >
                {loginBgImage && <div className="absolute inset-0 bg-n-bg-deep/70" />}

                <div className="relative z-10">
                    {Brand({ size: 40 })}
                </div>

                <div className="relative z-10 flex-1 flex items-center">
                    <AuthTip className="max-w-xs" />
                </div>

                <p className="relative z-10 text-xs text-n-muted">
                    &copy; {new Date().getFullYear()} {appTitle}
                </p>
            </div>

            {/* ── Right — form ── */}
            <div className="flex-1 min-w-0 flex flex-col items-center p-6 relative bg-n-bg">
                <motion.div
                    initial={false}
                    animate={{ opacity: 1, y: 0 }}
                    className="w-full max-w-[400px] my-auto relative z-10"
                    style={{ opacity: 1 }}
                >
                    {/* Header */}
                    <div className="mb-8 grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-6">
                        <div className="col-start-1 row-start-1 lg:hidden">
                            {Brand({ size: 32, text: false })}
                        </div>
                        <div className="col-span-2 row-start-2 min-w-0 lg:col-span-1 lg:row-start-1">
                            <h1 className="text-2xl font-bold text-n-text tracking-tight">{t('auth.welcome')}</h1>
                            <p className="text-n-muted mt-1 text-sm">{t('auth.signInToAccount')}</p>
                        </div>
                        <div className="col-start-2 row-start-1">
                            <LanguageSelector variant="compact" />
                        </div>
                    </div>

                    {/* Form Card */}
                    <div className="card p-5 sm:p-7">
                        {sessionExpired && (
                            <div role="status">
                                {showExpiredNotice && (
                                    <p className="mb-5 rounded-lg border border-n-warn/40 bg-n-warn/10 p-3 text-sm text-n-text">
                                        {t('auth.sessionExpired')}
                                    </p>
                                )}
                            </div>
                        )}
                        <form onSubmit={handleSubmit(onSubmit)} className="space-y-5" autoComplete="on">
                            <div>
                                <label className="label" htmlFor="login-identifier">
                                    {isSharedHost ? t('auth.email') : t('auth.emailOrUsername')}
                                </label>
                                <input
                                    id="login-identifier"
                                    type={isSharedHost ? 'email' : 'text'}
                                    {...register('identifier', {
                                        required: isSharedHost ? 'auth.emailRequired' : 'auth.emailOrUsernameRequired',
                                        validate: (value) => (
                                            !isSharedHost || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim())
                                                || 'auth.emailInvalid'
                                        ),
                                    })}
                                    className="input"
                                    placeholder={isSharedHost ? t('auth.email') : t('auth.emailOrUsername')}
                                    autoComplete="username"
                                    aria-invalid={Boolean(errors.identifier)}
                                    aria-describedby={errors.identifier ? 'login-identifier-error' : undefined}
                                />
                                {errors.identifier && (
                                    <p id="login-identifier-error" className="text-xs text-n-crit mt-1.5 font-medium">{errors.identifier.message && t(errors.identifier.message)}</p>
                                )}
                            </div>

                            <div>
                                <label className="label" htmlFor="login-password">
                                    {t('auth.password')}
                                </label>
                                <div className="relative">
                                    <input
                                        id="login-password"
                                        type={showPassword ? 'text' : 'password'}
                                        {...register('password', {
                                            required: 'auth.passwordRequired',
                                            // SECURITY: must match backend (auth.ts:69 — isLength min 8).
                                            // 6-char client-side passes UI but backend rejects with
                                            // "Invalid input" → length oracle that bypasses the
                                            // failed-login lockout counter.
                                            minLength: {
                                                value: 8,
                                                message: 'auth.passwordMinLength'
                                            },
                                            maxLength: {
                                                value: 128,
                                                message: 'auth.passwordPolicy'
                                            }
                                        })}
                                        className="input pe-14"
                                        placeholder={t('auth.password')}
                                        autoComplete="current-password"
                                        aria-invalid={Boolean(errors.password)}
                                        aria-describedby={errors.password ? 'login-password-error' : undefined}
                                    />
                                    <button
                                        type="button"
                                        onClick={() => setShowPassword(!showPassword)}
                                        className="absolute end-1 top-1/2 -translate-y-1/2 min-h-touch min-w-touch flex items-center justify-center rounded-input text-n-muted hover:text-n-accent transition-colors duration-200"
                                        aria-label={showPassword ? t('common.hide', 'Hide') : t('common.show', 'Show')}
                                    >
                                        {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                                    </button>
                                </div>
                                {errors.password && (
                                    <p id="login-password-error" className="text-xs text-n-crit mt-1.5 font-medium">{errors.password.message && t(errors.password.message)}</p>
                                )}
                                <div className="flex justify-end mt-1.5">
                                    <Link to="/forgot-password" className="text-xs text-n-accent hover:text-n-accent-strong font-medium transition-colors duration-200">
                                        {t('auth.forgotPassword')}
                                    </Link>
                                </div>
                            </div>

                            {/* Cloudflare Turnstile */}
                            {TURNSTILE_SITE_KEY && (
                                <div className="flex justify-center">
                                    <div ref={turnstileRef} />
                                </div>
                            )}

                            {submissionError && (
                                <p role="alert" className="text-sm text-n-crit font-medium break-words">
                                    {'key' in submissionError ? t(submissionError.key) : submissionError.message}
                                    {'deviceLimit' in submissionError && submissionError.deviceLimit && (
                                        <Link to="/forgot-password" className="mt-2 block text-n-accent hover:text-n-accent-strong underline">
                                            {t('auth.resetPasswordEverywhere')}
                                        </Link>
                                    )}
                                    {'companyInactive' in submissionError && submissionError.companyInactive && (
                                        <a href={createSupportMailto(t('auth.requestPackageSubject'))} className="mt-2 block text-n-accent hover:text-n-accent-strong underline">
                                            {t('auth.requestPackage')}
                                        </a>
                                    )}
                                </p>
                            )}
                            {isLoading && (
                                <p role="status" className="text-sm text-n-muted">{t('auth.signingIn')}</p>
                            )}

                            <button
                                type="submit"
                                disabled={isLoading}
                                className="w-full btn-primary py-2.5 text-sm font-medium"
                            >
                                {isLoading ? (
                                    <>
                                        <Loader2 size={16} className="me-2 animate-spin" />
                                        {t('auth.signingIn')}
                                    </>
                                ) : (
                                    <>
                                        {t('auth.signIn')}
                                        <ArrowRight size={16} />
                                    </>
                                )}
                            </button>
                        </form>

                        {/* Self-service signup is live, so the login card must expose the
                            registration entry point instead of ending in a contact-only dead end. */}
                        <p className="text-sm text-center text-n-text-sub mt-5">
                            {t('auth.noAccount')}{' '}
                            <Link to="/register" className="font-medium text-n-accent hover:text-n-accent-strong hover:underline transition-colors duration-200">
                                {t('auth.signUp')}
                            </Link>
                        </p>

                        <p className="text-xs text-center text-n-muted mt-3">
                            {t('auth.contactAdmin')}
                        </p>
                    </div>

                    <p className="text-center text-n-muted text-xs mt-6 lg:hidden">
                        &copy; {new Date().getFullYear()} {appTitle}
                    </p>
                </motion.div>
            </div>
        </main>
    );
}
