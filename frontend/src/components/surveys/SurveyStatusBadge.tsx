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
        color: 'bg-n-accent/10 text-n-accent border-n-accent/20',
    },
    DUE_SOON: {
        label: 'Due Soon',
        color: 'bg-n-warn/10 text-n-warn border-n-warn/20',
    },
    OVERDUE: {
        label: 'Overdue',
        color: 'bg-n-crit/10 text-n-crit border-n-crit/20',
    },
    IN_PROGRESS: {
        label: 'In Progress',
        color: 'bg-n-accent/10 text-n-accent border-n-accent/20',
    },
    COMPLETED: {
        label: 'Completed',
        color: 'bg-n-ok/10 text-n-ok border-n-ok/20',
    },
    POSTPONED: {
        label: 'Postponed',
        color: 'bg-n-muted/10 text-n-muted border-n-muted/20',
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
