import { type FormEvent, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams, Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { motion } from 'framer-motion';
import { authAPI } from '../services/api';
import { CheckCircle, XCircle, CircleNotch as Loader2, ArrowRight } from '@phosphor-icons/react';
import NerythLogo from '../components/NerythLogo';
import AuthTip from '../components/AuthTip';
import { satisfiesPasswordPolicy } from '../lib/passwordPolicy';

type Status = 'verifying' | 'password' | 'saving' | 'success' | 'error';
type VerificationRequest = ReturnType<typeof authAPI.verifyEmail>;
type EmailChangeRequest = ReturnType<typeof authAPI.confirmEmailChange>;

const DEFAULT_SETUP_EXPIRY_SECONDS = 30 * 60;
function getApiErrorCode(error: unknown): string | undefined {
    if (!error || typeof error !== 'object') return undefined;
    const response = (error as { response?: { data?: unknown } }).response;
    if (!response?.data || typeof response.data !== 'object') return undefined;

    const data = response.data as {
        error?: string | { code?: unknown; message?: unknown };
        errorCode?: unknown;
    };
    if (typeof data.error === 'object' && typeof data.error?.code === 'string') {
        return data.error.code;
    }
    return typeof data.errorCode === 'string' ? data.errorCode : undefined;
}

export default function EmailVerification() {
    const { t } = useTranslation();
    const navigate = useNavigate();
    const [searchParams] = useSearchParams();
    const token = searchParams.get('token');
    const emailChange = searchParams.get('purpose') === 'email-change';
    const [status, setStatus] = useState<Status>('verifying');
    const [message, setMessage] = useState('');
    const [emailChangeCompleted, setEmailChangeCompleted] = useState(false);
    const [setupToken, setSetupToken] = useState<string | null>(null);
    const [expiresAt, setExpiresAt] = useState<number | null>(null);
    const [expiryMinutes, setExpiryMinutes] = useState(30);
    const [password, setPassword] = useState('');
    const [confirmPassword, setConfirmPassword] = useState('');
    const [formError, setFormError] = useState('');
    const verificationRequestRef = useRef<{ token: string; request: VerificationRequest } | null>(null);
    const emailChangeRequestRef = useRef<{ token: string; request: EmailChangeRequest } | null>(null);
    const verificationCompletedRef = useRef(false);
    const translationRef = useRef(t);
    translationRef.current = t;

    useEffect(() => {
        // Successful verification removes the one-time token from browser
        // history. The resulting query-less route must keep the in-memory
        // password setup step alive rather than restarting verification.
        if (!token && verificationCompletedRef.current) return;

        setMessage('');
        setSetupToken(null);
        setExpiresAt(null);
        setPassword('');
        setConfirmPassword('');
        setFormError('');

        if (!token) {
            verificationRequestRef.current = null;
            emailChangeRequestRef.current = null;
            setStatus('error');
            setMessage(translationRef.current('auth.verifyEmail.noToken'));
            return;
        }

        verificationCompletedRef.current = false;
        setStatus('verifying');
        if (emailChange) {
            if (emailChangeRequestRef.current?.token !== token) {
                emailChangeRequestRef.current = {
                    token,
                    request: authAPI.confirmEmailChange(token),
                };
            }
            let active = true;
            emailChangeRequestRef.current.request
                .then((response) => {
                    if (!active) return;
                    if (!response.success) {
                        setStatus('error');
                        setMessage(translationRef.current('auth.verifyEmail.failedMessage'));
                        return;
                    }
                    verificationCompletedRef.current = true;
                    setEmailChangeCompleted(true);
                    setStatus('success');
                    navigate('/verify-email', { replace: true });
                })
                .catch(() => {
                    if (!active) return;
                    setStatus('error');
                    setMessage(translationRef.current('auth.verifyEmail.failedMessage'));
                });
            return () => { active = false; };
        }
        if (verificationRequestRef.current?.token !== token) {
            verificationRequestRef.current = {
                token,
                request: authAPI.verifyEmail(token),
            };
        }

        let active = true;
        verificationRequestRef.current.request
            .then((response) => {
                if (!active) return;
                if (response.success && response.active === true) {
                    verificationCompletedRef.current = true;
                    setStatus('success');
                    navigate('/verify-email', { replace: true });
                    return;
                }
                const nextSetupToken = typeof response.setupToken === 'string'
                    ? response.setupToken.trim()
                    : '';
                if (!response.success || nextSetupToken.length < 20) {
                    setStatus('error');
                    setMessage(translationRef.current('auth.verifyEmail.setupUnavailable'));
                    return;
                }

                const expiresInSeconds = typeof response.expiresIn === 'number'
                    && Number.isFinite(response.expiresIn)
                    && response.expiresIn > 0
                    ? response.expiresIn
                    : DEFAULT_SETUP_EXPIRY_SECONDS;
                setSetupToken(nextSetupToken);
                setExpiresAt(Date.now() + expiresInSeconds * 1000);
                setExpiryMinutes(Math.max(1, Math.ceil(expiresInSeconds / 60)));
                setStatus('password');
                verificationRequestRef.current = null;
                verificationCompletedRef.current = true;
                navigate('/verify-email', { replace: true });
            })
            .catch(() => {
                if (!active) return;
                setStatus('error');
                setMessage(translationRef.current('auth.verifyEmail.failedMessage'));
            });

        return () => {
            active = false;
        };
    }, [emailChange, navigate, token]);

    useEffect(() => {
        if (status !== 'password' || expiresAt === null) return;

        const remainingMs = expiresAt - Date.now();
        const expireSetup = () => {
            setSetupToken(null);
            setExpiresAt(null);
            setPassword('');
            setConfirmPassword('');
            setFormError('');
            setStatus('error');
            setMessage(translationRef.current('auth.verifyEmail.setupExpired'));
        };

        if (remainingMs <= 0) {
            expireSetup();
            return;
        }

        const timeoutId = window.setTimeout(expireSetup, remainingMs);
        return () => window.clearTimeout(timeoutId);
    }, [expiresAt, status]);

    const handlePasswordSubmit = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        if (status !== 'password' || !setupToken) return;

        if (expiresAt !== null && Date.now() >= expiresAt) {
            setSetupToken(null);
            setExpiresAt(null);
            setPassword('');
            setConfirmPassword('');
            setFormError('');
            setStatus('error');
            setMessage(t('auth.verifyEmail.setupExpired'));
            return;
        }
        if (!password) {
            setFormError(t('auth.verifyEmail.passwordRequired'));
            return;
        }
        if (!satisfiesPasswordPolicy(password)) {
            setFormError(t('auth.passwordPolicy'));
            return;
        }
        if (!confirmPassword) {
            setFormError(t('auth.verifyEmail.confirmRequired'));
            return;
        }
        if (password !== confirmPassword) {
            setFormError(t('auth.verifyEmail.passwordsDoNotMatch'));
            return;
        }

        setFormError('');
        setStatus('saving');
        try {
            const response = await authAPI.setPassword(setupToken, password);
            if (!response.success) {
                setStatus('password');
                setFormError(t('auth.verifyEmail.setupFailed'));
                return;
            }

            setSetupToken(null);
            setExpiresAt(null);
            setPassword('');
            setConfirmPassword('');
            setStatus('success');
        } catch (error: unknown) {
            const code = getApiErrorCode(error);
            if (code === 'ALREADY_SET') {
                setSetupToken(null);
                setExpiresAt(null);
                setPassword('');
                setConfirmPassword('');
                setStatus('success');
                return;
            }
            if (code === 'INVALID_TOKEN' || code === 'NOT_VERIFIED') {
                setSetupToken(null);
                setExpiresAt(null);
                setPassword('');
                setConfirmPassword('');
                setFormError('');
                setStatus('error');
                setMessage(t('auth.verifyEmail.setupExpired'));
                return;
            }

            setStatus('password');
            setFormError(t('auth.verifyEmail.setupFailed'));
        }
    };

    const isSaving = status === 'saving';

    return (
        <div className="auth-light min-h-screen flex items-center justify-center bg-n-bg p-6">
            <motion.div
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.5, ease: [0.25, 0.46, 0.45, 0.94] }}
                className="w-full max-w-md"
            >
                <div className="flex items-center justify-center gap-2 mb-8">
                    <div className="w-10 h-10 rounded-card flex items-center justify-center bg-n-accent text-[rgb(var(--n-on-accent))]"
                         style={{ boxShadow: 'none' }}>
                        <NerythLogo size={22} />
                    </div>
                    <span className="text-xl font-semibold text-n-text">Neryth</span>
                </div>

                <div className="card p-8 text-center" aria-live="polite">
                    {status === 'verifying' && (
                        <>
                            <Loader2 size={48} className="mx-auto text-n-accent animate-spin mb-4" />
                            <h2 className="text-lg font-semibold text-n-text">{t('auth.verifyEmail.verifying')}</h2>
                            <p className="text-sm text-n-muted mt-2">{t('auth.verifyEmail.pleaseWait')}</p>
                        </>
                    )}

                    {(status === 'password' || status === 'saving') && (
                        <>
                            <div className="w-16 h-16 rounded-full bg-n-ok/10 flex items-center justify-center mx-auto mb-4">
                                <CheckCircle size={32} className="text-n-ok" />
                            </div>
                            <h1 className="text-xl font-semibold text-n-text">{t('auth.verifyEmail.passwordTitle')}</h1>
                            <p className="text-sm text-n-muted mt-2">
                                {t('auth.verifyEmail.passwordDesc', { minutes: expiryMinutes })}
                            </p>

                            <form className="mt-6 space-y-4 text-start" onSubmit={handlePasswordSubmit} noValidate>
                                <div>
                                    <label htmlFor="verification-new-password" className="label">
                                        {t('auth.verifyEmail.newPassword')}
                                    </label>
                                    <input
                                        id="verification-new-password"
                                        type="password"
                                        value={password}
                                        onChange={(event) => {
                                            setPassword(event.target.value);
                                            setFormError('');
                                        }}
                                        autoComplete="new-password"
                                        disabled={isSaving}
                                        aria-invalid={Boolean(formError)}
                                        className="input"
                                        autoFocus
                                    />
                                </div>
                                <div>
                                    <label htmlFor="verification-confirm-password" className="label">
                                        {t('auth.verifyEmail.confirmPassword')}
                                    </label>
                                    <input
                                        id="verification-confirm-password"
                                        type="password"
                                        value={confirmPassword}
                                        onChange={(event) => {
                                            setConfirmPassword(event.target.value);
                                            setFormError('');
                                        }}
                                        autoComplete="new-password"
                                        disabled={isSaving}
                                        aria-invalid={Boolean(formError)}
                                        className="input"
                                    />
                                </div>

                                {formError && (
                                    <p role="alert" className="text-sm text-n-crit">{formError}</p>
                                )}

                                <button type="submit" className="btn-primary w-full py-2.5" disabled={isSaving}>
                                    {isSaving ? (
                                        <span className="flex items-center justify-center gap-2">
                                            <Loader2 size={16} className="animate-spin" />
                                            {t('auth.verifyEmail.savingPassword')}
                                        </span>
                                    ) : (
                                        t('auth.verifyEmail.completeSetup')
                                    )}
                                </button>
                            </form>
                        </>
                    )}

                    {status === 'success' && (
                        <>
                            <div className="w-16 h-16 rounded-full bg-n-ok/10 flex items-center justify-center mx-auto mb-4">
                                <CheckCircle size={32} className="text-n-ok" />
                            </div>
                            <h2 className="text-lg font-semibold text-n-text">{emailChange || emailChangeCompleted ? t('auth.verifyEmail.emailChangeSuccessTitle', 'Email address changed') : t('auth.verifyEmail.successTitle')}</h2>
                            <p className="text-sm text-n-muted mt-2">{emailChange || emailChangeCompleted ? t('auth.verifyEmail.emailChangeSuccessDesc', 'Your new email address is confirmed. Please sign in again.') : t('auth.verifyEmail.successDesc')}</p>
                            <Link
                                to="/login"
                                className="inline-flex items-center gap-2 mt-6 btn-primary px-6 py-2.5 text-sm"
                            >
                                {t('auth.verifyEmail.goToLogin')} <ArrowRight size={16} />
                            </Link>
                        </>
                    )}

                    {status === 'error' && (
                        <>
                            <div className="w-16 h-16 rounded-full bg-n-crit/10 flex items-center justify-center mx-auto mb-4">
                                <XCircle size={32} className="text-n-crit" />
                            </div>
                            <h2 className="text-lg font-semibold text-n-text">{t('auth.verifyEmail.failedTitle')}</h2>
                            <p className="text-sm text-n-muted mt-2">{message}</p>
                            <Link
                                to="/login"
                                className="inline-flex items-center gap-2 mt-6 text-sm text-n-accent hover:text-n-accent-light font-medium transition-colors duration-200"
                            >
                                {t('forgotPassword.backToLogin')} <ArrowRight size={14} />
                            </Link>
                        </>
                    )}
                </div>

                <AuthTip className="mt-6 px-1" />
            </motion.div>
        </div>
    );
}
