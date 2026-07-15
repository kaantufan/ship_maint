import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { motion } from 'framer-motion';
import {
    Eye,
    EyeSlash as EyeOff,
    Key,
    ShieldCheck,
    WarningCircle,
} from '@phosphor-icons/react';
import {
    browserSupportsWebAuthn,
    startAuthentication,
} from '@simplewebauthn/browser';
import { useAdminStore } from '../../store/adminStore';
import {
    adminAuthAPI,
    type AdminLoginChallenge,
} from '../../services/adminApi';
import NerythLogo from '../../components/NerythLogo';
import LanguageSelector from '../../components/LanguageSelector';
import { Button } from '../../components/ui/button';
import { createAdminTurnstileOptions } from '../../lib/turnstile';

type AdminLoginStage = 'credentials' | 'passkey' | 'recovery';

// #14 — Cloudflare Turnstile site key (Window.turnstile global is declared in Login.tsx).
// Widget renders + is enforced only when this is configured; otherwise it is a no-op.
const TURNSTILE_SITE_KEY = (import.meta as any).env?.VITE_TURNSTILE_SITE_KEY || '';
const PASSKEY_ENFORCEMENT_MODE = (import.meta as any).env?.VITE_ADMIN_PASSKEY_ENFORCEMENT_MODE === 'required' ? 'required' : 'observe';

function getErrorMessage(error: any, fallback: string) {
    const payload = error?.response?.data?.error;
    if (typeof payload === 'string') return payload;
    if (typeof payload?.message === 'string') return payload.message;
    return fallback;
}

function isCancelledPasskeyPrompt(error: unknown) {
    return error instanceof Error && ['AbortError', 'NotAllowedError'].includes(error.name);
}

export default function AdminLogin() {
    const navigate = useNavigate();
    const { t } = useTranslation();
    const { adminLogin } = useAdminStore();
    const enforcementMode = PASSKEY_ENFORCEMENT_MODE;
    const [stage, setStage] = useState<AdminLoginStage>('credentials');
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [recoveryCode, setRecoveryCode] = useState('');
    const [showPassword, setShowPassword] = useState(false);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [pendingChallenge, setPendingChallenge] = useState<AdminLoginChallenge | null>(null);
    const turnstileRef = useRef<HTMLDivElement>(null);
    const [turnstileToken, setTurnstileToken] = useState('');

    useEffect(() => {
        if (!TURNSTILE_SITE_KEY) return;
        const renderWidget = () => {
            if (!turnstileRef.current || !window.turnstile) return;
            window.turnstile.render(turnstileRef.current, createAdminTurnstileOptions(
                TURNSTILE_SITE_KEY,
                (token: string) => setTurnstileToken(token),
                () => setTurnstileToken(''),
                () => setTurnstileToken(''),
            ));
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

    const securityNotice = useMemo(() => {
        if (enforcementMode === 'required') {
            return {
                title: t('admin.login.mode.requiredTitle'),
                body: t('admin.login.mode.requiredBody'),
            };
        }
        return {
            title: t('admin.login.mode.observeTitle'),
            body: t('admin.login.mode.observeBody'),
        };
    }, [enforcementMode, t]);

    const resetTurnstile = () => {
        if (window.turnstile) window.turnstile.reset();
        setTurnstileToken('');
    };

    const handlePasswordStep = async (event: React.FormEvent) => {
        event.preventDefault();
        if (TURNSTILE_SITE_KEY && !turnstileToken) {
            setError(t('register.captchaRequired'));
            return;
        }

        setLoading(true);
        setError('');
        try {
            const passwordStep = adminAuthAPI.passwordLogin ?? adminAuthAPI.login;
            const result = await passwordStep(email, password, turnstileToken);
            const legacy = result as unknown as {
                token?: string;
                accessToken?: string;
                recoveryRestricted?: boolean;
                user?: typeof pendingChallenge extends AdminLoginChallenge | null ? AdminLoginChallenge['user'] : never;
                data?: { token?: string; accessToken?: string; recoveryRestricted?: boolean; user?: AdminLoginChallenge['user'] };
            };
            const legacyToken = legacy.accessToken ?? legacy.token ?? legacy.data?.accessToken ?? legacy.data?.token;
            const legacyUser = legacy.user ?? legacy.data?.user;
            if (legacyToken && legacyUser) {
                const recoveryRestricted = Boolean(legacy.recoveryRestricted ?? legacy.data?.recoveryRestricted);
                adminLogin(legacyToken, legacyUser, {
                    authLevel: recoveryRestricted ? 'RECOVERY' : 'PASSWORD_TOTP',
                    recoveryRestricted,
                });
                navigate(recoveryRestricted ? '/admin/security' : '/admin');
                return;
            }
            setPendingChallenge(result);
            setStage('passkey');
        } catch (err: any) {
            const code = err?.response?.data?.error?.code;
            if (code === 'ADMIN_PASSKEY_NOT_ENROLLED' && enforcementMode === 'observe') {
                setError(t('admin.login.mode.observeNoPasskey'));
            } else {
                setError(getErrorMessage(err, t('admin.login.errors.passwordStepFailed')));
            }
            resetTurnstile();
        } finally {
            setLoading(false);
        }
    };

    const handlePasskeyStep = async () => {
        if (!pendingChallenge) return;
        if (!browserSupportsWebAuthn()) {
            setError(t('admin.login.errors.webauthnUnavailable'));
            return;
        }

        setLoading(true);
        setError('');
        try {
            const response = await startAuthentication({ optionsJSON: pendingChallenge.options });
            const verified = await adminAuthAPI.verifyPasskey(pendingChallenge.loginId, response);
            adminLogin(verified.accessToken, verified.user, {
                authLevel: 'PASSWORD_WEBAUTHN',
                recoveryRestricted: false,
            });
            navigate('/admin');
        } catch (err: any) {
            if (isCancelledPasskeyPrompt(err)) {
                setError(t('admin.login.errors.passkeyCancelled'));
            } else {
                setError(getErrorMessage(err, t('admin.login.errors.passkeyFailed')));
            }
        } finally {
            setLoading(false);
        }
    };

    const handleRecoveryStep = async (event: React.FormEvent) => {
        event.preventDefault();
        setLoading(true);
        setError('');
        try {
            const recovered = await adminAuthAPI.loginWithRecovery(email, password, recoveryCode);
            adminLogin(recovered.accessToken, recovered.user, {
                authLevel: 'RECOVERY',
                recoveryRestricted: Boolean(recovered.recoveryRestricted),
            });
            navigate('/admin/security');
        } catch (err: any) {
            setError(getErrorMessage(err, t('admin.login.errors.recoveryFailed')));
        } finally {
            setLoading(false);
        }
    };

    return (
        <div className="auth-light min-h-screen bg-n-bg text-n-text">
            <div className="absolute right-6 top-6 z-10">
                <LanguageSelector variant="compact" />
            </div>

            <main className="mx-auto grid min-h-screen w-full max-w-6xl items-center gap-10 px-6 py-20 lg:grid-cols-[minmax(0,1fr)_440px] lg:px-12">
                <section className="hidden max-w-xl lg:block">
                    <div className="mb-8 flex items-center gap-3">
                        <span className="flex h-10 w-10 items-center justify-center rounded-btn bg-n-accent text-white">
                            <NerythLogo size={25} aria-hidden="true" />
                        </span>
                        <span className="text-xl font-semibold">Neryth</span>
                    </div>
                    <p className="nav-section mb-4">{t('auth.platformAdminAccess')}</p>
                    <h1 className="max-w-lg text-5xl font-semibold leading-[1.05] tracking-tight text-n-text">
                        {stage === 'credentials' && t('admin.login.title')}
                        {stage === 'passkey' && t('admin.login.passkeyTitle')}
                        {stage === 'recovery' && t('admin.login.recoveryTitle')}
                    </h1>
                    <p className="mt-5 max-w-md text-base leading-7 text-n-muted">
                        {stage === 'credentials' && t('admin.login.subtitle')}
                        {stage === 'passkey' && t('admin.login.passkeySubtitle')}
                        {stage === 'recovery' && t('admin.login.recoverySubtitle')}
                    </p>

                    <div className="mt-10 grid max-w-md gap-3">
                        <div className="card flex items-start gap-3 p-4">
                            <ShieldCheck size={20} className="mt-0.5 text-n-accent" aria-hidden="true" />
                            <div>
                                <p className="text-sm font-semibold text-n-text">{securityNotice.title}</p>
                                <p className="mt-1 text-xs leading-6 text-n-muted">{securityNotice.body}</p>
                            </div>
                        </div>
                        <div className="card flex items-start gap-3 p-4">
                            <Key size={20} className="mt-0.5 text-n-accent" aria-hidden="true" />
                            <div>
                                <p className="text-sm font-semibold text-n-text">{t('admin.login.memoryOnlyTitle')}</p>
                                <p className="mt-1 text-xs leading-6 text-n-muted">{t('admin.login.memoryOnlyBody')}</p>
                            </div>
                        </div>
                    </div>
                </section>

                <motion.div initial={false} animate={{ opacity: 1, y: 0 }} className="w-full">
                    <div className="mb-6 flex items-center gap-3 lg:hidden">
                        <span className="flex h-10 w-10 items-center justify-center rounded-btn bg-n-accent text-white">
                            <NerythLogo size={25} aria-hidden="true" />
                        </span>
                        <span className="text-xl font-semibold">Neryth</span>
                    </div>

                    <div className="card p-6 sm:p-8">
                        <div className="mb-6">
                            <p className="nav-section mb-2">{t('auth.platformAdminAccess')}</p>
                            <h2 className="text-2xl font-semibold text-n-text">
                                {stage === 'credentials' && t('admin.login.title')}
                                {stage === 'passkey' && t('admin.login.passkeyTitle')}
                                {stage === 'recovery' && t('admin.login.recoveryTitle')}
                            </h2>
                            <p className="mt-1 text-sm text-n-muted">
                                {stage === 'credentials' && t('admin.login.subtitle')}
                                {stage === 'passkey' && t('admin.login.passkeySubtitle')}
                                {stage === 'recovery' && t('admin.login.recoverySubtitle')}
                            </p>
                        </div>

                        {error && (
                            <div className="mb-5 flex items-start gap-3 rounded-btn border border-n-crit/30 bg-n-crit/10 p-3 text-sm text-n-crit" role="alert">
                                <WarningCircle size={18} className="mt-0.5 shrink-0" aria-hidden="true" />
                                <span>{error}</span>
                            </div>
                        )}

                        {stage === 'credentials' && (
                            <form onSubmit={handlePasswordStep} className="space-y-5">
                                <div className="rounded-card border border-n-border bg-n-bg p-4 text-sm text-n-text-sub">
                                    <p className="font-semibold text-n-text">{securityNotice.title}</p>
                                    <p className="mt-1 text-xs leading-6 text-n-muted">{securityNotice.body}</p>
                                </div>
                                <div>
                                    <label className="label" htmlFor="admin-email">{t('auth.email')}</label>
                                    <input
                                        id="admin-email"
                                        type="email"
                                        value={email}
                                        onChange={(event) => setEmail(event.target.value)}
                                        required
                                        className="input mt-2"
                                        autoComplete="username"
                                    />
                                </div>
                                <div>
                                    <label className="label" htmlFor="admin-password">{t('auth.password')}</label>
                                    <div className="relative mt-2">
                                        <input
                                            id="admin-password"
                                            type={showPassword ? 'text' : 'password'}
                                            value={password}
                                            onChange={(event) => setPassword(event.target.value)}
                                            required
                                            className="input pr-11"
                                            autoComplete="current-password"
                                        />
                                        <button
                                            type="button"
                                            onClick={() => setShowPassword((visible) => !visible)}
                                            className="icon-button absolute right-1 top-1/2 -translate-y-1/2"
                                            aria-label={showPassword ? t('common.hide') : t('common.show')}
                                        >
                                            {showPassword ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
                                        </button>
                                    </div>
                                </div>
                                {TURNSTILE_SITE_KEY && <div className="flex justify-center"><div ref={turnstileRef} /></div>}
                                <div className="space-y-3">
                                    <Button type="submit" loading={loading} fullWidth aria-label={t('auth.signIn')}>
                                        {loading ? t('auth.signingIn') : t('admin.login.continueToPasskey')}
                                    </Button>
                                    <Button type="button" variant="ghost" fullWidth onClick={() => { setStage('recovery'); setError(''); }}>
                                        {t('admin.login.useRecoveryMethod')}
                                    </Button>
                                </div>
                            </form>
                        )}

                        {stage === 'passkey' && pendingChallenge && (
                            <div className="space-y-5">
                                <div className="rounded-card border border-n-border bg-n-bg p-4">
                                    <p className="text-sm font-semibold text-n-text">{pendingChallenge.user.email}</p>
                                    <p className="mt-1 text-sm text-n-muted">{t('admin.login.passkeyPrompt')}</p>
                                </div>
                                <div className="space-y-3">
                                    <Button type="button" loading={loading} fullWidth onClick={() => void handlePasskeyStep()}>
                                        {loading ? t('admin.login.waitingForPasskey') : t('admin.login.verifyPasskey')}
                                    </Button>
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        fullWidth
                                        onClick={() => {
                                            setStage('credentials');
                                            setError('');
                                        }}
                                    >
                                        {t('common.back')}
                                    </Button>
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        fullWidth
                                        onClick={() => {
                                            setStage('recovery');
                                            setError('');
                                        }}
                                    >
                                        {t('admin.login.useRecoveryMethod')}
                                    </Button>
                                </div>
                            </div>
                        )}

                        {stage === 'recovery' && (
                            <form onSubmit={handleRecoveryStep} className="space-y-5">
                                <div className="rounded-card border border-n-border bg-n-bg p-4 text-sm text-n-text-sub">
                                    <p className="font-semibold text-n-text">{t('admin.login.recoveryNoticeTitle')}</p>
                                    <p className="mt-1 text-xs leading-6 text-n-muted">{t('admin.login.recoveryNoticeBody')}</p>
                                </div>
                                <div>
                                    <label className="label" htmlFor="admin-recovery-email">{t('auth.email')}</label>
                                    <input
                                        id="admin-recovery-email"
                                        type="email"
                                        value={email}
                                        onChange={(event) => setEmail(event.target.value)}
                                        required
                                        className="input mt-2"
                                        autoComplete="username"
                                    />
                                </div>
                                <div>
                                    <label className="label" htmlFor="admin-recovery-password">{t('auth.password')}</label>
                                    <input
                                        id="admin-recovery-password"
                                        type="password"
                                        value={password}
                                        onChange={(event) => setPassword(event.target.value)}
                                        required
                                        className="input mt-2"
                                        autoComplete="current-password"
                                    />
                                </div>
                                <div>
                                    <label className="label" htmlFor="admin-recovery-code">{t('admin.login.recoveryCode')}</label>
                                    <input
                                        id="admin-recovery-code"
                                        value={recoveryCode}
                                        onChange={(event) => setRecoveryCode(event.target.value.toUpperCase())}
                                        required
                                        className="input mt-2 font-mono tracking-[0.18em]"
                                        autoComplete="one-time-code"
                                        spellCheck={false}
                                    />
                                </div>
                                <div className="space-y-3">
                                    <Button type="submit" loading={loading} fullWidth>
                                        {loading ? t('admin.login.recoveryLoading') : t('admin.login.completeRecovery')}
                                    </Button>
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        fullWidth
                                        onClick={() => {
                                            setStage(pendingChallenge ? 'passkey' : 'credentials');
                                            setError('');
                                        }}
                                    >
                                        {t('common.back')}
                                    </Button>
                                </div>
                            </form>
                        )}
                    </div>

                    <p className="mt-6 text-center text-xs text-n-muted">
                        © {new Date().getFullYear()} Neryth · {t('admin.login.footerTagline')}
                    </p>
                </motion.div>
            </main>
        </div>
    );
}
