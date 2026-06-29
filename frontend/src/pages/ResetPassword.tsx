import { useState } from 'react';
import { useSearchParams, Link, useNavigate } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { motion } from 'framer-motion';
import { authAPI } from '../services/api';
import { Eye, EyeSlash as EyeOff, CircleNotch as Loader2, CheckCircle } from '@phosphor-icons/react';
import NerythLogo from '../components/NerythLogo';
import AuthTip from '../components/AuthTip';
import toast from 'react-hot-toast';

interface ResetForm {
    newPassword: string;
    confirmPassword: string;
}

export default function ResetPassword() {
    const [searchParams] = useSearchParams();
    const token = searchParams.get('token');
    const navigate = useNavigate();
    const [isLoading, setIsLoading] = useState(false);
    const [showPassword, setShowPassword] = useState(false);
    const [done, setDone] = useState(false);

    const { register, handleSubmit, formState: { errors }, watch } = useForm<ResetForm>();

    const onSubmit = async (data: ResetForm) => {
        if (!token) {
            toast.error('No reset token found');
            return;
        }

        setIsLoading(true);
        try {
            await authAPI.resetPassword(token, data.newPassword);
            setDone(true);
            setTimeout(() => navigate('/login'), 3000);
        } catch (err: any) {
            toast.error(err.response?.data?.error || 'Failed to reset password');
        } finally {
            setIsLoading(false);
        }
    };

    if (!token) {
        return (
            <div className="auth-light min-h-screen flex items-center justify-center bg-n-bg p-6">
                <div className="text-center">
                    <p className="text-n-muted">Invalid reset link. No token provided.</p>
                    <Link to="/login" className="text-sm text-n-accent hover:text-n-accent-light font-medium mt-4 inline-block transition-colors duration-200">
                        Back to Login
                    </Link>
                </div>
            </div>
        );
    }

    return (
        <div className="auth-light min-h-screen flex items-center justify-center bg-n-bg p-6">
            <motion.div
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.5, ease: [0.25, 0.46, 0.45, 0.94] }}
                className="w-full max-w-md"
            >
                {/* Logo */}
                <div className="flex items-center justify-center gap-2 mb-8">
                    <div className="w-10 h-10 rounded-card flex items-center justify-center bg-n-accent"
                         style={{ boxShadow: 'none' }}>
                        <NerythLogo size={22} />
                    </div>
                    <span className="text-xl font-semibold text-n-text">Neryth</span>
                </div>

                <div className="card p-7">
                    {done ? (
                        <div className="text-center py-4">
                            <div className="w-14 h-14 rounded-full bg-n-ok/10 flex items-center justify-center mx-auto mb-4">
                                <CheckCircle size={28} className="text-n-ok" />
                            </div>
                            <h2 className="text-lg font-semibold text-n-text">Password Reset!</h2>
                            <p className="text-sm text-n-muted mt-2">Redirecting to login...</p>
                        </div>
                    ) : (
                        <>
                            <div className="mb-6">
                                <h1 className="text-xl font-bold text-n-text">Set New Password</h1>
                                <p className="text-sm text-n-muted mt-1">Enter your new password below</p>
                            </div>

                            <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
                                <div>
                                    <label className="label">New Password</label>
                                    <div className="relative">
                                        <input
                                            type={showPassword ? 'text' : 'password'}
                                            {...register('newPassword', {
                                                required: 'Password is required',
                                                minLength: { value: 6, message: 'At least 6 characters' }
                                            })}
                                            className="input pr-10"
                                            placeholder="••••••••"
                                            autoComplete="new-password"
                                        />
                                        <button
                                            type="button"
                                            onClick={() => setShowPassword(!showPassword)}
                                            className="absolute right-3 top-1/2 -translate-y-1/2 text-n-muted hover:text-n-text-sub transition-colors duration-200"
                                        >
                                            {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                                        </button>
                                    </div>
                                    {errors.newPassword && (
                                        <p className="text-xs text-n-crit mt-1.5 font-medium">{errors.newPassword.message}</p>
                                    )}
                                </div>

                                <div>
                                    <label className="label">Confirm Password</label>
                                    <input
                                        type={showPassword ? 'text' : 'password'}
                                        {...register('confirmPassword', {
                                            required: 'Please confirm your password',
                                            validate: (val) => val === watch('newPassword') || 'Passwords do not match'
                                        })}
                                        className="input"
                                        placeholder="••••••••"
                                        autoComplete="new-password"
                                    />
                                    {errors.confirmPassword && (
                                        <p className="text-xs text-n-crit mt-1.5 font-medium">{errors.confirmPassword.message}</p>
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
                                            Resetting...
                                        </>
                                    ) : (
                                        'Reset Password'
                                    )}
                                </button>
                            </form>
                        </>
                    )}
                </div>

                <AuthTip className="mt-6 px-1" />
            </motion.div>
        </div>
    );
}
