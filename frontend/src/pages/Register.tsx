import { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { motion } from 'framer-motion';
import { registrationAPI } from '../services/api';
import { useAuthStore } from '../store/authStore';
import { Eye, EyeSlash as EyeOff, CircleNotch as Loader2, CheckCircle as CheckCircle2, XCircle, Buildings as Building2, EnvelopeSimple as Mail, User, Lock } from '@phosphor-icons/react';
import NerythLogo from '../components/NerythLogo';
import toast from 'react-hot-toast';

const TURNSTILE_SITE_KEY = (import.meta as any).env?.VITE_TURNSTILE_SITE_KEY || '';

interface RegisterForm {
    companyName: string;
    subdomain: string;
    fullName: string;
    email: string;
    password: string;
    confirmPassword: string;
}

function slugify(str: string): string {
    return str
        .toLowerCase()
        .replace(/ğ/g, 'g').replace(/ü/g, 'u').replace(/ş/g, 's')
        .replace(/ı/g, 'i').replace(/ö/g, 'o').replace(/ç/g, 'c')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 32);
}

export default function Register() {
    const navigate = useNavigate();
    const login = useAuthStore((state) => state.login);
    const [showPassword, setShowPassword] = useState(false);
    const [isLoading, setIsLoading] = useState(false);
    const [subdomainStatus, setSubdomainStatus] = useState<'idle' | 'checking' | 'available' | 'taken'>('idle');
    const [autoSlug, setAutoSlug] = useState(true);

    const { register, handleSubmit, watch, setValue, formState: { errors } } = useForm<RegisterForm>();
    const companyName = watch('companyName');
    const subdomain = watch('subdomain');
    const password = watch('password');

    // Cloudflare Turnstile (bot protection)
    const turnstileRef = useRef<HTMLDivElement>(null);
    const [turnstileToken, setTurnstileToken] = useState<string>('');

    useEffect(() => {
        if (!TURNSTILE_SITE_KEY) return;
        const renderWidget = () => {
            if (!turnstileRef.current || !window.turnstile) return;
            window.turnstile.render(turnstileRef.current, {
                sitekey: TURNSTILE_SITE_KEY,
                theme: 'dark',
                callback: (token: string) => setTurnstileToken(token),
                'error-callback': () => setTurnstileToken(''),
                'expired-callback': () => setTurnstileToken(''),
            });
        };
        if (window.turnstile) {
            renderWidget();
        } else {
            const script = document.createElement('script');
            script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?onload=onTurnstileLoad';
            script.async = true;
            script.defer = true;
            window.onTurnstileLoad = renderWidget;
            document.head.appendChild(script);
        }
    }, []);

    // Auto-generate subdomain from company name
    useEffect(() => {
        if (autoSlug && companyName) {
            const slug = slugify(companyName);
            setValue('subdomain', slug);
        }
    }, [companyName, autoSlug, setValue]);

    // Debounced subdomain availability check
    const checkSubdomain = useCallback(async (slug: string) => {
        if (!slug || slug.length < 3) {
            setSubdomainStatus('idle');
            return;
        }
        setSubdomainStatus('checking');
        try {
            const result = await registrationAPI.checkSubdomain(slug);
            setSubdomainStatus(result.data?.available ? 'available' : 'taken');
        } catch {
            setSubdomainStatus('idle');
        }
    }, []);

    useEffect(() => {
        const timer = setTimeout(() => {
            if (subdomain && subdomain.length >= 3) {
                checkSubdomain(subdomain);
            }
        }, 500);
        return () => clearTimeout(timer);
    }, [subdomain, checkSubdomain]);

    const onSubmit = async (data: RegisterForm) => {
        if (subdomainStatus === 'taken') {
            toast.error('This subdomain is not available!');
            return;
        }
        if (TURNSTILE_SITE_KEY && !turnstileToken) {
            toast.error('Lütfen güvenlik doğrulamasını tamamlayın');
            return;
        }
        setIsLoading(true);
        try {
            const response = await registrationAPI.register({
                companyName: data.companyName,
                subdomain: data.subdomain,
                email: data.email,
                password: data.password,
                fullName: data.fullName,
                turnstileToken,
            } as any);

            if (response.success && response.data) {
                login(response.data.accessToken, response.data.refreshToken, {
                    id: response.data.user.id,
                    email: response.data.user.email,
                    name: response.data.user.name,
                    role: response.data.user.role,
                    companyId: response.data.user.companyId,
                    companyName: response.data.user.companyName,
                    terminology: response.data.user.terminology,
                });
                toast.success('Your account has been created! Starting onboarding...');
                navigate('/onboarding');
            }
        } catch (error: any) {
            const message = error.response?.data?.error || 'Registration failed. Please try again.';
            toast.error(message);
        } finally {
            setIsLoading(false);
        }
    };

    return (
        <div className="min-h-screen flex">
            {/* Left Panel — Brand */}
            <div className="hidden lg:flex lg:w-[480px] xl:w-[520px] flex-col justify-between p-10 relative overflow-hidden" style={{ background: 'linear-gradient(160deg, #0F1A2E, #1B2A4A, #253B61)' }}>
                {/* Compass pattern overlay */}
                <div className="absolute inset-0 compass-pattern opacity-[0.04]" />
                <div className="absolute -top-32 -right-32 w-80 h-80 bg-n-accent/[0.06] rounded-full" />
                <div className="absolute -bottom-20 -left-20 w-64 h-64 bg-n-accent/[0.04] rounded-full" />

                <div className="relative z-10">
                    <Link to="/login" className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-xl flex items-center justify-center"
                            style={{ background: 'linear-gradient(135deg, #1560B5, #1C6FD4)', boxShadow: '0 0 14px rgba(28,111,212,0.40)' }}>
                            <NerythLogo size={22} />
                        </div>
                        <span className="text-xl font-semibold text-white">Neryth</span>
                    </Link>
                </div>

                <div className="relative z-10 space-y-8">
                    <div>
                        <h2 className="text-3xl font-bold text-white leading-snug">
                            14 Days<br />
                            <span className="text-n-accent-light">Try Free</span>
                        </h2>
                        <p className="text-navy-300 mt-3 text-sm leading-relaxed max-w-sm">
                            Access all Pro plan features without a credit card.
                            Digitize your maintenance processes right away.
                        </p>
                    </div>

                    <div className="space-y-3">
                        {[
                            'Unlimited maintenance records',
                            'Work order management',
                            'Certificate & survey tracking',
                            'Fleet health overview',
                            'Inventory management',
                            'Advanced reporting',
                        ].map((feature, i) => (
                            <motion.div
                                key={feature}
                                initial={{ opacity: 0, x: -20 }}
                                animate={{ opacity: 1, x: 0 }}
                                transition={{ delay: 0.2 + i * 0.08, duration: 0.2, ease: [0.4, 0, 0.2, 1] }}
                                className="flex items-center gap-2.5"
                            >
                                <CheckCircle2 size={16} className="text-n-ok shrink-0" />
                                <span className="text-sm text-navy-200">{feature}</span>
                            </motion.div>
                        ))}
                    </div>
                </div>

                <div className="relative z-10">
                    <p className="text-xs text-navy-400">© 2026 Neryth · Maintenance Management Platform</p>
                </div>
            </div>

            {/* Right Panel — Form */}
            <div className="flex-1 flex items-center justify-center bg-n-panel-alt p-6 relative overflow-auto">
                <div className="absolute top-6 left-6 lg:hidden flex items-center gap-2">
                    <div className="w-8 h-8 rounded-xl flex items-center justify-center"
                        style={{ background: 'linear-gradient(135deg, #1560B5, #1C6FD4)', boxShadow: '0 0 10px rgba(28,111,212,0.40)' }}>
                        <NerythLogo size={18} />
                    </div>
                    <span className="font-semibold text-n-text">Neryth</span>
                </div>

                <motion.div
                    initial={{ opacity: 0, y: 20 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.2, ease: [0.4, 0, 0.2, 1] }}
                    className="w-full max-w-[440px] my-16 lg:my-0"
                >
                    <div className="mb-6">
                        <h1 className="text-2xl font-bold text-n-text">Create Free Account</h1>
                        <p className="text-n-muted mt-1 text-sm">
                            14-day Pro plan · No credit card required
                        </p>
                    </div>

                    <div className="card p-7">
                        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
                            {/* Company Name */}
                            <div>
                                <label className="label">
                                    <Building2 size={13} className="inline mr-1 opacity-50" />
                                    Company Name
                                </label>
                                <input
                                    type="text"
                                    {...register('companyName', {
                                        required: 'Company name is required',
                                        minLength: { value: 2, message: 'At least 2 characters' },
                                    })}
                                    className="input"
                                    placeholder="Neryth Shipping Co."
                                />
                                {errors.companyName && (
                                    <p className="text-xs text-n-crit mt-1 font-medium">{errors.companyName.message}</p>
                                )}
                            </div>

                            {/* Subdomain */}
                            <div>
                                <label className="label">Subdomain</label>
                                <div className="flex items-center">
                                    <input
                                        type="text"
                                        {...register('subdomain', {
                                            required: 'Subdomain is required',
                                            minLength: { value: 3, message: 'At least 3 characters' },
                                            pattern: {
                                                value: /^[a-z0-9][a-z0-9-]*[a-z0-9]$/,
                                                message: 'Only lowercase letters, numbers and hyphens',
                                            },
                                        })}
                                        className="input rounded-r-none flex-1"
                                        placeholder="yourcompany"
                                        onChange={(e) => {
                                            setAutoSlug(false);
                                            register('subdomain').onChange(e);
                                        }}
                                    />
                                    <span className="flex items-center px-3 h-[38px] bg-n-panel-alt border border-l-0 border-n-border rounded-r-lg text-xs text-n-muted whitespace-nowrap">
                                        .neryth.com
                                    </span>
                                </div>
                                <div className="flex items-center gap-1.5 mt-1.5 min-h-[18px]">
                                    {subdomainStatus === 'checking' && (
                                        <span className="text-xs text-n-muted flex items-center gap-1">
                                            <Loader2 size={12} className="animate-spin" /> Checking...
                                        </span>
                                    )}
                                    {subdomainStatus === 'available' && (
                                        <span className="text-xs text-n-ok flex items-center gap-1">
                                            <CheckCircle2 size={12} /> Available
                                        </span>
                                    )}
                                    {subdomainStatus === 'taken' && (
                                        <span className="text-xs text-n-crit flex items-center gap-1">
                                            <XCircle size={12} /> This subdomain is taken
                                        </span>
                                    )}
                                </div>
                                {errors.subdomain && (
                                    <p className="text-xs text-n-crit mt-0.5 font-medium">{errors.subdomain.message}</p>
                                )}
                            </div>

                            {/* Full Name */}
                            <div>
                                <label className="label">
                                    <User size={13} className="inline mr-1 opacity-50" />
                                    Full Name
                                </label>
                                <input
                                    type="text"
                                    {...register('fullName', {
                                        required: 'Full name is required',
                                        minLength: { value: 2, message: 'At least 2 characters' },
                                    })}
                                    className="input"
                                    placeholder="John Doe"
                                />
                                {errors.fullName && (
                                    <p className="text-xs text-n-crit mt-1 font-medium">{errors.fullName.message}</p>
                                )}
                            </div>

                            {/* Email */}
                            <div>
                                <label className="label">
                                    <Mail size={13} className="inline mr-1 opacity-50" />
                                    Email
                                </label>
                                <input
                                    type="email"
                                    {...register('email', {
                                        required: 'Email is required',
                                        pattern: {
                                            value: /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i,
                                            message: 'Enter a valid email address',
                                        },
                                    })}
                                    className="input"
                                    placeholder="admin@company.com"
                                    autoComplete="email"
                                />
                                {errors.email && (
                                    <p className="text-xs text-n-crit mt-1 font-medium">{errors.email.message}</p>
                                )}
                            </div>

                            {/* Password */}
                            <div>
                                <label className="label">
                                    <Lock size={13} className="inline mr-1 opacity-50" />
                                    Password
                                </label>
                                <div className="relative">
                                    <input
                                        type={showPassword ? 'text' : 'password'}
                                        {...register('password', {
                                            required: 'Password is required',
                                            minLength: { value: 8, message: 'Password must be at least 8 characters' },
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
                                {errors.password && (
                                    <p className="text-xs text-n-crit mt-1 font-medium">{errors.password.message}</p>
                                )}
                            </div>

                            {/* Confirm Password */}
                            <div>
                                <label className="label">Confirm Password</label>
                                <input
                                    type="password"
                                    {...register('confirmPassword', {
                                        required: 'Please confirm your password',
                                        validate: (val) => val === password || 'Passwords do not match',
                                    })}
                                    className="input"
                                    placeholder="••••••••"
                                    autoComplete="new-password"
                                />
                                {errors.confirmPassword && (
                                    <p className="text-xs text-n-crit mt-1 font-medium">{errors.confirmPassword.message}</p>
                                )}
                            </div>

                            {/* Cloudflare Turnstile (bot protection) */}
                            {TURNSTILE_SITE_KEY && (
                                <div className="flex justify-center mt-2">
                                    <div ref={turnstileRef} />
                                </div>
                            )}

                            <button
                                type="submit"
                                disabled={isLoading || subdomainStatus === 'taken' || (TURNSTILE_SITE_KEY ? !turnstileToken : false)}
                                className="w-full btn-accent py-2.5 text-sm font-medium mt-2"
                            >
                                {isLoading ? (
                                    <>
                                        <Loader2 size={16} className="mr-2 animate-spin" />
                                        Creating account...
                                    </>
                                ) : (
                                    'Create Free Account'
                                )}
                            </button>
                        </form>

                        <p className="text-xs text-center text-n-muted mt-4">
                            Already have an account?{' '}
                            <Link to="/login" className="text-n-accent hover:text-n-accent-light font-medium">
                                Sign In
                            </Link>
                        </p>
                    </div>

                    <p className="text-center text-n-muted/40 text-xs mt-6 lg:hidden">
                        © 2026 Neryth
                    </p>
                </motion.div>
            </div>
        </div>
    );
}
