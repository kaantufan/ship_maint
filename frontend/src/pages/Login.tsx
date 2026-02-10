import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { motion } from 'framer-motion';
import { authAPI } from '../services/api';
import { useAuthStore } from '../store/authStore';
import { Anchor, Eye, EyeOff, Loader2, Shield, BarChart3, Wrench } from 'lucide-react';
import toast from 'react-hot-toast';

interface LoginForm {
    email: string;
    password: string;
}

const features = [
    { icon: Shield, title: 'Güvenli Erişim', desc: 'Rol bazlı yetkilendirme sistemi' },
    { icon: BarChart3, title: 'Anlık Raporlama', desc: 'Detaylı bakım ve envanter takibi' },
    { icon: Wrench, title: 'Akıllı Bakım', desc: 'Otomatik bakım planlama ve bildirim' },
];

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
                toast.success('Hoş geldiniz!');
                navigate('/');
            } else {
                toast.error('Giriş başarısız');
            }
        } catch (error: any) {
            const message = error.response?.data?.error || 'Giriş başarısız';
            toast.error(message);
        } finally {
            setIsLoading(false);
        }
    };

    return (
        <div className="min-h-screen flex">
            {/* Left Panel — Brand */}
            <div className="hidden lg:flex lg:w-[480px] xl:w-[520px] flex-col justify-between bg-zinc-900 p-10 relative overflow-hidden">

                {/* Logo */}
                <div className="relative z-10">
                    <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-lg bg-primary-700 flex items-center justify-center">
                            <Anchor size={20} className="text-white" />
                        </div>
                        <span className="text-xl font-semibold text-white">GemiMaint</span>
                    </div>
                </div>

                {/* Hero Content */}
                <div className="relative z-10 space-y-8">
                    <div>
                        <h2 className="text-3xl font-bold text-white leading-snug">
                            Tesis Bakım<br />
                            <span className="text-primary-400">Yönetim Sistemi</span>
                        </h2>
                        <p className="text-zinc-400 mt-3 text-sm leading-relaxed max-w-sm">
                            Tesislerinizin bakım süreçlerini dijitalleştirin, 
                            planlayın ve takip edin. Güvenilir, hızlı ve profesyonel.
                        </p>
                    </div>

                    <div className="space-y-4">
                        {features.map((f, i) => (
                            <motion.div
                                key={f.title}
                                initial={{ opacity: 0, x: -20 }}
                                animate={{ opacity: 1, x: 0 }}
                                transition={{ delay: 0.3 + i * 0.1 }}
                                className="flex items-start gap-3"
                            >
                                <div className="p-2 rounded-lg bg-white/[0.08] mt-0.5">
                                    <f.icon size={16} className="text-primary-400" />
                                </div>
                                <div>
                                    <p className="text-sm font-medium text-white">{f.title}</p>
                                    <p className="text-xs text-zinc-400 mt-0.5">{f.desc}</p>
                                </div>
                            </motion.div>
                        ))}
                    </div>
                </div>

                {/* Footer */}
                <div className="relative z-10">
                    <p className="text-xs text-zinc-500">© 2026 GemiMaint · Tesis Bakım Yönetim Sistemi</p>
                </div>
            </div>

            {/* Right Panel — Form */}
            <div className="flex-1 flex items-center justify-center bg-surface-50 dark:bg-zinc-900 p-6 relative">
                {/* Mobile logo */}
                <div className="absolute top-6 left-6 lg:hidden flex items-center gap-2">
                    <div className="w-8 h-8 rounded-lg bg-primary-700 flex items-center justify-center">
                        <Anchor size={16} className="text-white" />
                    </div>
                    <span className="font-semibold text-stone-900 dark:text-white">GemiMaint</span>
                </div>

                <motion.div
                    initial={{ opacity: 0, y: 20 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.5, ease: [0.25, 0.46, 0.45, 0.94] }}
                    className="w-full max-w-[400px]"
                >
                    {/* Header */}
                    <div className="mb-8">
                        <h1 className="text-2xl font-bold text-stone-900 dark:text-white">Hoş Geldiniz</h1>
                        <p className="text-stone-500 dark:text-stone-400 mt-1 text-sm">Hesabınıza giriş yapın</p>
                    </div>

                    {/* Form Card */}
                    <div className="bg-white dark:bg-zinc-800 rounded-xl shadow-sm border border-stone-200 dark:border-zinc-700 p-7">
                        <form onSubmit={handleSubmit(onSubmit)} className="space-y-5">
                            <div>
                                <label className="label">E-posta</label>
                                <input
                                    type="email"
                                    {...register('email', {
                                        required: 'E-posta gereklidir',
                                        pattern: {
                                            value: /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i,
                                            message: 'Geçerli bir e-posta girin'
                                        }
                                    })}
                                    className="input"
                                    placeholder="kullanici@sirket.com"
                                    autoComplete="email"
                                />
                                {errors.email && (
                                    <p className="text-xs text-red-500 mt-1.5 font-medium">{errors.email.message}</p>
                                )}
                            </div>

                            <div>
                                <label className="label">Şifre</label>
                                <div className="relative">
                                    <input
                                        type={showPassword ? 'text' : 'password'}
                                        {...register('password', {
                                            required: 'Şifre gereklidir',
                                            minLength: {
                                                value: 6,
                                                message: 'Şifre en az 6 karakter olmalıdır'
                                            }
                                        })}
                                        className="input pr-10"
                                        placeholder="••••••••"
                                        autoComplete="current-password"
                                    />
                                    <button
                                        type="button"
                                        onClick={() => setShowPassword(!showPassword)}
                                        className="absolute right-3 top-1/2 -translate-y-1/2 text-stone-400 hover:text-stone-600 dark:hover:text-stone-300 transition-colors"
                                    >
                                        {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                                    </button>
                                </div>
                                {errors.password && (
                                    <p className="text-xs text-red-500 mt-1.5 font-medium">{errors.password.message}</p>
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
                                        Giriş yapılıyor...
                                    </>
                                ) : (
                                    'Giriş Yap'
                                )}
                            </button>
                        </form>

                        {/* Demo Credentials */}
                        {import.meta.env.DEV && (
                            <div className="mt-6 pt-5 border-t border-stone-100 dark:border-zinc-700/50">
                                <p className="text-[10px] text-stone-400 text-center mb-3 font-semibold uppercase tracking-[0.12em]">Demo Hesaplar</p>
                                <div className="space-y-1.5">
                                    {[
                                        { role: 'Admin', creds: 'admin@demo.com / admin123' },
                                        { role: 'Baş Mühendis', creds: 'chief@demo.com / chief123' },
                                        { role: '2. Mühendis', creds: 'engineer@demo.com / engineer123' },
                                    ].map((demo) => (
                                        <div key={demo.role} className="flex items-center justify-between p-2 bg-stone-50 dark:bg-zinc-700/40 rounded-lg">
                                            <span className="text-xs font-medium text-stone-600 dark:text-stone-300">{demo.role}</span>
                                            <code className="text-[11px] text-stone-400 dark:text-stone-500 font-mono">{demo.creds}</code>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}
                    </div>

                    <p className="text-center text-stone-400/60 text-xs mt-6 lg:hidden">
                        © 2026 GemiMaint
                    </p>
                </motion.div>
            </div>
        </div>
    );
}
