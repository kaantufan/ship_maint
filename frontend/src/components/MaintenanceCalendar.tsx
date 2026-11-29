import { useState, useMemo, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import {
    startOfMonth, endOfMonth, startOfWeek, endOfWeek,
    eachDayOfInterval, format, isSameMonth, isSameDay,
    isToday, addMonths, subMonths, setMonth, setYear,
    getMonth, getYear,
} from 'date-fns';
import { CaretLeft as ChevronLeft, CaretRight as ChevronRight } from '@phosphor-icons/react';
import { getDateLocale } from '../lib/dateLocale';

interface MaintenanceEvent {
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
    upcoming: MaintenanceEvent[];
    overdue: MaintenanceEvent[];
}

// WEEKDAYS / MONTHS resolved inside component for i18n

export default function MaintenanceCalendar({ upcoming, overdue }: Props) {
    const { t } = useTranslation();
    const WEEKDAYS = (t('calendar.weekdays', { returnObjects: true }) as string[]) || ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    const MONTHS = (t('calendar.months', { returnObjects: true }) as string[]) || ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const [currentMonth, setCurrentMonth] = useState(new Date());
    const [selectedDate, setSelectedDate] = useState<Date | null>(null);

    const currentYear = getYear(currentMonth);
    const currentMonthIndex = getMonth(currentMonth);

    const years = useMemo(() => {
        const now = new Date().getFullYear();
        return Array.from({ length: 11 }, (_, i) => now - 5 + i);
    }, []);

    const events = useMemo(() => {
        const list: MaintenanceEvent[] = [];
        upcoming?.forEach(item => { if (item.date) list.push({ ...item, type: 'upcoming' }); });
        overdue?.forEach(item => { if (item.date) list.push({ ...item, type: 'overdue' }); });
        return list;
    }, [upcoming, overdue]);

    const calendarDays = useMemo(() => {
        const monthStart = startOfMonth(currentMonth);
        const monthEnd = endOfMonth(currentMonth);
        const start = startOfWeek(monthStart, { weekStartsOn: 1 });
        const end = endOfWeek(monthEnd, { weekStartsOn: 1 });
        return eachDayOfInterval({ start, end });
    }, [currentMonth]);

    const getEventsForDay = (day: Date) => events.filter(e => isSameDay(new Date(e.date), day));
    const selectedEvents = selectedDate ? getEventsForDay(selectedDate) : [];

    const getDayIndicator = (day: Date) => {
        const dayEvents = getEventsForDay(day);
        const hasOverdue = dayEvents.some(e => e.type === 'overdue');
        const hasUpcoming = dayEvents.some(e => e.type === 'upcoming');
        return {
            hasOverdue,
            hasUpcoming,
            count: dayEvents.length,
            overdueCount: dayEvents.filter(e => e.type === 'overdue').length,
            upcomingCount: dayEvents.filter(e => e.type === 'upcoming').length,
        };
    };

    const getDayStyle = (
        selected: boolean | null,
        today: boolean,
        hasOverdue: boolean,
        hasUpcoming: boolean,
    ): CSSProperties => {
        if (selected) return {
            background: 'rgb(var(--n-accent) / 0.15)',
            color: 'rgb(var(--n-accent))',
            boxShadow: 'inset 0 0 0 1px rgb(var(--n-accent) / 0.4)',
        };
        if (today && hasOverdue) return {
            boxShadow: 'inset 0 0 0 1px rgb(var(--n-crit) / 0.4)',
            background: 'rgb(var(--n-crit) / 0.08)',
        };
        if (today) return {
            boxShadow: 'inset 0 0 0 1px rgb(var(--n-text-0) / 0.2)',
            background: 'rgb(var(--n-text-0) / 0.05)',
        };
        if (hasOverdue) return {
            background: 'rgb(var(--n-crit) / 0.08)',
        };
        if (hasUpcoming) return {
            background: 'rgb(var(--n-accent) / 0.08)',
        };
        return {};
    };

    const goToToday = () => {
        setCurrentMonth(new Date());
        setSelectedDate(new Date());
    };

    return (
        <div className="w-full flex flex-col pt-1">
            {/* Header */}
            <div className="px-2 py-1 mb-2">
                <div className="flex items-center justify-between mb-4">
                    <h2 className="font-semibold text-n-text text-base hidden">Maintenance Calendar</h2>
                    <button
                        onClick={goToToday}
                        className="text-xs px-3 py-1.5 text-n-text border border-n-border/30 hover:border-n-accent/50 hover:text-n-accent rounded-full transition-colors font-medium ml-auto"
                    >
                        {t('calendar.today')}
                    </button>
                </div>
                <div className="flex items-center justify-between">
                    <button
                        type="button"
                        onClick={() => setCurrentMonth(subMonths(currentMonth, 1))}
                        aria-label={t('common.previousMonth')}
                        className="p-3 -m-1.5 hover:bg-n-panel-alt rounded-lg transition-colors text-n-muted hover:text-n-text"
                    >
                        <ChevronLeft className="w-4 h-4" />
                    </button>
                    <div className="flex items-center gap-2">
                        <select
                            value={currentMonthIndex}
                            onChange={(e) => setCurrentMonth(setMonth(currentMonth, parseInt(e.target.value)))}
                            className="calendar-select"
                        >
                            {MONTHS.map((m, i) => <option key={m} value={i}>{m}</option>)}
                        </select>
                        <select
                            value={currentYear}
                            onChange={(e) => setCurrentMonth(setYear(currentMonth, parseInt(e.target.value)))}
                            className="calendar-select"
                        >
                            {years.map(y => <option key={y} value={y}>{y}</option>)}
                        </select>
                    </div>
                    <button
                        type="button"
                        onClick={() => setCurrentMonth(addMonths(currentMonth, 1))}
                        aria-label={t('common.nextMonth')}
                        className="p-3 -m-1.5 hover:bg-n-panel-alt rounded-lg transition-colors text-n-muted hover:text-n-text"
                    >
                        <ChevronRight className="w-4 h-4" />
                    </button>
                </div>
            </div>

            <div className="p-0">
                {/* Weekday headers */}
                <div className="grid grid-cols-7 gap-1 mb-1">
                    {WEEKDAYS.map(day => (
                        <div key={day} className="text-center text-xs font-medium text-n-muted py-1">
                            {day}
                        </div>
                    ))}
                </div>

                {/* Calendar grid */}
                <div className="grid grid-cols-7 gap-1">
                    {calendarDays.map(day => {
                        const inMonth = isSameMonth(day, currentMonth);
                        const today = isToday(day);
                        const selected = selectedDate && isSameDay(day, selectedDate);
                        const { hasOverdue, hasUpcoming, count, overdueCount, upcomingCount } = getDayIndicator(day);
                        const hasEvents = count > 0;

                        /* Text color: overdue days get a warm tint on the number */
                        const numberColor = selected
                            ? 'rgb(var(--n-bg-0))'
                            : !inMonth
                                ? undefined          /* handled by opacity */
                                : hasOverdue
                                    ? 'rgb(var(--n-crit))'
                                    : hasUpcoming
                                        ? 'rgb(var(--n-text-0))'
                                        : undefined;

                        return (
                            <button
                                key={day.toISOString()}
                                onClick={() => setSelectedDate(prev => prev && isSameDay(prev, day) ? null : day)}
                                className={`
                                    relative h-10 rounded-lg text-sm transition-all duration-300 flex flex-col items-center justify-center
                                    ${!inMonth ? 'opacity-20 hover:opacity-100' : ''}
                                    ${(today || hasEvents) && !selected ? 'font-medium' : ''}
                                    hover:bg-n-panel-alt/50
                                `}
                                style={getDayStyle(selected, today, hasOverdue && inMonth, hasUpcoming && inMonth)}
                            >
                                <span style={{ color: numberColor }}>{format(day, 'd')}</span>
                                {hasEvents && inMonth && (
                                    <div className="flex gap-0.5 absolute bottom-1">
                                        {hasOverdue && Array.from({ length: Math.min(overdueCount, 2) }).map((_, i) => (
                                            <span key={i} className={`w-1 h-1 rounded-full ${selected ? 'bg-n-muted' : 'bg-n-crit'}`} style={{ opacity: 0.8 }} />
                                        ))}
                                        {hasUpcoming && Array.from({ length: Math.min(upcomingCount, 2) }).map((_, i) => (
                                            <span key={i} className={`w-1 h-1 rounded-full ${selected ? 'bg-n-muted' : 'bg-n-accent'}`} style={{ opacity: 0.7 }} />
                                        ))}
                                    </div>
                                )}
                            </button>
                        );
                    })}
                </div>

                {/* Legend */}
                <div className="flex flex-wrap gap-4 mt-4 text-[11px] text-n-muted justify-center">
                    <div className="flex items-center gap-1.5">
                        <span className="w-2 h-2 rounded-full bg-n-crit opacity-80" />
                        {t("calendar.overdue")}
                    </div>
                    <div className="flex items-center gap-1.5">
                        <span className="w-2 h-2 rounded-full bg-n-accent opacity-80" />
                        {t("calendar.upcoming")}
                    </div>
                    <div className="flex items-center gap-1.5">
                        <span className="w-3 h-3 rounded-full border border-n-text/30" />
                        {t('calendar.today')}
                    </div>
                </div>

                {/* Selected day details */}
                {selectedDate && (
                    <div className="mt-4 border-t border-n-border pt-4">
                        <h3 className="text-sm font-medium text-n-text-sub mb-2">
                            {format(selectedDate, 'd MMMM yyyy, EEEE', { locale: getDateLocale() })}
                        </h3>
                        {selectedEvents.length === 0 ? (
                            <p className="text-sm text-n-muted">{t("calendar.noPlanned")}</p>
                        ) : (
                            <div className="space-y-2 max-h-40 overflow-y-auto">
                                {selectedEvents.map(event => (
                                    <div
                                        key={event.id}
                                        className={`p-3 rounded-lg text-sm border-l-[3px] bg-n-panel-alt ${event.type === 'overdue' ? 'border-n-crit' : 'border-n-accent'
                                            }`}
                                    >
                                        <p className="font-medium text-n-text">{event.title || event.id}</p>
                                        <p className="text-xs text-n-muted mt-0.5">
                                            {event.facility}{event.system ? ` \u00B7 ${event.system}` : ''}
                                        </p>
                                        {event.type === 'overdue' && event.daysOverdue != null && (
                                            <span className="text-xs text-n-crit font-medium">{t('calendar.daysOverdue', { count: event.daysOverdue })}</span>
                                        )}
                                        {event.type === 'upcoming' && event.daysRemaining != null && (
                                            <span className={`text-xs font-medium ${event.daysRemaining <= 3 ? 'text-n-crit' :
                                                    event.daysRemaining <= 7 ? 'text-n-warn' : 'text-n-accent'
                                                }`}>
                                                {event.daysRemaining === 0 ? t('maintenancePlan.dueToday') : t('calendar.daysRemaining', { count: event.daysRemaining })}
                                            </span>
                                        )}
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                )}
            </div>
        </div>
    );
}
