import { useState } from 'react';
import {
    Plus, CaretRight as ChevronRight, CaretLeft as ChevronLeft,
    TrendUp, TrendDown,
} from '@phosphor-icons/react';
import { KPIData, mockCalendar, mockTodayTasks } from './mocks';

/* ============================================
   Pano S11 — Atomic widgets
   ============================================ */

export function Sparkline({ data, color = 'cyan' }: { data: number[]; color?: 'cyan' | 'amber' }) {
    if (!data.length) return null;
    const max = Math.max(...data), min = Math.min(...data);
    const w = 110, h = 36, range = max - min || 1;
    const pts = data.map((v, i) => {
        const x = (i / (data.length - 1)) * w;
        const y = h - ((v - min) / range) * h;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(' ');
    const stroke = color === 'cyan' ? 'rgb(var(--n-accent))' : 'rgb(var(--n-warn))';
    const id = `spark-${color}`;
    return (
        <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-9" preserveAspectRatio="none">
            <defs>
                <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={stroke} stopOpacity="0.28" />
                    <stop offset="100%" stopColor={stroke} stopOpacity="0" />
                </linearGradient>
            </defs>
            <polygon points={`0,${h} ${pts} ${w},${h}`} fill={`url(#${id})`} />
            <polyline points={pts} fill="none" stroke={stroke} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
    );
}

export function Donut({ percent }: { percent: number }) {
    const r = 22, c = 2 * Math.PI * r, offset = c * (1 - percent / 100);
    return (
        <svg viewBox="0 0 60 60" className="w-14 h-14">
            <circle cx="30" cy="30" r={r} stroke="rgb(var(--n-border))" strokeWidth="6" fill="none" />
            <circle cx="30" cy="30" r={r} stroke="rgb(var(--n-accent))" strokeWidth="6" fill="none"
                strokeDasharray={c} strokeDashoffset={offset} strokeLinecap="round" transform="rotate(-90 30 30)" />
            <text x="30" y="34" textAnchor="middle" fontSize="13" fontWeight="700" fill="rgb(var(--n-text-0))">%{percent}</text>
        </svg>
    );
}

export function MiniBars({ data }: { data: number[] }) {
    const max = Math.max(...data);
    return (
        <div className="flex items-end gap-1 h-9">
            {data.map((v, i) => (
                <div key={i} className="flex-1 rounded-sm" style={{
                    height: `${(v / max) * 100}%`, minHeight: '4px',
                    background: i < 2 ? 'rgb(var(--n-crit))' : i < 4 ? 'rgb(var(--n-warn))' : 'rgb(var(--n-accent))',
                }} />
            ))}
        </div>
    );
}

export function KPICard({ kpi }: { kpi: KPIData }) {
    return (
        <div className="rounded-xl bg-n-panel border border-n-border/40 p-4 hover:shadow-[0_8px_24px_rgb(var(--n-accent)/0.14)] transition-all">
            <div className="flex items-start justify-between gap-2">
                <div className="flex-1 min-w-0">
                    <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-n-muted mb-1.5">{kpi.label}</p>
                    <div className="flex items-baseline gap-1.5">
                        <span className="text-3xl font-bold text-n-text tabular-nums">{kpi.value}</span>
                        {kpi.suffix && <span className="text-sm text-n-muted font-medium">{kpi.suffix}</span>}
                    </div>
                    <div className={`flex items-center gap-1 mt-1 text-[11px] font-medium ${
                        kpi.deltaColor === 'cyan' ? 'text-n-accent' :
                        kpi.deltaColor === 'amber' ? 'text-n-warn' :
                        kpi.deltaColor === 'red' ? 'text-n-crit' : 'text-n-muted'
                    }`}>
                        {kpi.trend === 'up' && <TrendUp size={12} weight="bold" />}
                        {kpi.trend === 'down' && <TrendDown size={12} weight="bold" />}
                        <span>{kpi.delta}</span>
                    </div>
                </div>
                {kpi.accent === 'cyan-donut' && <Donut percent={67} />}
            </div>
            {kpi.accent === 'cyan' && <div className="mt-2"><Sparkline data={kpi.sparkline} color="cyan" /></div>}
            {kpi.accent === 'amber' && <div className="mt-2"><Sparkline data={kpi.sparkline} color="amber" /></div>}
            {kpi.accent === 'red-bars' && <div className="mt-2"><MiniBars data={kpi.sparkline} /></div>}
        </div>
    );
}

const dayLabels = ['PZT', 'SAL', 'ÇAR', 'PER', 'CUM', 'CMT', 'PAZ'];

export function MonthCalendar() {
    const [view, setView] = useState<'week' | 'month' | 'day'>('month');
    return (
        <div className="rounded-xl bg-n-panel border border-n-border/40 p-4 flex flex-col">
            <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-2">
                    <button className="p-1 rounded-lg hover:bg-n-panel-alt text-n-muted"><ChevronLeft size={16} /></button>
                    <span className="text-base font-semibold text-n-text">Mayıs 2026</span>
                    <button className="p-1 rounded-lg hover:bg-n-panel-alt text-n-muted"><ChevronRight size={16} /></button>
                    <button className="ml-3 text-xs text-n-accent font-medium hover:underline">Bugüne Dön</button>
                </div>
                <div className="flex items-center gap-0.5 rounded-lg bg-n-panel-alt p-0.5">
                    {(['week', 'month', 'day'] as const).map(v => (
                        <button key={v} onClick={() => setView(v)}
                            className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                                view === v ? 'bg-n-accent text-white' : 'text-n-muted hover:text-n-text'
                            }`}>
                            {v === 'week' ? 'Hafta' : v === 'month' ? 'Ay' : 'Gün'}
                        </button>
                    ))}
                </div>
            </div>
            <div className="grid grid-cols-7 mb-1.5">
                {dayLabels.map(d => <div key={d} className="text-[10px] font-semibold uppercase tracking-wider text-n-muted/70 px-1">{d}</div>)}
            </div>
            <div className="grid grid-cols-7 gap-1 flex-1">
                {mockCalendar.flat().map((cell, i) => (
                    <div key={i} className={`relative rounded-md p-1.5 min-h-[68px] ${
                        cell.isToday ? 'bg-n-accent text-white' :
                        cell.inMonth ? 'bg-n-panel-alt/40 hover:bg-n-panel-alt' : 'opacity-40'
                    }`}>
                        <div className="flex items-center justify-between mb-0.5">
                            <span className={`text-xs font-semibold tabular-nums ${cell.isToday ? 'text-white' : 'text-n-text-sub'}`}>{cell.day}</span>
                            {cell.isToday && <span className="text-[8px] font-bold uppercase">BUGÜN</span>}
                        </div>
                        {cell.events && cell.events.slice(0, 3).map((e, j) => (
                            <div key={j} className={`text-[9px] leading-tight truncate flex items-center gap-1 ${cell.isToday ? 'text-white/95' : 'text-n-text-sub'}`}>
                                <span className={`w-1 h-1 rounded-full ${
                                    e.type === 'preventive' ? (cell.isToday ? 'bg-white' : 'bg-n-accent') :
                                    e.type === 'predictive' ? 'bg-n-warn' : 'bg-blue-400'
                                }`} />
                                <span className="truncate">{e.time} {e.title}</span>
                            </div>
                        ))}
                        {cell.events && cell.events.length > 3 && (
                            <div className={`text-[9px] mt-0.5 ${cell.isToday ? 'text-white/80' : 'text-n-muted'}`}>+{cell.events.length - 3} daha</div>
                        )}
                    </div>
                ))}
            </div>
        </div>
    );
}

export function TodayPanel() {
    const totalSLA = 32, doneSLA = 28;
    const slaPercent = Math.round((doneSLA / totalSLA) * 100);
    return (
        <div className="rounded-xl bg-n-panel border border-n-border/40 p-4 flex flex-col">
            <div className="flex items-start justify-between mb-3">
                <div>
                    <div className="flex items-center gap-1.5 mb-0.5">
                        <span className="px-1.5 py-0.5 rounded-full bg-n-accent text-white text-[10px] font-bold uppercase tracking-wider">BUGÜN</span>
                        <span className="text-sm font-semibold text-n-text">Paz, 03 May 2026</span>
                    </div>
                    <p className="text-xs text-n-crit font-medium">5 görev seni bekliyor — 2 SLA risk</p>
                </div>
            </div>
            <div className="space-y-2 flex-1">
                {mockTodayTasks.map(task => (
                    <div key={task.id} className="flex items-start gap-2.5 p-2 rounded-lg hover:bg-n-panel-alt/50 cursor-pointer">
                        <div className="flex-shrink-0 w-12 text-right">
                            {task.isLate ? (
                                <span className="inline-block px-1.5 py-0.5 rounded-full bg-n-crit/15 text-n-crit text-[10px] font-bold uppercase">{task.time}</span>
                            ) : (
                                <span className="text-xs font-semibold text-n-muted tabular-nums">{task.time}</span>
                            )}
                        </div>
                        <div className="flex-1 min-w-0">
                            <p className="text-[10px] font-mono text-n-muted">{task.id}</p>
                            <p className="text-sm font-medium text-n-text leading-tight truncate">{task.title}</p>
                            <p className="text-[11px] text-n-muted mt-0.5">{task.facility} · {task.assignee}</p>
                        </div>
                        <div className={`flex-shrink-0 w-1.5 h-1.5 rounded-full mt-1.5 ${
                            task.statusColor === 'red' ? 'bg-n-crit' :
                            task.statusColor === 'amber' ? 'bg-n-warn' : 'bg-n-accent'
                        }`} />
                    </div>
                ))}
            </div>
            <button className="mt-3 w-full py-2 rounded-lg bg-n-accent hover:bg-n-accent-light text-white text-sm font-semibold transition-colors flex items-center justify-center gap-1.5">
                <Plus size={14} weight="bold" /> Bugün için iş emri oluştur
            </button>
            <div className="mt-3 pt-3 border-t border-n-border/30">
                <div className="flex items-center justify-between text-[10px] uppercase tracking-wider font-semibold text-n-muted mb-1.5">
                    <span>BU HAFTA SLA</span>
                    <span className="text-n-text">%{slaPercent} <span className="text-n-muted">{doneSLA}/{totalSLA}</span></span>
                </div>
                <div className="flex items-center gap-0.5">
                    {Array.from({ length: 32 }).map((_, i) => (
                        <div key={i} className={`flex-1 h-1.5 rounded-sm ${
                            i < doneSLA ? 'bg-n-accent' : i < doneSLA + 2 ? 'bg-n-crit' : 'bg-n-border'
                        }`} />
                    ))}
                </div>
            </div>
        </div>
    );
}
