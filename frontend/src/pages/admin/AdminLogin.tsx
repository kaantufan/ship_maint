import { useCallback, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { motion } from 'framer-motion';
import {
    ArrowLeft,
    DeviceMobile,
    Eye,
    EyeSlash as EyeOff,
    Key,
    ShieldCheck,
    WarningCircle,
} from '@phosphor-icons/react';
import { useAdminStore } from '../../store/adminStore';
import { adminAuthAPI, adminErrorMessage, safeAdminReturnPath } from '../../services/adminApi';
import NerythLogo from '../../components/NerythLogo';
import LanguageSelector from '../../components/LanguageSelector';
import { Button } from '../../components/ui/button';
import AdminTurnstileWidget from '../../components/admin/AdminTurnstileWidget';

// Widget renders and is enforced only when a site key is configured.
const TURNSTILE_SITE_KEY = (import.meta as any).env?.VITE_TURNSTILE_SITE_KEY || '';

// The server spends an MFA challenge after too many failures or on completion;
// retrying the same challenge can never succeed, so restart from the password step.
function isSpentChallenge(error: unknown) {
    if (!error || typeof error !== 'object') return false;
    const payload = (error as { response?: { data?: { error?: unknown } } }).response?.data?.error;
    return !!payload
        && typeof payload === 'object'
        && (payload as { code?: unknown }).code === 'ADMIN_MFA_CHALLENGE_INVALID';
}

/** Why the admin API sent the admin back here (see redirectToAdminLogin). */
const LOGIN_REASON_NOTICE_KEYS = new Map([
    ['step-up', 'admin.errors.stepUpRequired'],
    ['mfa-session-ended', 'admin.stepUp.sessionEnded'],
]);

export default function AdminLogin() {
    const navigate = useNavigate();
    const { t } = useTranslation();
    const { adminLogin } = useAdminStore();
    const [searchParams] = useSearchParams();
    const reasonNoticeKey = LOGIN_REASON_NOTICE_KEYS.get(searchParams.get('reason') ?? '');
    const returnPath = safeAdminReturnPath(searchParams.get('next')) ?? '/admin';
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [showPassword, setShowPassword] = useState(false);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [turnstileToken, setTurnstileToken] = useState('');
    const [stage, setStage] = useState<'credentials' | 'totp' | 'recovery'>('credentials');
    const [challengeToken, setChallengeToken] = useState('');
    const [totpCode, setTotpCode] = useState('');
    const [recoveryCode, setRecoveryCode] = useState('');
    const [rememberDevice, setRememberDevice] = useState(false);

    const handleTurnstileToken = useCallback((token: string) => setTurnstileToken(token), []);
    const clearTurnstileToken = useCallback(() => setTurnstileToken(''), []);
    const resetTurnstile = useCallback(() => {
        if (window.turnstile) window.turnstile.reset();
        clearTurnstileToken();
    }, [clearTurnstileToken]);

    const handleLogin = async (event: React.FormEvent) => {
        event.preventDefault();
        if (TURNSTILE_SITE_KEY && !turnstileToken) {
            setError(t('register.captchaRequired'));
            return;
        }

        setLoading(true);
        setError('');
        try {
            const passwordLogin = adminAuthAPI.passwordLogin ?? adminAuthAPI.login;
            const result = await passwordLogin(email, password, turnstileToken);
            if (result.mfaRequired === true) {
                setChallengeToken(result.challengeToken);
                setStage('totp');
                setTotpCode('');
                return;
            }
            adminLogin(result.accessToken, result.user, {
                authLevel: result.authLevel ?? 'PASSWORD',
                recoveryRestricted: Boolean(result.mfaSetupRequired),
            });
            navigate(result.mfaSetupRequired ? '/admin/security' : returnPath);
        } catch (loginError: unknown) {
            setError(adminErrorMessage(loginError, t, t('admin.login.errors.passwordStepFailed')));
            resetTurnstile();
        } finally {
            setLoading(false);
        }
    };

    const handleTotp = async (event: React.FormEvent) => {
        event.preventDefault();
        setLoading(true);
        setError('');
        try {
            const result = await adminAuthAPI.verifyTotp(challengeToken, totpCode, rememberDevice);
            adminLogin(result.accessToken, result.user, { authLevel: result.authLevel ?? 'PASSWORD_TOTP', recoveryRestricted: false });
            navigate(returnPath);
        } catch (loginError: unknown) {
            if (isSpentChallenge(loginError)) {
                returnToCredentials();
                setError(t('admin.login.errors.challengeExpired'));
                return;
            }
            setError(adminErrorMessage(loginError, t, t('admin.login.errors.authenticatorFailed')));
        } finally {
            setLoading(false);
        }
    };

    const handleRecovery = async (event: React.FormEvent) => {
        event.preventDefault();
        setLoading(true);
        setError('');
        try {
            const result = await adminAuthAPI.verifyRecoveryChallenge(challengeToken, recoveryCode);
            adminLogin(result.accessToken, result.user, { authLevel: 'RECOVERY', recoveryRestricted: true });
            navigate('/admin/security');
        } catch (loginError: unknown) {
            if (isSpentChallenge(loginError)) {
                returnToCredentials();
                setError(t('admin.login.errors.challengeExpired'));
                return;
            }
            setError(adminErrorMessage(loginError, t, t('admin.login.errors.recoveryFailed')));
        } finally {
            setLoading(false);
        }
    };

    const returnToCredentials = () => {
        setStage('credentials');
        setChallengeToken('');
        setTotpCode('');
        setRecoveryCode('');
        setError('');
        resetTurnstile();
    };

    return (
        <div className="auth-light min-h-screen bg-n-bg text-n-text">
            <div className="absolute right-6 top-6 z-10">
                <LanguageSelector variant="compact" />
            </div>

            <main className="mx-auto grid min-h-screen w-full max-w-6xl items-center gap-10 px-6 py-20 lg:grid-cols-[minmax(0,1fr)_440px] lg:px-12">
                <section className="hidden max-w-xl lg:block">
                    <div className="mb-8 flex items-center gap-3">
                        <span className="flex h-10 w-10 items-center justify-center rounded-btn bg-n-accent text-[rgb(var(--n-on-accent))]">
                            <NerythLogo size={25} aria-hidden="true" />
                        </span>
                        <span className="text-xl font-semibold">Neryth</span>
                    </div>
                    <p className="nav-section mb-4">{t('auth.platformAdminAccess')}</p>
                    <h1 className="max-w-lg text-5xl font-semibold leading-[1.05] tracking-tight text-n-text">
                        {t('admin.login.title')}
                    </h1>
                    <p className="mt-5 max-w-md text-base leading-7 text-n-muted">
                        {t('auth.platformAdminDesc')}
                    </p>

                    <div className="mt-10 grid max-w-md gap-3">
                        <div className="card flex items-start gap-3 p-4">
                            <ShieldCheck size={20} className="mt-0.5 text-n-accent" aria-hidden="true" />
                            <div>
                                <p className="text-sm font-semibold text-n-text">{t('auth.secureAccess')}</p>
                                <p className="mt-1 text-xs leading-6 text-n-muted">{t('auth.secureAccessDesc')}</p>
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
                        <span className="flex h-10 w-10 items-center justify-center rounded-btn bg-n-accent text-[rgb(var(--n-on-accent))]">
                            <NerythLogo size={25} aria-hidden="true" />
                        </span>
                        <span className="text-xl font-semibold">Neryth</span>
                    </div>

                    <div className="card p-6 sm:p-8">
                        <div className="mb-6">
                            <p className="nav-section mb-2">{t('auth.platformAdminAccess')}</p>
                            <h2 className="text-2xl font-semibold text-n-text">
                                {stage === 'credentials' ? t('admin.login.title') : stage === 'totp' ? t('admin.login.authenticatorTitle') : t('admin.login.recoveryTitle')}
                            </h2>
                            <p className="mt-1 text-sm text-n-muted">
                                {stage === 'credentials' ? t('auth.platformAdminDesc') : stage === 'totp' ? t('admin.login.authenticatorSubtitle') : t('admin.login.recoverySubtitle')}
                            </p>
                        </div>

                        {error && (
                            <div className="mb-5 flex items-start gap-3 rounded-btn border border-n-crit/30 bg-n-crit/10 p-3 text-sm text-n-crit" role="alert">
                                <WarningCircle size={18} className="mt-0.5 shrink-0" aria-hidden="true" />
                                <span>{error}</span>
                            </div>
                        )}

                        {reasonNoticeKey && stage === 'credentials' && !error && (
                            <div className="mb-5 flex items-start gap-3 rounded-btn border border-n-accent/30 bg-n-accent/10 p-3 text-sm text-n-text" role="status">
                                <ShieldCheck size={18} className="mt-0.5 shrink-0 text-n-accent" aria-hidden="true" />
                                <span>{t(reasonNoticeKey)}</span>
                            </div>
                        )}

                        {stage === 'credentials' && <form onSubmit={handleLogin} className="space-y-5">
                            <div>
                                <label className="label" htmlFor="admin-email">
                                    {t('auth.email')}<span className="text-n-crit" aria-hidden="true"> *</span>
                                </label>
                                <input
                                    id="admin-email"
                                    type="email"
                                    value={email}
                                    onChange={(event) => setEmail(event.target.value)}
                                    required
                                    aria-label={t('auth.email')}
                                    className="input mt-2"
                                    autoComplete="username"
                                />
                            </div>
                            <div>
                                <label className="label" htmlFor="admin-password">
                                    {t('auth.password')}<span className="text-n-crit" aria-hidden="true"> *</span>
                                </label>
                                <div className="relative mt-2">
                                    <input
                                        id="admin-password"
                                        type={showPassword ? 'text' : 'password'}
                                        value={password}
                                        onChange={(event) => setPassword(event.target.value)}
                                        required
                                        aria-label={t('auth.password')}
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
                            {TURNSTILE_SITE_KEY && (
                                <AdminTurnstileWidget
                                    sitekey={TURNSTILE_SITE_KEY}
                                    onToken={handleTurnstileToken}
                                    onError={clearTurnstileToken}
                                    onExpired={clearTurnstileToken}
                                />
                            )}
                            <Button type="submit" loading={loading} fullWidth aria-label={t('auth.signIn')}>
                                {loading ? t('auth.signingIn') : t('auth.signIn')}
                            </Button>
                        </form>}

                        {stage === 'totp' && <form onSubmit={handleTotp} className="space-y-5">
                            <div className="rounded-card border border-n-border bg-n-bg p-4 text-sm text-n-text-sub">
                                <div className="flex items-start gap-3">
                                    <DeviceMobile size={20} className="mt-0.5 shrink-0 text-n-accent" aria-hidden="true" />
                                    <p>{t('admin.login.authenticatorPrompt')}</p>
                                </div>
                            </div>
                            <div>
                                <label className="label" htmlFor="admin-totp-code">
                                    {t('admin.login.authenticatorCode')}<span className="text-n-crit" aria-hidden="true"> *</span>
                                </label>
                                <input
                                    id="admin-totp-code"
                                    value={totpCode}
                                    onChange={(event) => setTotpCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                                    className="input mt-2 text-center font-mono text-xl tracking-[0.35em]"
                                    inputMode="numeric"
                                    autoComplete="one-time-code"
                                    aria-label={t('admin.login.authenticatorCode')}
                                    pattern="[0-9]{6}"
                                    minLength={6}
                                    maxLength={6}
                                    required
                                    autoFocus
                                />
                            </div>
                            <label className="flex cursor-pointer items-start gap-3 rounded-card border border-n-border p-4 text-sm text-n-text-sub">
                                <input
                                    type="checkbox"
                                    checked={rememberDevice}
                                    onChange={(event) => setRememberDevice(event.target.checked)}
                                    className="mt-0.5 h-4 w-4 rounded border-n-border text-n-accent"
                                />
                                <span>
                                    <span className="block font-semibold text-n-text">{t('admin.login.rememberDevice')}</span>
                                    <span className="mt-1 block text-xs text-n-muted">{t('admin.login.rememberDeviceHint')}</span>
                                </span>
                            </label>
                            <Button type="submit" loading={loading} fullWidth disabled={totpCode.length !== 6}>
                                {t('admin.login.verifyAuthenticator')}
                            </Button>
                            <div className="flex flex-wrap items-center justify-between gap-3">
                                <Button type="button" variant="ghost" onClick={returnToCredentials} leftIcon={<ArrowLeft size={16} aria-hidden="true" />}>
                                    {t('admin.login.backToPassword')}
                                </Button>
                                <Button type="button" variant="ghost" onClick={() => { setStage('recovery'); setError(''); }}>
                                    {t('admin.login.useRecoveryMethod')}
                                </Button>
                            </div>
                        </form>}

                        {stage === 'recovery' && <form onSubmit={handleRecovery} className="space-y-5">
                            <div>
                                <label className="label" htmlFor="admin-recovery-code">
                                    {t('admin.login.recoveryCode')}<span className="text-n-crit" aria-hidden="true"> *</span>
                                </label>
                                <input
                                    id="admin-recovery-code"
                                    value={recoveryCode}
                                    onChange={(event) => setRecoveryCode(event.target.value.toUpperCase().slice(0, 32))}
                                    className="input mt-2 font-mono uppercase"
                                    autoComplete="one-time-code"
                                    aria-label={t('admin.login.recoveryCode')}
                                    required
                                    autoFocus
                                />
                            </div>
                            <Button type="submit" loading={loading} fullWidth>{t('admin.login.completeRecovery')}</Button>
                            <Button type="button" variant="ghost" fullWidth onClick={() => { setStage('totp'); setError(''); }} leftIcon={<ArrowLeft size={16} aria-hidden="true" />}>
                                {t('admin.login.backToAuthenticator')}
                            </Button>
                        </form>}
                    </div>

                    <p className="mt-6 text-center text-xs text-n-muted">
                        © {new Date().getFullYear()} Neryth · {t('admin.login.footerTagline')}
                    </p>
                </motion.div>
            </main>
        </div>
    );
}
