import { Link, useLocation } from 'react-router-dom';
import { ChevronRight, Home } from 'lucide-react';
import { useTerminology } from '../hooks/useTerminology';

interface BreadcrumbItem {
    label: string;
    path?: string;
}

export default function Breadcrumbs() {
    const location = useLocation();
    const t = useTerminology();
    const pathSegments = location.pathname.split('/').filter(Boolean);

    if (pathSegments.length === 0) return null;

    const routeLabels: Record<string, string> = {
        '': t.dashboard,
        'facilities': t.facilities,
        'fleet': t.fleet,
        'work-orders': t.workOrders,
        'maintenance': t.maintenance,
        'inventory': t.inventory,
        'suppliers': t.suppliers,
        'manuals': t.manuals,
        'certificates': t.certificates,
        'surveys': t.surveys,
        'compliance': t.compliance,
        'personnel': t.personnel,
        'settings': t.settings,
        'account': t.myAccount,
    };

    if (pathSegments.length === 0) return null;

    const breadcrumbs: BreadcrumbItem[] = [
        { label: t.dashboard, path: '/' },
    ];

    let currentPath = '';
    pathSegments.forEach((segment, index) => {
        currentPath += `/${segment}`;
        const isLast = index === pathSegments.length - 1;
        const label = routeLabels[segment] || decodeURIComponent(segment);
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
