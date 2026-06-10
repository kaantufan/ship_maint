import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { format, startOfWeek, addDays, isSameDay, isWithinInterval, endOfDay, startOfDay } from 'date-fns';
import { CalendarBlank, Warning } from '@phosphor-icons/react';
import { getDateLocale } from '../lib/dateLocale';
import { DaysBadge } from './StatusBadge';

/**
 * WeekAgenda (v7.4 A18) — compact weekly agenda for the dashboard.
 * Replaces the full month grid (MaintenanceCalendar) which consumed a large
 * area while conveying little. Month view still lives behind "Full Calendar".
 */
interface AgendaItem {
    id: string;
    title: string;
    date: string;
    facility?: string;
    system?: string;
    type: 'upcoming' | 'overdue';
    daysRemaining?: number;
    daysOverdue?: number;
}

interface WeekAgendaProps {
    upcoming: AgendaItem[];
    overdue: AgendaItem[];
}

export default function WeekAgenda({ upcoming, overdue }: WeekAgendaProps) {
    const { t } = useTranslation();
    const navigate = useNavigate();
    const locale = getDateLocale();
    const today = new Date();
    const weekStart = startOfWeek(today, { weekStartsOn: 1 });

    const days = useMemo(
        () => [...Array(7)].map((_, i) => addDays(weekStart, i)),
        // weekStart is derived from "now"; stable within a render session
        // eslint-disable-next-line react-hooks/exhaustive-deps
        []
    );

    const weekInterval = { start: startOfDay(days[0]), end: endOfDay(days[6]) };

    const weekItems = useMemo(() => {
        const inWeek = (item: AgendaItem) => {
            const d = new Date(item.date);
            return !isNaN(d.getTime()) && isWithinInterval(d, weekInterval);
        };
        // Overdue items are always relevant this week, regardless of due date.
        const merged = [
            ...overdue.map(item => ({ ...item, _sort: 0, _date: new Date(item.date) })),
            ...upcoming.filter(inWeek).map(item => ({ ...item, _sort: 1, _date: new Date(item.date) })),
        ];
        return merged.sort((a, b) => a._sort - b._sort || a._date.getTime() - b._date.getTime()).slice(0, 6);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [upcoming, overdue]);

    const countForDay = (day: Date) => {
        const up = upcoming.filter(i => isSameDay(new Date(i.date), day)).length;
        const over = overdue.filter(i => isSameDay(new Date(i.date), day)).length;
        return { up, over };
    };

    return (
        <div className="flex flex-col h-full">
            {/* ── Day strip ── */}
            <div className="grid grid-cols-7 gap-1.5 mb-4">
                {days.map(day => {
                    const isToday = isSameDay(day, today);
                    const { up, over } = countForDay(day);
                    return (
                        <div
                            key={day.toISOString()}
                            className={`flex flex-col items-center gap-1 py-2 rounded-lg border text-center ${
                                isToday
                                    ? 'border-[rgb(var(--n-accent))]/50 bg-[rgb(var(--n-accent))]/8'
                                    : 'border-transparent bg-[rgb(var(--n-panel-alt))]/40'
                            }`}
                        >
                            <span className="text-[10px] uppercase tracking-wide text-[rgb(var(--n-muted))]">
                                {format(day, 'EEE', { locale })}
                            </span>
                            <span className={`text-sm font-semibold tabular-nums ${isToday ? 'text-[rgb(var(--n-accent))]' : 'text-[rgb(var(--n-text-0))]'}`}>
                                {format(day, 'd')}
                            </span>
                            <span className="flex items-center gap-0.5 h-1.5">
                                {over > 0 && <span className="w-1.5 h-1.5 rounded-full bg-[rgb(var(--n-crit))]" />}
                                {up > 0 && <span className="w-1.5 h-1.5 rounded-full bg-[rgb(var(--n-accent))]" />}
                            </span>
                        </div>
                    );
                })}
            </div>

            {/* ── Items ── */}
            {weekItems.length === 0 ? (
                <div className="flex flex-col items-center justify-center flex-1 py-8 text-center">
                    <div className="w-10 h-10 rounded-full bg-[rgb(var(--n-accent))]/10 flex items-center justify-center mb-2">
                        <CalendarBlank size={20} className="text-[rgb(var(--n-accent))]" />
                    </div>
                    <p className="text-sm text-[rgb(var(--n-muted))]">{t('dashboard.noEventsThisWeek')}</p>
                </div>
            ) : (
                <ul className="space-y-1.5">
                    {weekItems.map(item => (
                        <li key={`${item.type}-${item.id}`}>
                            <button
                                onClick={() => navigate('/maintenance')}
                                className={`w-full flex items-center gap-3 p-2.5 rounded-lg text-left transition-colors ${
                                    item.type === 'overdue'
                                        ? 'bg-[rgb(var(--n-crit))]/5 border border-[rgb(var(--n-crit))]/10 hover:bg-[rgb(var(--n-crit))]/10'
                                        : 'bg-[rgb(var(--n-panel-alt))]/50 hover:bg-[rgb(var(--n-panel-alt))]'
                                }`}
                            >
                                {item.type === 'overdue'
                                    ? <Warning size={15} className="text-[rgb(var(--n-crit))] flex-shrink-0" />
                                    : <CalendarBlank size={15} className="text-[rgb(var(--n-accent))] flex-shrink-0" />}
                                <span className="flex-1 min-w-0">
                                    <span className="block text-sm font-medium text-[rgb(var(--n-text-0))] truncate">{item.title}</span>
                                    <span className="block text-xs text-[rgb(var(--n-muted))] truncate">
                                        {format(new Date(item.date), 'EEE d MMM', { locale })}
                                        {item.facility ? ` · ${item.facility}` : ''}
                                        {item.system ? ` · ${item.system}` : ''}
                                    </span>
                                </span>
                                <DaysBadge days={item.type === 'overdue' ? -(item.daysOverdue ?? 0) : (item.daysRemaining ?? 0)} />
                            </button>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}
