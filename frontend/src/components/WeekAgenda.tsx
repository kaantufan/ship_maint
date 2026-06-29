import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { format, startOfWeek, addDays, isSameDay, isWithinInterval, endOfDay, startOfDay } from 'date-fns';
import { CalendarBlank, Warning, ArrowLeft } from '@phosphor-icons/react';
import { getDateLocale } from '../lib/dateLocale';
import { DaysBadge } from './StatusBadge';

/**
 * WeekAgenda (v7.4 A18 · v7.5 interactive) — compact weekly agenda for the dashboard.
 * The day strip is clickable: pick a day to see that day's items; otherwise the
 * whole week is listed (overdue first). Month view still lives behind "Full Calendar".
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

interface RenderItem extends AgendaItem { _sort: number; _date: Date; }

export default function WeekAgenda({ upcoming, overdue }: WeekAgendaProps) {
    const { t } = useTranslation();
    const navigate = useNavigate();
    const locale = getDateLocale();
    const today = new Date();
    const weekStart = startOfWeek(today, { weekStartsOn: 1 });
    const [selectedDay, setSelectedDay] = useState<Date | null>(null);

    const days = useMemo(
        () => [...Array(7)].map((_, i) => addDays(weekStart, i)),
        // weekStart is derived from "now"; stable within a render session
        // eslint-disable-next-line react-hooks/exhaustive-deps
        []
    );

    const weekInterval = { start: startOfDay(days[0]), end: endOfDay(days[6]) };

    const weekItems = useMemo<RenderItem[]>(() => {
        const inWeek = (item: AgendaItem) => {
            const d = new Date(item.date);
            return !isNaN(d.getTime()) && isWithinInterval(d, weekInterval);
        };
        // Overdue items are always relevant this week, regardless of due date.
        const merged: RenderItem[] = [
            ...overdue.map(item => ({ ...item, type: 'overdue' as const, _sort: 0, _date: new Date(item.date) })),
            ...upcoming.filter(inWeek).map(item => ({ ...item, type: 'upcoming' as const, _sort: 1, _date: new Date(item.date) })),
        ];
        return merged.sort((a, b) => a._sort - b._sort || a._date.getTime() - b._date.getTime()).slice(0, 6);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [upcoming, overdue]);

    const countForDay = (day: Date) => {
        const up = upcoming.filter(i => isSameDay(new Date(i.date), day)).length;
        const over = overdue.filter(i => isSameDay(new Date(i.date), day)).length;
        return { up, over };
    };

    // Items shown below the strip: the selected day's items, or the whole week.
    const dayItems = useMemo<RenderItem[]>(() => {
        if (!selectedDay) return [];
        const onDay = (item: AgendaItem) => isSameDay(new Date(item.date), selectedDay);
        return [
            ...overdue.filter(onDay).map(item => ({ ...item, type: 'overdue' as const, _sort: 0, _date: new Date(item.date) })),
            ...upcoming.filter(onDay).map(item => ({ ...item, type: 'upcoming' as const, _sort: 1, _date: new Date(item.date) })),
        ].sort((a, b) => a._sort - b._sort);
    }, [selectedDay, upcoming, overdue]);

    const items = selectedDay ? dayItems : weekItems;

    return (
        <div className="flex flex-col h-full">
            {/* ── Day strip (clickable) ── */}
            <div className="grid grid-cols-7 gap-1.5 mb-4">
                {days.map(day => {
                    const isToday = isSameDay(day, today);
                    const isSelected = !!selectedDay && isSameDay(day, selectedDay);
                    const { up, over } = countForDay(day);
                    const hasItems = up + over > 0;
                    return (
                        <button
                            key={day.toISOString()}
                            type="button"
                            onClick={() => setSelectedDay(prev => prev && isSameDay(prev, day) ? null : day)}
                            aria-pressed={isSelected}
                            title={format(day, 'EEEE d MMMM', { locale })}
                            className={`flex flex-col items-center gap-1 py-2 rounded-lg border text-center transition-colors duration-120 ${
                                isSelected
                                    ? 'border-[rgb(var(--n-accent))] bg-[rgb(var(--n-accent))]/12'
                                    : isToday
                                        ? 'border-[rgb(var(--n-accent))]/50 bg-[rgb(var(--n-accent))]/8 hover:bg-[rgb(var(--n-accent))]/12'
                                        : 'border-transparent bg-[rgb(var(--n-panel-alt))]/40 hover:border-[rgb(var(--n-accent))]/30 hover:bg-[rgb(var(--n-panel-alt))]/70'
                            }`}
                        >
                            <span className="text-[10px] uppercase tracking-wide text-[rgb(var(--n-muted))]">
                                {format(day, 'EEE', { locale })}
                            </span>
                            <span className={`text-sm font-semibold tabular-nums ${isToday || isSelected ? 'text-[rgb(var(--n-accent))]' : 'text-[rgb(var(--n-text-0))]'}`}>
                                {format(day, 'd')}
                            </span>
                            <span className="flex items-center gap-0.5 h-1.5">
                                {over > 0 && <span className="w-1.5 h-1.5 rounded-full bg-[rgb(var(--n-crit))]" />}
                                {up > 0 && <span className="w-1.5 h-1.5 rounded-full bg-[rgb(var(--n-accent))]" />}
                                {!hasItems && <span className="w-1 h-1 rounded-full bg-[rgb(var(--n-muted))]/30" />}
                            </span>
                        </button>
                    );
                })}
            </div>

            {/* ── Selected-day header / back to week ── */}
            {selectedDay && (
                <div className="flex items-center justify-between mb-2.5">
                    <span className="text-xs font-semibold text-[rgb(var(--n-text-0))]">
                        {format(selectedDay, 'd MMMM, EEEE', { locale })}
                    </span>
                    <button
                        type="button"
                        onClick={() => setSelectedDay(null)}
                        className="inline-flex items-center gap-1 text-xs font-medium text-[rgb(var(--n-accent))] hover:text-[rgb(var(--n-accent-strong))] transition-colors"
                    >
                        <ArrowLeft size={12} /> {t('dashboard.thisWeek')}
                    </button>
                </div>
            )}

            {/* ── Items ── */}
            {items.length === 0 ? (
                <div className="flex flex-col items-center justify-center flex-1 py-8 text-center">
                    <div className="w-10 h-10 rounded-full bg-[rgb(var(--n-accent))]/10 flex items-center justify-center mb-2">
                        <CalendarBlank size={20} className="text-[rgb(var(--n-accent))]" />
                    </div>
                    <p className="text-sm text-[rgb(var(--n-muted))]">
                        {selectedDay ? t('calendar.noPlanned') : t('dashboard.noEventsThisWeek')}
                    </p>
                </div>
            ) : (
                <ul className="space-y-1.5">
                    {items.map(item => (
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
