import { useId } from 'react';
import { useTranslation } from 'react-i18next';

/**
 * Route guards replace the complete page body while their authorization
 * snapshot refreshes. Keep the document heading contract intact without
 * introducing a nested main landmark inside the authenticated layout.
 */
export default function RouteLoadingState() {
    const { t } = useTranslation();
    const headingId = `route-loading-title-${useId()}`;

    return (
        <div
            role="status"
            aria-busy="true"
            aria-labelledby={headingId}
            className="min-h-16"
        >
            <h1 id={headingId} className="sr-only">{t('common.loading')}</h1>
        </div>
    );
}
