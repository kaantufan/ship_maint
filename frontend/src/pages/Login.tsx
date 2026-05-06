import { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { authAPI } from '../services/api';
import { useAuthStore } from '../store/authStore';
import { usePublicBranding } from '../hooks/useBranding';
import { Eye, EyeSlash as EyeOff, CircleNotch as Loader2, Shield, ChartBar as BarChart3, Wrench } from '@phosphor-icons/react';
import NerythLogo from '../components/NerythLogo';
import LanguageSelector from '../components/LanguageSelector';
import toast from 'react-hot-toast';
import { Link } from 'react-router-dom';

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

// Features are defined inside the component to use t()

export default function Login() {
    const navigate = useNavigate();
    const { t } = useTranslation();
    const login = useAuthStore((state) => state.login);
    const [showPassword, setShowPassword] = useState(false);
    const [isLoading, setIsLoading] = useState(false);
    const { branding } = usePublicBranding();

    const features = [
        { icon: Shield, title: t('auth.secureAccess'), desc: t('auth.secureAccessDesc') },
        { icon: BarChart3, title: t('auth.realTimeReporting'), desc: t('auth.realTimeReportingDesc') },
        { icon: Wrench, title: t('auth.smartMaintenance'), desc: t('auth.smartMaintenanceDesc') },
    ];

    const appTitle = branding.appTitle || 'Neryth';
    const logoUrl = branding.logoUrl;
    const loginBgImage = branding.loginBgImage;

    const { register, handleSubmit, reset, formState: { errors } } = useForm<LoginForm>({
        defaultValues: { identifier: '', password: '' },
    });
    const turnstileRef = useRef<HTMLDivElement>(null);
    const [turnstileToken, setTurnstileToken] = useState<string>('');

    // S0-T2: Clear any cached form state on mount (post-logout autofill leak fix).
    // RHF reset() forces controlled state back to empty; combined with autoComplete=off below,
    // this prevents the "logout → login screen pre-filled with previous credentials" leak.
    useEffect(() => {
        reset({ identifier: '', password: '' });
    }, [reset]);

    // Load + render Cloudflare Turnstile widget
    useEffect(() => {
        if (!TURNSTILE_SITE_KEY) return;

        const renderWidget = () => {
            if (!turnstileRef.current || !window.turnstile) return;
            window.turnstile.render(turnstileRef.current, {
                sitekey: TURNSTILE_SITE_KEY,
                theme: 'dark',
                callback: (token: string) => setTurnstileToken(token),
                'error-callback': () => setTurnstileToken(''),
                'expired-callback': () => setTurnstileToken(''),
            });
        };

        if (window.turnstile) {
            renderWidget();
        } else {
            const script = document.createElement('script');
            script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?onload=onTurnstileLoad';
            script.async = true;
            script.defer = true;
            window.onTurnstileLoad = renderWidget;
            document.head.appendChild(script);
        }
    }, []);

    const onSubmit = async (data: LoginForm) => {
        if (TURNSTILE_SITE_KEY && !turnstileToken) {
            toast.error(t('auth.captchaRequired') || 'Lütfen güvenlik doğrulamasını tamamlayın');
            return;
        }
        setIsLoading(true);
        try {
            const response = await authAPI.login(data.identifier, data.password, turnstileToken);

            if (response.success && response.data) {
                login(response.data.accessToken, response.data.refreshToken, response.data.user);
                toast.success(t('auth.welcomeMessage'));
                navigate('/');
            } else {
                toast.error(t('auth.loginFailed'));
            }
        } catch (error: any) {
            const errPayload = error.response?.data?.error;
            const message = typeof errPayload === 'string' ? errPayload : errPayload?.message || t('auth.loginFailed');
            toast.error(message);
            // Reset Turnstile on auth error to prevent token reuse
            if (window.turnstile) window.turnstile.reset();
            setTurnstileToken('');
        } finally {
            setIsLoading(false);
        }
    };

    return (
        <div className="dark min-h-screen flex">
            {/* Left Panel — Brand (Deep naval background with maritime pattern) */}
            <div
                className="hidden lg:flex lg:w-[480px] xl:w-[520px] flex-col justify-between p-10 relative overflow-hidden"
                style={loginBgImage
                    ? { backgroundImage: `url(${loginBgImage})`, backgroundSize: 'cover', backgroundPosition: 'center' }
                    : {
                        backgroundColor: '#06090D',
                        backgroundImage: 'radial-gradient(ellipse at 50% 0%, rgba(6, 182, 212, 0.10) 0%, transparent 60%), linear-gradient(180deg, #06090D 0%, #0A0E16 100%)',
                    }
                }
            >
                {/* Overlay for readability when bg image is used */}
                {loginBgImage && <div className="absolute inset-0 bg-[#06090D]/80" />}

                {/* Decorative compass pattern */}
                <div className="absolute inset-0 compass-pattern opacity-40" />

                {/* Decorative glows — subtle, no blur abuse */}
                <div className="absolute -top-20 -right-20 w-64 h-64 rounded-full bg-n-accent/[0.05]" />
                <div className="absolute -bottom-32 -left-16 w-80 h-80 rounded-full bg-n-accent/[0.03]" />

                {/* Logo */}
                <div className="relative z-10">
                    <div className="flex items-center gap-3">
                        <div className="w-11 h-11 rounded-xl flex items-center justify-center"
                             style={{ background: 'linear-gradient(135deg, #0891B2, #06B6D4)', boxShadow: '0 0 16px rgba(6,182,212,0.45)' }}>
                            {logoUrl ? (
                                <img src={logoUrl} alt={appTitle} className="w-6 h-6 object-contain" />
                            ) : (
                                <NerythLogo size={26} />
                            )}
                        </div>
                        <span className="text-xl font-semibold text-white">{appTitle}</span>
                    </div>
                </div>

                {/* Hero Content */}
                <div className="relative z-10 space-y-8">
                    <div>
                        <h2 className="text-3xl font-bold text-white leading-snug">
                            Neryth<br />
                            <span className="text-n-accent-light">{t('auth.maintenancePlatform')}</span>
                        </h2>
                        <p className="text-[#7F93A6] mt-3 text-sm leading-relaxed max-w-sm">
                            {t('auth.platformDescription')}
                        </p>
                    </div>

                    <div className="space-y-4">
                        {features.map((f, i) => (
                            <motion.div
                                key={f.title}
                                initial={{ opacity: 0, x: -20 }}
                                animate={{ opacity: 1, x: 0 }}
                                transition={{ delay: 0.3 + i * 0.1, duration: 0.2, ease: [0.4, 0, 0.2, 1] }}
                                className="flex items-start gap-3"
                            >
                                <div className="p-2 rounded-lg bg-white/[0.05] border border-white/[0.06] mt-0.5">
                                    <f.icon size={16} className="text-n-accent-light" />
                                </div>
                                <div>
                                    <p className="text-sm font-medium text-white">{f.title}</p>
                                    <p className="text-xs text-[#7F93A6] mt-0.5">{f.desc}</p>
                                </div>
                            </motion.div>
                        ))}
                    </div>
                </div>

                {/* Footer */}
                <div className="relative z-10">
                    <p className="text-xs text-n-muted">&copy; {new Date().getFullYear()} {appTitle} &middot; Neryth Maintenance Platform</p>
                </div>
            </div>

            {/* Right Panel — Form */}
            <div
                className="flex-1 flex items-center justify-center p-6 relative"
                style={{
                    backgroundColor: '#06090D',
                    backgroundImage: 'radial-gradient(ellipse at 50% 0%, rgba(6, 182, 212, 0.08) 0%, transparent 50%), linear-gradient(180deg, #06090D 0%, #0A0E16 100%)',
                }}
            >
                {/* Mobile logo */}
                <div className="absolute top-6 left-6 lg:hidden flex items-center gap-2 z-10">
                    <div className="w-8 h-8 rounded-xl flex items-center justify-center"
                         style={{ background: 'linear-gradient(135deg, #0891B2, #06B6D4)', boxShadow: '0 0 10px rgba(6,182,212,0.40)' }}>
                        {logoUrl ? (
                            <img src={logoUrl} alt={appTitle} className="w-5 h-5 object-contain" />
                        ) : (
                            <NerythLogo size={18} />
                        )}
                    </div>
                    <span className="font-semibold text-n-text">{appTitle}</span>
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
                            <h1 className="text-2xl font-bold text-n-text">{t('auth.welcome')}</h1>
                            <p className="text-n-muted mt-1 text-sm">{t('auth.signInToAccount')}</p>
                        </div>
                        <LanguageSelector variant="compact" />
                    </div>

                    {/* Form Card */}
                    <div className="card p-7">
                        {/* S0-T2: autoComplete=off on form + new-password on pwd to block browser autofill leak */}
                        <form onSubmit={handleSubmit(onSubmit)} className="space-y-5" autoComplete="off">
                            <div>
                                <label className="label">{t('auth.emailOrUsername')}</label>
                                <input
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
                                    autoComplete="off"
                                />
                                {errors.identifier && (
                                    <p className="text-xs text-n-crit mt-1.5 font-medium">{errors.identifier.message}</p>
                                )}
                            </div>

                            <div>
                                <label className="label">{t('auth.password')}</label>
                                <div className="relative">
                                    <input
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
                                            }
                                        })}
                                        className="input pr-10"
                                        placeholder="••••••••"
                                        autoComplete="current-password"
                                    />
                                    <button
                                        type="button"
                                        onClick={() => setShowPassword(!showPassword)}
                                        className="absolute right-3 top-1/2 -translate-y-1/2 text-n-muted hover:text-n-accent-light transition-colors duration-200 ease-maritime"
                                    >
                                        {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                                    </button>
                                </div>
                                {errors.password && (
                                    <p className="text-xs text-n-crit mt-1.5 font-medium">{errors.password.message}</p>
                                )}
                                <div className="flex justify-end mt-1.5">
                                    <Link to="/forgot-password" className="text-xs text-n-accent-light hover:text-n-accent font-medium transition-colors duration-200 ease-maritime">
                                        {t('auth.forgotPassword')}
                                    </Link>
                                </div>
                            </div>

                            {/* Cloudflare Turnstile (bot protection) */}
                            {TURNSTILE_SITE_KEY && (
                                <div className="flex justify-center">
                                    <div ref={turnstileRef} />
                                </div>
                            )}

                            <button
                                type="submit"
                                disabled={isLoading || (TURNSTILE_SITE_KEY ? !turnstileToken : false)}
                                className="w-full btn-primary py-2.5 text-sm font-medium"
                            >
                                {isLoading ? (
                                    <>
                                        <Loader2 size={16} className="mr-2 animate-spin" />
                                        {t('auth.signingIn')}
                                    </>
                                ) : (
                                    t('auth.signIn')
                                )}
                            </button>
                        </form>

                        <p className="text-xs text-center text-n-muted mt-5">
                            {t('auth.contactAdmin') || 'Contact your administrator for access'}
                        </p>

                        {/* Demo credentials removed for security — use seed data only */}
                    </div>

                    <p className="text-center text-n-muted/40 text-xs mt-6 lg:hidden">
                        &copy; {new Date().getFullYear()} {appTitle}
                    </p>
                </motion.div>
            </div>
        </div>
    );
}
