import { ShieldWarning } from '@phosphor-icons/react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';

/** Accessible, non-redirecting denial state for direct URLs and stale links. */
export default function AccessDenied({
    compact = false,
}: {
    compact?: boolean;
}) {
    const { t } = useTranslation();
    return (
        <section
            role="alert"
            aria-labelledby="access-denied-title"
            className={`flex flex-col items-center justify-center text-center ${compact ? 'p-6' : 'min-h-[60vh] p-8'}`}
        >
            <ShieldWarning aria-hidden="true" className="mb-4 h-10 w-10 text-n-muted" />
            <h1 id="access-denied-title" className="text-xl font-semibold text-n-text">
                {t('errors.unauthorized')}
            </h1>
            <p className="mt-2 max-w-md text-sm text-n-muted">
                {t('errors.forbidden')}
            </p>
            <Link
                to="/"
                className="btn-secondary mt-6 inline-flex min-h-11 items-center justify-center px-4"
            >
                {t('common.goBack')}
            </Link>
        </section>
    );
}
