/**
 * Simple Select component using native select element
 */
import * as React from 'react';
import { CaretDown as ChevronDown } from '@phosphor-icons/react';
import { cn } from '../../lib/utils';

export interface SelectProps extends React.SelectHTMLAttributes<HTMLSelectElement> {
    label?: string;
    error?: string;
    helperText?: string;
}

export const Select = React.forwardRef<HTMLSelectElement, SelectProps>(
    ({ className, children, label, error, helperText, ...props }, ref) => {
        return (
            <div className="w-full">
                {label && (
                    <label className="block text-xs font-medium text-[rgb(var(--n-text-1))] mb-1.5">
                        {label}
                        {props.required && <span className="text-[rgb(var(--n-crit))] ml-0.5">*</span>}
                    </label>
                )}
                <div className="relative">
                    <select
                        ref={ref}
                        className={cn(
                            // Base
                            'flex h-10 w-full appearance-none rounded-lg',
                            'bg-[rgb(var(--n-panel-alt))]',
                            'pl-3 pr-10 py-2 text-sm',
                            
                            // Border
                            'border border-[rgb(var(--n-border))]/50',
                            'focus:border-[rgb(var(--n-accent))]/50',
                            
                            // Ring
                            'ring-offset-0',
                            'focus:outline-none focus:ring-2 focus:ring-[rgb(var(--n-accent))]/20',
                            
                            // Text
                            'text-[rgb(var(--n-text-0))]',
                            
                            // Transitions
                            'transition-all duration-200',
                            
                            // Error state
                            error && [
                                'border-[rgb(var(--n-crit))]/50',
                                'focus:border-[rgb(var(--n-crit))]/50',
                                'focus:ring-[rgb(var(--n-crit))]/20',
                            ],
                            
                            // Disabled
                            'disabled:cursor-not-allowed disabled:opacity-50',
                            
                            className
                        )}
                        {...props}
                    >
                        {children}
                    </select>
                    <ChevronDown className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[rgb(var(--n-muted))] pointer-events-none" />
                </div>
                {(error || helperText) && (
                    <p className={cn(
                        'mt-1.5 text-xs',
                        error ? 'text-[rgb(var(--n-crit))]' : 'text-[rgb(var(--n-muted))]'
                    )}>
                        {error || helperText}
                    </p>
                )}
            </div>
        );
    }
);

Select.displayName = 'Select';

export interface SelectItemProps extends React.OptionHTMLAttributes<HTMLOptionElement> {}

export const SelectItem = React.forwardRef<HTMLOptionElement, SelectItemProps>(
    ({ className, children, ...props }, ref) => (
        <option ref={ref} className={cn('py-1', className)} {...props}>
            {children}
        </option>
    )
);

SelectItem.displayName = 'SelectItem';

// Content wrapper for consistency with Radix-style API
export const SelectContent = ({ children }: { children: React.ReactNode }) => <>{children}</>;
export const SelectTrigger = ({ children }: { children: React.ReactNode }) => <>{children}</>;
export const SelectValue = ({ children }: { children: React.ReactNode }) => <>{children}</>;
