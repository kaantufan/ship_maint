// ============================================
// BETA LOCK — Registration is invite-only
//
// Self-serve registration is disabled while Neryth is in closed beta.
// New companies are onboarded by the platform admin via the God Dashboard.
//
// The full registration form is preserved in Register.tsx.full and the
// backend endpoint POST /api/register returns 403 with code
// REGISTRATION_DISABLED. To re-enable:
//   1) Replace this file with Register.tsx.full
//   2) Remove the BETA LOCK block in backend/src/routes/registration.ts
// ============================================
import { Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { Lock, EnvelopeSimple as Mail, ArrowRight, SignIn } from '@phosphor-icons/react';
import NerythLogo from '../components/NerythLogo';
import LanguageSelector from '../components/LanguageSelector';

export default function Register() {
    const { t } = useTranslation();

    return (
        <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 px-4 py-12 relative">
            <div className="absolute top-6 right-6 z-10">
                <LanguageSelector />
            </div>

            <motion.div
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.5 }}
                className="w-full max-w-md"
            >
                <div className="flex justify-center mb-8">
                    <NerythLogo size={56} />
                </div>

                <div className="bg-slate-900/60 backdrop-blur-xl border border-slate-800 rounded-2xl shadow-2xl p-8">
                    <div className="flex justify-center mb-6">
                        <div className="w-16 h-16 rounded-full bg-amber-500/10 border border-amber-500/30 flex items-center justify-center">
                            <Lock size={28} weight="duotone" className="text-amber-400" />
                        </div>
                    </div>

                    <h1 className="text-2xl font-bold text-center text-white mb-3">
                        {t('register.beta.title', 'Registration is invite-only')}
                    </h1>

                    <p className="text-sm text-slate-400 text-center leading-relaxed mb-6">
                        {t(
                            'register.beta.body',
                            'Neryth is currently in closed beta. New companies are onboarded by our team. Reach out and we will set up your account.'
                        )}
                    </p>

                    <div className="space-y-3">
                        <a
                            href="mailto:sales@neryth.com?subject=Neryth%20Beta%20Access%20Request"
                            className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-sm transition-colors"
                        >
                            <Mail size={18} weight="bold" />
                            {t('register.beta.requestAccess', 'Request beta access')}
                            <ArrowRight size={16} weight="bold" />
                        </a>

                        <Link
                            to="/login"
                            className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-medium text-sm transition-colors border border-slate-700"
                        >
                            <SignIn size={18} weight="bold" />
                            {t('register.beta.haveAccount', 'I already have an account')}
                        </Link>
                    </div>

                    <p className="mt-6 text-xs text-slate-500 text-center">
                        {t('register.beta.contact', 'Questions? Email')}{' '}
                        <a
                            href="mailto:hello@neryth.com"
                            className="text-amber-400 hover:text-amber-300 underline-offset-2 hover:underline"
                        >
                            hello@neryth.com
                        </a>
                    </p>
                </div>

                <p className="mt-6 text-xs text-slate-600 text-center">
                    &copy; {new Date().getFullYear()} Neryth &middot; All rights reserved
                </p>
            </motion.div>
        </div>
    );
}
