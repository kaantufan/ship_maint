import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { apiErrorMessage, isPlanLimitError } from '../lib/apiError';
import { isAdmin, useAuthStore } from '../store/authStore';

/**
 * The way from a package-limit error to the packages. The subscription page is ADMIN+ (App SubscriptionRoute);
 * isAdmin is that same set. `withReason` also says the limit, announced, for places (dialogs) where the
 * reason is otherwise only in a toast outside the modal.
 */
export default function PlanLimitLink({ error, withReason = false }: { error: unknown; withReason?: boolean }) {
    const { t } = useTranslation();
    const canSeePackages = useAuthStore((state) => isAdmin(state.user));
    if (!isPlanLimitError(error)) return null;
    const link = canSeePackages ? (
        <Link to="/settings/subscription" className="inline-flex min-h-11 items-center text-sm font-medium text-n-accent underline hover:text-n-accent-strong">
            {t('subscription.contactUpgrade')}
        </Link>
    ) : null;
    if (!withReason) return link;
    return (
        <div role="alert" className="rounded-[var(--n-radius-card)] border border-n-crit/30 bg-n-crit/5 p-3 text-sm text-n-crit">
            <p>{apiErrorMessage(error, '')}</p>
            {link}
        </div>
    );
}
