import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { shiftsAPI, type Shift } from '../services/api/shifts';
import { useAuthStore } from '../store/authStore';
import { useFacilityStore } from '../store/facilityStore';

function stableKey(existing: string | undefined): string {
    if (existing) return existing;
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    return `ack-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function formatShiftWindow(shift: Shift): string {
    try {
        const formatter = new Intl.DateTimeFormat(undefined, {
            dateStyle: 'medium',
            timeStyle: 'short',
            timeZone: shift.timezone,
        });
        return `${formatter.format(new Date(shift.startsAt))} – ${formatter.format(new Date(shift.endsAt))}`;
    } catch {
        return `${shift.startsAt} – ${shift.endsAt}`;
    }
}

export default function ShiftHandover() {
    const { t } = useTranslation();
    const user = useAuthStore((state) => state.user);
    const facilityId = useFacilityStore((state) => state.currentFacilityId);
    const [shifts, setShifts] = useState<Shift[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [acknowledging, setAcknowledging] = useState<string | null>(null);
    const acknowledgementKeys = useRef<Record<string, string>>({});

    useEffect(() => {
        let active = true;
        setLoading(true);
        setError(null);
        if (!facilityId) {
            setShifts([]);
            setLoading(false);
            return () => { active = false; };
        }
        shiftsAPI.list({ facilityId })
            .then((response) => {
                if (active) setShifts(response?.data ?? []);
            })
            .catch(() => {
                if (active) setError(t('shiftHandover.loadFailed'));
            })
            .finally(() => {
                if (active) setLoading(false);
            });
        return () => { active = false; };
    }, [facilityId, t]);

    const visibleShifts = useMemo(() => shifts.filter((shift) => shift.facilityId === facilityId), [facilityId, shifts]);

    async function acknowledge(shift: Shift) {
        const handover = shift.handover;
        if (!handover || !user || handover.incomingUserId !== user.id || handover.acknowledgedAt) return;
        const idempotencyKey = stableKey(acknowledgementKeys.current[handover.id]);
        acknowledgementKeys.current[handover.id] = idempotencyKey;
        setAcknowledging(handover.id);
        try {
            await shiftsAPI.acknowledge(handover.id, {
                expectedVersion: handover.version,
                idempotencyKey,
            });
            setShifts((current) => current.map((candidate) => (
                candidate.id === shift.id
                    ? { ...candidate, handover: { ...handover, acknowledgedAt: new Date().toISOString() } }
                    : candidate
            )));
        } catch {
            setError(t('shiftHandover.acknowledgeFailed'));
        } finally {
            setAcknowledging(null);
        }
    }

    return (
        <main className="mx-auto w-full max-w-5xl space-y-6 p-4 sm:p-6" aria-labelledby="shift-handover-title">
            <header className="space-y-2">
                <p className="text-sm font-medium text-muted-foreground">{t('shiftHandover.eyebrow')}</p>
                <h1 id="shift-handover-title" className="text-2xl font-semibold tracking-tight">
                    {t('shiftHandover.title')}
                </h1>
                <p className="text-sm text-muted-foreground">{t('shiftHandover.description')}</p>
            </header>

            {error && <p role="alert" className="rounded-md border border-destructive/30 p-3 text-sm">{error}</p>}
            {!facilityId && <p className="rounded-md border p-4 text-sm">{t('shiftHandover.selectFacility')}</p>}
            {loading && facilityId && <p className="text-sm text-muted-foreground">{t('common.loading')}</p>}
            {!loading && facilityId && visibleShifts.length === 0 && (
                <p className="rounded-md border p-4 text-sm">{t('shiftHandover.empty')}</p>
            )}
            <section className="grid gap-4" aria-label={t('shiftHandover.listLabel')}>
                {visibleShifts.map((shift) => {
                    const handover = shift.handover;
                    const canAcknowledge = Boolean(
                        handover && user && handover.incomingUserId === user.id && !handover.acknowledgedAt,
                    );
                    return (
                        <article key={shift.id} className="rounded-lg border bg-card p-4 shadow-sm">
                            <div className="flex flex-wrap items-start justify-between gap-3">
                                <div>
                                    <h2 className="font-medium">{formatShiftWindow(shift)}</h2>
                                    <p className="text-sm text-muted-foreground">{shift.timezone} · {t(`shiftHandover.status.${shift.status}`)}</p>
                                </div>
                                {handover && (
                                    <div className="text-right text-sm">
                                        <span className="block text-muted-foreground">{t('shiftHandover.openWorkOrders')}</span>
                                        <strong className="text-lg">{handover.openWorkOrderIds.length}</strong>
                                    </div>
                                )}
                            </div>
                            {handover?.criticalNote && <p className="mt-3 rounded-md bg-muted p-3 text-sm">{handover.criticalNote}</p>}
                            {handover?.acknowledgedAt && <p className="mt-3 text-sm text-muted-foreground">{t('shiftHandover.acknowledged')}</p>}
                            {canAcknowledge && handover && (
                                <button
                                    type="button"
                                    className="mt-4 min-h-[44px] rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground"
                                    disabled={acknowledging === handover.id}
                                    onClick={() => void acknowledge(shift)}
                                >
                                    {acknowledging === handover.id ? t('common.loading') : t('shiftHandover.acknowledge')}
                                </button>
                            )}
                        </article>
                    );
                })}
            </section>
        </main>
    );
}
