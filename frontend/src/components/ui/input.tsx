import * as React from 'react';
import { cn } from '../../lib/utils';

/**
 * Neryth 4.0 Input System
 * Ultra-premium form controls with focus effects
 */

// ============================================
// INPUT COMPONENT
// ============================================

export interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {
    error?: boolean;
    helperText?: string;
}

const Input = React.forwardRef<HTMLInputElement, InputProps>(
    ({ className, type, error, helperText, ...props }, ref) => {
        return (
            <div className="w-full">
                <input
                    type={type}
                    className={cn(
                        // Base
                        'flex h-11 w-full rounded-lg',
                        'bg-[rgb(var(--n-panel-alt))]',
                        'px-3 py-2 text-sm',
                        
                        // Border
                        'border border-[rgb(var(--n-border))]/50',
                        'focus:border-[rgb(var(--n-accent))]/50',
                        
                        // Ring
                        'ring-offset-0',
                        'focus:outline-none focus:ring-2 focus:ring-[rgb(var(--n-accent))]/20',
                        
                        // Placeholder
                        'placeholder:text-[rgb(var(--n-muted))]',
                        
                        // Text
                        'text-[rgb(var(--n-text-0))]',
                        
                        // Transitions
                        'transition-all duration-200 ease-cinematic',
                        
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
                    ref={ref}
                    {...props}
                />
                {helperText && (
                    <p className={cn(
                        'mt-1.5 text-xs',
                        error ? 'text-[rgb(var(--n-crit))]' : 'text-[rgb(var(--n-muted))]'
                    )}>
                        {helperText}
                    </p>
                )}
            </div>
        );
    }
);

Input.displayName = 'Input';

// ============================================
// LABEL COMPONENT
// ============================================

export interface LabelProps extends React.LabelHTMLAttributes<HTMLLabelElement> {
    required?: boolean;
}

const Label = React.forwardRef<HTMLLabelElement, LabelProps>(
    ({ className, children, required, ...props }, ref) => (
        <label
            ref={ref}
            className={cn(
                'text-xs font-medium tracking-wide',
                'text-[rgb(var(--n-text-1))]',
                'mb-1.5 block',
                className
            )}
            {...props}
        >
            {children}
            {required && <span className="text-[rgb(var(--n-crit))] ml-0.5">*</span>}
        </label>
    )
);

Label.displayName = 'Label';

// ============================================
// TEXTAREA COMPONENT
// ============================================

export interface TextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
    error?: boolean;
    helperText?: string;
}

const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(
    ({ className, error, helperText, ...props }, ref) => {
        return (
            <div className="w-full">
                <textarea
                    className={cn(
                        // Base
                        'flex min-h-[80px] w-full rounded-lg',
                        'bg-[rgb(var(--n-panel-alt))]',
                        'px-3 py-2 text-sm',
                        
                        // Border
                        'border border-[rgb(var(--n-border))]/50',
                        'focus:border-[rgb(var(--n-accent))]/50',
                        
                        // Ring
                        'ring-offset-0',
                        'focus:outline-none focus:ring-2 focus:ring-[rgb(var(--n-accent))]/20',
                        
                        // Placeholder
                        'placeholder:text-[rgb(var(--n-muted))]',
                        
                        // Text
                        'text-[rgb(var(--n-text-0))]',
                        
                        // Resize
                        'resize-y',
                        
                        // Transitions
                        'transition-all duration-200 ease-cinematic',
                        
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
                    ref={ref}
                    {...props}
                />
                {helperText && (
                    <p className={cn(
                        'mt-1.5 text-xs',
                        error ? 'text-[rgb(var(--n-crit))]' : 'text-[rgb(var(--n-muted))]'
                    )}>
                        {helperText}
                    </p>
                )}
            </div>
        );
    }
);

Textarea.displayName = 'Textarea';

// ============================================
// SELECT COMPONENT (Native styled)
// ============================================

export interface SelectProps extends React.SelectHTMLAttributes<HTMLSelectElement> {
    error?: boolean;
    helperText?: string;
}

const Select = React.forwardRef<HTMLSelectElement, SelectProps>(
    ({ className, children, error, helperText, ...props }, ref) => {
        return (
            <div className="w-full">
                <div className="relative">
                    <select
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
                            'transition-all duration-200 ease-cinematic',
                            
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
                        ref={ref}
                        {...props}
                    >
                        {children}
                    </select>
                    {/* Chevron icon */}
                    <svg
                        className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[rgb(var(--n-muted))] pointer-events-none"
                        fill="none"
                        viewBox="0 0 24 24"
                        stroke="currentColor"
                    >
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                    </svg>
                </div>
                {helperText && (
                    <p className={cn(
                        'mt-1.5 text-xs',
                        error ? 'text-[rgb(var(--n-crit))]' : 'text-[rgb(var(--n-muted))]'
                    )}>
                        {helperText}
                    </p>
                )}
            </div>
        );
    }
);

Select.displayName = 'Select';

export { Input, Label, Textarea, Select };
