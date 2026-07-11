import * as React from 'react';
import { cn } from '../../lib/utils';

/**
 * Neryth 4.0 Slider Component
 * Range slider with dual handles support
 */

export interface SliderProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'onChange' | 'value' | 'defaultValue'> {
    value?: number | [number, number];
    defaultValue?: number | [number, number];
    onChange?: (value: number | [number, number]) => void;
    min?: number;
    max?: number;
    step?: number;
    disabled?: boolean;
    showTooltip?: boolean;
    label?: string;
    formatValue?: (value: number) => string;
}

export const Slider = React.forwardRef<HTMLDivElement, SliderProps>(
    (
        {
            value: controlledValue,
            defaultValue = 0,
            onChange,
            min = 0,
            max = 100,
            step = 1,
            disabled = false,
            showTooltip = false,
            label,
            formatValue = (v) => String(v),
            className,
            ...props
        },
        ref
    ) => {
        const [internalValue, setInternalValue] = React.useState(defaultValue);
        const value = controlledValue !== undefined ? controlledValue : internalValue;
        const isRange = Array.isArray(value);

        const trackRef = React.useRef<HTMLDivElement>(null);
        const [isDragging, setIsDragging] = React.useState<number | null>(null);
        const [showTooltipIndex, setShowTooltipIndex] = React.useState<number | null>(null);

        const getPercentage = (val: number) => {
            return ((val - min) / (max - min)) * 100;
        };

        const getValueFromPercentage = React.useCallback((percentage: number) => {
            const rawValue = min + (percentage / 100) * (max - min);
            const steppedValue = Math.round(rawValue / step) * step;
            return Math.min(Math.max(steppedValue, min), max);
        }, [min, max, step]);

        const handleTrackClick = (e: React.MouseEvent<HTMLDivElement>) => {
            if (disabled || !trackRef.current) return;

            const rect = trackRef.current.getBoundingClientRect();
            const percentage = ((e.clientX - rect.left) / rect.width) * 100;
            const newValue = getValueFromPercentage(percentage);

            if (isRange) {
                const [val1, val2] = value as [number, number];
                const closerToFirst = Math.abs(newValue - val1) < Math.abs(newValue - val2);
                const newRange: [number, number] = closerToFirst
                    ? [newValue, val2]
                    : [val1, newValue];
                setInternalValue(newRange);
                onChange?.(newRange);
            } else {
                setInternalValue(newValue);
                onChange?.(newValue);
            }
        };

        const handleMouseDown = (index: number) => (e: React.MouseEvent) => {
            e.stopPropagation();
            if (disabled) return;
            setIsDragging(index);
            setShowTooltipIndex(index);
        };

        React.useEffect(() => {
            if (isDragging === null) return;

            const handleMouseMove = (e: MouseEvent) => {
                if (!trackRef.current) return;

                const rect = trackRef.current.getBoundingClientRect();
                const percentage = ((e.clientX - rect.left) / rect.width) * 100;
                const newValue = getValueFromPercentage(percentage);

                if (isRange) {
                    const range = value as [number, number];
                    const newRange: [number, number] = [...range] as [number, number];
                    newRange[isDragging] = newValue;

                    if (isDragging === 0 && newValue > range[1]) {
                        newRange[0] = range[1];
                    } else if (isDragging === 1 && newValue < range[0]) {
                        newRange[1] = range[0];
                    }

                    setInternalValue(newRange);
                    onChange?.(newRange);
                } else {
                    setInternalValue(newValue);
                    onChange?.(newValue);
                }
            };

            const handleMouseUp = () => {
                setIsDragging(null);
                setTimeout(() => setShowTooltipIndex(null), 200);
            };

            document.addEventListener('mousemove', handleMouseMove);
            document.addEventListener('mouseup', handleMouseUp);

            return () => {
                document.removeEventListener('mousemove', handleMouseMove);
                document.removeEventListener('mouseup', handleMouseUp);
            };
        }, [isDragging, value, isRange, onChange, getValueFromPercentage]);

        const values = isRange ? (value as [number, number]) : [value as number];

        return (
            <div ref={ref} className={cn('w-full', className)} {...props}>
                {label && (
                    <div className="flex justify-between items-center mb-2">
                        <span className="text-sm font-medium text-[rgb(var(--n-text-0))]">
                            {label}
                        </span>
                        <span className="text-sm text-[rgb(var(--n-muted))]">
                            {isRange
                                ? `${formatValue(values[0])} - ${formatValue(values[1])}`
                                : formatValue(values[0])}
                        </span>
                    </div>
                )}

                <div
                    ref={trackRef}
                    onClick={handleTrackClick}
                    className={cn(
                        'relative h-2 rounded-full cursor-pointer',
                        'bg-[rgb(var(--n-panel-alt))]',
                        disabled && 'cursor-not-allowed opacity-50'
                    )}
                >
                    {/* Filled track */}
                    <div
                        className="absolute h-full rounded-full bg-[rgb(var(--n-accent))]"
                        style={{
                            left: `${getPercentage(values[0])}%`,
                            width: isRange
                                ? `${getPercentage(values[1]) - getPercentage(values[0])}%`
                                : `${getPercentage(values[0])}%`,
                        }}
                    />

                    {/* Handles */}
                    {values.map((val, index) => (
                        <div
                            key={index}
                            onMouseDown={handleMouseDown(index)}
                            onMouseEnter={() => showTooltip && setShowTooltipIndex(index)}
                            onMouseLeave={() => !isDragging && setShowTooltipIndex(null)}
                            className={cn(
                                'absolute top-1/2 -translate-y-1/2 -translate-x-1/2',
                                'w-5 h-5 rounded-full',
                                'bg-white border-2 border-[rgb(var(--n-accent))]',
                                'shadow-md cursor-grab active:cursor-grabbing',
                                'transition-transform hover:scale-110',
                                disabled && 'cursor-not-allowed'
                            )}
                            style={{ left: `${getPercentage(val)}%` }}
                        >
                            {/* Tooltip */}
                            {showTooltip && showTooltipIndex === index && (
                                <div className="absolute -top-10 left-1/2 -translate-x-1/2">
                                    <div
                                        className={cn(
                                            'px-2 py-1 rounded-lg',
                                            'bg-[rgb(var(--n-panel))]',
                                            'border border-[rgb(var(--n-border))]/50',
                                            'shadow-dropdown',
                                            'text-xs font-medium text-[rgb(var(--n-text-0))]',
                                            'whitespace-nowrap'
                                        )}
                                    >
                                        {formatValue(val)}
                                    </div>
                                </div>
                            )}
                        </div>
                    ))}
                </div>
            </div>
        );
    }
);
Slider.displayName = 'Slider';
