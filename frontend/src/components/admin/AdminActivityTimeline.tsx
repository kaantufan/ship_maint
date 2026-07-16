import { useTranslation } from 'react-i18next';
import type { AdminActivityEvent } from '../../services/adminApi';
import { formatActivityEvent } from '../../lib/activityEventLabels';

export default function AdminActivityTimeline({ items }: { items: AdminActivityEvent[] }) {
    const { t } = useTranslation();
    return (
        <ol className="divide-y divide-n-border" aria-label={t('admin.activity.timeline')}>
            {items.map((event) => {
                const copy = formatActivityEvent(t, event);
                return (
                    <li key={event.id} className="flex gap-4 px-5 py-4">
                        <span className={`mt-1 h-2.5 w-2.5 shrink-0 rounded-full ${event.outcome === 'SUCCESS' ? 'bg-n-ok' : 'bg-n-crit'}`} aria-label={copy.secondary} />
                        <div className="min-w-0 flex-1">
                            <p className="text-sm font-medium text-n-text">{copy.primary}</p>
                            <p className="mt-1 text-xs text-n-muted">{copy.secondary} · {event.company.name}</p>
                            <details className="mt-2 text-xs text-n-muted">
                                <summary className="cursor-pointer">{t('admin.activity.showDetails')}</summary>
                                <dl className="mt-2 grid gap-1 sm:grid-cols-2">
                                    <div><dt className="inline font-medium">{t('admin.activity.eventType')}: </dt><dd className="inline">{event.eventCode}</dd></div>
                                    <div><dt className="inline font-medium">{t('admin.activity.eventType')}: </dt><dd className="inline">{event.entity.label || event.entity.type}</dd></div>
                                </dl>
                            </details>
                        </div>
                        <time className="shrink-0 text-xs text-n-muted" dateTime={event.occurredAt}>{new Date(event.occurredAt).toLocaleString()}</time>
                    </li>
                );
            })}
        </ol>
    );
}
