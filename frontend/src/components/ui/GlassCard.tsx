import { ReactNode, HTMLAttributes } from 'react';

interface GlassCardProps extends HTMLAttributes<HTMLDivElement> {
    children: ReactNode;
    className?: string;
    interactive?: boolean;
    elevated?: boolean;
    accentLeft?: boolean;
    warnAccent?: boolean;
}

export function GlassCard({
    children,
    className = '',
    interactive = false,
    elevated = false,
    accentLeft = false,
    warnAccent = false,
    ...props
}: GlassCardProps) {
    let classes = elevated ? 'card-elevated' : 'card';
    if (interactive) classes += ' card-interactive';
    if (accentLeft) classes += ' card-accent';
    if (warnAccent) classes += ' card-accent-warn';

    return (
        <div
            className={`${classes} ${className}`}
            {...props}
        >
            {children}
        </div>
    );
}

export default GlassCard;
