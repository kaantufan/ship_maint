import { Link, useLocation } from 'react-router-dom';
import { CaretRight as ChevronRight, House as Home } from '@phosphor-icons/react';
import { useTerminology } from '../hooks/useTerminology';
import { useTranslation } from 'react-i18next';

interface BreadcrumbItem {
    label: string;
    path?: string;
}

export default function Breadcrumbs() {
    const location = useLocation();
    const t = useTerminology();
    const { t: i18t } = useTranslation();
    const pathSegments = location.pathname.split('/').filter(Boolean);

    if (pathSegments.length === 0) return null;

    const routeLabels: Record<string, string> = {
        '': t.dashboard,
        'dashboard': t.dashboard,
        'facilities': t.facilities,
        'assets': t.systems,
        'fleet': t.fleet,
        'work-orders': t.workOrders,
        'maintenance': t.maintenance,
        'inventory': t.inventory,
        'suppliers': t.suppliers,
        'manuals': t.manuals,
        'personnel': t.personnel,
        'settings': t.settings,
        'account': t.myAccount,
        'certificates': i18t('nav.certificates'),
        'surveys': i18t('nav.surveys'),
        'compliance': i18t('nav.compliance'),
        'reports': i18t('nav.reports'),
        'my-facilities': t.facilities,
        'facility-setup': i18t('nav.facilitySetup'),
        'devices': i18t('nav.devices'),
        'purchase-orders': i18t('nav.purchaseOrders'),
        'pricing': i18t('nav.pricing'),
        'checklists': i18t('nav.checklists'),
        'sla': i18t('nav.sla'),
        'profile': t.myAccount,
        'admin': i18t('nav.admin'),
    };

    // UUID pattern to detect and skip raw UUIDs in breadcrumbs
    const isUUID = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

    if (pathSegments.length === 0) return null;

    const breadcrumbs: BreadcrumbItem[] = [
        { label: t.dashboard, path: '/' },
    ];

    let currentPath = '';
    pathSegments.forEach((segment, index) => {
        currentPath += `/${segment}`;
        const isLast = index === pathSegments.length - 1;

        // Skip UUID segments in breadcrumb display (BUG-004)
        if (isUUID(segment)) return;

        // Use route label, or capitalize the segment (BUG-010)
        const label = routeLabels[segment]
            || decodeURIComponent(segment).split('-').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');

        breadcrumbs.push({
            label,
            path: isLast ? undefined : currentPath,
        });
    });

    if (breadcrumbs.length <= 1) return null;

    return (
        <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-sm">
            {breadcrumbs.map((item, index) => (
                <span key={index} className="flex items-center gap-1.5">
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
                        <span className="text-n-text font-medium">
                            {item.label}
                        </span>
                    )}
                </span>
            ))}
        </nav>
    );
}
