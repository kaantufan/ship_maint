import { motion } from 'framer-motion';
import type { FC } from 'react';

interface SectionHeaderProps {
    title: string;
    subtitle?: string;
    action?: React.ReactNode;
    showAccent?: boolean;
    className?: string;
}

const SectionHeader: FC<SectionHeaderProps> = ({
    title,
    subtitle,
    action,
    showAccent = true,
    className = '',
}) => {
    return (
        <motion.div
            className={`flex items-start justify-between mb-6 ${className}`}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4 }}
        >
            <div className="relative">
                <div className="flex items-center gap-3">
                    {showAccent && (
                        <span className="w-2 h-2 rounded-full bg-amber-500 shadow-[0_0_8px_rgba(245,158,11,0.6)]" />
                    )}
                    <h2 className="text-lg font-semibold text-zinc-50">{title}</h2>
                </div>
                {subtitle && (
                    <p className="mt-1 text-sm text-zinc-400 ml-5">
                        {subtitle}
                    </p>
                )}
                {/* Gradient underline */}
                <div className="absolute -bottom-2 left-5 right-0 h-px bg-gradient-to-r from-amber-500/50 via-amber-500/20 to-transparent" />
            </div>
            {action && (
                <div className="flex-shrink-0">
                    {action}
                </div>
            )}
        </motion.div>
    );
};

export default SectionHeader;
export type { SectionHeaderProps };
