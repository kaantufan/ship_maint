// B-04: Frontend route-level RBAC wrapper
// Backend already enforces authorization at API layer, but this prevents users
// from accidentally landing on pages they can't use (404 → nicer 403 page).
import { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuthStore, isAdmin, hasPermission, canManagePersonnel } from '../store/authStore';

export type GuardRule =
    | 'authenticated'
    | 'admin'
    | 'can-manage-personnel'
    | { permission: string };

interface RouteGuardProps {
    children: ReactNode;
    require: GuardRule;
    fallback?: string; // Redirect path when denied
}

/**
 * Wrap a route element to enforce RBAC on the frontend.
 *
 * Usage:
 *   <Route path="settings" element={
 *     <RouteGuard require="admin"><Settings /></RouteGuard>
 *   } />
 */
export default function RouteGuard({
    children,
    require,
    fallback = '/',
}: RouteGuardProps) {
    const { user, isAuthenticated } = useAuthStore();
    const location = useLocation();

    // Auth check first
    if (!isAuthenticated || !user) {
        return <Navigate to="/login" state={{ from: location }} replace />;
    }

    // Rule checks
    let allowed = false;
    switch (require) {
        case 'authenticated':
            allowed = true;
            break;
        case 'admin':
            allowed = isAdmin(user);
            break;
        case 'can-manage-personnel':
            allowed = canManagePersonnel(user);
            break;
        default:
            if (typeof require === 'object' && 'permission' in require) {
                allowed = hasPermission(user, require.permission);
            }
    }

    if (!allowed) {
        return (
            <div className="flex flex-col items-center justify-center min-h-[60vh] p-6 text-center">
                <div className="text-6xl mb-4">🔒</div>
                <h1 className="text-2xl font-semibold mb-2">Access Restricted</h1>
                <p className="text-n-muted mb-6 max-w-md">
                    You don't have permission to view this page. Contact your administrator
                    if you believe this is an error.
                </p>
                <Navigate to={fallback} replace />
            </div>
        );
    }

    return <>{children}</>;
}
