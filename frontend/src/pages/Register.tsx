// ============================================
// BETA LOCK — Registration is invite-only
//
// Self-serve registration remains closed by default. A separately reviewed
// VITE flag may expose the beta form, while the server independently requires
// ENABLE_SELF_REGISTRATION plus an exact beta allowlist.
// ============================================
import { type ChangeEvent, type FormEvent, useState } from 'react';
import { Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { Lock, EnvelopeSimple as Mail, ArrowRight, SignIn, CheckCircle } from '@phosphor-icons/react';
import NerythLogo from '../components/NerythLogo';
import AuthTip from '../components/AuthTip';
import LanguageSelector from '../components/LanguageSelector';
import { authAPI } from '../services/api';
import { satisfiesPasswordPolicy } from '../lib/passwordPolicy';
import { apiErrorMessage } from '../lib/apiError';

export default function Register() {
    const { t } = useTranslation();
    const selfRegistrationEnabled = import.meta.env.VITE_ENABLE_SELF_REGISTRATION === 'true';
    const [form, setForm] = useState({ companyName: '', subdomain: '', name: '', email: '', password: '', confirmPassword: '' });
    const [error, setError] = useState('');
    const [submitted, setSubmitted] = useState(false);
    const [loading, setLoading] = useState(false);

    const submit = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        setError('');
        if (form.password !== form.confirmPassword) {
            setError(t('register.passwordsDoNotMatch'));
            return;
        }
        if (!satisfiesPasswordPolicy(form.password)) {
            setError(t('auth.passwordPolicy', 'Password must be 8-128 characters with uppercase, lowercase, and a number.'));
            return;
        }
        setLoading(true);
        try {
            await authAPI.register({
                companyName: form.companyName.trim(),
                subdomain: form.subdomain.trim().toLowerCase(),
                name: form.name.trim(),
                email: form.email.trim(),
                password: form.password,
            });
            setSubmitted(true);
        } catch (requestError) {
            setError(apiErrorMessage(requestError, t('register.failedToast')));
        } finally {
            setLoading(false);
        }
    };

    const update = (key: keyof typeof form) => (event: ChangeEvent<HTMLInputElement>) => {
        setForm((current) => ({ ...current, [key]: event.target.value }));
    };

    return (
        <div className="auth-light min-h-screen flex items-center justify-center bg-n-bg px-4 py-12 relative">
            <div className="absolute top-6 right-6 z-10">
                <LanguageSelector />
            </div>

            <motion.div
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.5 }}
                className="w-full max-w-md"
            >
                <div className="flex justify-center mb-8">
                    <NerythLogo size={56} />
                </div>

                <div className="bg-n-panel border border-n-border rounded-card shadow-subtle p-8">
                    {selfRegistrationEnabled ? (
                        submitted ? (
                            <div className="text-center py-6" role="status" aria-live="polite">
                                <CheckCircle size={40} className="mx-auto text-n-ok mb-4" />
                                <h1 className="text-2xl font-bold text-n-text mb-3">{t('register.successToast', 'Check your email to verify your account.')}</h1>
                                <Link to="/login" className="text-sm text-n-accent hover:text-n-accent-light">{t('register.signIn')}</Link>
                            </div>
                        ) : (
                            <>
                                <h1 className="text-2xl font-bold text-center text-n-text mb-2">{t('register.title')}</h1>
                                <p className="text-sm text-n-muted text-center mb-6">{t('register.subtitle')}</p>
                                <form className="space-y-4" onSubmit={submit} noValidate>
                                    {[
                                        ['companyName', 'register.companyName', 'register.companyPlaceholder', 'text'],
                                        ['subdomain', 'register.subdomain', 'register.subdomainPlaceholder', 'text'],
                                        ['name', 'register.fullName', 'register.fullNamePlaceholder', 'text'],
                                        ['email', 'register.email', 'register.emailPlaceholder', 'email'],
                                        ['password', 'register.password', '••••••••', 'password'],
                                        ['confirmPassword', 'register.confirmPassword', '••••••••', 'password'],
                                    ].map(([key, label, placeholder, type]) => (
                                        <div key={key}>
                                            <label className="label" htmlFor={`register-${key}`}>{t(label)}</label>
                                            <input id={`register-${key}`} type={type} value={form[key as keyof typeof form]} onChange={update(key as keyof typeof form)} placeholder={placeholder.startsWith('register.') ? t(placeholder) : placeholder} className="input" autoComplete={type === 'password' ? 'new-password' : undefined} required />
                                        </div>
                                    ))}
                                    {error && <p role="alert" className="text-xs text-n-crit">{error}</p>}
                                    <button type="submit" disabled={loading} className="w-full btn-accent py-2.5 text-sm font-medium">
                                        {loading ? t('register.creating') : t('register.createAccount')}
                                    </button>
                                </form>
                                <p className="mt-5 text-xs text-n-muted text-center">{t('register.alreadyHaveAccount')} <Link to="/login" className="text-n-accent hover:underline">{t('register.signIn')}</Link></p>
                            </>
                        )
                    ) : (
                        <>
                    <div className="flex justify-center mb-6">
                        <div className="w-16 h-16 rounded-full bg-amber-500/10 border border-amber-500/30 flex items-center justify-center">
                            <Lock size={28} weight="duotone" className="text-amber-400" />
                        </div>
                    </div>

                    <h1 className="text-2xl font-bold text-center text-n-text mb-3">
                        {t('register.beta.title', 'Registration is invite-only')}
                    </h1>

                    <p className="text-sm text-n-muted text-center leading-relaxed mb-6">
                        {t(
                            'register.beta.body',
                            'Neryth is currently in closed beta. New companies are onboarded by our team. Reach out and we will set up your account.'
                        )}
                    </p>

                    <div className="space-y-3">
                        <a
                            href="mailto:sales@neryth.com?subject=Neryth%20Beta%20Access%20Request"
                            className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 rounded-btn bg-n-warn hover:opacity-90 text-n-bg font-semibold text-sm transition-colors"
                        >
                            <Mail size={18} weight="bold" />
                            {t('register.beta.requestAccess', 'Request beta access')}
                            <ArrowRight size={16} weight="bold" />
                        </a>

                        <Link
                            to="/login"
                            className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 rounded-btn bg-n-panel-alt hover:bg-n-panel text-n-text-sub font-medium text-sm transition-colors border border-n-border"
                        >
                            <SignIn size={18} weight="bold" />
                            {t('register.beta.haveAccount', 'I already have an account')}
                        </Link>
                    </div>

                    <p className="mt-6 text-xs text-n-muted text-center">
                        {t('register.beta.contact', 'Questions? Email')}{' '}
                        <a
                            href="mailto:hello@neryth.com"
                            className="text-n-warn hover:opacity-80 underline-offset-2 hover:underline"
                        >
                            hello@neryth.com
                        </a>
                    </p>
                        </>
                    )}
                </div>

                <AuthTip className="mt-6 px-1" />

                <p className="mt-6 text-xs text-n-muted text-center">
                    &copy; {new Date().getFullYear()} Neryth &middot; All rights reserved
                </p>
            </motion.div>
        </div>
    );
}
