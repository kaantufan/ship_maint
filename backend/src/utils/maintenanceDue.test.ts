import { afterEach, describe, expect, it } from 'vitest';
import { maintenanceDueState, type DueFields } from './maintenanceDue';
import { plannedMaintenanceDue } from './workOrderScheduler';

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
// 10:00 UTC (13:00 in Turkey); due dates are stored as calendar days at 00:00 UTC.
const now = new Date(Date.UTC(2026, 10, 29, 10, 0, 0));
const today = new Date(Date.UTC(2026, 10, 29));

const part = (extra: Partial<DueFields>): DueFields => ({
    nextMaintenanceDate: null,
    warningDaysBefore: 7,
    runningHoursEnabled: false,
    currentRunningHours: 0,
    nextMaintenanceHours: null,
    warningHoursBefore: 50,
    ...extra,
});
const tracked = (current: number, next: number, warning = 50, extra: Partial<DueFields> = {}) => part({
    runningHoursEnabled: true, currentRunningHours: current, nextMaintenanceHours: next, warningHoursBefore: warning, ...extra,
});

describe('maintenanceDueState: one rule for scheduler, dashboard, parts list and plan', () => {
    it.each([
        ['due today (earlier today in UTC)', part({ nextMaintenanceDate: today }), 'DUE_SOON', 0, null],
        ['due yesterday', part({ nextMaintenanceDate: new Date(today.getTime() - DAY) }), 'OVERDUE', -1, null],
        ['due tomorrow', part({ nextMaintenanceDate: new Date(today.getTime() + DAY) }), 'DUE_SOON', 1, null],
        ['due at the warning edge (7 days)', part({ nextMaintenanceDate: new Date(today.getTime() + 7 * DAY) }), 'DUE_SOON', 7, null],
        ['due one day past the warning edge', part({ nextMaintenanceDate: new Date(today.getTime() + 8 * DAY) }), 'OK', 8, null],
        ['date warning 0, due tomorrow', part({ nextMaintenanceDate: new Date(today.getTime() + DAY), warningDaysBefore: 0 }), 'OK', 1, null],
        ['date warning 0, due today', part({ nextMaintenanceDate: today, warningDaysBefore: 0 }), 'DUE_SOON', 0, null],
        ['hours exactly at the threshold', tracked(1500, 1500), 'OVERDUE', null, 0],
        ['one hour under the threshold', tracked(1499, 1500), 'DUE_SOON', null, 1],
        ['one hour over the threshold', tracked(1501, 1500), 'OVERDUE', null, -1],
        ['hours exactly at the warning edge', tracked(1450, 1500), 'DUE_SOON', null, 50],
        ['hours one hour outside the warning', tracked(1449, 1500), 'OK', null, 51],
        ['hours warning 0 means 0, one hour under', tracked(1499, 1500, 0), 'OK', null, 1],
        ['hours warning 0, at the threshold', tracked(1500, 1500, 0), 'OVERDUE', null, 0],
        ['hours tracking off ignores the counter', part({ runningHoursEnabled: false, currentRunningHours: 2000, nextMaintenanceHours: 1500 }), 'OK', null, null],
        ['date only, far away', part({ nextMaintenanceDate: new Date(today.getTime() + 60 * DAY) }), 'OK', 60, null],
        ['hours only, far away', tracked(100, 1500), 'OK', null, 1400],
        ['both: date soon, hours overdue', tracked(1510, 1500, 50, { nextMaintenanceDate: new Date(today.getTime() + 3 * DAY) }), 'OVERDUE', 3, -10],
        ['both: date overdue, hours soon', tracked(1460, 1500, 50, { nextMaintenanceDate: new Date(today.getTime() - DAY) }), 'OVERDUE', -1, 40],
        ['both far', tracked(100, 1500, 50, { nextMaintenanceDate: new Date(today.getTime() + 60 * DAY) }), 'OK', 60, 1400],
        ['neither date nor hours', part({}), 'OK', null, null],
    ])('%s', (_label, input, status, days, hours) => {
        const due = maintenanceDueState(input, now);
        expect(due.status).toBe(status);
        expect(due.daysUntilDue).toBe(days);
        expect(due.hoursRemaining).toBe(hours);
        expect(Object.is(due.daysUntilDue, -0)).toBe(false);
    });

    it('becomes overdue exactly one day after the due day starts (UTC), not on the due day', () => {
        const due = part({ nextMaintenanceDate: today });
        expect(maintenanceDueState(due, new Date(today.getTime() + DAY - 1)).status).toBe('DUE_SOON');
        expect(maintenanceDueState(due, new Date(today.getTime() + DAY)).status).toBe('OVERDUE');
    });

    it('is the scheduler\'s own function', () => {
        const input = tracked(1460, 1500, 50, { nextMaintenanceDate: new Date(today.getTime() + 2 * DAY) });
        expect(plannedMaintenanceDue(input, now)).toEqual(maintenanceDueState(input, now));
    });

    describe('does not depend on the server time zone', () => {
        const original = process.env.TZ;
        afterEach(() => {
            if (original === undefined) delete process.env.TZ;
            else process.env.TZ = original;
        });

        it.each(['Europe/Istanbul', 'America/New_York', 'UTC'])('%s', (zone) => {
            process.env.TZ = zone;
            // 01:00 Turkey on the day after the due day is still 22:00 UTC of the due day.
            const lateEvening = new Date(today.getTime() + 22 * HOUR);
            expect(maintenanceDueState(part({ nextMaintenanceDate: today }), lateEvening).status).toBe('DUE_SOON');
            expect(maintenanceDueState(part({ nextMaintenanceDate: today }), new Date(today.getTime() + DAY + HOUR)).status).toBe('OVERDUE');
            expect(maintenanceDueState(part({ nextMaintenanceDate: new Date(today.getTime() + DAY) }), now).daysUntilDue).toBe(1);
        });
    });
});
