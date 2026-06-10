/**
 * StatusBadge — Neryth 3.1 Cinematic Status System
 * Icon + label badges with strong semantic color identity.
 */
import { useTranslation } from 'react-i18next';
import type { Icon as IconType } from '@phosphor-icons/react';
import {
    Warning as AlertTriangle, Clock, CheckCircle as CheckCircle2, XCircle,
    Circle, FileText, Prohibit as Ban, CircleNotch as Loader2, CalendarBlank as CalendarDays,
    PauseCircle, CaretUp as ChevronUp, Minus, CaretDown as ChevronDown, Wrench,
    ShieldWarning as ShieldAlert, Checks as CheckCheck, Timer as CalendarClock,
} from '@phosphor-icons/react';

/* ── Status type registry ─────────────────────────────────── */
interface BadgeSpec {
    label: string;
    icon: IconType;
    color: string;     /* text / icon */
    bg: string;        /* pill background */
    barColor?: string; /* optional left bar (urgent types) */
    pulse?: boolean;   /* animated ring for critical */
}

const STATUS_MAP: Record<string, BadgeSpec> = {
    /* ── Urgency / alert ── */
    OVERDUE: {
        label: 'Overdue',
        icon: AlertTriangle,
        color: '#E07070',
        bg: 'rgba(158,61,61,0.18)',
        barColor: '#9E3D3D',
    },
    DUE_SOON: {
        label: 'Due Soon',
        icon: CalendarClock,
        color: '#D9A444',
        bg: 'rgba(195,138,44,0.16)',
        barColor: '#C38A2C',
    },
    UPCOMING: {
        label: 'Upcoming',
        icon: CalendarDays,
        color: '#5BADF7',
        bg: 'rgba(6, 182, 212, 0.14)',
    },

    /* ── Maintenance record ── */
    PENDING: {
        label: 'Pending',
        icon: Clock,
        color: '#D9A444',
        bg: 'rgba(195,138,44,0.14)',
    },
    APPROVED: {
        label: 'Approved',
        icon: CheckCircle2,
        color: '#4DB39A',
        bg: 'rgba(47,125,109,0.14)',
    },
    REJECTED: {
        label: 'Rejected',
        icon: XCircle,
        color: '#C06060',
        bg: 'rgba(158,61,61,0.14)',
    },

    /* ── Work order status ── */
    DRAFT: {
        label: 'Draft',
        icon: FileText,
        color: '#7F93A6',
        bg: 'rgba(127,147,166,0.10)',
    },
    OPEN: {
        label: 'Open',
        icon: Circle,
        color: '#5BADF7',
        bg: 'rgba(6, 182, 212, 0.12)',
    },
    IN_PROGRESS: {
        label: 'In Progress',
        icon: Loader2,
        color: '#80B8FF',
        bg: 'rgba(6, 182, 212, 0.16)',
    },
    COMPLETED: {
        label: 'Completed',
        icon: CheckCheck,
        color: '#4DB39A',
        bg: 'rgba(47,125,109,0.14)',
    },
    CANCELLED: {
        label: 'Cancelled',
        icon: Ban,
        color: '#7F93A6',
        bg: 'rgba(127,147,166,0.08)',
    },

    /* ── Priority ── */
    CRITICAL: {
        label: 'Critical',
        icon: ShieldAlert,
        color: '#E07070',
        bg: 'rgba(158,61,61,0.20)',
        barColor: '#9E3D3D',
        pulse: true,
    },
    HIGH: {
        label: 'High',
        icon: ChevronUp,
        color: '#D9A444',
        bg: 'rgba(195,138,44,0.15)',
        barColor: '#C38A2C',
    },
    MEDIUM: {
        label: 'Medium',
        icon: Minus,
        color: '#5BADF7',
        bg: 'rgba(6, 182, 212, 0.12)',
    },
    LOW: {
        label: 'Low',
        icon: ChevronDown,
        color: '#7F93A6',
        bg: 'rgba(127,147,166,0.09)',
    },

    /* ── Wait states ── */
    WAITING_PART: {
        label: 'Waiting Part',
        icon: PauseCircle,
        color: '#D9A444',
        bg: 'rgba(195,138,44,0.14)',
    },
    WAITING_CUSTOMER_APPROVAL: {
        label: 'Awaiting Approval',
        icon: PauseCircle,
        color: '#D9A444',
        bg: 'rgba(195,138,44,0.14)',
    },
    WAITING_EXTERNAL_SERVICE: {
        label: 'External Service',
        icon: Wrench,
        color: '#5BADF7',
        bg: 'rgba(6, 182, 212, 0.12)',
    },
    WAITING_CAPACITY: {
        label: 'Waiting Capacity',
        icon: PauseCircle,
        color: '#D9A444',
        bg: 'rgba(195,138,44,0.12)',
    },
    WAITING_OTHER: {
        label: 'Waiting',
        icon: PauseCircle,
        color: '#7F93A6',
        bg: 'rgba(127,147,166,0.10)',
    },
};

/* ── Component props ─────────────────────────────────────── */
interface StatusBadgeProps {
    status: string;
    size?: 'sm' | 'md';
    /** override the resolved label */
    label?: string;
    className?: string;
}

export default function StatusBadge({
    status,
    size = 'sm',
    label,
    className = '',
}: StatusBadgeProps) {
    const { t } = useTranslation();
    const spec = STATUS_MAP[status] ?? {
        label: status,
        icon: Circle,
        color: '#7F93A6',
        bg: 'rgba(127,147,166,0.09)',
    };

    const Icon = spec.icon;
    // v7.4 A4: badge labels go through i18n (status.OPEN, status.PENDING, ...)
    const displayLabel = label ?? t(`status.${status}`, spec.label);

    const isSmall = size === 'sm';

    return (
        <span
            className={`inline-flex items-center gap-1.5 font-semibold select-none whitespace-nowrap ${className}`}
            style={{
                paddingInline: isSmall ? '8px' : '10px',
                paddingBlock: isSmall ? '4px' : '5px',
                borderRadius: '7px',
                fontSize: isSmall ? '11px' : '12px',
                letterSpacing: '0.02em',
                background: spec.bg,
                color: spec.color,
                /* Left bar for urgent types */
                boxShadow: spec.barColor
                    ? `inset 2.5px 0 0 ${spec.barColor}`
                    : undefined,
            }}
        >
            <Icon
                style={{ width: isSmall ? 11 : 13, height: isSmall ? 11 : 13, flexShrink: 0 }}
                weight="fill"
                className={spec.pulse ? 'animate-pulse-slow' : undefined}
            />
            {displayLabel}
        </span>
    );
}

/* ── Convenience: days-remaining / overdue chip ──────────── */
interface DaysBadgeProps {
    days: number;       /* positive = remaining, negative = overdue */
    unit?: 'days' | 'hours';
    className?: string;
}

export function DaysBadge({ days, unit = 'days', className = '' }: DaysBadgeProps) {
    const isOverdue = days < 0;
    const isSoon    = days >= 0 && days <= 7;
    const abs = Math.abs(Math.round(days));
    const unitLabel = unit === 'hours' ? 'h' : 'd';

    let spec: { color: string; bg: string; barColor?: string };
    let text: string;

    if (isOverdue) {
        spec = { color: '#E07070', bg: 'rgba(158,61,61,0.18)', barColor: '#9E3D3D' };
        text = `${abs}${unitLabel} overdue`;
    } else if (isSoon) {
        spec = { color: '#D9A444', bg: 'rgba(195,138,44,0.16)', barColor: '#C38A2C' };
        text = `${abs}${unitLabel} left`;
    } else {
        spec = { color: '#5BADF7', bg: 'rgba(6, 182, 212, 0.13)' };
        text = `${abs}${unitLabel}`;
    }

    const Icon = isOverdue ? AlertTriangle : isSoon ? Clock : CalendarDays;

    return (
        <span
            className={`inline-flex items-center gap-1 font-semibold select-none whitespace-nowrap ${className}`}
            style={{
                paddingInline: '7px',
                paddingBlock: '3px',
                borderRadius: '6px',
                fontSize: '11px',
                letterSpacing: '0.01em',
                background: spec.bg,
                color: spec.color,
                boxShadow: spec.barColor ? `inset 2.5px 0 0 ${spec.barColor}` : undefined,
            }}
        >
            <Icon style={{ width: 11, height: 11, flexShrink: 0 }} weight="fill" />
            {text}
        </span>
    );
}
