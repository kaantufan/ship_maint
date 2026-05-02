import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { authAPI } from '../services/api';
import { ArrowLeft, CircleNotch as Loader2, EnvelopeSimple as Mail } from '@phosphor-icons/react';
import NerythLogo from '../components/NerythLogo';
import LanguageSelector from '../components/LanguageSelector';
import toast from 'react-hot-toast';

interface ForgotForm {
    email: string;
}

export default function ForgotPassword() {
    const { t } = useTranslation();
    const [isLoading, setIsLoading] = useState(false);
    const [sent, setSent] = useState(false);
    const { register, handleSubmit, formState: { errors } } = useForm<ForgotForm>();

    const onSubmit = async (data: ForgotForm) => {
        setIsLoading(true);
        try {
            await authAPI.forgotPassword(data.email);
            setSent(true);
        } catch {
            toast.error(t('forgotPassword.somethingWentWrong'));
        } finally {
            setIsLoading(false);
        }
    };

    return (
        <div
            className="dark min-h-screen flex items-center justify-center p-6 relative overflow-hidden"
            style={{
                backgroundColor: '#06090D',
                backgroundImage: 'radial-gradient(ellipse at 50% 0%, rgba(28, 111, 212, 0.08) 0%, transparent 60%), linear-gradient(180deg, #06090D 0%, #0A0E16 100%)',
            }}
        >
            <div className="absolute inset-0 compass-pattern opacity-30 pointer-events-none" />
            <div className="absolute -top-20 -right-20 w-64 h-64 rounded-full bg-n-accent/[0.05] pointer-events-none" />
            <div className="absolute -bottom-32 -left-16 w-80 h-80 rounded-full bg-n-accent/[0.03] pointer-events-none" />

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
                    <div className="w-11 h-11 rounded-xl flex items-center justify-center"
                        style={{ background: 'linear-gradient(135deg, #1560B5, #1C6FD4)', boxShadow: '0 0 14px rgba(28,111,212,0.40)' }}>
                        <NerythLogo size={26} />
                    </div>
                    <span className="text-xl font-semibold text-n-text">Neryth</span>
                </div>

                <div className="card p-7">
                    {sent ? (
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
                                <div>
                                    <label className="label">{t('forgotPassword.emailLabel')}</label>
                                    <input type="email"
                                        {...register('email', {
                                            required: t('forgotPassword.emailRequired'),
                                            pattern: { value: /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i, message: t('forgotPassword.emailInvalid') }
                                        })}
                                        className="input"
                                        placeholder={t('forgotPassword.emailPlaceholder')}
                                        autoComplete="email"
                                    />
                                    {errors.email && (
                                        <p className="text-xs text-n-crit mt-1.5 font-medium">{errors.email.message}</p>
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
            </motion.div>
        </div>
    );
}
