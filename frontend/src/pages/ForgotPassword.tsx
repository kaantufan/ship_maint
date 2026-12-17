import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { authAPI } from '../services/api';
import { ArrowLeft, CircleNotch as Loader2, EnvelopeSimple as Mail } from '@phosphor-icons/react';
import NerythLogo from '../components/NerythLogo';
import AuthTip from '../components/AuthTip';
import LanguageSelector from '../components/LanguageSelector';
import toast from 'react-hot-toast';
import {
    isSharedApplicationHost,
    isValidOrganizationCode,
    normalizeOrganizationCode,
} from '../lib/authHost';

interface ForgotForm {
    organization: string;
    email: string;
}

export default function ForgotPassword() {
    const { t } = useTranslation();
    const [isLoading, setIsLoading] = useState(false);
    const [requestAccepted, setRequestAccepted] = useState(false);
    const requiresOrganization = isSharedApplicationHost();
    const { register, handleSubmit, formState: { errors } } = useForm<ForgotForm>({
        defaultValues: { organization: '', email: '' },
    });

    const onSubmit = async (data: ForgotForm) => {
        setIsLoading(true);
        try {
            if (requiresOrganization) {
                await authAPI.forgotPassword(data.email, normalizeOrganizationCode(data.organization));
            } else {
                await authAPI.forgotPassword(data.email);
            }
            setRequestAccepted(true);
        } catch {
            toast.error(t('forgotPassword.somethingWentWrong'));
        } finally {
            setIsLoading(false);
        }
    };

    return (
        <div className="auth-light min-h-screen flex items-center justify-center p-6 relative overflow-hidden bg-n-bg">
            <div className="absolute top-6 right-6 z-10">
                <LanguageSelector variant="compact" />
            </div>

            <motion.div
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.22, ease: [0.4, 0, 0.2, 1] }}
                className="w-full max-w-md relative z-10"
            >
                <div className="flex items-center justify-center gap-2 mb-8">
                    <div className="w-11 h-11 rounded-card flex items-center justify-center bg-n-accent text-[rgb(var(--n-on-accent))]"
                        style={{ boxShadow: 'none' }}>
                        <NerythLogo size={26} />
                    </div>
                    <span className="text-xl font-semibold text-n-text">Neryth</span>
                </div>

                <div className="card p-7">
                    {requestAccepted ? (
                        <div className="text-center py-4">
                            <div className="w-14 h-14 rounded-full bg-n-panel-alt flex items-center justify-center mx-auto mb-4">
                                <Mail size={28} className="text-n-accent-light" />
                            </div>
                            <h2 className="text-lg font-semibold text-n-text">{t('forgotPassword.checkEmailTitle')}</h2>
                            <p className="text-sm text-n-muted mt-2">
                                {t('forgotPassword.checkEmailDesc')}
                            </p>
                            <Link to="/login"
                                className="inline-flex items-center gap-2 mt-6 text-sm text-n-accent hover:text-n-accent-light font-medium transition-colors duration-200"
                            >
                                <ArrowLeft size={14} /> {t('forgotPassword.backToLogin')}
                            </Link>
                        </div>
                    ) : (
                        <>
                            <div className="mb-6">
                                <h1 className="text-xl font-bold text-n-text">{t('forgotPassword.title')}</h1>
                                <p className="text-sm text-n-muted mt-1">{t('forgotPassword.subtitle')}</p>
                            </div>

                            <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
                                {requiresOrganization && (
                                    <div>
                                        <label className="label" htmlFor="forgot-password-organization">
                                            {t('auth.organization')}
                                        </label>
                                        <input
                                            id="forgot-password-organization"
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
                                            aria-describedby={errors.organization ? 'forgot-password-organization-error' : undefined}
                                        />
                                        {errors.organization && (
                                            <p id="forgot-password-organization-error" className="text-xs text-n-crit mt-1.5 font-medium">
                                                {errors.organization.message}
                                            </p>
                                        )}
                                    </div>
                                )}
                                <div>
                                    <label className="label" htmlFor="forgot-password-email">{t('forgotPassword.emailLabel')}</label>
                                    <input id="forgot-password-email" type="email"
                                        {...register('email', {
                                            required: t('forgotPassword.emailRequired'),
                                            pattern: { value: /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i, message: t('forgotPassword.emailInvalid') }
                                        })}
                                        className="input"
                                        placeholder={t('forgotPassword.emailPlaceholder')}
                                        autoComplete="email"
                                        aria-invalid={errors.email ? 'true' : 'false'}
                                        aria-describedby={errors.email ? 'forgot-password-email-error' : undefined}
                                    />
                                    {errors.email && (
                                        <p id="forgot-password-email-error" className="text-xs text-n-crit mt-1.5 font-medium">{errors.email.message}</p>
                                    )}
                                </div>

                                <button type="submit" disabled={isLoading}
                                    className="w-full btn-primary py-2.5 text-sm font-medium"
                                >
                                    {isLoading ? (
                                        <span className="flex items-center justify-center gap-2">
                                            <Loader2 size={16} className="animate-spin" />
                                            {t('forgotPassword.sending')}
                                        </span>
                                    ) : (
                                        t('forgotPassword.sendLink')
                                    )}
                                </button>
                            </form>

                            <p className="text-center mt-5">
                                <Link to="/login" className="text-xs text-n-accent hover:text-n-accent-light font-medium flex items-center justify-center gap-1 transition-colors duration-200">
                                    <ArrowLeft size={12} /> {t('forgotPassword.backToLogin')}
                                </Link>
                            </p>
                        </>
                    )}
                </div>

                <AuthTip className="mt-6 px-1" />
            </motion.div>
        </div>
    );
}
