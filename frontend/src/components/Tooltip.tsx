import { useState, useRef, useEffect } from "react";

/**
 * Tooltip — CSS-only tooltip for icon-only buttons (Audit S2-T24).
 * Wraps any element; shows a small tooltip on hover/focus.
 * Recommended for buttons without visible text labels.
 */
interface TooltipProps {
    label: string;
    children: React.ReactElement;
    placement?: "top" | "bottom" | "left" | "right";
    delay?: number;
}

export default function Tooltip({ label, children, placement = "top", delay = 300 }: TooltipProps) {
    const [visible, setVisible] = useState(false);
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

    const show = () => {
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setVisible(true), delay);
    };
    const hide = () => {
        if (timer.current) clearTimeout(timer.current);
        setVisible(false);
    };

    useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

    const placementClass = {
        top: "bottom-full left-1/2 -translate-x-1/2 mb-1.5",
        bottom: "top-full left-1/2 -translate-x-1/2 mt-1.5",
        left: "right-full top-1/2 -translate-y-1/2 mr-1.5",
        right: "left-full top-1/2 -translate-y-1/2 ml-1.5",
    }[placement];

    return (
        <span
            className="relative inline-flex"
            onMouseEnter={show}
            onMouseLeave={hide}
            onFocus={show}
            onBlur={hide}
        >
            {children}
            {visible && (
                <span
                    role="tooltip"
                    className={`absolute z-50 ${placementClass} pointer-events-none px-2 py-1 rounded text-xs font-medium bg-n-text text-n-bg whitespace-nowrap shadow-lg`}
                >
                    {label}
                </span>
            )}
        </span>
    );
}
