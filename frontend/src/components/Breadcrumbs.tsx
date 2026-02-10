import { Link, useLocation } from 'react-router-dom';
import { ChevronRight, Home } from 'lucide-react';

interface BreadcrumbItem {
    label: string;
    path?: string;
}

const routeLabels: Record<string, string> = {
    '': 'Ana Sayfa',
    'facilities': 'Tesisler',
    'maintenance': 'Bakım Kayıtları',
    'inventory': 'Envanter',
    'suppliers': 'Tedarikçiler',
    'manuals': 'Kılavuzlar',
    'personnel': 'Personel',
    'settings': 'Ayarlar',
    'my-account': 'Hesabım',
};

export default function Breadcrumbs() {
    const location = useLocation();
    const pathSegments = location.pathname.split('/').filter(Boolean);

    if (pathSegments.length === 0) return null;

    const breadcrumbs: BreadcrumbItem[] = [
        { label: 'Ana Sayfa', path: '/' },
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
                        <ChevronRight size={14} className="text-stone-300 dark:text-zinc-600 flex-shrink-0" />
                    )}
                    {index === 0 && (
                        <Home size={14} className="text-stone-400 dark:text-zinc-500 flex-shrink-0" />
                    )}
                    {item.path ? (
                        <Link
                            to={item.path}
                            className="text-stone-500 dark:text-zinc-400 hover:text-primary-700 dark:hover:text-primary-400 transition-colors"
                        >
                            {item.label}
                        </Link>
                    ) : (
                        <span className="text-stone-900 dark:text-zinc-100 font-medium">
                            {item.label}
                        </span>
                    )}
                </span>
            ))}
        </nav>
    );
}
