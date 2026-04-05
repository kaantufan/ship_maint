import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAdminStore } from '../../store/adminStore';
import { adminAuthAPI } from '../../services/adminApi';

export default function AdminLogin() {
    const navigate = useNavigate();
    const { adminLogin } = useAdminStore();
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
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
                : (errorData?.message || JSON.stringify(errorData) || 'Login failed');
            setError(errorMessage);
        } finally {
            setLoading(false);
        }
    };

    return (
        <div className="min-h-screen flex items-center justify-center bg-n-bg-deep">
            <div className="max-w-md w-full mx-4">
                <div className="bg-n-panel rounded-lg shadow-elevated p-8 border border-n-border">
                    <div className="text-center mb-8">
                        <div className="w-16 h-16 bg-n-accent rounded-lg flex items-center justify-center mx-auto mb-4">
                            <svg className="w-8 h-8 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" />
                            </svg>
                        </div>
                        <h1 className="text-2xl font-bold text-n-text">Platform Admin</h1>
                        <p className="text-n-muted mt-1">Sign in to manage tenants</p>
                    </div>

                    {error && (
                        <div className="mb-4 p-3 bg-n-crit/10 border border-n-crit/30 rounded-lg text-n-crit text-sm">
                            {error}
                        </div>
                    )}

                    <form onSubmit={handleLogin} className="space-y-4">
                        <div>
                            <label className="block text-sm font-medium text-n-text-sub mb-1">Email</label>
                            <input
                                type="email"
                                value={email}
                                onChange={(e) => setEmail(e.target.value)}
                                required
                                className="w-full px-4 py-2.5 bg-n-panel-alt border border-n-border rounded-lg text-n-text placeholder:text-n-muted focus:ring-2 focus:ring-n-accent focus:border-transparent transition-colors duration-200 ease-maritime"
                                placeholder="admin@platform.com"
                            />
                        </div>

                        <div>
                            <label className="block text-sm font-medium text-n-text-sub mb-1">Password</label>
                            <input
                                type="password"
                                value={password}
                                onChange={(e) => setPassword(e.target.value)}
                                required
                                className="w-full px-4 py-2.5 bg-n-panel-alt border border-n-border rounded-lg text-n-text placeholder:text-n-muted focus:ring-2 focus:ring-n-accent focus:border-transparent transition-colors duration-200 ease-maritime"
                                placeholder="••••••••"
                            />
                        </div>

                        <button
                            type="submit"
                            disabled={loading}
                            className="w-full py-2.5 bg-n-accent hover:bg-n-accent/80 disabled:opacity-50 text-white rounded-lg font-medium transition-colors duration-200 ease-maritime"
                        >
                            {loading ? 'Signing in...' : 'Sign In'}
                        </button>
                    </form>
                </div>
            </div>
        </div>
    );
}
