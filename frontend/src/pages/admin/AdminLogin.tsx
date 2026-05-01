import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { motion } from 'framer-motion';
import { ShieldStar, CircleNotch as Loader2, Eye, EyeSlash as EyeOff } from '@phosphor-icons/react';
import { useAdminStore } from '../../store/adminStore';
import { adminAuthAPI } from '../../services/adminApi';
import NerythLogo from '../../components/NerythLogo';
import LanguageSelector from '../../components/LanguageSelector';

export default function AdminLogin() {
    const navigate = useNavigate();
    const { t } = useTranslation();
    const { adminLogin } = useAdminStore();
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [showPassword, setShowPassword] = useState(false);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');

    const handleLogin = async (e: React.FormEvent) => {
        e.preventDefault();
        setError('');
        setLoading(true);
        try {
            const result = await adminAuthAPI.login(email, password);
            if (result.success) {
                adminLogin(result.data.token, result.data.admin);
                navigate('/admin');
            }
        } catch (err: any) {
            const errorData = err.response?.data?.error;
            const errorMessage = typeof errorData === 'string'
                ? errorData
                : (errorData?.message || JSON.stringify(errorData) || t('auth.loginFailed'));
            setError(errorMessage);
        } finally {
            setLoading(false);
        }
    };

    return (
        <div
            className="dark min-h-screen flex items-center justify-center p-6 relative overflow-hidden"
            style={{
                backgroundColor: '#06090D',
                backgroundImage: 'radial-gradient(ellipse at 50% 0%, rgba(212, 168, 83, 0.10) 0%, transparent 60%), linear-gradient(180deg, #06090D 0%, #0A0E16 100%)',
            }}
        >
            <div className="absolute inset-0 compass-pattern opacity-30 pointer-events-none" />
            <div className="absolute -top-20 -right-20 w-64 h-64 rounded-full bg-[#D4A853]/[0.05] pointer-events-none" />
            <div className="absolute -bottom-32 -left-16 w-80 h-80 rounded-full bg-[#D4A853]/[0.03] pointer-events-none" />

            <div className="absolute top-6 right-6 z-10">
                <LanguageSelector variant="compact" />
            </div>

            <motion.div
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.22, ease: [0.4, 0, 0.2, 1] }}
                className="w-full max-w-md relative z-10"
            >
                <div className="flex justify-center mb-5">
                    <div
                        className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full text-[11px] font-bold tracking-wider uppercase border"
                        style={{
                            background: 'linear-gradient(135deg, rgba(212,168,83,0.12), rgba(212,168,83,0.06))',
                            borderColor: 'rgba(212,168,83,0.45)',
                            color: '#D4A853',
                        }}
                    >
                        <ShieldStar size={14} weight="fill" />
                        {t('auth.platformAdminAccess')}
                    </div>
                </div>

                <div className="flex items-center justify-center gap-2 mb-6">
                    <div
                        className="w-11 h-11 rounded-xl flex items-center justify-center"
                        style={{ background: 'linear-gradient(135deg, #B8893A, #D4A853)', boxShadow: '0 0 14px rgba(212,168,83,0.45)' }}
                    >
                        <NerythLogo size={26} />
                    </div>
                    <span className="text-xl font-semibold text-n-text">Neryth</span>
                </div>

                <div className="card p-7" style={{ borderColor: 'rgba(212,168,83,0.18)' }}>
                    <div className="text-center mb-5">
                        <h1 className="text-xl font-bold text-n-text">Platform Admin</h1>
                        <p className="text-xs text-n-muted mt-1">{t('auth.platformAdminDesc')}</p>
                    </div>

                    {error && (
                        <div className="mb-4 p-3 bg-n-crit/10 border border-n-crit/30 rounded-lg text-n-crit text-sm">
                            {error}
                        </div>
                    )}

                    <form onSubmit={handleLogin} className="space-y-4">
                        <div>
                            <label className="label">{t('auth.email')}</label>
                            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required
                                className="input"
                                placeholder="admin@platform.com"
                                autoComplete="username"
                            />
                        </div>

                        <div>
                            <label className="label">{t('auth.password')}</label>
                            <div className="relative">
                                <input type={showPassword ? 'text' : 'password'} value={password}
                                    onChange={(e) => setPassword(e.target.value)} required
                                    className="input pr-10"
                                    placeholder="••••••••"
                                    autoComplete="current-password"
                                />
                                <button type="button" onClick={() => setShowPassword(!showPassword)}
                                    className="absolute right-3 top-1/2 -translate-y-1/2 text-n-muted hover:text-[#D4A853] transition-colors duration-200"
                                >
                                    {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                                </button>
                            </div>
                        </div>

                        <button type="submit" disabled={loading}
                            className="w-full py-2.5 disabled:opacity-50 text-white rounded-lg font-medium transition-all duration-200"
                            style={{ background: 'linear-gradient(135deg, #B8893A, #D4A853)', boxShadow: '0 0 14px rgba(212,168,83,0.30)' }}
                        >
                            {loading ? (
                                <span className="flex items-center justify-center gap-2">
                                    <Loader2 size={16} className="animate-spin" />
                                    {t('auth.signingIn')}
                                </span>
                            ) : (
                                t('auth.signIn')
                            )}
                        </button>
                    </form>
                </div>

                <p className="text-center text-n-muted/40 text-xs mt-6">
                    © {new Date().getFullYear()} Neryth · Platform Operations
                </p>
            </motion.div>
        </div>
    );
}
