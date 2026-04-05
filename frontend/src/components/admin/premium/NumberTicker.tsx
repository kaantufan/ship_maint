import { useEffect, useRef, type FC } from 'react';
import { motion, useSpring, useInView } from 'framer-motion';

interface NumberTickerProps {
    value: number;
    duration?: number;
    decimals?: number;
    prefix?: string;
    suffix?: string;
    className?: string;
}

const NumberTicker: FC<NumberTickerProps> = ({
    value,
    duration = 1.5,
    decimals = 0,
    prefix = '',
    suffix = '',
    className = '',
}) => {
    const ref = useRef<HTMLSpanElement>(null);
    const motionValue = useSpring(0, {
        duration: duration * 1000,
        bounce: 0,
    });

    const isInView = useInView(ref, { once: true, margin: '-50px' });

    useEffect(() => {
        if (isInView) {
            motionValue.set(value);
        }
    }, [isInView, motionValue, value]);

    useEffect(() => {
        const unsubscribe = motionValue.on('change', (latest) => {
            if (ref.current) {
                ref.current.textContent = prefix + latest.toFixed(decimals) + suffix;
            }
        });
        return unsubscribe;
    }, [motionValue, decimals, prefix, suffix]);

    return (
        <motion.span
            ref={ref}
            className={className}
            initial={{ opacity: 0, y: 10 }}
            animate={isInView ? { opacity: 1, y: 0 } : { opacity: 0, y: 10 }}
            transition={{ duration: 0.3 }}
            aria-label={`Value: ${prefix}${value}${suffix}`}
        >
            {prefix}0{suffix}
        </motion.span>
    );
};

export default NumberTicker;
export type { NumberTickerProps };
