import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { motion, AnimatePresence } from 'framer-motion';
import { ChatText as MessageSquarePlus, X, Bug, Lightbulb, TrendUp as TrendingUp, Question as HelpCircle, CircleNotch as Loader2, CheckCircle } from '@phosphor-icons/react';
import { feedbackAPI, FeedbackInput } from '../services/api/feedback';
import toast from 'react-hot-toast';

// feedbackTypes resolved inside component for i18n

/** v7.4 A9: AssistantDock opens this panel via this event; own FAB can be hidden. */
export const OPEN_FEEDBACK_EVENT = 'neryth:open-feedback';

export default function FeedbackWidget({ hideTrigger = false }: { hideTrigger?: boolean }) {
    const { t } = useTranslation();
    const feedbackTypes = [
        { value: 'BUG' as const, label: t('feedback.type.BUG'), icon: Bug, color: 'var(--n-crit)' },
        { value: 'FEATURE_REQUEST' as const, label: t('feedback.type.FEATURE_REQUEST'), icon: Lightbulb, color: 'var(--n-warn)' },
        { value: 'IMPROVEMENT' as const, label: t('feedback.type.IMPROVEMENT'), icon: TrendingUp, color: 'var(--n-ok)' },
        { value: 'OTHER' as const, label: t('feedback.type.OTHER'), icon: HelpCircle, color: 'var(--n-muted)' },
    ];
    const [isOpen, setIsOpen] = useState(false);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [submitted, setSubmitted] = useState(false);
    const [selectedType, setSelectedType] = useState<string | null>(null);

    const { register, handleSubmit, reset, formState: { errors } } = useForm<FeedbackInput>();

    const onSubmit = async (data: FeedbackInput) => {
        if (!selectedType) return;
        setIsSubmitting(true);
        try {
            await feedbackAPI.create({ ...data, type: selectedType as FeedbackInput['type'] });
            setSubmitted(true);
            setTimeout(() => {
                setIsOpen(false);
                setSubmitted(false);
                setSelectedType(null);
                reset();
            }, 2000);
        } catch (err: any) {
            toast.error(err.response?.data?.error || t('feedback.submitError'));
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleClose = () => {
        setIsOpen(false);
        setSubmitted(false);
        setSelectedType(null);
        reset();
    };

    // v7.4 A9: allow AssistantDock to open this panel without its own FAB
    useEffect(() => {
        const open = () => setIsOpen(true);
        window.addEventListener(OPEN_FEEDBACK_EVENT, open);
        return () => window.removeEventListener(OPEN_FEEDBACK_EVENT, open);
    }, []);

    return (
        <>
            {/* Floating trigger button */}
            {!hideTrigger && (
            <motion.button
                onClick={() => setIsOpen(true)}
                className="fixed bottom-36 right-4 md:bottom-28 md:right-6 z-40 w-12 h-12 rounded-full flex items-center justify-center shadow-lg transition-colors"
                style={{
                    background: 'rgb(var(--n-accent))',
                    boxShadow: 'var(--n-shadow-panel)',
                }}
                whileTap={{ scale: 0.95 }}
                title={t('feedback.title')}
            >
                <MessageSquarePlus size={20} className="text-white" />
            </motion.button>
            )}

            {/* Feedback modal */}
            <AnimatePresence>
                {isOpen && (
                    <>
                        {/* Backdrop */}
                        <motion.div
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            transition={{ duration: 0.2 }}
                            onClick={handleClose}
                            className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm"
                        />

                        {/* Panel */}
                        <motion.div
                            initial={{ opacity: 0, y: 20, scale: 0.96 }}
                            animate={{ opacity: 1, y: 0, scale: 1 }}
                            exit={{ opacity: 0, y: 20, scale: 0.96 }}
                            transition={{ duration: 0.22, ease: [0.4, 0, 0.2, 1] }}
                            className="fixed z-50 bottom-4 right-4 md:bottom-6 md:right-6 w-[calc(100vw-2rem)] max-w-md rounded-2xl overflow-hidden shadow-2xl"
                            style={{
                                background: 'rgb(var(--n-panel))',
                                border: '1px solid rgb(var(--n-border) / 0.5)',
                            }}
                        >
                            {submitted ? (
                                /* Success state */
                                <div className="p-8 text-center">
                                    <motion.div
                                        initial={{ scale: 0 }}
                                        animate={{ scale: 1 }}
                                        transition={{ type: 'spring', damping: 12, stiffness: 200 }}
                                        className="w-14 h-14 rounded-full mx-auto mb-4 flex items-center justify-center"
                                        style={{ background: 'rgb(var(--n-ok) / 0.12)' }}
                                    >
                                        <CheckCircle size={28} className="text-n-ok" />
                                    </motion.div>
                                    <h3 className="text-lg font-semibold text-n-text">{t('feedback.thankYou')}</h3>
                                    <p className="text-sm text-n-muted mt-1">{t('feedback.submitted')}</p>
                                </div>
                            ) : (
                                <>
                                    {/* Header */}
                                    <div className="flex items-center justify-between px-5 pt-5 pb-3">
                                        <div>
                                            <h3 className="text-base font-semibold text-n-text">{t('feedback.title')}</h3>
                                            <p className="text-xs text-n-muted mt-0.5">{t('feedback.subtitle')}</p>
                                        </div>
                                        <button
                                            type="button"
                                            onClick={handleClose}
                                            aria-label={t('common.close')}
                                            className="p-3 -m-1.5 rounded-lg text-n-muted hover:text-n-text hover:bg-n-panel-alt/70 transition-colors"
                                        >
                                            <X size={18} />
                                        </button>
                                    </div>

                                    {/* Type selection */}
                                    <div className="px-5 pb-3">
                                        <div className="grid grid-cols-4 gap-2">
                                            {feedbackTypes.map((ft) => {
                                                const Icon = ft.icon;
                                                const isSelected = selectedType === ft.value;
                                                return (
                                                    <button
                                                        key={ft.value}
                                                        type="button"
                                                        onClick={() => setSelectedType(ft.value)}
                                                        className={`flex flex-col items-center gap-1.5 p-3 rounded-xl text-center transition-all duration-200 ${
                                                            isSelected
                                                                ? 'ring-2 ring-[rgb(var(--n-accent))]'
                                                                : 'hover:bg-n-panel-alt/50'
                                                        }`}
                                                        style={{
                                                            background: isSelected ? 'rgb(var(--n-accent) / 0.1)' : undefined,
                                                        }}
                                                    >
                                                        <Icon
                                                            size={20}
                                                            style={{ color: isSelected ? `rgb(${ft.color})` : undefined }}
                                                            className={isSelected ? '' : 'text-n-muted'}
                                                        />
                                                        <span className={`text-[10px] font-medium leading-tight ${
                                                            isSelected ? 'text-n-text' : 'text-n-muted'
                                                        }`}>
                                                            {ft.label}
                                                        </span>
                                                    </button>
                                                );
                                            })}
                                        </div>
                                    </div>

                                    {/* Form */}
                                    <form onSubmit={handleSubmit(onSubmit)} className="px-5 pb-5 space-y-3">
                                        <div>
                                            <input
                                                {...register('title', {
                                                    required: t('feedback.validation.titleRequired'),
                                                    minLength: { value: 3, message: t('feedback.validation.titleMin') },
                                                })}
                                                placeholder={t('feedback.titlePlaceholder')}
                                                className="input text-sm"
                                                autoComplete="off"
                                            />
                                            {errors.title && (
                                                <p className="text-xs text-n-crit mt-1 font-medium">{errors.title.message}</p>
                                            )}
                                        </div>

                                        <div>
                                            <textarea
                                                {...register('description', {
                                                    required: t('feedback.validation.descRequired'),
                                                    minLength: { value: 10, message: t('feedback.validation.descMin') },
                                                })}
                                                placeholder={t('feedback.descriptionPlaceholder')}
                                                rows={4}
                                                className="input text-sm resize-none"
                                            />
                                            {errors.description && (
                                                <p className="text-xs text-n-crit mt-1 font-medium">{errors.description.message}</p>
                                            )}
                                        </div>

                                        <button
                                            type="submit"
                                            disabled={isSubmitting || !selectedType}
                                            className="w-full btn-accent py-2.5 text-sm font-medium disabled:opacity-50 disabled:cursor-not-allowed"
                                        >
                                            {isSubmitting ? (
                                                <span className="flex items-center justify-center gap-2">
                                                    <Loader2 size={16} className="animate-spin" />
                                                    {t('feedback.submitting')}
                                                </span>
                                            ) : (
                                                t('feedback.submit')
                                            )}
                                        </button>
                                    </form>
                                    {/* The customer's line to Neryth (operator inbox); every tenant user has this panel. */}
                                    <div className="border-t border-n-border px-5 py-3 text-center">
                                        <Link to="/support" onClick={handleClose} className="text-sm font-medium text-n-accent hover:underline">{t('feedback.contactSupport')}</Link>
                                    </div>
                                </>
                            )}
                        </motion.div>
                    </>
                )}
            </AnimatePresence>
        </>
    );
}
