import { Link, useLocation } from 'react-router-dom';
import { CaretRight as ChevronRight, House as Home } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { useTerminology } from '../hooks/useTerminology';
import { buildAuthenticatedBreadcrumbs } from '../config/routeLabelRegistry';

export default function Breadcrumbs() {
    const location = useLocation();
    const terminology = useTerminology();
    const { t: i18t } = useTranslation();

    const breadcrumbs = buildAuthenticatedBreadcrumbs(
        location.pathname,
        terminology,
        i18t,
        i18t('common.details'),
    );

    if (breadcrumbs.length <= 1) return null;

    return (
        <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-sm">
            {breadcrumbs.map((item, index) => (
                <span key={`${item.identityId}-${index}`} className="flex items-center gap-1.5">
                    {index > 0 && (
                        <ChevronRight size={14} className="text-n-muted/40 flex-shrink-0" />
                    )}
                    {index === 0 && (
                        <Home size={14} className="text-n-muted flex-shrink-0" />
                    )}
                    {item.path ? (
                        <Link
                            to={item.path}
                            className="text-n-muted hover:text-n-text-sub transition-colors duration-200"
                        >
                            {item.label}
                        </Link>
                    ) : (
                        <span className="text-n-text font-medium" aria-current="page">
                            {item.label}
                        </span>
                    )}
                </span>
            ))}
        </nav>
    );
}
