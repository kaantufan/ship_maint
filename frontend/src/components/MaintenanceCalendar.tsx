import { useState, useMemo, type CSSProperties } from 'react';
import {
    startOfMonth, endOfMonth, startOfWeek, endOfWeek,
    eachDayOfInterval, format, isSameMonth, isSameDay,
    isToday, addMonths, subMonths, setMonth, setYear,
    getMonth, getYear,
} from 'date-fns';
import { enUS } from 'date-fns/locale';
import { ChevronLeft, ChevronRight } from 'lucide-react';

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

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTHS = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
];

export default function MaintenanceCalendar({ upcoming, overdue }: Props) {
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
            background: 'rgb(var(--n-panel-alt))',
            color: '#EDF3F9',
            boxShadow: 'inset 0 -2px 0 rgba(28,111,212,0.75)',
        };
        if (today && hasOverdue) return {
            outline: '1.5px solid rgba(158,61,61,0.55)',
            outlineOffset: '-1px',
            background: 'rgba(158,61,61,0.12)',
        };
        if (today) return {
            outline: '1.5px solid rgba(28,111,212,0.50)',
            outlineOffset: '-1px',
            background: 'rgba(28,111,212,0.09)',
        };
        if (hasOverdue) return {
            background: 'rgba(158,61,61,0.11)',
        };
        if (hasUpcoming) return {
            background: 'rgba(28,111,212,0.09)',
        };
        return {};
    };

    const goToToday = () => {
        setCurrentMonth(new Date());
        setSelectedDate(new Date());
    };

    return (
        <div className="rounded-xl overflow-hidden"
             style={{
                 background: 'rgb(var(--n-panel))',
                 border: '1px solid rgba(255,255,255,0.07)',
                 boxShadow: 'var(--n-shadow-panel)',
             }}>
            {/* Header */}
            <div className="px-4 py-3" style={{ borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
                <div className="flex items-center justify-between mb-3">
                    <h2 className="font-semibold text-n-text text-base">Maintenance Calendar</h2>
                    <button
                        onClick={goToToday}
                        className="text-xs px-2.5 py-1 text-n-muted hover:bg-n-panel-alt rounded-md transition-colors font-medium"
                    >
                        Today
                    </button>
                </div>
                <div className="flex items-center justify-between">
                    <button
                        onClick={() => setCurrentMonth(subMonths(currentMonth, 1))}
                        className="p-1.5 hover:bg-n-panel-alt rounded-lg transition-colors text-n-muted hover:text-n-text"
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
                        onClick={() => setCurrentMonth(addMonths(currentMonth, 1))}
                        className="p-1.5 hover:bg-n-panel-alt rounded-lg transition-colors text-n-muted hover:text-n-text"
                    >
                        <ChevronRight className="w-4 h-4" />
                    </button>
                </div>
            </div>

            <div className="p-4">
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
                            ? '#EDF3F9'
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
                                    relative h-10 rounded-xl text-sm transition-all duration-180 flex flex-col items-center justify-center
                                    ${!inMonth ? 'opacity-20' : ''}
                                    ${(today || hasEvents) && !selected ? 'font-semibold' : ''}
                                    hover:brightness-110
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
                <div className="flex flex-wrap gap-3 mt-3 text-[11px] text-n-muted">
                    <div className="flex items-center gap-1.5">
                        <span className="w-4 h-4 rounded-md flex-shrink-0" style={{ background: 'rgba(158,61,61,0.18)' }} />
                        Overdue
                    </div>
                    <div className="flex items-center gap-1.5">
                        <span className="w-4 h-4 rounded-md flex-shrink-0" style={{ background: 'rgba(28,111,212,0.16)' }} />
                        Upcoming
                    </div>
                    <div className="flex items-center gap-1.5">
                        <span className="w-4 h-4 rounded-md border flex-shrink-0" style={{ borderColor: 'rgba(28,111,212,0.50)' }} />
                        Today
                    </div>
                </div>

                {/* Selected day details */}
                {selectedDate && (
                    <div className="mt-4 border-t border-n-border pt-4">
                        <h3 className="text-sm font-medium text-n-text-sub mb-2">
                            {format(selectedDate, 'd MMMM yyyy, EEEE', { locale: enUS })}
                        </h3>
                        {selectedEvents.length === 0 ? (
                            <p className="text-sm text-n-muted">No planned maintenance on this date</p>
                        ) : (
                            <div className="space-y-2 max-h-40 overflow-y-auto">
                                {selectedEvents.map(event => (
                                    <div
                                        key={event.id}
                                        className={`p-3 rounded-lg text-sm border-l-[3px] bg-n-panel-alt ${
                                            event.type === 'overdue' ? 'border-n-crit' : 'border-n-accent'
                                        }`}
                                    >
                                        <p className="font-medium text-n-text">{event.title || event.id}</p>
                                        <p className="text-xs text-n-muted mt-0.5">
                                            {event.facility}{event.system ? ` \u00B7 ${event.system}` : ''}
                                        </p>
                                        {event.type === 'overdue' && event.daysOverdue != null && (
                                            <span className="text-xs text-n-crit font-medium">{event.daysOverdue} days overdue</span>
                                        )}
                                        {event.type === 'upcoming' && event.daysRemaining != null && (
                                            <span className={`text-xs font-medium ${
                                                event.daysRemaining <= 3 ? 'text-n-crit' :
                                                event.daysRemaining <= 7 ? 'text-n-warn' : 'text-n-accent'
                                            }`}>
                                                {event.daysRemaining} days remaining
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
