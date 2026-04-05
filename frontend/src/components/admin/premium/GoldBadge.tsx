import { motion } from 'framer-motion';
import type { FC } from 'react';

interface GoldBadgeProps {
    children: React.ReactNode;
    variant?: 'solid' | 'outline' | 'subtle';
    size?: 'sm' | 'md';
    className?: string;
}

const variantStyles = {
    solid: 'bg-amber-500 text-zinc-950 border-amber-500',
    outline: 'bg-transparent text-amber-500 border-amber-500/50',
    subtle: 'bg-amber-500/10 text-amber-400 border-amber-500/20',
};

const sizeStyles = {
    sm: 'px-2 py-0.5 text-xs',
    md: 'px-3 py-1 text-sm',
};

const GoldBadge: FC<GoldBadgeProps> = ({
    children,
    variant = 'subtle',
    size = 'md',
    className = '',
}) => {
    return (
        <motion.span
            className={`
                inline-flex items-center justify-center
                font-medium rounded-full border
                ${variantStyles[variant]}
                ${sizeStyles[size]}
                ${className}
            `}
            initial={{ opacity: 0, scale: 0.9 }}
            animate={{ opacity: 1, scale: 1 }}
            whileHover={{ scale: 1.05 }}
            transition={{ duration: 0.2 }}
        >
            {variant === 'solid' && (
                <span className="w-1 h-1 rounded-full bg-zinc-950/30 mr-1.5" />
            )}
            {variant !== 'solid' && (
                <span className="w-1 h-1 rounded-full bg-amber-500 mr-1.5" />
            )}
            {children}
        </motion.span>
    );
};

export default GoldBadge;
export type { GoldBadgeProps };
