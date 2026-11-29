/**
 * The one due-state rule for planned maintenance (product decision, 29 Nov 2026), used by the
 * scheduler, the dashboard, the parts list and the maintenance plan:
 * - By date: an item due today is not overdue; it is overdue from the next day
 *   (days until due, rounded up, below zero). Due soon within its own warningDaysBefore.
 * - By running hours: overdue at or over the threshold; due soon within its own
 *   warningHoursBefore (0 means 0). Only when tracking is on and a threshold is set.
 * Overdue by either wins over due soon by the other.
 */
export type DueStatus = 'OVERDUE' | 'DUE_SOON' | 'OK';

export interface DueFields {
    nextMaintenanceDate: Date | null;
    warningDaysBefore: number;
    runningHoursEnabled: boolean;
    currentRunningHours: number;
    nextMaintenanceHours: number | null;
    warningHoursBefore: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * For database filters: a due date at or before this instant is overdue by date, exactly as
 * maintenanceDueState decides (days until due < 0 means due date <= now - 1 day).
 */
export function overdueCutoff(now: Date): Date {
    return new Date(now.getTime() - DAY_MS);
}

export function maintenanceDueState(part: DueFields, now: Date) {
    const daysUntilDue = part.nextMaintenanceDate
        // `|| 0` folds -0 (due earlier today) into 0.
        ? Math.ceil((part.nextMaintenanceDate.getTime() - now.getTime()) / DAY_MS) || 0
        : null;
    const hoursRemaining = part.runningHoursEnabled && part.nextMaintenanceHours !== null
        ? part.nextMaintenanceHours - part.currentRunningHours
        : null;
    const dateOverdue = daysUntilDue !== null && daysUntilDue < 0;
    const hoursOverdue = hoursRemaining !== null && hoursRemaining <= 0;
    const dueByDate = daysUntilDue !== null && daysUntilDue <= part.warningDaysBefore;
    const dueByHours = hoursRemaining !== null && hoursRemaining <= part.warningHoursBefore;
    const status: DueStatus = dateOverdue || hoursOverdue ? 'OVERDUE' : dueByDate || dueByHours ? 'DUE_SOON' : 'OK';
    return { status, daysUntilDue, hoursRemaining, dateOverdue, hoursOverdue, dueByDate, dueByHours };
}
