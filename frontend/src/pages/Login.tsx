import { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router';
import { useForm } from 'react-hook-form';
import { motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { authAPI } from '../services/api';
import { useAuthStore } from '../store/authStore';
import { usePublicBranding } from '../hooks/useBranding';
import { Eye, EyeSlash as EyeOff, CircleNotch as Loader2, ArrowRight } from '@phosphor-icons/react';
import NerythLogo from '../components/NerythLogo';
import AuthTip from '../components/AuthTip';
import LanguageSelector from '../components/LanguageSelector';
import toast from 'react-hot-toast';
import { Link } from 'react-router';
import { createTurnstileOptions, USER_TURNSTILE_ACTION } from '../lib/turnstile';
import {
    isSharedApplicationHost,
    isValidOrganizationCode,
    normalizeOrganizationCode,
} from '../lib/authHost';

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
    organization: string;
    identifier: string;
    password: string;
}

export default function Login() {
    const navigate = useNavigate();
    const { t } = useTranslation();
    const login = useAuthStore((state) => state.login);
    const [showPassword, setShowPassword] = useState(false);
    const [isLoading, setIsLoading] = useState(false);
    const { branding } = usePublicBranding();
    const requiresOrganization = isSharedApplicationHost();

    const appTitle = branding.appTitle || 'Neryth';
    const logoUrl = branding.logoUrl;
    const loginBgImage = branding.loginBgImage;

    const { register, handleSubmit, reset, formState: { errors } } = useForm<LoginForm>({
        defaultValues: { organization: '', identifier: '', password: '' },
    });
    const turnstileRef = useRef<HTMLDivElement>(null);
    const turnstileWidgetIdRef = useRef<string | undefined>(undefined);
    const [turnstileToken, setTurnstileToken] = useState<string>('');

    // S0-T2: Clear any cached form state on mount (post-logout autofill leak fix).
    // RHF reset() clears in-memory form state on every fresh mount. Standard
    // autocomplete tokens remain enabled so password managers can distinguish fields.
    useEffect(() => {
        reset({ organization: '', identifier: '', password: '' });
    }, [reset]);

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
        if (TURNSTILE_SITE_KEY && !turnstileToken) {
            toast.error(t('register.captchaRequired'));
            return;
        }
        setIsLoading(true);
        try {
            const organization = requiresOrganization
                ? normalizeOrganizationCode(data.organization)
                : undefined;
            const response = requiresOrganization
                ? await authAPI.login(
                    data.identifier,
                    data.password,
                    turnstileToken || undefined,
                    organization,
                )
                : await authAPI.login(
                    data.identifier,
                    data.password,
                    turnstileToken || undefined,
                );

            if (response.success && response.data) {
                login(response.data.accessToken, response.data.refreshToken, response.data.user);
                toast.success(t('auth.welcomeMessage'));
                navigate('/');
            } else {
                toast.error(t('auth.loginFailed'));
            }
        } catch (error: any) {
            const message = error.response?.data?.error?.message || t('auth.loginFailed');
            toast.error(message);
            // Reset Turnstile on auth error to prevent token reuse
            if (window.turnstile) window.turnstile.reset(turnstileWidgetIdRef.current);
            setTurnstileToken('');
        } finally {
            setIsLoading(false);
        }
    };

    const Brand = ({ size = 40, text = true }: { size?: number; text?: boolean }) => (
        <div className="flex items-center gap-3">
            <div
                className="rounded-card flex items-center justify-center bg-n-accent flex-shrink-0"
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
        <div className="auth-light min-h-screen flex bg-n-bg">
            {/* ── Left — minimal brand panel ── */}
            <div
                className="hidden lg:flex lg:w-[400px] xl:w-[460px] flex-col p-12 relative border-r border-n-border bg-n-bg-deep overflow-hidden"
                style={loginBgImage
                    ? { backgroundImage: `url(${loginBgImage})`, backgroundSize: 'cover', backgroundPosition: 'center' }
                    : undefined}
            >
                {loginBgImage && <div className="absolute inset-0 bg-n-bg-deep/70" />}

                <div className="relative z-10">
                    <Brand size={40} />
                </div>

                <div className="relative z-10 flex-1 flex items-center">
                    <AuthTip className="max-w-xs" />
                </div>

                <p className="relative z-10 text-xs text-n-muted">
                    &copy; {new Date().getFullYear()} {appTitle}
                </p>
            </div>

            {/* ── Right — form ── */}
            <div className="flex-1 flex items-center justify-center p-6 relative bg-n-bg">
                {/* Mobile brand */}
                <div className="absolute top-6 left-6 lg:hidden z-10">
                    <Brand size={32} text={false} />
                </div>

                <motion.div
                    initial={false}
                    animate={{ opacity: 1, y: 0 }}
                    className="w-full max-w-[400px] relative z-10"
                    style={{ opacity: 1 }}
                >
                    {/* Header */}
                    <div className="mb-8 flex items-start justify-between">
                        <div>
                            <h1 className="text-2xl font-bold text-n-text tracking-tight">{t('auth.welcome')}</h1>
                            <p className="text-n-muted mt-1 text-sm">{t('auth.signInToAccount')}</p>
                        </div>
                        <LanguageSelector variant="compact" />
                    </div>

                    {/* Form Card */}
                    <div className="card p-7">
                        <form onSubmit={handleSubmit(onSubmit)} className="space-y-5" autoComplete="on">
                            {requiresOrganization && (
                                <div>
                                    <label className="label" htmlFor="login-organization">
                                        {t('auth.organization')}
                                    </label>
                                    <input
                                        id="login-organization"
                                        type="text"
                                        {...register('organization', {
                                            required: t('auth.organizationRequired'),
                                            setValueAs: normalizeOrganizationCode,
                                            validate: (value) => isValidOrganizationCode(value)
                                                || t('auth.organizationInvalid'),
                                        })}
                                        className="input"
                                        placeholder={t('auth.organizationPlaceholder')}
                                        autoComplete="organization"
                                        autoCapitalize="none"
                                        spellCheck={false}
                                        aria-invalid={errors.organization ? 'true' : 'false'}
                                        aria-describedby={errors.organization ? 'login-organization-error' : undefined}
                                    />
                                    {errors.organization && (
                                        <p id="login-organization-error" className="text-xs text-n-crit mt-1.5 font-medium">
                                            {errors.organization.message}
                                        </p>
                                    )}
                                </div>
                            )}
                            <div>
                                <label className="label" htmlFor="login-identifier">
                                    {t('auth.emailOrUsername')}
                                </label>
                                <input
                                    id="login-identifier"
                                    type="text"
                                    {...register('identifier', {
                                        required: t('auth.emailOrUsernameRequired'),
                                        minLength: {
                                            value: 2,
                                            message: t('auth.enterValidCredentials')
                                        }
                                    })}
                                    className="input"
                                    placeholder={t('auth.identifierPlaceholder') || 'user@company.com or username'}
                                    autoComplete="username"
                                />
                                {errors.identifier && (
                                    <p className="text-xs text-n-crit mt-1.5 font-medium">{errors.identifier.message}</p>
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
                                            required: t('auth.passwordRequired'),
                                            // SECURITY: must match backend (auth.ts:69 — isLength min 8).
                                            // 6-char client-side passes UI but backend rejects with
                                            // "Invalid input" → length oracle that bypasses the
                                            // failed-login lockout counter.
                                            minLength: {
                                                value: 8,
                                                message: t('auth.passwordMinLength')
                                            },
                                            maxLength: {
                                                value: 128,
                                                message: t('auth.passwordPolicy')
                                            }
                                        })}
                                        className="input pr-10"
                                        placeholder="••••••••"
                                        autoComplete="current-password"
                                    />
                                    <button
                                        type="button"
                                        onClick={() => setShowPassword(!showPassword)}
                                        className="absolute right-3 top-1/2 -translate-y-1/2 text-n-muted hover:text-n-accent transition-colors duration-200"
                                        aria-label={showPassword ? t('common.hide', 'Hide') : t('common.show', 'Show')}
                                    >
                                        {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                                    </button>
                                </div>
                                {errors.password && (
                                    <p className="text-xs text-n-crit mt-1.5 font-medium">{errors.password.message}</p>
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

                            <button
                                type="submit"
                                disabled={isLoading}
                                className="w-full btn-primary py-2.5 text-sm font-medium"
                            >
                                {isLoading ? (
                                    <>
                                        <Loader2 size={16} className="mr-2 animate-spin" />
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

                        <p className="text-xs text-center text-n-muted mt-5">
                            {t('auth.contactAdmin') || 'Contact your administrator for access'}
                        </p>
                    </div>

                    <p className="text-center text-n-muted/60 text-xs mt-6 lg:hidden">
                        &copy; {new Date().getFullYear()} {appTitle}
                    </p>
                </motion.div>
            </div>
        </div>
    );
}
