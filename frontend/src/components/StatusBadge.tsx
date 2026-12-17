/**
 * StatusBadge — Neryth v7.5 Nordic (A-language) status system.
 * Sans 11px, 5px radius, 1px semantic border + soft fill.
 * Token-driven (accent / ok / warn / crit / muted) so light = Nordic,
 * dark = ocean automatically — no hardcoded hex.
 */
import { useTranslation } from 'react-i18next';
import type { Icon as IconType } from '@phosphor-icons/react';
import {
    Warning as AlertTriangle, Clock, CheckCircle as CheckCircle2, XCircle,
    Circle, FileText, Prohibit as Ban, CircleNotch as Loader2, CalendarBlank as CalendarDays,
    PauseCircle, CaretUp as ChevronUp, Minus, CaretDown as ChevronDown, Wrench,
    ShieldWarning as ShieldAlert, Checks as CheckCheck, Timer as CalendarClock,
} from '@phosphor-icons/react';

/* ── Semantic tone → CSS var ──────────────────────────────── */
type Tone = 'accent' | 'ok' | 'warn' | 'crit' | 'muted';
const TONE_VAR: Record<Tone, string> = {
    accent: '--n-accent',
    ok: '--n-ok',
    warn: '--n-warn',
    crit: '--n-crit',
    muted: '--n-muted',
};
/* Text colour per tone: the ok/crit fills fail 4.5:1 as small text on their own 10% tint in light
   (ok 3.09, crit 4.13); text uses the -strong / -text tokens (ok 4.89, crit 5.54). Dark tokens are unchanged. */
const TEXT_VAR: Record<Tone, string> = {
    accent: '--n-accent',
    ok: '--n-ok-strong',
    warn: '--n-warn',
    crit: '--n-crit-text',
    muted: '--n-muted',
};

/* ── Status type registry ─────────────────────────────────── */
interface BadgeSpec {
    label: string;
    icon: IconType;
    tone: Tone;
    bar?: boolean;     /* left bar (urgent types) */
    pulse?: boolean;   /* animated ring for critical */
}

const STATUS_MAP: Record<string, BadgeSpec> = {
    /* ── Urgency / alert ── */
    OVERDUE:  { label: 'Overdue',  icon: AlertTriangle, tone: 'crit', bar: true },
    DUE_SOON: { label: 'Due Soon', icon: CalendarClock, tone: 'warn', bar: true },
    UPCOMING: { label: 'Upcoming', icon: CalendarDays,  tone: 'accent' },

    /* ── Maintenance record ── */
    PENDING:  { label: 'Pending',  icon: Clock,        tone: 'warn' },
    APPROVED: { label: 'Approved', icon: CheckCircle2, tone: 'ok' },
    REJECTED: { label: 'Rejected', icon: XCircle,      tone: 'crit' },

    /* ── Work order status ── */
    DRAFT:       { label: 'Draft',       icon: FileText, tone: 'muted' },
    OPEN:        { label: 'Open',        icon: Circle,   tone: 'accent' },
    IN_PROGRESS: { label: 'In Progress', icon: Loader2,  tone: 'accent' },
    ON_HOLD:     { label: 'On Hold',     icon: PauseCircle, tone: 'warn' },
    COMPLETED:   { label: 'Completed',   icon: CheckCheck, tone: 'ok' },
    CANCELLED:   { label: 'Cancelled',   icon: Ban,      tone: 'muted' },

    /* ── Priority ── */
    CRITICAL: { label: 'Critical', icon: ShieldAlert, tone: 'crit', bar: true, pulse: true },
    HIGH:     { label: 'High',     icon: ChevronUp,   tone: 'warn', bar: true },
    MEDIUM:   { label: 'Medium',   icon: Minus,       tone: 'accent' },
    LOW:      { label: 'Low',      icon: ChevronDown, tone: 'muted' },

    /* ── Wait states ── */
    WAITING_PART:              { label: 'Waiting Part',      icon: PauseCircle, tone: 'warn' },
    WAITING_CUSTOMER_APPROVAL: { label: 'Awaiting Approval', icon: PauseCircle, tone: 'warn' },
    WAITING_EXTERNAL_SERVICE:  { label: 'External Service',  icon: Wrench,      tone: 'accent' },
    WAITING_CAPACITY:          { label: 'Waiting Capacity',  icon: PauseCircle, tone: 'warn' },
    WAITING_OTHER:             { label: 'Waiting',           icon: PauseCircle, tone: 'muted' },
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
    const spec = STATUS_MAP[status] ?? { label: status, icon: Circle, tone: 'muted' as Tone };

    const Icon = spec.icon;
    // v7.4 A4: badge labels go through i18n (status.OPEN, status.PENDING, ...)
    const displayLabel = label ?? t(`status.${status}`, spec.label);

    const isSmall = size === 'sm';
    const v = TONE_VAR[spec.tone];

    return (
        <span
            className={`inline-flex items-center gap-1.5 font-semibold select-none whitespace-nowrap ${className}`}
            style={{
                paddingInline: isSmall ? '8px' : '10px',
                paddingBlock: isSmall ? '4px' : '5px',
                borderRadius: '5px',
                fontSize: isSmall ? '11px' : '12px',
                letterSpacing: '0.02em',
                color: `rgb(var(${TEXT_VAR[spec.tone]}))`,
                background: `rgb(var(${v}) / 0.1)`,
                border: `1px solid rgb(var(${v}) / 0.4)`,
                boxShadow: spec.bar ? `inset 2.5px 0 0 rgb(var(${v}))` : undefined,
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
    const { t } = useTranslation();
    const isOverdue = days < 0;
    const isSoon    = days >= 0 && days <= 7;
    const abs = Math.abs(Math.round(days));
    // Same translated wording as the maintenance plan ("27 gün gecikmiş", "3 sa kaldı").
    const wording = unit === 'hours'
        ? { overdue: 'maintenancePlan.overdueHours', left: 'maintenancePlan.hoursLeft', plain: 'maintenancePlan.hours' }
        : { overdue: 'maintenancePlan.overdueDays', left: 'maintenancePlan.daysLeft', plain: 'maintenancePlan.days' };

    let tone: Tone;
    let bar = false;
    let text: string;

    if (isOverdue) {
        tone = 'crit'; bar = true;
        text = t(wording.overdue, { value: abs });
    } else if (isSoon) {
        tone = 'warn'; bar = true;
        // Due today is not overdue yet (utils/maintenanceDue.ts): the plan's wording, not "0d left".
        text = abs === 0 && unit === 'days' ? t('maintenancePlan.dueToday') : t(wording.left, { value: abs });
    } else {
        tone = 'accent';
        text = t(wording.plain, { value: abs });
    }

    const v = TONE_VAR[tone];
    const Icon = isOverdue ? AlertTriangle : isSoon ? Clock : CalendarDays;

    return (
        <span
            className={`inline-flex items-center gap-1 font-semibold select-none whitespace-nowrap ${className}`}
            style={{
                paddingInline: '7px',
                paddingBlock: '3px',
                borderRadius: '5px',
                fontSize: '11px',
                letterSpacing: '0.02em',
                color: `rgb(var(${TEXT_VAR[tone]}))`,
                background: `rgb(var(${v}) / 0.1)`,
                border: `1px solid rgb(var(${v}) / 0.4)`,
                boxShadow: bar ? `inset 2.5px 0 0 rgb(var(${v}))` : undefined,
            }}
        >
            <Icon style={{ width: 11, height: 11, flexShrink: 0 }} weight="fill" />
            {text}
        </span>
    );
}
