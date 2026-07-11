import * as React from 'react';
import { cn } from '../../lib/utils';

/**
 * Neryth 4.0 Switch Component
 * Toggle switch with animations and accessibility
 */

export interface SwitchProps extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'onChange'> {
    checked?: boolean;
    defaultChecked?: boolean;
    onCheckedChange?: (checked: boolean) => void;
    size?: 'sm' | 'md' | 'lg';
    label?: string;
    description?: string;
}

const sizeStyles = {
    sm: {
        track: 'w-8 h-4',
        thumb: 'w-3 h-3',
        translate: 'translate-x-4',
    },
    md: {
        track: 'w-11 h-6',
        thumb: 'w-5 h-5',
        translate: 'translate-x-5',
    },
    lg: {
        track: 'w-14 h-7',
        thumb: 'w-6 h-6',
        translate: 'translate-x-7',
    },
};

export const Switch = React.forwardRef<HTMLButtonElement, SwitchProps>(
    (
        {
            checked: controlledChecked,
            defaultChecked = false,
            onCheckedChange,
            size = 'md',
            label,
            description,
            disabled,
            className,
            id,
            ...props
        },
        ref
    ) => {
        const generatedId = React.useId();
        const [internalChecked, setInternalChecked] = React.useState(defaultChecked);
        const isChecked = controlledChecked !== undefined ? controlledChecked : internalChecked;
        const switchId = id || generatedId;

        const handleToggle = () => {
            if (disabled) return;
            const newValue = !isChecked;
            if (controlledChecked === undefined) {
                setInternalChecked(newValue);
            }
            onCheckedChange?.(newValue);
        };

        const handleKeyDown = (e: React.KeyboardEvent) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                handleToggle();
            }
        };

        const styles = sizeStyles[size];

        const switchElement = (
            <button
                ref={ref}
                type="button"
                role="switch"
                aria-checked={isChecked}
                aria-labelledby={label ? `${switchId}-label` : undefined}
                aria-describedby={description ? `${switchId}-description` : undefined}
                disabled={disabled}
                onClick={handleToggle}
                onKeyDown={handleKeyDown}
                className={cn(
                    'relative inline-flex items-center rounded-full',
                    'transition-colors duration-200 ease-in-out',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[rgb(var(--n-accent))]/50 focus-visible:ring-offset-2 focus-visible:ring-offset-[rgb(var(--n-bg-0))]',
                    styles.track,
                    isChecked
                        ? 'bg-[rgb(var(--n-accent))]'
                        : 'bg-[rgb(var(--n-panel-alt))]',
                    disabled && 'opacity-50 cursor-not-allowed',
                    className
                )}
                {...props}
            >
                <span
                    className={cn(
                        'inline-block rounded-full bg-white',
                        'transition-transform duration-200 ease-in-out',
                        'shadow-sm',
                        styles.thumb,
                        isChecked ? styles.translate : 'translate-x-0.5'
                    )}
                />
            </button>
        );

        if (!label && !description) {
            return switchElement;
        }

        return (
            <div className="flex items-start gap-3">
                {switchElement}
                <div className="flex flex-col">
                    {label && (
                        <label
                            id={`${switchId}-label`}
                            htmlFor={switchId}
                            className="text-sm font-medium text-[rgb(var(--n-text-0))] cursor-pointer select-none"
                        >
                            {label}
                        </label>
                    )}
                    {description && (
                        <p
                            id={`${switchId}-description`}
                            className="text-xs text-[rgb(var(--n-muted))]"
                        >
                            {description}
                        </p>
                    )}
                </div>
            </div>
        );
    }
);
Switch.displayName = 'Switch';
