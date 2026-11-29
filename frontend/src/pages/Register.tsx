import { type ChangeEvent, type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle, Info } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import NerythLogo from '../components/NerythLogo';
import AuthTip from '../components/AuthTip';
import LanguageSelector from '../components/LanguageSelector';
import PublicTurnstile from '../components/PublicTurnstile';
import { authAPI } from '../services/api';
import { SELF_REGISTRATION_LEGAL_VERSION, type RegistrationMode } from '../services/api/auth';
import { freePlanLimits } from '../config/subscriptionOffers';
import { apiErrorCode, apiErrorReason } from '../lib/apiError';
import { satisfiesPasswordPolicy } from '../lib/passwordPolicy';
import { SELF_REGISTRATION_TURNSTILE_ACTION } from '../lib/turnstile';

type RegistrationForm = {
    companyName: string;
    subdomain: string;
    name: string;
    email: string;
    password: string;
    confirmPassword: string;
    acceptedLegal: boolean;
    marketingConsent: boolean;
};

const EMPTY_FORM: RegistrationForm = {
    companyName: '',
    subdomain: '',
    name: '',
    email: '',
    password: '',
    confirmPassword: '',
    acceptedLegal: false,
    marketingConsent: false,
};

const FIELD_CONFIG = [
    { key: 'companyName', label: 'register.companyName', type: 'text', autoComplete: 'organization' },
    { key: 'subdomain', label: 'register.subdomain', type: 'text', autoComplete: 'off' },
    { key: 'name', label: 'register.fullName', type: 'text', autoComplete: 'name' },
    { key: 'email', label: 'register.email', type: 'email', autoComplete: 'email' },
    { key: 'password', label: 'register.password', type: 'password', autoComplete: 'new-password' },
    { key: 'confirmPassword', label: 'register.confirmPassword', type: 'password', autoComplete: 'new-password' },
] as const;

type FieldName = 'subdomain' | 'email' | 'password';

// `EMAIL_UNDELIVERABLE` reasons that have their own copy; a future reason falls back to `generic`.
const EMAIL_REASONS: ReadonlySet<string> = new Set([
    'INVALID_SYNTAX', 'DISPOSABLE_DOMAIN', 'DOMAIN_NOT_FOUND', 'DOMAIN_NO_MAIL', 'MAILBOX_NOT_FOUND', 'PREVIOUSLY_BOUNCED',
]);

const SUBMIT_ERROR_KEYS: Readonly<Record<string, string>> = {
    LEGAL_CONSENT_REQUIRED: 'register.legalOutdated',
    TURNSTILE_FAILED: 'errors.TURNSTILE_FAILED',
    REGISTRATION_RATE_LIMITED: 'register.rateLimited',
    REGISTRATION_TEMPORARILY_LIMITED: 'register.temporarilyLimited',
};

function isRegistrationMode(value: unknown): value is RegistrationMode {
    return value === 'open' || value === 'evaluation' || value === 'disabled';
}

function isExpectedPendingResponse(value: unknown): boolean {
    if (!value || typeof value !== 'object') return false;
    const response = value as {
        success?: unknown;
        data?: { status?: unknown; delivery?: Record<string, unknown> };
    };
    const delivery = response.data?.delivery;
    return response.success === true
        && response.data?.status === 'PENDING_EMAIL_VERIFICATION'
        && delivery?.status === 'QUEUED'
        && delivery.accepted === false
        && delivery.delivered === false
        && delivery.inboxPlacement === 'UNKNOWN';
}

export function selfRegistrationLegalUrls(language: string) {
    const turkish = language.toLowerCase().startsWith('tr');
    return {
        terms: turkish
            ? 'https://neryth.com/tr/kullanim-kosullari/'
            : 'https://neryth.com/en/terms/',
        privacy: turkish
            ? 'https://neryth.com/tr/gizlilik/'
            : 'https://neryth.com/en/privacy/',
    };
}

export default function Register() {
    const { t, i18n } = useTranslation();
    const [form, setForm] = useState<RegistrationForm>(EMPTY_FORM);
    const [turnstileToken, setTurnstileToken] = useState('');
    const [turnstileResetKey, setTurnstileResetKey] = useState(0);
    const [error, setError] = useState('');
    const [fieldError, setFieldError] = useState<{ field: FieldName; message: string } | null>(null);
    // Until the config answers nothing is rendered; a failed config call keeps the conservative evaluation copy.
    const [mode, setMode] = useState<RegistrationMode | 'loading'>('loading');
    const [submitted, setSubmitted] = useState(false);
    const [loading, setLoading] = useState(false);
    const submittingRef = useRef(false);
    const errorRef = useRef<HTMLDivElement>(null);
    const turnstileRequired = Boolean(String(import.meta.env.VITE_TURNSTILE_SITE_KEY || '').trim());
    const legalUrls = selfRegistrationLegalUrls(i18n.language);
    const legalConsentLabel = `${t('register.acceptLegal')} ${t('register.termsLink')} ${t('register.and')} ${t('register.privacyLink')}`;

    useEffect(() => {
        let active = true;
        authAPI.registerConfig()
            .then((config) => { if (active) setMode(isRegistrationMode(config?.mode) ? config.mode : 'evaluation'); })
            .catch(() => { if (active) setMode('evaluation'); });
        return () => { active = false; };
    }, []);

    useEffect(() => {
        if (error) errorRef.current?.focus({ preventScroll: false });
    }, [error]);

    useEffect(() => {
        if (fieldError) document.getElementById(`register-${fieldError.field}`)?.focus();
    }, [fieldError]);

    const updateText = (key: keyof RegistrationForm) => (event: ChangeEvent<HTMLInputElement>) => {
        setFieldError((current) => (current?.field === key ? null : current));
        setForm((current) => ({ ...current, [key]: event.target.value }));
    };

    const updateCheck = (key: 'acceptedLegal' | 'marketingConsent') => (event: ChangeEvent<HTMLInputElement>) => {
        setForm((current) => ({ ...current, [key]: event.target.checked }));
    };

    const onTurnstileToken = useCallback((token: string) => setTurnstileToken(token), []);

    const validate = (): string => {
        if (!form.companyName.trim() || !form.subdomain.trim() || !form.name.trim() || !form.email.trim() || !form.password || !form.confirmPassword) {
            return t('register.requiredFields');
        }
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) return t('register.emailInvalid');
        if (!/^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])?$/.test(form.subdomain.trim().toLowerCase())) return t('register.subdomainPattern');
        if (form.password !== form.confirmPassword) return t('register.passwordsDoNotMatch');
        if (!satisfiesPasswordPolicy(form.password)) return t('auth.passwordPolicy');
        if (!form.acceptedLegal) return t('register.legalRequired');
        if (turnstileRequired && !turnstileToken) return t('register.captchaRequired');
        return '';
    };

    const submit = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        if (submittingRef.current) return;
        setError('');
        setFieldError(null);
        const validationError = validate();
        if (validationError) {
            setError(validationError);
            return;
        }

        submittingRef.current = true;
        setLoading(true);
        try {
            const response = await authAPI.register({
                companyName: form.companyName.trim(),
                subdomain: form.subdomain.trim().toLowerCase(),
                name: form.name.trim(),
                email: form.email.trim(),
                password: form.password,
                turnstileToken,
                acceptedTerms: true,
                termsVersion: SELF_REGISTRATION_LEGAL_VERSION,
                acceptedPrivacy: true,
                privacyVersion: SELF_REGISTRATION_LEGAL_VERSION,
                marketingConsent: form.marketingConsent,
            });
            if (!isExpectedPendingResponse(response)) throw new Error('Unexpected registration response');
            setTurnstileToken('');
            setSubmitted(true);
        } catch (requestError: unknown) {
            setTurnstileToken('');
            setTurnstileResetKey((value) => value + 1);
            const code = apiErrorCode(requestError) ?? '';
            if (code === 'REGISTRATION_DISABLED') {
                setMode('disabled');
            } else if (code === 'EMAIL_UNDELIVERABLE') {
                const reason = apiErrorReason(requestError) ?? '';
                setFieldError({ field: 'email', message: t(`register.emailUndeliverable.${EMAIL_REASONS.has(reason) ? reason : 'generic'}`) });
            } else if (code === 'INVALID_ORGANIZATION_CODE') {
                setFieldError({ field: 'subdomain', message: t('register.subdomainRejected') });
            } else if (code === 'INVALID_PASSWORD_POLICY') {
                setFieldError({ field: 'password', message: t('auth.passwordPolicy') });
            } else {
                // Stale consent must be given again, so the box is cleared along with the message.
                if (code === 'LEGAL_CONSENT_REQUIRED') setForm((current) => ({ ...current, acceptedLegal: false }));
                setError(t(SUBMIT_ERROR_KEYS[code] ?? 'register.failedToast'));
            }
        } finally {
            submittingRef.current = false;
            setLoading(false);
        }
    };

    const open = mode === 'open';
    const limits = freePlanLimits();

    return (
        <main className="auth-light min-h-screen bg-n-bg px-4 py-8 sm:py-12">
            <div className="fixed top-4 end-4 z-10 sm:top-6 sm:end-6"><LanguageSelector /></div>
            <div className="mx-auto w-full max-w-xl">
                <div className="mb-6 flex justify-center"><NerythLogo size={56} /></div>
                <section className="rounded-card border border-n-border bg-n-panel p-5 shadow-subtle sm:p-8">
                    {submitted ? (
                        <div className="py-6 text-center" role="status" aria-live="polite">
                            <CheckCircle size={44} className="mx-auto mb-4 text-n-ok" aria-hidden="true" />
                            <h1 className="mb-3 text-2xl font-bold text-n-text">{t('register.pendingTitle')}</h1>
                            <p className="text-sm leading-relaxed text-n-text-sub">{t('register.queuedTruth')}</p>
                            <p className="mt-3 text-sm leading-relaxed text-n-muted">{t('register.inboxGuidance')}</p>
                            {/* The API answers a taken code like a fresh sign-up (anti-enumeration), so name both causes here. */}
                            <p className="mt-3 text-sm leading-relaxed text-n-muted">{t('register.noEmailHint')}</p>
                            <div className="mt-6 flex flex-col items-center gap-1">
                                <button
                                    type="button"
                                    onClick={() => {
                                        setSubmitted(false);
                                        setTimeout(() => document.getElementById('register-subdomain')?.focus(), 0);
                                    }}
                                    className="inline-flex min-h-11 items-center text-sm font-medium text-n-accent hover:underline"
                                >
                                    {t('register.tryDifferentCode')}
                                </button>
                                <Link to="/login" className="inline-flex min-h-11 items-center text-sm font-medium text-n-accent hover:underline">
                                    {t('register.signIn')}
                                </Link>
                            </div>
                        </div>
                    ) : mode === 'loading' ? (
                        <div role="status" aria-live="polite" className="py-10 text-center text-sm text-n-muted">{t('common.loading')}</div>
                    ) : mode === 'disabled' ? (
                        <div className="py-6 text-center" role="status" aria-live="polite">
                            <Info size={44} className="mx-auto mb-4 text-n-accent" aria-hidden="true" />
                            <h1 className="mb-3 text-2xl font-bold text-n-text">{t('register.unavailableTitle')}</h1>
                            <p className="text-sm leading-relaxed text-n-text-sub">{t('register.unavailable')}</p>
                            <Link to="/login" className="mt-6 inline-flex min-h-11 items-center text-sm font-medium text-n-accent hover:underline">
                                {t('register.signIn')}
                            </Link>
                        </div>
                    ) : (
                        <>
                            <h1 className="text-center text-2xl font-bold text-n-text">{t(open ? 'register.openTitle' : 'register.title')}</h1>
                            <p className="mt-2 text-center text-sm text-n-muted">
                                {open ? t('register.openSummary', limits) : t('register.evaluationSummary')}
                            </p>
                            <form
                                aria-label={t(open ? 'register.openFormLabel' : 'register.formLabel')}
                                className="mt-6 space-y-4"
                                dir="auto"
                                onSubmit={submit}
                                noValidate
                            >
                                {error && (
                                    <div ref={errorRef} role="alert" tabIndex={-1} className="rounded-lg border border-n-crit/30 bg-n-crit/10 p-3 text-sm text-n-crit outline-none">
                                        {error}
                                    </div>
                                )}

                                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                                    {FIELD_CONFIG.map((field) => (
                                        <div key={field.key} className={field.key === 'companyName' || field.key === 'subdomain' ? undefined : 'sm:col-span-2'}>
                                            <label className="label" htmlFor={`register-${field.key}`}>
                                                {t(field.label)} <span aria-hidden="true" className="text-n-crit">*</span>
                                            </label>
                                            <input
                                                id={`register-${field.key}`}
                                                aria-label={t(field.label)}
                                                type={field.type}
                                                value={String(form[field.key])}
                                                onChange={updateText(field.key)}
                                                placeholder={t(field.label)}
                                                className="input"
                                                autoComplete={field.autoComplete}
                                                autoCapitalize={field.key === 'subdomain' || field.key === 'email' ? 'none' : undefined}
                                                spellCheck={field.key === 'subdomain' || field.key === 'email' ? false : undefined}
                                                dir={field.key === 'subdomain' || field.key === 'email' ? 'ltr' : 'auto'}
                                                aria-invalid={fieldError?.field === field.key || undefined}
                                                aria-describedby={fieldError?.field === field.key ? `register-${field.key}-error` : undefined}
                                                required
                                            />
                                            {fieldError?.field === field.key && (
                                                <p id={`register-${field.key}-error`} role="alert" className="mt-1.5 text-sm text-n-crit">{fieldError.message}</p>
                                            )}
                                        </div>
                                    ))}
                                </div>

                                <label className="flex min-h-11 cursor-pointer items-start gap-3 text-sm text-n-text-sub">
                                    <input type="checkbox" aria-label={legalConsentLabel} checked={form.acceptedLegal} onChange={updateCheck('acceptedLegal')} className="mt-1" required />
                                    <span>
                                        {t('register.acceptLegal')} <span aria-hidden="true" className="text-n-crit">*</span>{' '}
                                        <a href={legalUrls.terms} target="_blank" rel="noopener noreferrer" className="text-n-accent hover:underline">{t('register.termsLink')}</a>
                                        {' '}{t('register.and')}{' '}
                                        <a href={legalUrls.privacy} target="_blank" rel="noopener noreferrer" className="text-n-accent hover:underline">{t('register.privacyLink')}</a>
                                    </span>
                                </label>
                                <label className="flex min-h-11 cursor-pointer items-start gap-3 text-sm text-n-muted">
                                    <input type="checkbox" aria-label={t('register.marketingConsent')} checked={form.marketingConsent} onChange={updateCheck('marketingConsent')} className="mt-1" />
                                    <span>{t('register.marketingConsent')}</span>
                                </label>

                                <PublicTurnstile action={SELF_REGISTRATION_TURNSTILE_ACTION} onToken={onTurnstileToken} resetKey={turnstileResetKey} />

                                <button type="submit" disabled={loading} className="btn-accent min-h-11 w-full text-sm font-medium disabled:cursor-wait disabled:opacity-60">
                                    {loading ? <span role="status">{t('register.creating')}</span> : t(open ? 'register.openCreateAccount' : 'register.createAccount')}
                                </button>
                            </form>
                            <p className="mt-5 text-center text-xs text-n-muted">
                                {t('register.alreadyHaveAccount')}{' '}
                                <Link to="/login" className="text-n-accent hover:underline">{t('register.signIn')}</Link>
                            </p>
                        </>
                    )}
                </section>
                <AuthTip className="mt-6 px-1" />
                <p className="mt-6 text-center text-xs text-n-muted">{t('register.copyright', { year: new Date().getFullYear() })}</p>
            </div>
        </main>
    );
}
