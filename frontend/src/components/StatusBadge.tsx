/**
 * StatusBadge — status pills for the interface language.
 * Five tones (accent / ok / warn / crit / muted) map to the shared .badge-* classes in index.css:
 * one 6px dot, 12px/500 text, 6% tone over the canvas. Text colours come from the -strong / -text
 * tokens there (A11Y-05), so light and dark both clear 4.5:1.
 */
import { useTranslation } from 'react-i18next';

type Tone = 'accent' | 'ok' | 'warn' | 'crit' | 'muted';
const TONE_CLASS: Record<Tone, string> = {
    accent: 'badge-info',
    ok: 'badge-success',
    warn: 'badge-warning',
    crit: 'badge-danger',
    muted: 'badge-neutral',
};

/* Priority statuses show four bars filled up to their level, next to the words. */
const PRIORITY_LEVEL: Record<string, number> = { CRITICAL: 4, HIGH: 3, MEDIUM: 2, LOW: 1 };

/* ── Status type registry ─────────────────────────────────── */
interface BadgeSpec {
    label: string;
    tone: Tone;
}

const STATUS_MAP: Record<string, BadgeSpec> = {
    /* ── Urgency / alert ── */
    OVERDUE:  { label: 'Overdue',  tone: 'crit' },
    DUE_SOON: { label: 'Due Soon', tone: 'warn' },
    UPCOMING: { label: 'Upcoming', tone: 'accent' },

    /* ── Maintenance record ── */
    PENDING:  { label: 'Pending',  tone: 'warn' },
    APPROVED: { label: 'Approved', tone: 'ok' },
    REJECTED: { label: 'Rejected', tone: 'crit' },

    /* ── Work order status ── */
    DRAFT:       { label: 'Draft',       tone: 'muted' },
    OPEN:        { label: 'Open',        tone: 'accent' },
    IN_PROGRESS: { label: 'In Progress', tone: 'accent' },
    ON_HOLD:     { label: 'On Hold',     tone: 'warn' },
    COMPLETED:   { label: 'Completed',   tone: 'ok' },
    CANCELLED:   { label: 'Cancelled',   tone: 'muted' },

    /* ── Priority ── */
    CRITICAL: { label: 'Critical', tone: 'crit' },
    HIGH:     { label: 'High',     tone: 'warn' },
    MEDIUM:   { label: 'Medium',   tone: 'accent' },
    LOW:      { label: 'Low',      tone: 'muted' },

    /* ── Wait states ── */
    WAITING_PART:              { label: 'Waiting Part',      tone: 'warn' },
    WAITING_CUSTOMER_APPROVAL: { label: 'Awaiting Approval', tone: 'warn' },
    WAITING_EXTERNAL_SERVICE:  { label: 'External Service',  tone: 'accent' },
    WAITING_CAPACITY:          { label: 'Waiting Capacity',  tone: 'warn' },
    WAITING_OTHER:             { label: 'Waiting',           tone: 'muted' },
};

/* ── Component props ─────────────────────────────────────── */
interface StatusBadgeProps {
    status: string;
    /** kept for callers; every badge now has one size */
    size?: 'sm' | 'md';
    /** override the resolved label */
    label?: string;
    className?: string;
}

export default function StatusBadge({
    status,
    label,
    className = '',
}: StatusBadgeProps) {
    const { t } = useTranslation();
    const spec = STATUS_MAP[status] ?? { label: status, tone: 'muted' as Tone };

    // v7.4 A4: badge labels go through i18n (status.OPEN, status.PENDING, ...)
    const displayLabel = label ?? t(`status.${status}`, spec.label);

    const level = PRIORITY_LEVEL[status];

    return (
        <span className={`${TONE_CLASS[spec.tone]} select-none ${className}`.trim()}>
            {level && (
                <span className="prio-bars" aria-hidden="true">
                    {[1, 2, 3, 4].map((step) => <i key={step} className={step <= level ? 'on' : undefined} />)}
                </span>
            )}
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
    let text: string;

    if (isOverdue) {
        tone = 'crit';
        text = t(wording.overdue, { value: abs });
    } else if (isSoon) {
        tone = 'warn';
        // Due today is not overdue yet (utils/maintenanceDue.ts): the plan's wording, not "0d left".
        text = abs === 0 && unit === 'days' ? t('maintenancePlan.dueToday') : t(wording.left, { value: abs });
    } else {
        tone = 'accent';
        text = t(wording.plain, { value: abs });
    }

    return (
        <span className={`${TONE_CLASS[tone]} select-none ${className}`.trim()}>
            {text}
        </span>
    );
}
