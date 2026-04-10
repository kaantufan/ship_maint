import { Link } from 'react-router-dom';
import { House as Home, ArrowLeft } from '@phosphor-icons/react';
import { motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';

export default function NotFound() {
    const { t } = useTranslation();

    return (
        <div className="min-h-screen bg-n-panel-alt flex items-center justify-center p-4">
            <motion.div
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.2, ease: [0.4, 0, 0.2, 1] }}
                className="max-w-md w-full text-center"
            >
                <div className="mb-8">
                    <span className="text-8xl font-bold text-n-accent">
                        404
                    </span>
                </div>

                <h1 className="text-2xl font-bold text-n-text mb-3">
                    {t('notFound.title')}
                </h1>

                <p className="text-n-text-sub mb-8">
                    {t('notFound.description')}
                </p>

                <div className="flex gap-3 justify-center">
                    <button
                        onClick={() => window.history.back()}
                        className="inline-flex items-center gap-2 px-4 py-2.5 bg-n-panel-alt text-n-text-sub rounded-lg hover:bg-n-panel-alt transition-colors duration-200 font-medium border border-n-border"
                    >
                        <ArrowLeft className="w-4 h-4" />
                        {t('notFound.goBack')}
                    </button>

                    <Link
                        to="/"
                        className="btn-accent inline-flex items-center gap-2 px-4 py-2.5 rounded-lg font-medium"
                    >
                        <Home className="w-4 h-4" />
                        {t('notFound.homePage')}
                    </Link>
                </div>
            </motion.div>
        </div>
    );
}
