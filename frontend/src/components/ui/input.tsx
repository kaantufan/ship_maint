import * as React from 'react';
import { cn } from '../../lib/utils';

/**
 * Neryth Input System
 * Thin wrappers over the shared .input / .select / .label classes in index.css
 * (control fill, 1px line, 2px accent focus ring, 16px text on phones).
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
                    aria-invalid={error || undefined}
                    className={cn('input', className)}
                    ref={ref}
                    {...props}
                />
                {helperText && (
                    <p className={cn(
                        'mt-1.5 text-xs',
                        error ? 'text-[rgb(var(--n-crit-text))]' : 'text-[rgb(var(--n-muted))]'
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
            className={cn('label', className)}
            {...props}
        >
            {children}
            {required && <span className="text-[rgb(var(--n-crit-text))] ml-0.5">*</span>}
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
                    aria-invalid={error || undefined}
                    className={cn('input', className)}
                    ref={ref}
                    {...props}
                />
                {helperText && (
                    <p className={cn(
                        'mt-1.5 text-xs',
                        error ? 'text-[rgb(var(--n-crit-text))]' : 'text-[rgb(var(--n-muted))]'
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
                        aria-invalid={error || undefined}
                        className={cn('select appearance-none !pr-9', className)}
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
                        error ? 'text-[rgb(var(--n-crit-text))]' : 'text-[rgb(var(--n-muted))]'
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
