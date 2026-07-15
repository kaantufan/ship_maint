import { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { motion } from 'framer-motion';
import { ShieldCheck, CircleNotch as Loader2, Eye, EyeSlash as EyeOff } from '@phosphor-icons/react';
import { useAdminStore } from '../../store/adminStore';
import { adminAuthAPI } from '../../services/adminApi';
import NerythLogo from '../../components/NerythLogo';
import LanguageSelector from '../../components/LanguageSelector';

// #14 — Cloudflare Turnstile site key (Window.turnstile global is declared in Login.tsx).
// Widget renders + is enforced only when this is configured; otherwise it is a no-op.
const TURNSTILE_SITE_KEY = (import.meta as any).env?.VITE_TURNSTILE_SITE_KEY || '';

export default function AdminLogin() {
    const navigate = useNavigate();
    const { t } = useTranslation();
    const { adminLogin } = useAdminStore();
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [showPassword, setShowPassword] = useState(false);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const turnstileRef = useRef<HTMLDivElement>(null);
    const [turnstileToken, setTurnstileToken] = useState('');

    // Load + render Cloudflare Turnstile (mirrors Login.tsx). No-op without a site key.
    useEffect(() => {
        if (!TURNSTILE_SITE_KEY) return;
        const renderWidget = () => {
            if (!turnstileRef.current || !window.turnstile) return;
            window.turnstile.render(turnstileRef.current, {
                sitekey: TURNSTILE_SITE_KEY,
                theme: 'light',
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

    const handleLogin = async (e: React.FormEvent) => {
        e.preventDefault();
        if (TURNSTILE_SITE_KEY && !turnstileToken) {
            setError(t('register.captchaRequired'));
            return;
        }
        setError('');
        setLoading(true);
        try {
            const result = await adminAuthAPI.login(email, password, turnstileToken);
            if (result.success) {
                adminLogin(result.data.token, result.data.user);
                navigate('/admin');
            }
        } catch (err: any) {
            const errorData = err.response?.data?.error;
            const errorMessage = typeof errorData === 'string'
                ? errorData
                : (errorData?.message || JSON.stringify(errorData) || t('auth.loginFailed'));
            setError(errorMessage);
            if (window.turnstile) window.turnstile.reset();
            setTurnstileToken('');
        } finally {
            setLoading(false);
        }
    };

    return (
        <div className="auth-light min-h-screen bg-n-bg text-n-text">
            <div className="absolute right-6 top-6 z-10">
                <LanguageSelector variant="compact" />
            </div>

            <main className="mx-auto grid min-h-screen w-full max-w-6xl items-center gap-10 px-6 py-20 lg:grid-cols-[minmax(0,1fr)_420px] lg:px-12">
                <section className="hidden max-w-xl lg:block">
                    <div className="mb-8 flex items-center gap-3"><span className="flex h-10 w-10 items-center justify-center rounded-btn bg-n-accent text-white"><NerythLogo size={25} aria-hidden="true" /></span><span className="text-xl font-semibold">Neryth</span></div>
                    <p className="nav-section mb-4">{t('auth.platformAdminAccess')}</p>
                    <h1 className="max-w-lg text-5xl font-semibold leading-[1.05] tracking-tight text-n-text">{t('admin.login.title')}</h1>
                    <p className="mt-5 max-w-md text-base leading-7 text-n-muted">{t('auth.platformAdminDesc')}</p>
                    <div className="mt-10 grid max-w-md grid-cols-2 gap-3"><div className="card p-4"><ShieldCheck size={20} className="text-n-accent" aria-hidden="true" /><p className="mt-3 text-sm font-semibold text-n-text">{t('admin.layout.brandSubtitle')}</p><p className="mt-1 text-xs text-n-muted">{t('admin.dashboard.systemHealthDesc')}</p></div><div className="card p-4"><Eye size={20} className="text-n-accent" aria-hidden="true" /><p className="mt-3 text-sm font-semibold text-n-text">{t('admin.dashboard.liveActivity')}</p><p className="mt-1 text-xs text-n-muted">{t('admin.dashboard.liveActivityDesc')}</p></div></div>
                </section>

                <motion.div initial={false} animate={{ opacity: 1, y: 0 }} className="w-full">
                    <div className="mb-6 flex items-center gap-3 lg:hidden"><span className="flex h-10 w-10 items-center justify-center rounded-btn bg-n-accent text-white"><NerythLogo size={25} aria-hidden="true" /></span><span className="text-xl font-semibold">Neryth</span></div>
                    <div className="card p-6 sm:p-8">
                        <div className="mb-6"><p className="nav-section mb-2">{t('auth.platformAdminAccess')}</p><h2 className="text-2xl font-semibold text-n-text">{t('admin.login.title')}</h2><p className="mt-1 text-sm text-n-muted">{t('auth.platformAdminDesc')}</p></div>
                        {error && <div className="mb-5 rounded-btn border border-n-crit/30 bg-n-crit/10 p-3 text-sm text-n-crit" role="alert">{error}</div>}
                        <form onSubmit={handleLogin} className="space-y-5">
                            <div><label className="label" htmlFor="admin-email">{t('auth.email')}</label><input id="admin-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required className="input mt-2" autoComplete="username" /></div>
                            <div><label className="label" htmlFor="admin-password">{t('auth.password')}</label><div className="relative mt-2"><input id="admin-password" type={showPassword ? 'text' : 'password'} value={password} onChange={(e) => setPassword(e.target.value)} required className="input pr-11" autoComplete="current-password" /><button type="button" onClick={() => setShowPassword((visible) => !visible)} className="icon-button absolute right-1 top-1/2 -translate-y-1/2" aria-label={showPassword ? t('common.hide') : t('common.show')}>{showPassword ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}</button></div></div>
                            {TURNSTILE_SITE_KEY && <div className="flex justify-center"><div ref={turnstileRef} /></div>}
                            <button type="submit" disabled={loading} className="btn btn-primary h-11 w-full">{loading ? <span className="flex items-center justify-center gap-2"><Loader2 size={16} className="animate-spin" aria-hidden="true" />{t('auth.signingIn')}</span> : t('auth.signIn')}</button>
                        </form>
                    </div>
                    <p className="mt-6 text-center text-xs text-n-muted">© {new Date().getFullYear()} Neryth · {t('admin.login.footerTagline')}</p>
                </motion.div>
            </main>
        </div>
    );
}
