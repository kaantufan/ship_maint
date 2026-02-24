import { ReactNode } from 'react';
import { motion, HTMLMotionProps } from 'framer-motion';

type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'ghost' | 'success';

interface AnimatedButtonProps extends Omit<HTMLMotionProps<'button'>, 'type'> {
    children: ReactNode;
    variant?: ButtonVariant;
    className?: string;
    type?: 'button' | 'submit' | 'reset';
}

export function AnimatedButton({
    children,
    variant = 'primary',
    className = '',
    type = 'button',
    ...props
}: AnimatedButtonProps) {
    const variantClass = `btn-${variant}`;

    return (
        <motion.button
            type={type}
            className={`${variantClass} ${className}`}
            whileTap={{ scale: 0.96 }}
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.2, ease: [0.25, 0.46, 0.45, 0.94] }}
            {...props}
        >
            {children}
        </motion.button>
    );
}

export default AnimatedButton;
