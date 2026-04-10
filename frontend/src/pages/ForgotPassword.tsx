import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import { authAPI } from '../services/api';
import { ArrowLeft, CircleNotch as Loader2, EnvelopeSimple as Mail } from '@phosphor-icons/react';
import NerythLogo from '../components/NerythLogo';
import toast from 'react-hot-toast';

interface ForgotForm {
    email: string;
}

export default function ForgotPassword() {
    const [isLoading, setIsLoading] = useState(false);
    const [sent, setSent] = useState(false);
    const { register, handleSubmit, formState: { errors } } = useForm<ForgotForm>();

    const onSubmit = async (data: ForgotForm) => {
        setIsLoading(true);
        try {
            await authAPI.forgotPassword(data.email);
            setSent(true);
        } catch {
            toast.error('Something went wrong. Please try again.');
        } finally {
            setIsLoading(false);
        }
    };

    return (
        <div className="min-h-screen flex items-center justify-center bg-n-panel-alt p-6">
            <motion.div
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.5, ease: [0.25, 0.46, 0.45, 0.94] }}
                className="w-full max-w-md"
            >
                {/* Logo */}
                <div className="flex items-center justify-center gap-2 mb-8">
                    <div className="w-10 h-10 rounded-xl flex items-center justify-center"
                         style={{ background: 'linear-gradient(135deg, #1560B5, #1C6FD4)', boxShadow: '0 0 14px rgba(28,111,212,0.40)' }}>
                        <NerythLogo size={22} />
                    </div>
                    <span className="text-xl font-semibold text-n-text">Neryth</span>
                </div>

                <div className="card p-7">
                    {sent ? (
                        <div className="text-center py-4">
                            <div className="w-14 h-14 rounded-full bg-n-panel-alt flex items-center justify-center mx-auto mb-4">
                                <Mail size={28} className="text-n-muted" />
                            </div>
                            <h2 className="text-lg font-semibold text-n-text">Check your email</h2>
                            <p className="text-sm text-n-muted mt-2">
                                If an account exists with that email, we've sent a password reset link.
                            </p>
                            <Link
                                to="/login"
                                className="inline-flex items-center gap-2 mt-6 text-sm text-n-accent hover:text-n-accent-light font-medium transition-colors duration-200"
                            >
                                <ArrowLeft size={14} /> Back to Login
                            </Link>
                        </div>
                    ) : (
                        <>
                            <div className="mb-6">
                                <h1 className="text-xl font-bold text-n-text">Forgot Password</h1>
                                <p className="text-sm text-n-muted mt-1">Enter your email to receive a reset link</p>
                            </div>

                            <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
                                <div>
                                    <label className="label">Email</label>
                                    <input
                                        type="email"
                                        {...register('email', {
                                            required: 'Email is required',
                                            pattern: {
                                                value: /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i,
                                                message: 'Enter a valid email'
                                            }
                                        })}
                                        className="input"
                                        placeholder="user@company.com"
                                        autoComplete="email"
                                    />
                                    {errors.email && (
                                        <p className="text-xs text-n-crit mt-1.5 font-medium">{errors.email.message}</p>
                                    )}
                                </div>

                                <button
                                    type="submit"
                                    disabled={isLoading}
                                    className="w-full btn-accent py-2.5 text-sm font-medium"
                                >
                                    {isLoading ? (
                                        <>
                                            <Loader2 size={16} className="mr-2 animate-spin" />
                                            Sending...
                                        </>
                                    ) : (
                                        'Send Reset Link'
                                    )}
                                </button>
                            </form>

                            <p className="text-center mt-5">
                                <Link to="/login" className="text-xs text-n-accent hover:text-n-accent-light font-medium flex items-center justify-center gap-1 transition-colors duration-200">
                                    <ArrowLeft size={12} /> Back to Login
                                </Link>
                            </p>
                        </>
                    )}
                </div>
            </motion.div>
        </div>
    );
}
