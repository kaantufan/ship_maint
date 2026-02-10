import { useState, useRef, useEffect } from 'react';
import { Lightbulb } from 'lucide-react';
import { AnimatePresence, motion } from 'framer-motion';

interface HintButtonProps {
    hint: string;
}

export default function HintButton({ hint }: HintButtonProps) {
    const [isOpen, setIsOpen] = useState(false);
    const ref = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!isOpen) return;
        const handler = (e: MouseEvent) => {
            if (ref.current && !ref.current.contains(e.target as Node)) {
                setIsOpen(false);
            }
        };
        document.addEventListener('mousedown', handler);
        return () => document.removeEventListener('mousedown', handler);
    }, [isOpen]);

    return (
        <div ref={ref} className="relative inline-flex">
            <button
                onClick={() => setIsOpen((o) => !o)}
                className={`p-1 rounded-md transition-colors ${
                    isOpen
                        ? 'text-amber-500 bg-amber-50 dark:bg-amber-500/10'
                        : 'text-stone-300 dark:text-stone-600 hover:text-amber-400 dark:hover:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-500/10'
                }`}
                title="İpucu"
                type="button"
            >
                <Lightbulb size={15} />
            </button>

            <AnimatePresence>
                {isOpen && (
                    <motion.div
                        initial={{ opacity: 0, scale: 0.95, y: -4 }}
                        animate={{ opacity: 1, scale: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.95, y: -4 }}
                        transition={{ duration: 0.15 }}
                        className="absolute z-50 top-full mt-1.5 left-0 w-72 p-3 rounded-xl shadow-lg border border-amber-200 dark:border-amber-500/20 bg-amber-50 dark:bg-zinc-800 text-[13px] leading-relaxed text-stone-700 dark:text-stone-300"
                    >
                        <div className="flex gap-2">
                            <Lightbulb size={14} className="text-amber-500 flex-shrink-0 mt-0.5" />
                            <span>{hint}</span>
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    );
}
