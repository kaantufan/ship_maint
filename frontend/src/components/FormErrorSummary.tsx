import { useEffect, useRef } from 'react';
import { WarningCircle } from '@phosphor-icons/react';

interface FormErrorSummaryProps {
    title: string;
    errors: string[];
}

export default function FormErrorSummary({ title, errors }: FormErrorSummaryProps) {
    const summaryRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (errors.length > 0) summaryRef.current?.focus({ preventScroll: false });
    }, [errors]);

    if (errors.length === 0) return null;

    return (
        <div
            ref={summaryRef}
            role="alert"
            tabIndex={-1}
            className="card !border-n-crit/30 bg-n-crit/5 p-4 focus:outline-none focus:ring-2 focus:ring-n-crit/30"
        >
            <div className="flex items-start gap-3">
                <WarningCircle size={20} className="text-n-crit flex-shrink-0 mt-0.5" weight="fill" />
                <div>
                    <h2 className="text-sm font-semibold text-n-crit">{title}</h2>
                    <ul className="mt-2 list-disc pl-5 space-y-1 text-sm text-n-text-sub">
                        {errors.map((error, index) => <li key={`${error}-${index}`}>{error}</li>)}
                    </ul>
                </div>
            </div>
        </div>
    );
}
