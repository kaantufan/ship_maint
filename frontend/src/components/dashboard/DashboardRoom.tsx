import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { dashboardAPI } from '../../services/api';
import type { RoomSystem, RoomSystemState } from '../../services/api/dashboard';
import { queryKeys } from '../../services/queryKeys';
import { useAuthStore, isAdmin } from '../../store/authStore';
import type { FacilityInfo } from '../../store/facilityStore';
import { useTerminology } from '../../hooks/useTerminology';
import { useReducedMotion } from '../../lib/motion';
import { formatDate } from '../../lib/format';
import { buildPlan, isModelKind, mountRoom, planRoom } from '../../features/room3d';
import type { RoomHandle, RoomView, Theme } from '../../features/room3d';
import { Badge, Button, Card, CardContent } from '../ui';
import ErrorState, { RefreshFailedNotice } from '../ui/ErrorState';

type Mode = '3d' | 'plan';

// Phones get a 3:2 box (its width sets the height); from sm up the height is fixed. --room-h is the box height the plan is fitted into.
const ROOM_BOX = 'aspect-[3/2] [container-type:inline-size] [--room-h:66.667cqw] sm:aspect-auto sm:h-[400px] sm:[--room-h:400px]';

const STATE_KEY: Record<RoomSystemState, string> = {
  overdue: 'dashboard.room.legend.overdue',
  soon: 'dashboard.room.legend.soon',
  ok: 'dashboard.room.legend.ok',
};
const STATE_BADGE = { overdue: 'danger', soon: 'warning', ok: 'success' } as const;
const STATE_RING: Record<RoomSystemState, string> = {
  overdue: 'border-n-crit-text text-n-crit-text',
  soon: 'border-n-warn text-n-warn',
  ok: 'border-n-hairline text-n-text-sub',
};
const STATE_STROKE: Record<RoomSystemState, string> = { overdue: 'text-n-crit-text', soon: 'text-n-warn', ok: 'text-n-muted' };
const ACTION_LINK = 'inline-flex min-h-11 items-center rounded-btn border border-n-control-line px-3 text-sm font-medium text-n-text hover:bg-n-hover';
const STATE_ORDER: Record<RoomSystemState, number> = { overdue: 0, soon: 1, ok: 2 };

/** The product's theme is the `dark` class on <html>; follow it so a toggle elsewhere reaches the 3D view too. */
function useDocumentTheme(): Theme {
  const read = (): Theme => (document.documentElement.classList.contains('dark') ? 'dark' : 'light');
  const [theme, setTheme] = useState<Theme>(read);
  useEffect(() => {
    const observer = new MutationObserver(() => setTheme(read()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, []);
  return theme;
}

function Shell({ title, controls, children }: { title: string; controls?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section aria-labelledby="dashboard-room-title" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="dashboard-room-title" className="text-n-text">{title}</h2>
        {controls}
      </div>
      <Card>
        <CardContent className="space-y-4 p-3 sm:p-4">{children}</CardContent>
      </Card>
    </section>
  );
}

/** One system as a real button: its name, state word and job count. Pressing the selected one clears the selection. */
function SystemButton({ system, number, selected, onPick }: { system: RoomSystem; number?: number; selected: boolean; onPick: (id: string) => void }) {
  const { t } = useTranslation();
  const count = system.state === 'overdue' ? system.overdue : system.soon;
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={() => onPick(system.id)}
      className={`flex min-h-11 w-full items-center justify-between gap-3 rounded-control border px-3 py-2 text-left text-sm transition-colors hover:bg-n-hover ${selected ? 'border-n-accent' : 'border-n-hairline'}`}
    >
      <span className="min-w-0 truncate font-medium text-n-text" title={system.name}>{number ? `${number}. ` : ''}{system.name}</span>
      <Badge variant={STATE_BADGE[system.state]} className="shrink-0">
        {t(STATE_KEY[system.state])}{system.state !== 'ok' && ` · ${count}`}
      </Badge>
    </button>
  );
}

function SystemList({ title, systems, numbers, selectedId, onPick }: {
  title: string; systems: RoomSystem[]; numbers?: ReadonlyMap<string, number>; selectedId: string | null; onPick: (id: string) => void;
}) {
  return (
    <div className="space-y-2">
      <h3 className="text-sm font-semibold text-n-text-sub">{title}</h3>
      <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {systems.map((system) => (
          <li key={system.id} className="min-w-0">
            <SystemButton system={system} number={numbers?.get(system.id)} selected={system.id === selectedId} onPick={onPick} />
          </li>
        ))}
      </ul>
    </div>
  );
}

function SelectedCard({ system, facilityId }: { system: RoomSystem; facilityId: string }) {
  const { t } = useTranslation();
  const admin = isAdmin(useAuthStore((s) => s.user));
  const typed = isModelKind(system.kind);
  const linkClass = ACTION_LINK;
  return (
    <div className="space-y-2 rounded-control border border-n-hairline p-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="font-semibold text-n-text">{system.name}</p>
        <Badge variant={STATE_BADGE[system.state]}>{t(STATE_KEY[system.state])}</Badge>
        {typed && <span className="text-xs text-n-muted">{t(`systems.kind.${system.kind}`)}</span>}
      </div>
      {system.overdue > 0 && <p className="text-sm text-n-text-sub">{t('dashboard.room.overdueJobs', { count: system.overdue })}</p>}
      {system.soon > 0 && <p className="text-sm text-n-text-sub">{t('dashboard.room.soonJobs', { count: system.soon })}</p>}
      {system.next && (
        <p className="text-sm text-n-text-sub">{t('dashboard.room.nextJob', { title: system.next.title, date: formatDate(system.next.dueDate) })}</p>
      )}
      {!typed && (
        <p className="text-sm text-n-muted">
          {t('dashboard.room.noKind')}
          {' · '}
          {admin
            ? <Link to={`/facilities/${facilityId}`} className="inline-flex min-h-11 items-center text-n-accent underline">{t('dashboard.room.chooseKind')}</Link>
            : t('dashboard.room.askAdmin')}
        </p>
      )}
      {(system.next || system.overdue + system.soon > 0) && (
        <div className="flex flex-wrap gap-2">
          {system.next && <Link to={`/work-orders/${system.next.id}`} className={linkClass}>{t('dashboard.room.openJob')}</Link>}
          {system.overdue + system.soon > 0 && <Link to="/work-orders" className={linkClass}>{t('dashboard.room.allJobs')}</Link>}
        </div>
      )}
    </div>
  );
}

function FacilityRoom({ facility }: { facility: FacilityInfo }) {
  const { t } = useTranslation();
  const term = useTerminology();
  const theme = useDocumentTheme();
  const reducedMotion = useReducedMotion();
  const admin = isAdmin(useAuthStore((s) => s.user));
  const query = useQuery({
    queryKey: queryKeys.dashboard.room(facility.id),
    queryFn: () => dashboardAPI.getSystemsStatus(facility.id),
  });
  const systems = query.data?.data.systems;

  const layout = useMemo(
    () => (systems ? planRoom(systems.map(({ id, name, kind }) => ({ id, name, kind })), facility.sector) : null),
    [systems, facility.sector],
  );
  const planModel = useMemo(() => (layout ? buildPlan(layout.room, layout.items) : null), [layout]);
  const byId = useMemo(() => new Map((systems ?? []).map((system) => [system.id, system])), [systems]);
  const numbers = useMemo(() => new Map((planModel?.items ?? []).map((item) => [item.id, item.number])), [planModel]);
  const states = useMemo(
    () => Object.fromEntries((systems ?? []).filter((s) => s.state !== 'ok').map((s) => [s.id, { state: s.state, count: s.state === 'overdue' ? s.overdue : s.soon }])),
    [systems],
  );

  const [pickedId, setPickedId] = useState<string | null>(null);
  const selected = pickedId ? byId.get(pickedId) ?? null : null;
  const selectedId = selected?.id ?? null;
  const pick = (id: string | null) => setPickedId((current) => (id === current ? null : id));
  // A tap on the canvas leaves focus on the body, so Escape is heard on the document while something is selected, unless a dialog or menu is open.
  useEffect(() => {
    if (!selectedId) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (document.querySelector('[role="dialog"], [aria-modal="true"], [role="menu"]')) return;
      setPickedId(null);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [selectedId]);

  const [mode, setMode] = useState<Mode>('3d');
  const [unavailable, setUnavailable] = useState(false);
  const [lost, setLost] = useState(false);
  const [ready, setReady] = useState(false);
  const [viewChanged, setViewChanged] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<RoomHandle | null>(null);

  const view = useMemo<RoomView | null>(
    () => (layout ? { room: layout.room, items: layout.items, states, selectedId, reducedMotion, theme } : null),
    [layout, states, selectedId, reducedMotion, theme],
  );
  const viewRef = useRef(view);
  useEffect(() => {
    viewRef.current = view;
    if (view) handleRef.current?.update(view);
  }, [view]);

  const wants3d = mode === '3d' && !unavailable && view !== null && (systems?.length ?? 0) > 0;
  useEffect(() => {
    const container = containerRef.current;
    const initial = viewRef.current;
    if (!wants3d || !container || !initial) return undefined;
    const controller = new AbortController();
    void mountRoom(container, {
      view: initial,
      signal: controller.signal,
      onSelect: setPickedId,
      onViewChange: setViewChanged,
      onContextLost: () => setLost(true),
      onContextRestored: () => setLost(false),
    }).then((result) => {
      if (result.ok && controller.signal.aborted) result.handle.dispose();
      else if (result.ok) {
        handleRef.current = result.handle;
        if (viewRef.current) result.handle.update(viewRef.current);
        setReady(true);
      } else if (!controller.signal.aborted && result.reason !== 'aborted') setUnavailable(true);
    }).catch(() => {
      // mountRoom should never reject; if it does, the plan replaces the skeleton instead of leaving it forever
      if (!controller.signal.aborted) setUnavailable(true);
    });
    return () => {
      controller.abort();
      handleRef.current?.dispose();
      handleRef.current = null;
      setReady(false);
      setLost(false);
      setViewChanged(false);
    };
  }, [wants3d, attempt]);

  const retry3d = () => {
    setUnavailable(false);
    setLost(false);
    setMode('3d');
    setAttempt((n) => n + 1);
  };
  const showCanvas = wants3d && !lost;
  const showNote = mode === '3d' && (unavailable || lost);

  const attention = (systems ?? []).filter((s) => s.state !== 'ok').sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state]);
  const placed = (layout?.items ?? []).flatMap((item) => byId.get(item.id) ?? []);
  const unplaced = (layout?.unplaced ?? []).flatMap((item) => byId.get(item.id) ?? []);
  const title = t('dashboard.room.title', { facility: facility.name });

  const modeButton = (value: Mode, label: string, pressed: boolean, onClick: () => void) => (
    <button
      type="button"
      key={value}
      aria-pressed={pressed}
      onClick={onClick}
      className={`min-h-11 min-w-11 rounded-control border px-3 text-sm font-medium transition-colors ${pressed ? 'border-n-accent bg-n-hover text-n-text' : 'border-n-hairline text-n-text-sub hover:bg-n-hover'}`}
    >
      {label}
    </button>
  );
  const controls = layout && (
    <div className="flex flex-wrap items-center gap-2">
      {viewChanged && showCanvas && (
        <Button variant="ghost" size="sm" className="min-h-11" onClick={() => handleRef.current?.resetView()}>{t('dashboard.room.resetView')}</Button>
      )}
      {modeButton('plan', t('dashboard.room.modePlan'), !showCanvas, () => setMode('plan'))}
      {modeButton('3d', t('dashboard.room.mode3d'), showCanvas, () => { if (!showCanvas) retry3d(); })}
    </div>
  );

  if (query.isLoadingError) {
    return <Shell title={title}><ErrorState message={t('dashboard.room.loadFailed')} onRetry={() => void query.refetch()} /></Shell>;
  }
  if (!layout || !planModel) {
    return (
      <Shell title={title}>
        <div className={`skeleton rounded-control ${ROOM_BOX}`} aria-hidden="true" data-testid="room-loading" />
      </Shell>
    );
  }
  if (!systems || systems.length === 0) {
    return (
      <Shell title={title}>
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-sm text-n-muted">{t('dashboard.room.noSystems', { systems: term.systems })}</p>
          {admin && <Link to={`/facilities/${facility.id}`} className={ACTION_LINK}>{t('dashboard.room.openFacility', { facility: term.facility })}</Link>}
        </div>
      </Shell>
    );
  }
  const untyped = systems.filter((system) => !isModelKind(system.kind)).length;

  return (
    <Shell title={title} controls={controls}>
      {query.isRefetchError && <RefreshFailedNotice onRetry={() => void query.refetch()} />}
      {untyped > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-control border border-n-hairline bg-n-hover px-3 py-2">
          <div className="min-w-0 text-sm">
            <p className="font-medium text-n-text">{t('dashboard.room.untyped', { systems: term.systems, count: untyped })}</p>
            <p className="text-n-text-sub">{admin ? t('dashboard.room.chooseKind') : t('dashboard.room.askAdmin')}</p>
          </div>
          {admin && <Link to={`/facilities/${facility.id}`} className={ACTION_LINK}>{t('dashboard.room.pickKind')}</Link>}
        </div>
      )}
      <div className={`relative overflow-hidden rounded-control border border-n-hairline bg-n-panel-alt ${ROOM_BOX}`}>
        <div ref={containerRef} className="absolute inset-0" hidden={!showCanvas} data-testid="room-canvas" />
        {wants3d && !ready && !lost && <div className="absolute inset-0 skeleton" aria-hidden="true" />}
        {!showCanvas && (
          <div className="flex h-full items-center justify-center">
            <div className="relative" style={{ aspectRatio: `${planModel.width} / ${planModel.height}`, width: `min(100%, calc(var(--room-h) * ${planModel.width / planModel.height}))` }}>
              <svg viewBox={`0 0 ${planModel.width} ${planModel.height}`} className="absolute inset-0 h-full w-full" aria-hidden="true" focusable="false">
                <rect {...planModel.floor} fill="none" stroke="currentColor" strokeWidth={2} className="text-n-hairline" />
                <path d={planModel.gridPath} stroke="currentColor" strokeWidth={1} className="text-n-hairline" opacity={0.6} />
                <path d={planModel.wallsPath} stroke="currentColor" strokeWidth={6} fill="none" className="text-n-text-sub" />
                {planModel.items.map((item) => {
                  const state = byId.get(item.id)?.state ?? 'ok';
                  return (
                    <g key={item.id} transform={item.transform} className={item.id === selectedId ? 'text-n-accent' : STATE_STROKE[state]}>
                      <rect x={-item.w / 2} y={-item.h / 2} width={item.w} height={item.h} rx={6} fill="currentColor" fillOpacity={0.14} stroke="currentColor" strokeWidth={item.id === selectedId ? 6 : 3} />
                      {item.circleRadius !== null
                        ? <circle r={item.circleRadius} fill="none" stroke="currentColor" strokeWidth={2} />
                        : <path d={`M${-item.dashHalf} 0H${item.dashHalf}`} stroke="currentColor" strokeWidth={2} strokeDasharray="10 8" />}
                    </g>
                  );
                })}
              </svg>
              {planModel.items.map((item) => {
                const system = byId.get(item.id);
                if (!system) return null;
                return (
                  <button
                    type="button"
                    key={item.id}
                    aria-pressed={item.id === selectedId}
                    aria-label={`${item.number}. ${system.name}, ${t(STATE_KEY[system.state])}`}
                    onClick={() => pick(item.id)}
                    className="absolute flex min-h-11 min-w-11 items-center justify-center bg-transparent"
                    style={{ left: `${item.hot.x * 100}%`, top: `${item.hot.y * 100}%`, width: `${item.hot.w * 100}%`, height: `${item.hot.h * 100}%` }}
                  >
                    <span aria-hidden="true" className={`flex h-6 min-w-6 items-center justify-center rounded-full border-2 bg-n-panel px-1 text-xs font-bold tabular-nums ${STATE_RING[system.state]}`}>
                      {item.number}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {showNote && (
        <div className="flex flex-wrap items-center gap-3 text-sm text-n-text-sub" role="status">
          <span>{t('dashboard.room.fallback')}</span>
          <Button variant="outline" size="sm" className="min-h-11" onClick={retry3d}>{t('dashboard.room.retry3d')}</Button>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-xs text-n-text-sub">
        <ul className="flex flex-wrap items-center gap-x-4 gap-y-1">
          {(['overdue', 'soon', 'ok'] as const).map((state) => (
            <li key={state} className="flex items-center gap-1.5">
              <span aria-hidden="true" className={`h-3 w-3 rounded-full border-2 ${STATE_RING[state]}`} />
              {t(STATE_KEY[state])}
            </li>
          ))}
        </ul>
        <span>{t('dashboard.room.hint')}</span>
      </div>
      {query.data?.data.truncated && <p className="text-xs text-n-muted">{t('dashboard.room.truncated', { count: systems.length, systems: term.systems })}</p>}

      <div aria-live="polite">
        {selected && <SelectedCard system={selected} facilityId={facility.id} />}
      </div>

      {showCanvas
        ? (attention.length > 0
          ? <SystemList title={t('dashboard.room.attention')} systems={attention} selectedId={selectedId} onPick={pick} />
          : <p className="text-sm text-n-muted">{t('dashboard.room.none')}</p>)
        : <SystemList title={t('dashboard.room.all', { systems: term.systems })} systems={placed} numbers={numbers} selectedId={selectedId} onPick={pick} />}

      {unplaced.length > 0 && <SystemList title={t('dashboard.room.unplaced')} systems={unplaced} selectedId={selectedId} onPick={pick} />}
    </Shell>
  );
}

export default function DashboardRoom({ facility }: { facility: FacilityInfo | null }) {
  const { t } = useTranslation();
  if (!facility) {
    return (
      <Card>
        <CardContent className="p-4"><p className="text-sm text-n-muted">{t('dashboard.room.chooseFacility')}</p></CardContent>
      </Card>
    );
  }
  return <FacilityRoom facility={facility} />;
}
