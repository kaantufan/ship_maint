import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { motion, AnimatePresence } from 'framer-motion';
import { ChatText as MessageSquarePlus, X, Bug, Lightbulb, TrendUp as TrendingUp, Question as HelpCircle, CircleNotch as Loader2, CheckCircle } from '@phosphor-icons/react';
import { feedbackAPI, FeedbackInput } from '../services/api/feedback';
import toast from 'react-hot-toast';

const feedbackTypes = [
    { value: 'BUG', label: 'Bug Report', icon: Bug, color: 'var(--n-crit)' },
    { value: 'FEATURE_REQUEST', label: 'Feature Request', icon: Lightbulb, color: 'var(--n-warn)' },
    { value: 'IMPROVEMENT', label: 'Improvement', icon: TrendingUp, color: 'var(--n-ok)' },
    { value: 'OTHER', label: 'Other', icon: HelpCircle, color: 'var(--n-muted)' },
] as const;

export default function FeedbackWidget() {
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
            toast.error(err.response?.data?.error || 'Failed to submit feedback');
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

    return (
        <>
            {/* Floating trigger button */}
            <motion.button
                onClick={() => setIsOpen(true)}
                className="fixed bottom-36 right-4 md:bottom-20 md:right-6 z-40 w-12 h-12 rounded-full flex items-center justify-center shadow-lg transition-shadow hover:shadow-xl"
                style={{
                    background: 'rgb(var(--n-accent))',
                    boxShadow: '0 4px 20px rgb(var(--n-accent) / 0.35)',
                }}
                whileHover={{ scale: 1.08 }}
                whileTap={{ scale: 0.95 }}
                title="Send Feedback"
            >
                <MessageSquarePlus size={20} className="text-white" />
            </motion.button>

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
                                    <h3 className="text-lg font-semibold text-n-text">Thank you!</h3>
                                    <p className="text-sm text-n-muted mt-1">Your feedback has been submitted.</p>
                                </div>
                            ) : (
                                <>
                                    {/* Header */}
                                    <div className="flex items-center justify-between px-5 pt-5 pb-3">
                                        <div>
                                            <h3 className="text-base font-semibold text-n-text">Send Feedback</h3>
                                            <p className="text-xs text-n-muted mt-0.5">Help us improve your experience</p>
                                        </div>
                                        <button
                                            onClick={handleClose}
                                            className="p-1.5 rounded-lg text-n-muted hover:text-n-text hover:bg-n-panel-alt/70 transition-colors"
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
                                                    required: 'Title is required',
                                                    minLength: { value: 3, message: 'At least 3 characters' },
                                                })}
                                                placeholder="Title"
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
                                                    required: 'Description is required',
                                                    minLength: { value: 10, message: 'At least 10 characters' },
                                                })}
                                                placeholder="Describe your feedback in detail..."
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
                                                    Submitting...
                                                </span>
                                            ) : (
                                                'Submit Feedback'
                                            )}
                                        </button>
                                    </form>
                                </>
                            )}
                        </motion.div>
                    </>
                )}
            </AnimatePresence>
        </>
    );
}
