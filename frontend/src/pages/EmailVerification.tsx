import { useEffect, useState } from 'react';
import { useSearchParams, Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import { authAPI } from '../services/api';
import { CheckCircle, XCircle, CircleNotch as Loader2, ArrowRight } from '@phosphor-icons/react';
import NerythLogo from '../components/NerythLogo';
import AuthTip from '../components/AuthTip';

type Status = 'loading' | 'success' | 'error';

export default function EmailVerification() {
    const [searchParams] = useSearchParams();
    const token = searchParams.get('token');
    const [status, setStatus] = useState<Status>('loading');
    const [message, setMessage] = useState('');

    useEffect(() => {
        if (!token) {
            setStatus('error');
            setMessage('No verification token provided.');
            return;
        }

        authAPI.verifyEmail(token)
            .then((res) => {
                setStatus('success');
                setMessage(res.message || 'Email verified! Your login credentials have been sent to your email.');
            })
            .catch((err) => {
                setStatus('error');
                setMessage(err.response?.data?.error || 'Verification failed. The link may be invalid or expired.');
            });
    }, [token]);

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

                <div className="card p-8 text-center">
                    {status === 'loading' && (
                        <>
                            <Loader2 size={48} className="mx-auto text-n-accent animate-spin mb-4" />
                            <h2 className="text-lg font-semibold text-n-text">Verifying your email...</h2>
                            <p className="text-sm text-n-muted mt-2">Please wait a moment.</p>
                        </>
                    )}

                    {status === 'success' && (
                        <>
                            <div className="w-16 h-16 rounded-full bg-n-ok/10 flex items-center justify-center mx-auto mb-4">
                                <CheckCircle size={32} className="text-n-ok" />
                            </div>
                            <h2 className="text-lg font-semibold text-n-text">Email Verified!</h2>
                            <p className="text-sm text-n-muted mt-2">
                                Your email has been verified. Check your inbox for login credentials.
                            </p>
                            <Link
                                to="/login"
                                className="inline-flex items-center gap-2 mt-6 btn-primary px-6 py-2.5 text-sm"
                            >
                                Go to Login <ArrowRight size={16} />
                            </Link>
                        </>
                    )}

                    {status === 'error' && (
                        <>
                            <div className="w-16 h-16 rounded-full bg-n-crit/10 flex items-center justify-center mx-auto mb-4">
                                <XCircle size={32} className="text-n-crit" />
                            </div>
                            <h2 className="text-lg font-semibold text-n-text">Verification Failed</h2>
                            <p className="text-sm text-n-muted mt-2">{message}</p>
                            <Link
                                to="/login"
                                className="inline-flex items-center gap-2 mt-6 text-sm text-n-accent hover:text-n-accent-light font-medium transition-colors duration-200"
                            >
                                Back to Login <ArrowRight size={14} />
                            </Link>
                        </>
                    )}
                </div>

                <AuthTip className="mt-6 px-1" />
            </motion.div>
        </div>
    );
}
