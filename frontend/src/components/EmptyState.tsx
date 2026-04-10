import type { Icon as IconType } from '@phosphor-icons/react';
import { Tray as Inbox } from '@phosphor-icons/react';

interface EmptyStateProps {
    icon?: IconType;
    title: string;
    description?: string;
    action?: {
        label: string;
        onClick: () => void;
    };
}

export default function EmptyState({ icon: Icon = Inbox, title, description, action }: EmptyStateProps) {
    return (
        <div className="flex flex-col items-center justify-center py-16 px-4">
            <div className="p-4 rounded-lg bg-n-panel-alt mb-4">
                <Icon size={40} className="text-n-muted/40" weight="light" />
            </div>
            <h3 className="text-base font-semibold text-n-text mb-1">{title}</h3>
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
        </div>
    );
}
