import { InputHTMLAttributes, forwardRef, useState, useId } from 'react';
import { motion, AnimatePresence } from 'framer-motion';

interface FormInputProps extends InputHTMLAttributes<HTMLInputElement> {
    label?: string;
    error?: string;
    hint?: string;
    icon?: React.ReactNode;
}

export const FormInput = forwardRef<HTMLInputElement, FormInputProps>(
    ({ label, error, hint, className = '', required, icon, id, ...props }, ref) => {
        const [isFocused, setIsFocused] = useState(false);
        const generatedId = useId();
        const inputId = id || generatedId;
        const errorId = `${inputId}-error`;

        return (
            <div className={`flex flex-col gap-1.5 ${className}`}>
                {label && (
                    <label htmlFor={inputId} className="text-sm font-medium text-n-text-sub flex items-center gap-1">
                        {label}
                        {required && <span className="text-n-accent">*</span>}
                    </label>
                )}

                <div className="relative">
                    {icon && (
                        <div className="absolute left-3 top-1/2 -translate-y-1/2 text-n-muted flex items-center justify-center">
                            {icon}
                        </div>
                    )}
                    <input
                        ref={ref}
                        id={inputId}
                        aria-invalid={!!error}
                        aria-describedby={error ? errorId : undefined}
                        className={`
                            w-full bg-n-panel-alt/50 border border-n-border/50 text-n-text rounded-xl
                            px-4 py-3 text-base outline-none transition-all duration-300 min-h-[44px]
                            placeholder:text-n-muted/50
                            focus:border-n-accent/50 focus:bg-n-panel-alt
                            ${error ? 'border-n-crit/50 focus:border-n-crit' : ''}
                            ${icon ? 'pl-10' : ''}
                        `}
                        onFocus={(e) => {
                            setIsFocused(true);
                            props.onFocus?.(e);
                        }}
                        onBlur={(e) => {
                            setIsFocused(false);
                            props.onBlur?.(e);
                        }}
                        {...props}
                    />

                    {/* Industrial Luxury Focus Line Glow Effect */}
                    <AnimatePresence>
                        {isFocused && !error && (
                            <motion.div
                                initial={{ scaleX: 0, opacity: 0 }}
                                animate={{ scaleX: 1, opacity: 1 }}
                                exit={{ scaleX: 0, opacity: 0 }}
                                transition={{ duration: 0.3, ease: [0.25, 0.46, 0.45, 0.94] }}
                                className="absolute bottom-0 left-2 right-2 h-[2px] rounded-t-sm"
                                style={{
                                    background: 'var(--n-accent)',
                                    boxShadow: '0 -2px 10px rgb(var(--n-accent) / 0.5)',
                                }}
                            />
                        )}
                        {isFocused && error && (
                            <motion.div
                                initial={{ scaleX: 0, opacity: 0 }}
                                animate={{ scaleX: 1, opacity: 1 }}
                                exit={{ scaleX: 0, opacity: 0 }}
                                transition={{ duration: 0.3, ease: [0.25, 0.46, 0.45, 0.94] }}
                                className="absolute bottom-0 left-2 right-2 h-[2px] rounded-t-sm"
                                style={{
                                    background: 'var(--n-crit)',
                                    boxShadow: '0 -2px 10px rgb(var(--n-crit) / 0.5)',
                                }}
                            />
                        )}
                    </AnimatePresence>
                </div>

                <AnimatePresence>
                    {(error || hint) && (
                        <motion.div
                            initial={{ opacity: 0, height: 0, y: -5 }}
                            animate={{ opacity: 1, height: 'auto', y: 0 }}
                            exit={{ opacity: 0, height: 0, y: -5 }}
                            transition={{ duration: 0.2 }}
                        >
                            {error ? (
                                <span id={errorId} className="text-xs text-n-crit font-medium" role="alert">{error}</span>
                            ) : (
                                <span className="text-xs text-n-muted/80">{hint}</span>
                            )}
                        </motion.div>
                    )}
                </AnimatePresence>
            </div>
        );
    }
);

FormInput.displayName = 'FormInput';
export default FormInput;
