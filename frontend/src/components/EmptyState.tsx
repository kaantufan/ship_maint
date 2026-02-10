import { LucideIcon, Inbox } from 'lucide-react';

interface EmptyStateProps {
    icon?: LucideIcon;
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
            <div className="p-4 rounded-xl bg-stone-100 dark:bg-zinc-800 mb-4">
                <Icon size={40} className="text-stone-300 dark:text-zinc-600" strokeWidth={1.2} />
            </div>
            <h3 className="text-base font-semibold text-stone-900 dark:text-zinc-100 mb-1">{title}</h3>
            {description && (
                <p className="text-sm text-stone-500 dark:text-zinc-400 text-center max-w-sm">{description}</p>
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
