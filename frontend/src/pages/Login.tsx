import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { motion } from 'framer-motion';
import { authAPI } from '../services/api';
import { useAuthStore } from '../store/authStore';
import { Anchor, Eye, EyeOff, Loader2 } from 'lucide-react';
import toast from 'react-hot-toast';

interface LoginForm {
    email: string;
    password: string;
}

export default function Login() {
    const navigate = useNavigate();
    const login = useAuthStore((state) => state.login);
    const [showPassword, setShowPassword] = useState(false);
    const [isLoading, setIsLoading] = useState(false);

    const { register, handleSubmit, formState: { errors } } = useForm<LoginForm>();

    const onSubmit = async (data: LoginForm) => {
        setIsLoading(true);
        try {
            const response = await authAPI.login(data.email, data.password);

            if (response.success && response.data) {
                login(response.data.token, response.data.user);
                toast.success('Welcome!');
                navigate('/');
            } else {
                toast.error('Login failed');
            }
        } catch (error: any) {
            const message = error.response?.data?.error || 'Login failed';
            toast.error(message);
        } finally {
            setIsLoading(false);
        }
    };

    return (
        <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-maritime-950 via-maritime-900 to-maritime-800 p-4 relative overflow-hidden">
            {/* Background decorations */}
            <div className="absolute inset-0 overflow-hidden">
                <div className="absolute -top-1/4 -right-1/4 w-[600px] h-[600px] bg-maritime-700/20 rounded-full blur-3xl" />
                <div className="absolute -bottom-1/4 -left-1/4 w-[500px] h-[500px] bg-maritime-600/15 rounded-full blur-3xl" />
                <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[800px] h-[800px] bg-primary-600/5 rounded-full blur-3xl" />
            </div>

            <motion.div
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.5, ease: [0.25, 0.46, 0.45, 0.94] }}
                className="w-full max-w-[420px] relative z-10"
            >
                {/* Logo */}
                <motion.div
                    initial={{ opacity: 0, scale: 0.9 }}
                    animate={{ opacity: 1, scale: 1 }}
                    transition={{ duration: 0.4, delay: 0.1 }}
                    className="text-center mb-8"
                >
                    <div className="inline-flex items-center justify-center w-14 h-14 rounded-2xl bg-white/10 backdrop-blur-sm border border-white/10 mb-4 shadow-lg">
                        <Anchor className="w-7 h-7 text-white" />
                    </div>
                    <h1 className="text-2xl font-bold text-white tracking-tight">Ship Maintenance</h1>
                    <p className="text-maritime-300 mt-1 text-sm">Sign in to your account</p>
                </motion.div>

                {/* Login Form */}
                <motion.div
                    initial={{ opacity: 0, y: 12 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.4, delay: 0.2 }}
                    className="bg-white dark:bg-gray-800 rounded-2xl shadow-elevated p-7 border border-gray-100 dark:border-gray-700/50"
                >
                    <form onSubmit={handleSubmit(onSubmit)} className="space-y-5">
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
                            />
                            {errors.email && (
                                <p className="text-xs text-red-500 mt-1.5 font-medium">{errors.email.message}</p>
                            )}
                        </div>

                        <div>
                            <label className="label">Password</label>
                            <div className="relative">
                                <input
                                    type={showPassword ? 'text' : 'password'}
                                    {...register('password', {
                                        required: 'Password is required',
                                        minLength: {
                                            value: 6,
                                            message: 'Password must be at least 6 characters'
                                        }
                                    })}
                                    className="input pr-10"
                                    placeholder="••••••••"
                                />
                                <button
                                    type="button"
                                    onClick={() => setShowPassword(!showPassword)}
                                    className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 transition-colors"
                                >
                                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                                </button>
                            </div>
                            {errors.password && (
                                <p className="text-xs text-red-500 mt-1.5 font-medium">{errors.password.message}</p>
                            )}
                        </div>

                        <button
                            type="submit"
                            disabled={isLoading}
                            className="w-full btn-primary py-3 text-sm"
                        >
                            {isLoading ? (
                                <>
                                    <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                                    Signing in...
                                </>
                            ) : (
                                'Sign In'
                            )}
                        </button>
                    </form>

                    {/* Demo Credentials */}
                    <div className="mt-6 pt-5 border-t border-gray-100 dark:border-gray-700/50">
                        <p className="text-xs text-gray-400 text-center mb-3 font-medium uppercase tracking-wider">Demo Accounts</p>
                        <div className="space-y-1.5">
                            {[
                                { role: 'Admin', creds: 'admin@demo.com / admin123' },
                                { role: 'Chief Engineer', creds: 'chief@demo.com / chief123' },
                                { role: '2nd Engineer', creds: 'engineer@demo.com / engineer123' },
                            ].map((demo) => (
                                <div key={demo.role} className="flex items-center justify-between p-2.5 bg-gray-50 dark:bg-gray-700/50 rounded-xl">
                                    <span className="text-xs font-medium text-gray-600 dark:text-gray-300">{demo.role}</span>
                                    <code className="text-[11px] bg-gray-100 dark:bg-gray-600 px-2 py-1 rounded-lg text-gray-500 dark:text-gray-300 font-mono">
                                        {demo.creds}
                                    </code>
                                </div>
                            ))}
                        </div>
                    </div>
                </motion.div>

                <p className="text-center text-maritime-400/60 text-xs mt-6 font-medium">
                    © 2024 Ship Maintenance Tracking System
                </p>
            </motion.div>
        </div>
    );
}
