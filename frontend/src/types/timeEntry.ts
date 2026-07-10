/**
 * TimeEntry — work-order labor time tracking record.
 * (V7.6: extracted from the deleted sensors type module; the rest of that
 * file described a sensor/IoT surface that no longer exists.)
 */
export interface TimeEntry {
    id: string;
    workOrderId: string;
    technicianId: string;
    technicianName: string;
    startTime: string;
    endTime: string | null;
    duration: number;
    hourlyRate: number;
    cost: number;
    notes?: string;
}
