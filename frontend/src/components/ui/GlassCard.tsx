import { ReactNode } from 'react';
import { motion, HTMLMotionProps } from 'framer-motion';

interface GlassCardProps extends HTMLMotionProps<'div'> {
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
        <motion.div
            className={`${classes} ${className}`}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4, ease: [0.25, 0.46, 0.45, 0.94] }}
            {...props}
        >
            {children}
        </motion.div>
    );
}

export default GlassCard;
