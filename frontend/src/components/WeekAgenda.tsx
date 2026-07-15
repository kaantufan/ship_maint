import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { format, startOfWeek, addDays, addWeeks, isSameDay, isWithinInterval, endOfDay, startOfDay } from 'date-fns';
import { CalendarBlank, Warning, CaretLeft, CaretRight } from '@phosphor-icons/react';
import { getDateLocale } from '../lib/dateLocale';
import { DaysBadge } from './StatusBadge';

/**
 * WeekAgenda (v7.5 navigable) — weekly agenda for the dashboard calendar.
 * Navigate weeks (‹ ›, Today), click a day to see that day's items.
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
    const [refDate, setRefDate] = useState(today);
    const [selectedDay, setSelectedDay] = useState<Date | null>(null);

    const weekStart = useMemo(() => startOfWeek(refDate, { weekStartsOn: 1 }), [refDate]);
    const days = useMemo(() => [...Array(7)].map((_, i) => addDays(weekStart, i)), [weekStart]);
    const weekInterval = useMemo(() => ({ start: startOfDay(days[0]), end: endOfDay(days[6]) }), [days]);

    const goWeek = (delta: number) => { setRefDate(d => addWeeks(d, delta)); setSelectedDay(null); };
    const goToday = () => { setRefDate(new Date()); setSelectedDay(null); };

    const inInterval = (item: AgendaItem) => {
        const d = new Date(item.date);
        return !isNaN(d.getTime()) && isWithinInterval(d, weekInterval);
    };

    const weekItems = useMemo<RenderItem[]>(() => {
        const merged: RenderItem[] = [
            ...overdue.filter(inInterval).map(item => ({ ...item, type: 'overdue' as const, _sort: 0, _date: new Date(item.date) })),
            ...upcoming.filter(inInterval).map(item => ({ ...item, type: 'upcoming' as const, _sort: 1, _date: new Date(item.date) })),
        ];
        return merged.sort((a, b) => a._sort - b._sort || a._date.getTime() - b._date.getTime()).slice(0, 8);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [upcoming, overdue, weekInterval]);

    const countForDay = (day: Date) => {
        const up = upcoming.filter(i => isSameDay(new Date(i.date), day)).length;
        const over = overdue.filter(i => isSameDay(new Date(i.date), day)).length;
        return { up, over };
    };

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
            {/* ── Week navigation ── */}
            <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-1">
                    <button
                        type="button"
                        onClick={() => goWeek(-1)}
                        aria-label={t('calendar.prevWeek', 'Previous week')}
                        className="min-h-11 min-w-11 flex items-center justify-center rounded-md text-[rgb(var(--n-muted))] hover:text-[rgb(var(--n-text-0))] hover:bg-[rgb(var(--n-panel-alt))]/60 transition-colors"
                    >
                        <CaretLeft size={15} />
                    </button>
                    <span className="text-xs font-semibold text-[rgb(var(--n-text-1))] tabular-nums min-w-[120px] text-center">
                        {format(days[0], 'd MMM', { locale })} – {format(days[6], 'd MMM', { locale })}
                    </span>
                    <button
                        type="button"
                        onClick={() => goWeek(1)}
                        aria-label={t('calendar.nextWeek', 'Next week')}
                        className="min-h-11 min-w-11 flex items-center justify-center rounded-md text-[rgb(var(--n-muted))] hover:text-[rgb(var(--n-text-0))] hover:bg-[rgb(var(--n-panel-alt))]/60 transition-colors"
                    >
                        <CaretRight size={15} />
                    </button>
                </div>
                <button
                    type="button"
                    onClick={goToday}
                    className="min-h-11 text-[11px] font-medium px-2.5 py-1 rounded-md border border-[rgb(var(--n-border))] text-[rgb(var(--n-text-1))] hover:border-[rgb(var(--n-accent))]/50 hover:text-[rgb(var(--n-accent))] transition-colors"
                >
                    {t('calendar.today', 'Today')}
                </button>
            </div>

            {/* ── Day strip (clickable) ── */}
            <div className="mb-4 overflow-x-auto overscroll-x-contain">
                <div className="grid min-w-[344px] grid-cols-7 gap-1.5">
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
                                className={`flex min-h-11 min-w-11 flex-col items-center gap-1 py-2 rounded-lg border text-center transition-colors duration-120 ${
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
                        className="min-h-11 inline-flex items-center gap-1 text-xs font-medium text-[rgb(var(--n-accent))] hover:text-[rgb(var(--n-accent-strong))] transition-colors"
                    >
                        <CaretLeft size={12} /> {t('calendar.week', 'Week')}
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
