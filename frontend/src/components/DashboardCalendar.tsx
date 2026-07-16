import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ListBullets, GridFour } from '@phosphor-icons/react';
import WeekAgenda from './WeekAgenda';
import MaintenanceCalendar from './MaintenanceCalendar';

interface CalEvent {
    id: string;
    title: string;
    date: string;
    facility?: string;
    system?: string;
    type: 'upcoming' | 'overdue';
    daysRemaining?: number;
    daysOverdue?: number;
}

interface Props {
    upcoming: CalEvent[];
    overdue: CalEvent[];
}

/**
 * DashboardCalendar (v7.5) — week/month switchable calendar for the dashboard.
 * Week = navigable WeekAgenda; Month = navigable MaintenanceCalendar grid.
 */
export default function DashboardCalendar({ upcoming, overdue }: Props) {
    const { t } = useTranslation();
    const [view, setView] = useState<'week' | 'month'>('week');

    return (
        <div className="flex flex-col h-full">
            {/* View toggle */}
            <div className="flex justify-end mb-3">
                <div
                    className="inline-flex rounded-md overflow-hidden p-0.5"
                    style={{ background: 'rgb(var(--n-panel-alt))', border: '1px solid rgb(var(--n-border))' }}
                    role="tablist"
                >
                    <button
                        type="button"
                        role="tab"
                        aria-selected={view === 'week'}
                        onClick={() => setView('week')}
                        className="min-h-11 inline-flex items-center gap-1.5 px-3 py-1 rounded text-xs font-medium transition-colors duration-120"
                        style={view === 'week'
                            ? { background: 'rgb(var(--n-accent) / 0.14)', color: 'rgb(var(--n-accent))' }
                            : { color: 'rgb(var(--n-muted))' }}
                    >
                        <ListBullets size={14} /> {t('calendar.week', 'Week')}
                    </button>
                    <button
                        type="button"
                        role="tab"
                        aria-selected={view === 'month'}
                        onClick={() => setView('month')}
                        className="min-h-11 inline-flex items-center gap-1.5 px-3 py-1 rounded text-xs font-medium transition-colors duration-120"
                        style={view === 'month'
                            ? { background: 'rgb(var(--n-accent) / 0.14)', color: 'rgb(var(--n-accent))' }
                            : { color: 'rgb(var(--n-muted))' }}
                    >
                        <GridFour size={14} /> {t('calendar.month', 'Month')}
                    </button>
                </div>
            </div>

            <div className="flex-1 min-h-0">
                {view === 'week'
                    ? <WeekAgenda upcoming={upcoming} overdue={overdue} />
                    : <MaintenanceCalendar upcoming={upcoming} overdue={overdue} />}
            </div>
        </div>
    );
}
