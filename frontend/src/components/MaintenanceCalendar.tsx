import { useState, useMemo } from 'react';
import {
    startOfMonth,
    endOfMonth,
    startOfWeek,
    endOfWeek,
    eachDayOfInterval,
    format,
    isSameMonth,
    isSameDay,
    isToday,
    addMonths,
    subMonths,
    setMonth,
    setYear,
    getMonth,
    getYear
} from 'date-fns';
import { ChevronLeft, ChevronRight } from 'lucide-react';

interface MaintenanceEvent {
    id: string;
    title: string;
    date: string;
    vessel?: string;
    machine?: string;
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
    'July', 'August', 'September', 'October', 'November', 'December'
];

export default function MaintenanceCalendar({ upcoming, overdue }: Props) {
    const [currentMonth, setCurrentMonth] = useState(new Date());
    const [selectedDate, setSelectedDate] = useState<Date | null>(null);

    const currentYear = getYear(currentMonth);
    const currentMonthIndex = getMonth(currentMonth);

    // Generate year range (5 years back, 5 years forward)
    const years = useMemo(() => {
        const now = new Date().getFullYear();
        const list: number[] = [];
        for (let y = now - 5; y <= now + 5; y++) list.push(y);
        return list;
    }, []);

    // Merge events
    const events = useMemo(() => {
        const list: MaintenanceEvent[] = [];
        upcoming?.forEach(item => {
            if (item.date) {
                list.push({ ...item, type: 'upcoming' });
            }
        });
        overdue?.forEach(item => {
            if (item.date) {
                list.push({ ...item, type: 'overdue' });
            }
        });
        return list;
    }, [upcoming, overdue]);

    // Build calendar days
    const calendarDays = useMemo(() => {
        const monthStart = startOfMonth(currentMonth);
        const monthEnd = endOfMonth(currentMonth);
        const start = startOfWeek(monthStart, { weekStartsOn: 1 });
        const end = endOfWeek(monthEnd, { weekStartsOn: 1 });
        return eachDayOfInterval({ start, end });
    }, [currentMonth]);

    // Get events for a specific day
    const getEventsForDay = (day: Date) => {
        return events.filter(e => isSameDay(new Date(e.date), day));
    };

    // Get events for selected date
    const selectedEvents = selectedDate ? getEventsForDay(selectedDate) : [];

    // Check if a day has events
    const getDayIndicator = (day: Date) => {
        const dayEvents = getEventsForDay(day);
        const hasOverdue = dayEvents.some(e => e.type === 'overdue');
        const hasUpcoming = dayEvents.some(e => e.type === 'upcoming');
        return { hasOverdue, hasUpcoming, count: dayEvents.length };
    };

    const goToToday = () => {
        setCurrentMonth(new Date());
        setSelectedDate(new Date());
    };

    return (
        <div className="card">
            {/* Header */}
            <div className="p-4 border-b border-gray-200 dark:border-gray-700">
                <div className="flex items-center justify-between mb-3">
                    <h2 className="font-semibold text-gray-900 dark:text-white">
                        Maintenance Calendar
                    </h2>
                    <button
                        onClick={goToToday}
                        className="text-xs px-2.5 py-1 text-maritime-600 dark:text-maritime-400 hover:bg-maritime-50 dark:hover:bg-maritime-900/30 rounded-md transition-colors font-medium"
                    >
                        Today
                    </button>
                </div>
                <div className="flex items-center justify-between">
                    <button
                        onClick={() => setCurrentMonth(subMonths(currentMonth, 1))}
                        className="p-1.5 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-lg transition-colors"
                    >
                        <ChevronLeft className="w-4 h-4" />
                    </button>
                    <div className="flex items-center gap-2">
                        <select
                            value={currentMonthIndex}
                            onChange={(e) => setCurrentMonth(setMonth(currentMonth, parseInt(e.target.value)))}
                            className="text-sm font-medium bg-transparent text-gray-700 dark:text-gray-300 border border-gray-200 dark:border-gray-600 rounded-lg px-2 py-1 cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors focus:outline-none focus:ring-2 focus:ring-maritime-500"
                        >
                            {MONTHS.map((m, i) => (
                                <option key={m} value={i}>{m}</option>
                            ))}
                        </select>
                        <select
                            value={currentYear}
                            onChange={(e) => setCurrentMonth(setYear(currentMonth, parseInt(e.target.value)))}
                            className="text-sm font-medium bg-transparent text-gray-700 dark:text-gray-300 border border-gray-200 dark:border-gray-600 rounded-lg px-2 py-1 cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors focus:outline-none focus:ring-2 focus:ring-maritime-500"
                        >
                            {years.map(y => (
                                <option key={y} value={y}>{y}</option>
                            ))}
                        </select>
                    </div>
                    <button
                        onClick={() => setCurrentMonth(addMonths(currentMonth, 1))}
                        className="p-1.5 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-lg transition-colors"
                    >
                        <ChevronRight className="w-4 h-4" />
                    </button>
                </div>
            </div>

            <div className="p-4">
                {/* Weekday headers */}
                <div className="grid grid-cols-7 gap-1 mb-1">
                    {WEEKDAYS.map(day => (
                        <div key={day} className="text-center text-xs font-medium text-gray-500 py-1">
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
                        const { hasOverdue, hasUpcoming, count } = getDayIndicator(day);

                        return (
                            <button
                                key={day.toISOString()}
                                onClick={() => setSelectedDate(prev => prev && isSameDay(prev, day) ? null : day)}
                                className={`
                                    relative h-10 rounded-lg text-sm transition-all flex flex-col items-center justify-center
                                    ${!inMonth ? 'text-gray-300 dark:text-gray-600' : 'text-gray-700 dark:text-gray-300'}
                                    ${today ? 'font-bold ring-2 ring-maritime-500' : ''}
                                    ${selected ? 'bg-maritime-600 text-white' : 'hover:bg-gray-100 dark:hover:bg-gray-700'}
                                `}
                            >
                                <span>{format(day, 'd')}</span>
                                {count > 0 && (
                                    <div className="flex gap-0.5 absolute bottom-0.5">
                                        {hasOverdue && (
                                            <span className={`w-1.5 h-1.5 rounded-full ${selected ? 'bg-red-300' : 'bg-red-500'}`} />
                                        )}
                                        {hasUpcoming && (
                                            <span className={`w-1.5 h-1.5 rounded-full ${selected ? 'bg-blue-300' : 'bg-blue-500'}`} />
                                        )}
                                    </div>
                                )}
                            </button>
                        );
                    })}
                </div>

                {/* Legend */}
                <div className="flex gap-4 mt-3 text-xs text-gray-500">
                    <div className="flex items-center gap-1.5">
                        <span className="w-2 h-2 rounded-full bg-red-500" />
                        Overdue
                    </div>
                    <div className="flex items-center gap-1.5">
                        <span className="w-2 h-2 rounded-full bg-blue-500" />
                        Upcoming
                    </div>
                </div>

                {/* Selected day details */}
                {selectedDate && (
                    <div className="mt-4 border-t border-gray-200 dark:border-gray-700 pt-4">
                        <h3 className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                            {format(selectedDate, 'EEEE, MMMM d, yyyy')}
                        </h3>
                        {selectedEvents.length === 0 ? (
                            <p className="text-sm text-gray-400">No maintenance scheduled</p>
                        ) : (
                            <div className="space-y-2 max-h-40 overflow-y-auto">
                                {selectedEvents.map(event => (
                                    <div
                                        key={event.id}
                                        className={`p-2 rounded-lg text-sm border-l-3 ${
                                            event.type === 'overdue'
                                                ? 'bg-red-50 dark:bg-red-900/20 border-red-500'
                                                : 'bg-blue-50 dark:bg-blue-900/20 border-blue-500'
                                        }`}
                                    >
                                        <p className="font-medium text-gray-900 dark:text-white">
                                            {event.title || event.id}
                                        </p>
                                        <p className="text-xs text-gray-500 mt-0.5">
                                            {event.vessel}{event.machine ? ` • ${event.machine}` : ''}
                                        </p>
                                        {event.type === 'overdue' && event.daysOverdue != null && (
                                            <span className="text-xs text-red-600 font-medium">
                                                {event.daysOverdue} days overdue
                                            </span>
                                        )}
                                        {event.type === 'upcoming' && event.daysRemaining != null && (
                                            <span className={`text-xs font-medium ${
                                                event.daysRemaining <= 3 ? 'text-red-600' :
                                                event.daysRemaining <= 7 ? 'text-yellow-600' : 'text-blue-600'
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
