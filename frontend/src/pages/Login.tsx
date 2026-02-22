import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { motion } from 'framer-motion';
import { authAPI } from '../services/api';
import { useAuthStore } from '../store/authStore';
import { usePublicBranding } from '../hooks/useBranding';
import { Eye, EyeOff, Loader2, Shield, BarChart3, Wrench } from 'lucide-react';
import NerythLogo from '../components/NerythLogo';
import toast from 'react-hot-toast';
import { Link } from 'react-router-dom';

interface LoginForm {
    identifier: string;
    password: string;
}

const features = [
    { icon: Shield, title: 'Secure Access', desc: 'Role-based authorization system' },
    { icon: BarChart3, title: 'Real-time Reporting', desc: 'Detailed maintenance and inventory tracking' },
    { icon: Wrench, title: 'Smart Maintenance', desc: 'Automatic maintenance planning and notifications' },
];

export default function Login() {
    const navigate = useNavigate();
    const login = useAuthStore((state) => state.login);
    const [showPassword, setShowPassword] = useState(false);
    const [isLoading, setIsLoading] = useState(false);
    const { branding } = usePublicBranding();

    const appTitle = branding.appTitle || 'Neryth';
    const logoUrl = branding.logoUrl;
    const loginBgImage = branding.loginBgImage;

    const { register, handleSubmit, formState: { errors } } = useForm<LoginForm>();

    const onSubmit = async (data: LoginForm) => {
        setIsLoading(true);
        try {
            const response = await authAPI.login(data.identifier, data.password);

            if (response.success && response.data) {
                login(response.data.accessToken, response.data.refreshToken, response.data.user);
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
        <div className="min-h-screen flex">
            {/* Left Panel — Brand (Deep naval background with maritime pattern) */}
            <div
                className="hidden lg:flex lg:w-[480px] xl:w-[520px] flex-col justify-between p-10 relative overflow-hidden"
                style={loginBgImage
                    ? { backgroundImage: `url(${loginBgImage})`, backgroundSize: 'cover', backgroundPosition: 'center' }
                    : {
                        backgroundColor: '#06090D',
                        backgroundImage: 'radial-gradient(ellipse at 50% 0%, rgba(28, 111, 212, 0.08) 0%, transparent 60%), linear-gradient(180deg, #06090D 0%, #0A0E16 100%)',
                    }
                }
            >
                {/* Overlay for readability when bg image is used */}
                {loginBgImage && <div className="absolute inset-0 bg-[#06090D]/80" />}

                {/* Decorative compass pattern */}
                <div className="absolute inset-0 compass-pattern opacity-40" />

                {/* Decorative glows — subtle, no blur abuse */}
                <div className="absolute -top-20 -right-20 w-64 h-64 rounded-full bg-n-accent/[0.05]" />
                <div className="absolute -bottom-32 -left-16 w-80 h-80 rounded-full bg-n-accent/[0.03]" />

                {/* Logo */}
                <div className="relative z-10">
                    <div className="flex items-center gap-3">
                        <div className="w-11 h-11 rounded-xl flex items-center justify-center"
                             style={{ background: 'linear-gradient(135deg, #1560B5, #1C6FD4)', boxShadow: '0 0 16px rgba(28,111,212,0.45)' }}>
                            {logoUrl ? (
                                <img src={logoUrl} alt={appTitle} className="w-6 h-6 object-contain" />
                            ) : (
                                <NerythLogo size={26} />
                            )}
                        </div>
                        <span className="text-xl font-semibold text-white">{appTitle}</span>
                    </div>
                </div>

                {/* Hero Content */}
                <div className="relative z-10 space-y-8">
                    <div>
                        <h2 className="text-3xl font-bold text-white leading-snug">
                            Facility Maintenance<br />
                            <span className="text-n-accent-light">Management System</span>
                        </h2>
                        <p className="text-[#7F93A6] mt-3 text-sm leading-relaxed max-w-sm">
                            Digitize, plan, and track your facility maintenance processes.
                            Reliable, fast, and professional.
                        </p>
                    </div>

                    <div className="space-y-4">
                        {features.map((f, i) => (
                            <motion.div
                                key={f.title}
                                initial={{ opacity: 0, x: -20 }}
                                animate={{ opacity: 1, x: 0 }}
                                transition={{ delay: 0.3 + i * 0.1, duration: 0.2, ease: [0.4, 0, 0.2, 1] }}
                                className="flex items-start gap-3"
                            >
                                <div className="p-2 rounded-lg bg-white/[0.05] border border-white/[0.06] mt-0.5">
                                    <f.icon size={16} className="text-n-accent-light" />
                                </div>
                                <div>
                                    <p className="text-sm font-medium text-white">{f.title}</p>
                                    <p className="text-xs text-[#7F93A6] mt-0.5">{f.desc}</p>
                                </div>
                            </motion.div>
                        ))}
                    </div>
                </div>

                {/* Footer */}
                <div className="relative z-10">
                    <p className="text-xs text-n-muted">&copy; {new Date().getFullYear()} {appTitle} &middot; Facility Maintenance Management System</p>
                </div>
            </div>

            {/* Right Panel — Form */}
            <div
                className="flex-1 flex items-center justify-center p-6 relative"
                style={{
                    backgroundColor: '#06090D',
                    backgroundImage: 'radial-gradient(ellipse at 50% 0%, rgba(28, 111, 212, 0.06) 0%, transparent 50%), linear-gradient(180deg, #06090D 0%, #0A0E16 100%)',
                }}
            >
                {/* Mobile logo */}
                <div className="absolute top-6 left-6 lg:hidden flex items-center gap-2 z-10">
                    <div className="w-8 h-8 rounded-xl flex items-center justify-center"
                         style={{ background: 'linear-gradient(135deg, #1560B5, #1C6FD4)', boxShadow: '0 0 10px rgba(28,111,212,0.40)' }}>
                        {logoUrl ? (
                            <img src={logoUrl} alt={appTitle} className="w-5 h-5 object-contain" />
                        ) : (
                            <NerythLogo size={18} />
                        )}
                    </div>
                    <span className="font-semibold text-n-text">{appTitle}</span>
                </div>

                <motion.div
                    initial={{ opacity: 0, y: 20 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.22, ease: [0.4, 0, 0.2, 1] }}
                    className="w-full max-w-[400px] relative z-10"
                >
                    {/* Header */}
                    <div className="mb-8">
                        <h1 className="text-2xl font-bold text-n-text">Welcome</h1>
                        <p className="text-n-muted mt-1 text-sm">Sign in to your account</p>
                    </div>

                    {/* Form Card */}
                    <div className="card p-7">
                        <form onSubmit={handleSubmit(onSubmit)} className="space-y-5">
                            <div>
                                <label className="label">Email or Username</label>
                                <input
                                    type="text"
                                    {...register('identifier', {
                                        required: 'Email or username is required',
                                        minLength: {
                                            value: 2,
                                            message: 'Enter a valid email or username'
                                        }
                                    })}
                                    className="input"
                                    placeholder="user@company.com or username"
                                    autoComplete="username"
                                />
                                {errors.identifier && (
                                    <p className="text-xs text-n-crit mt-1.5 font-medium">{errors.identifier.message}</p>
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
                                        autoComplete="current-password"
                                    />
                                    <button
                                        type="button"
                                        onClick={() => setShowPassword(!showPassword)}
                                        className="absolute right-3 top-1/2 -translate-y-1/2 text-n-muted hover:text-n-accent-light transition-colors duration-200 ease-maritime"
                                    >
                                        {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                                    </button>
                                </div>
                                {errors.password && (
                                    <p className="text-xs text-n-crit mt-1.5 font-medium">{errors.password.message}</p>
                                )}
                                <div className="flex justify-end mt-1.5">
                                    <Link to="/forgot-password" className="text-xs text-n-accent-light hover:text-n-accent font-medium transition-colors duration-200 ease-maritime">
                                        Forgot Password?
                                    </Link>
                                </div>
                            </div>

                            <button
                                type="submit"
                                disabled={isLoading}
                                className="w-full btn-primary py-2.5 text-sm font-medium"
                            >
                                {isLoading ? (
                                    <>
                                        <Loader2 size={16} className="mr-2 animate-spin" />
                                        Signing in...
                                    </>
                                ) : (
                                    'Sign In'
                                )}
                            </button>
                        </form>

                        <p className="text-xs text-center text-n-muted mt-5">
                            Don't have an account?{' '}
                            <Link to="/register" className="text-n-accent-light hover:text-n-accent font-medium transition-colors duration-200 ease-maritime">
                                Try Free
                            </Link>
                        </p>

                        {/* Demo Credentials */}
                        {import.meta.env.DEV && (
                            <div className="mt-6 pt-5 border-t border-n-border">
                                <p className="text-[10px] text-n-muted text-center mb-3 font-semibold uppercase tracking-[0.12em]">Demo Accounts</p>
                                <div className="space-y-1.5">
                                    {[
                                        { role: 'Admin', creds: 'admin@demo.com / admin123' },
                                        { role: 'Chief Engineer', creds: 'chief@demo.com / chief123' },
                                        { role: '2nd Engineer', creds: 'engineer@demo.com / engineer123' },
                                    ].map((demo) => (
                                        <div key={demo.role} className="flex items-center justify-between p-2 bg-n-panel-alt rounded-lg">
                                            <span className="text-xs font-medium text-n-text-sub">{demo.role}</span>
                                            <code className="text-[11px] text-n-muted font-mono">{demo.creds}</code>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}
                    </div>

                    <p className="text-center text-n-muted/40 text-xs mt-6 lg:hidden">
                        &copy; {new Date().getFullYear()} {appTitle}
                    </p>
                </motion.div>
            </div>
        </div>
    );
}
