import * as React from 'react';
import { cn } from '../../lib/utils';

/**
 * Neryth 4.0 Progress Component
 * Linear and circular progress indicators
 */

export interface ProgressProps extends React.HTMLAttributes<HTMLDivElement> {
    value?: number;
    max?: number;
    size?: 'sm' | 'md' | 'lg';
    variant?: 'default' | 'success' | 'warning' | 'error';
    indeterminate?: boolean;
    showValue?: boolean;
    label?: string;
}

const sizeStyles = {
    sm: 'h-1',
    md: 'h-2',
    lg: 'h-3',
};

const variantStyles = {
    default: 'bg-[rgb(var(--n-accent))]',
    success: 'bg-[rgb(var(--n-ok))]',
    warning: 'bg-[rgb(var(--n-warn))]',
    error: 'bg-[rgb(var(--n-crit))]',
};

export const Progress = React.forwardRef<HTMLDivElement, ProgressProps>(
    (
        {
            value = 0,
            max = 100,
            size = 'md',
            variant = 'default',
            indeterminate = false,
            showValue = false,
            label,
            className,
            ...props
        },
        ref
    ) => {
        const percentage = Math.min(Math.max((value / max) * 100, 0), 100);

        return (
            <div ref={ref} className={cn('w-full', className)} {...props}>
                {(label || showValue) && (
                    <div className="flex justify-between items-center mb-1.5">
                        {label && (
                            <span className="text-sm text-[rgb(var(--n-text-1))]">
                                {label}
                            </span>
                        )}
                        {showValue && (
                            <span className="text-sm font-medium text-[rgb(var(--n-muted))]">
                                {Math.round(percentage)}%
                            </span>
                        )}
                    </div>
                )}
                <div
                    className={cn(
                        'w-full rounded-full overflow-hidden',
                        'bg-[rgb(var(--n-panel-alt))]',
                        sizeStyles[size]
                    )}
                >
                    <div
                        className={cn(
                            'h-full rounded-full transition-all duration-500 ease-out',
                            variantStyles[variant],
                            indeterminate && 'animate-progress-indeterminate'
                        )}
                        style={{
                            width: indeterminate ? '50%' : `${percentage}%`,
                        }}
                    />
                </div>
            </div>
        );
    }
);
Progress.displayName = 'Progress';

export interface CircularProgressProps extends React.SVGAttributes<SVGSVGElement> {
    value?: number;
    max?: number;
    size?: number;
    strokeWidth?: number;
    variant?: 'default' | 'success' | 'warning' | 'error';
    showValue?: boolean;
    indeterminate?: boolean;
}

export const CircularProgress = React.forwardRef<SVGSVGElement, CircularProgressProps>(
    (
        {
            value = 0,
            max = 100,
            size = 48,
            strokeWidth = 4,
            variant = 'default',
            showValue = false,
            indeterminate = false,
            className,
            ...props
        },
        ref
    ) => {
        const radius = (size - strokeWidth) / 2;
        const circumference = radius * 2 * Math.PI;
        const percentage = Math.min(Math.max((value / max) * 100, 0), 100);
        const strokeDashoffset = circumference - (percentage / 100) * circumference;

        const variantStyles = {
            default: 'text-[rgb(var(--n-accent))]',
            success: 'text-[rgb(var(--n-ok))]',
            warning: 'text-[rgb(var(--n-warn))]',
            error: 'text-[rgb(var(--n-crit))]',
        };

        return (
            <div className="relative inline-flex items-center justify-center">
                <svg
                    ref={ref}
                    width={size}
                    height={size}
                    className={cn('transform -rotate-90', className)}
                    {...props}
                >
                    {/* Background circle */}
                    <circle
                        cx={size / 2}
                        cy={size / 2}
                        r={radius}
                        fill="none"
                        stroke="rgb(var(--n-panel-alt))"
                        strokeWidth={strokeWidth}
                    />
                    {/* Progress circle */}
                    <circle
                        cx={size / 2}
                        cy={size / 2}
                        r={radius}
                        fill="none"
                        stroke="currentColor"
                        strokeWidth={strokeWidth}
                        strokeLinecap="round"
                        className={cn(
                            variantStyles[variant],
                            indeterminate && 'animate-circular-progress'
                        )}
                        strokeDasharray={circumference}
                        strokeDashoffset={indeterminate ? circumference * 0.25 : strokeDashoffset}
                        style={{
                            transformOrigin: 'center',
                        }}
                    />
                </svg>
                {showValue && (
                    <span className="absolute text-sm font-semibold text-[rgb(var(--n-text-0))]">
                        {Math.round(percentage)}%
                    </span>
                )}
            </div>
        );
    }
);
CircularProgress.displayName = 'CircularProgress';

export interface StepperProps extends React.HTMLAttributes<HTMLDivElement> {
    steps: Array<{ label: string; description?: string }>;
    currentStep: number;
    orientation?: 'horizontal' | 'vertical';
}

export function Stepper({
    steps,
    currentStep,
    orientation = 'horizontal',
    className,
    ...props
}: StepperProps) {
    const isHorizontal = orientation === 'horizontal';

    return (
        <div
            className={cn(
                isHorizontal ? 'flex justify-between' : 'flex flex-col',
                className
            )}
            {...props}
        >
            {steps.map((step, index) => {
                const isCompleted = index < currentStep;
                const isCurrent = index === currentStep;
                const isPending = index > currentStep;

                return (
                    <div
                        key={index}
                        className={cn(
                            'flex items-center',
                            isHorizontal ? 'flex-col flex-1' : 'flex-row gap-4',
                            index !== steps.length - 1 && !isHorizontal && 'mb-4'
                        )}
                    >
                        {/* Step circle */}
                        <div
                            className={cn(
                                'flex items-center justify-center rounded-full',
                                'w-8 h-8 text-sm font-semibold',
                                'transition-colors duration-200',
                                isCompleted && 'bg-[rgb(var(--n-ok))] text-white',
                                isCurrent && 'bg-[rgb(var(--n-accent))] text-[rgb(var(--n-on-accent))] ring-4 ring-[rgb(var(--n-accent))]/20',
                                isPending && 'bg-[rgb(var(--n-panel-alt))] text-[rgb(var(--n-muted))]'
                            )}
                        >
                            {isCompleted ? (
                                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                                </svg>
                            ) : (
                                index + 1
                            )}
                        </div>

                        {/* Label */}
                        <div
                            className={cn(
                                isHorizontal ? 'mt-2 text-center' : 'flex-1'
                            )}
                        >
                            <p
                                className={cn(
                                    'text-sm font-medium',
                                    isCompleted && 'text-[rgb(var(--n-text-0))]',
                                    isCurrent && 'text-[rgb(var(--n-text-0))]',
                                    isPending && 'text-[rgb(var(--n-muted))]'
                                )}
                            >
                                {step.label}
                            </p>
                            {step.description && (
                                <p className="text-xs text-[rgb(var(--n-muted))] mt-0.5">
                                    {step.description}
                                </p>
                            )}
                        </div>

                        {/* Connector line (horizontal only) */}
                        {isHorizontal && index < steps.length - 1 && (
                            <div
                                className={cn(
                                    'absolute h-0.5 w-full top-4 left-1/2 -z-10',
                                    isCompleted ? 'bg-[rgb(var(--n-ok))]' : 'bg-[rgb(var(--n-border))]/50'
                                )}
                                style={{
                                    width: `calc(100% - ${steps.length > 1 ? '2rem' : '0'})`,
                                    left: `calc(${(index / (steps.length - 1)) * 100}% + 1rem)`,
                                }}
                            />
                        )}

                        {/* Connector line (vertical only) */}
                        {!isHorizontal && index < steps.length - 1 && (
                            <div
                                className={cn(
                                    'absolute w-0.5 h-4 left-4 -bottom-4',
                                    isCompleted ? 'bg-[rgb(var(--n-ok))]' : 'bg-[rgb(var(--n-border))]/50'
                                )}
                            />
                        )}
                    </div>
                );
            })}
        </div>
    );
}
