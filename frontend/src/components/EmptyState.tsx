import type { Icon as IconType } from "@phosphor-icons/react";
import { Tray as Inbox } from "@phosphor-icons/react";

/**
 * EmptyState — 4-tier shared component (Audit S2-T18).
 * Tier 1: icon (illustration placeholder)
 * Tier 2: title (single-line)
 * Tier 3: description (1-2 sentences, max-w-sm)
 * Tier 4: action (primary CTA) + secondaryLink (e.g. template library link)
 */
interface EmptyStateProps {
    icon?: IconType;
    title: string;
    headingLevel?: 2 | 3;
    description?: string;
    action?: {
        label: string;
        onClick: () => void;
    };
    secondaryLink?: {
        label: string;
        onClick?: () => void;
        href?: string;
    };
}

export default function EmptyState({
    icon: Icon = Inbox,
    title,
    headingLevel = 3,
    description,
    action,
    secondaryLink,
}: EmptyStateProps) {
    const headingClassName = "text-base font-semibold text-n-text mb-1";

    return (
        <div className="flex flex-col items-center justify-center py-16 px-4">
            <div className="p-4 rounded-lg bg-n-panel-alt mb-4">
                <Icon size={40} className="text-n-muted/40" weight="light" />
            </div>
            {headingLevel === 2
                ? <h2 className={headingClassName}>{title}</h2>
                : <h3 className={headingClassName}>{title}</h3>}
            {description && (
                <p className="text-sm text-n-muted text-center max-w-sm">{description}</p>
            )}
            {action && (
                <button
                    onClick={action.onClick}
                    className="mt-4 btn-primary text-sm"
                >
                    {action.label}
                </button>
            )}
            {secondaryLink && (
                secondaryLink.href ? (
                    <a
                        href={secondaryLink.href}
                        className="mt-2 text-xs text-n-accent hover:text-n-accent-light underline-offset-2 hover:underline transition-colors"
                    >
                        {secondaryLink.label}
                    </a>
                ) : (
                    <button
                        onClick={secondaryLink.onClick}
                        className="mt-2 text-xs text-n-accent hover:text-n-accent-light underline-offset-2 hover:underline transition-colors"
                    >
                        {secondaryLink.label}
                    </button>
                )
            )}
        </div>
    );
}
