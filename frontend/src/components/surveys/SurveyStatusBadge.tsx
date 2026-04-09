import { cn } from '../../lib/utils';

// SurveyStatus enum (mirrored from Prisma)
export enum SurveyStatus {
    SCHEDULED = 'SCHEDULED',
    DUE_SOON = 'DUE_SOON',
    OVERDUE = 'OVERDUE',
    IN_PROGRESS = 'IN_PROGRESS',
    COMPLETED = 'COMPLETED',
    POSTPONED = 'POSTPONED',
}

interface SurveyStatusBadgeProps {
    status: SurveyStatus;
    className?: string;
}

const statusConfig: Record<SurveyStatus, { label: string; color: string }> = {
    SCHEDULED: {
        label: 'Scheduled',
        color: 'bg-blue-500/10 text-blue-500 border-blue-500/20',
    },
    DUE_SOON: {
        label: 'Due Soon',
        color: 'bg-yellow-500/10 text-yellow-500 border-yellow-500/20',
    },
    OVERDUE: {
        label: 'Overdue',
        color: 'bg-red-500/10 text-red-500 border-red-500/20',
    },
    IN_PROGRESS: {
        label: 'In Progress',
        color: 'bg-purple-500/10 text-purple-500 border-purple-500/20',
    },
    COMPLETED: {
        label: 'Completed',
        color: 'bg-green-500/10 text-green-500 border-green-500/20',
    },
    POSTPONED: {
        label: 'Postponed',
        color: 'bg-gray-500/10 text-gray-500 border-gray-500/20',
    },
};

export function SurveyStatusBadge({ status, className }: SurveyStatusBadgeProps) {
    const config = statusConfig[status] || statusConfig.SCHEDULED;

    return (
        <span
            className={cn(
                'inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium border',
                config.color,
                className
            )}
        >
            {config.label}
        </span>
    );
}
