import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '../../lib/utils';
import { CaretLeft as ChevronLeft, CaretRight as ChevronRight } from '@phosphor-icons/react';

/**
 * Neryth 4.0 DatePicker Component
 * Calendar date picker with keyboard navigation
 */

interface DatePickerContextValue {
    selected: Date | null;
    onSelect: (date: Date) => void;
    month: Date;
    setMonth: (date: Date) => void;
}

const DatePickerContext = React.createContext<DatePickerContextValue | undefined>(undefined);

export interface DatePickerProps {
    children: React.ReactNode;
    selected?: Date | null;
    onSelect?: (date: Date) => void;
    defaultMonth?: Date;
    className?: string;
}

export function DatePicker({
    children,
    selected,
    onSelect,
    defaultMonth,
    className,
}: DatePickerProps) {
    const [month, setMonth] = React.useState(defaultMonth || new Date());

    const handleSelect = (date: Date) => {
        onSelect?.(date);
    };

    return (
        <DatePickerContext.Provider
            value={{ selected: selected || null, onSelect: handleSelect, month, setMonth }}
        >
            <div className={cn('inline-block', className)}>{children}</div>
        </DatePickerContext.Provider>
    );
}

export type DatePickerCalendarProps = React.HTMLAttributes<HTMLDivElement>;

export const DatePickerCalendar = React.forwardRef<HTMLDivElement, DatePickerCalendarProps>(
    ({ className, ...props }, ref) => {
        const context = React.useContext(DatePickerContext);
        if (!context) throw new Error('DatePickerCalendar must be used within DatePicker');

        const { month, setMonth, selected, onSelect } = context;
        const { t } = useTranslation();

        // Calendar logic
        const daysInMonth = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
        const firstDayOfMonth = new Date(month.getFullYear(), month.getMonth(), 1).getDay();
        const startOffset = firstDayOfMonth === 0 ? 6 : firstDayOfMonth - 1;

        const monthNames = [
            'January', 'February', 'March', 'April', 'May', 'June',
            'July', 'August', 'September', 'October', 'November', 'December'
        ];

        const dayNames = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

        const prevMonth = () => {
            setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1));
        };

        const nextMonth = () => {
            setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1));
        };

        const isSameDay = (d1: Date, d2: Date) => {
            return d1.getDate() === d2.getDate() &&
                d1.getMonth() === d2.getMonth() &&
                d1.getFullYear() === d2.getFullYear();
        };

        const isToday = (day: number) => {
            const today = new Date();
            return today.getDate() === day &&
                today.getMonth() === month.getMonth() &&
                today.getFullYear() === month.getFullYear();
        };

        const days: (number | null)[] = [];
        for (let i = 0; i < startOffset; i++) {
            days.push(null);
        }
        for (let i = 1; i <= daysInMonth; i++) {
            days.push(i);
        }

        return (
            <div
                ref={ref}
                className={cn(
                    'p-4 rounded-xl',
                    'bg-[rgb(var(--n-panel))]',
                    'border border-[rgb(var(--n-border))]/50',
                    'shadow-dropdown',
                    className
                )}
                {...props}
            >
                {/* Header */}
                <div className="flex items-center justify-between mb-4">
                    <button
                        type="button"
                        onClick={prevMonth}
                        aria-label={t('common.previousMonth')}
                        className={cn(
                            'p-3 -m-1.5 rounded-lg',
                            'text-[rgb(var(--n-muted))]',
                            'hover:text-[rgb(var(--n-text-0))] hover:bg-[rgb(var(--n-panel-alt))]',
                            'transition-colors'
                        )}
                    >
                        <ChevronLeft size={18} />
                    </button>
                    <span className="text-sm font-semibold text-[rgb(var(--n-text-0))]">
                        {monthNames[month.getMonth()]} {month.getFullYear()}
                    </span>
                    <button
                        type="button"
                        onClick={nextMonth}
                        aria-label={t('common.nextMonth')}
                        className={cn(
                            'p-3 -m-1.5 rounded-lg',
                            'text-[rgb(var(--n-muted))]',
                            'hover:text-[rgb(var(--n-text-0))] hover:bg-[rgb(var(--n-panel-alt))]',
                            'transition-colors'
                        )}
                    >
                        <ChevronRight size={18} />
                    </button>
                </div>

                {/* Day names */}
                <div className="grid grid-cols-7 gap-1 mb-2">
                    {dayNames.map((day) => (
                        <div
                            key={day}
                            className="text-center text-xs font-medium text-[rgb(var(--n-muted))]"
                        >
                            {day}
                        </div>
                    ))}
                </div>

                {/* Days grid */}
                <div className="grid grid-cols-7 gap-1">
                    {days.map((day, index) => {
                        if (day === null) {
                            return <div key={`empty-${index}`} />;
                        }

                        const currentDate = new Date(month.getFullYear(), month.getMonth(), day);
                        const isSelected = selected && isSameDay(currentDate, selected);
                        const today = isToday(day);

                        return (
                            <button
                                key={day}
                                type="button"
                                aria-label={currentDate.toLocaleDateString()}
                                aria-pressed={!!isSelected}
                                onClick={() => onSelect(currentDate)}
                                className={cn(
                                    'aspect-square flex items-center justify-center',
                                    'text-sm rounded-lg',
                                    'transition-colors',
                                    isSelected
                                        ? 'bg-[rgb(var(--n-accent))] text-[rgb(var(--n-on-accent))] font-semibold'
                                        : today
                                            ? 'text-[rgb(var(--n-accent))] font-semibold bg-[rgb(var(--n-accent))]/10'
                                            : 'text-[rgb(var(--n-text-0))] hover:bg-[rgb(var(--n-panel-alt))]'
                                )}
                            >
                                {day}
                            </button>
                        );
                    })}
                </div>
            </div>
        );
    }
);
DatePickerCalendar.displayName = 'DatePickerCalendar';

// Simple date input with picker
export interface DateInputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'> {
    value?: Date | null;
    onChange?: (date: Date | null) => void;
    placeholder?: string;
}

export const DateInput = React.forwardRef<HTMLInputElement, DateInputProps>(
    ({ value, onChange, placeholder = 'Select date', className, ...props }, ref) => {
        const [isOpen, setIsOpen] = React.useState(false);
        const containerRef = React.useRef<HTMLDivElement>(null);

        // Click outside to close
        React.useEffect(() => {
            const handleClickOutside = (event: MouseEvent) => {
                if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
                    setIsOpen(false);
                }
            };

            if (isOpen) {
                document.addEventListener('mousedown', handleClickOutside);
            }

            return () => {
                document.removeEventListener('mousedown', handleClickOutside);
            };
        }, [isOpen]);

        const formatDate = (date: Date | null) => {
            if (!date) return '';
            return date.toLocaleDateString('en-US', {
                year: 'numeric',
                month: 'short',
                day: 'numeric',
            });
        };

        return (
            <div ref={containerRef} className="relative">
                <input
                    ref={ref}
                    type="text"
                    readOnly
                    value={formatDate(value || null)}
                    placeholder={placeholder}
                    onClick={() => setIsOpen(!isOpen)}
                    className={cn(
                        'w-full px-3 py-2',
                        'rounded-lg text-sm',
                        'bg-[rgb(var(--n-panel-alt))]',
                        'border border-[rgb(var(--n-border))]/50',
                        'text-[rgb(var(--n-text-0))]',
                        'placeholder:text-[rgb(var(--n-muted))]',
                        'focus:outline-none focus:ring-2 focus:ring-[rgb(var(--n-accent))]/30 focus:border-[rgb(var(--n-accent))]/50',
                        'cursor-pointer',
                        className
                    )}
                    {...props}
                />

                {isOpen && (
                    <div className="absolute z-50 mt-2">
                        <DatePicker
                            selected={value}
                            onSelect={(date) => {
                                onChange?.(date);
                                setIsOpen(false);
                            }}
                        >
                            <DatePickerCalendar />
                        </DatePicker>
                    </div>
                )}
            </div>
        );
    }
);
DateInput.displayName = 'DateInput';
