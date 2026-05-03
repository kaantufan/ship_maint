import {
    Plus, TrendUp, TrendDown, Package, ClipboardText as ClipboardList,
    CheckCircle as CheckCircle2, Warning as AlertTriangle, Lightning,
    Pulse as Activity, User as UserIcon, Shield, ChartLineUp, Stack, FileText,
} from '@phosphor-icons/react';
import {
    mockAssetHealth, mockStockLow, mockBacklog, mockTechUtil,
    mockActivity, ActivityItem,
} from './mocks';

/* ============================================
   Pano S11 — 6 ek widget (Row 2-3-4)
   ============================================ */

export function AssetHealthWidget() {
    return (
        <div className="rounded-xl bg-n-panel border border-n-border/40 p-4">
            <div className="flex items-center gap-2 mb-3">
                <Shield size={16} className="text-n-accent" weight="duotone" />
                <h3 className="text-sm font-semibold text-n-text">Ekipman Sağlığı</h3>
            </div>
            <div className="space-y-2.5">
                {mockAssetHealth.map(a => (
                    <div key={a.name} className="flex items-center gap-2.5">
                        <div className="flex-1 min-w-0">
                            <p className="text-xs font-medium text-n-text truncate">{a.name}</p>
                            <div className="mt-1 h-1.5 rounded-full bg-n-panel-alt overflow-hidden">
                                <div className="h-full rounded-full transition-all" style={{
                                    width: `${a.score}%`,
                                    background: a.score >= 80 ? 'rgb(var(--n-ok))' : a.score >= 60 ? 'rgb(var(--n-warn))' : 'rgb(var(--n-crit))',
                                }} />
                            </div>
                        </div>
                        <span className="text-xs font-bold tabular-nums text-n-text w-8 text-right">{a.score}</span>
                        {a.trend === 'up' && <TrendUp size={12} className="text-n-ok" />}
                        {a.trend === 'down' && <TrendDown size={12} className="text-n-crit" />}
                        {a.trend === 'flat' && <span className="w-3 h-0.5 bg-n-muted rounded" />}
                    </div>
                ))}
            </div>
        </div>
    );
}

export function StockLowWidget({ navigate }: { navigate: (p: string) => void }) {
    return (
        <div className="rounded-xl bg-n-panel border border-n-border/40 p-4">
            <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-2">
                    <Package size={16} className="text-n-warn" weight="duotone" />
                    <h3 className="text-sm font-semibold text-n-text">Stok Altı</h3>
                </div>
                <span className="text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-full bg-n-crit/15 text-n-crit">5 KRİTİK</span>
            </div>
            <div className="space-y-2.5">
                {mockStockLow.map(s => (
                    <div key={s.sku} className="flex items-center gap-2">
                        <div className="flex-1 min-w-0">
                            <p className="text-[10px] font-mono text-n-muted">{s.sku}</p>
                            <p className="text-xs font-medium text-n-text truncate">{s.name}</p>
                        </div>
                        <div className="text-right">
                            <p className="text-xs font-bold tabular-nums">
                                <span className="text-n-crit">{s.current}</span><span className="text-n-muted">/{s.min}</span>
                            </p>
                        </div>
                        <button onClick={() => navigate('/inventory')} className="p-1.5 rounded-md bg-n-accent/15 text-n-accent hover:bg-n-accent/25 transition-colors">
                            <Plus size={12} weight="bold" />
                        </button>
                    </div>
                ))}
            </div>
        </div>
    );
}

export function ComplianceDonutWidget() {
    const segments = [
        { label: 'Uyumlu', value: 28, color: 'rgb(var(--n-ok))' },
        { label: 'Kısmi', value: 5, color: 'rgb(var(--n-warn))' },
        { label: 'Aşıldı', value: 3, color: 'rgb(var(--n-crit))' },
    ];
    const total = segments.reduce((s, x) => s + x.value, 0);
    const compliant = Math.round((segments[0].value / total) * 100);
    let cumulative = 0;
    const c = 2 * Math.PI * 28;
    return (
        <div className="rounded-xl bg-n-panel border border-n-border/40 p-4">
            <div className="flex items-center gap-2 mb-3">
                <CheckCircle2 size={16} className="text-n-ok" weight="duotone" />
                <h3 className="text-sm font-semibold text-n-text">30 Gün Uyumluluk</h3>
            </div>
            <div className="flex items-center gap-4">
                <svg viewBox="0 0 70 70" className="w-20 h-20 flex-shrink-0">
                    {segments.map((seg, i) => {
                        const fraction = seg.value / total;
                        const dash = c * fraction;
                        const offset = c - cumulative;
                        cumulative += dash;
                        return (
                            <circle key={i} cx="35" cy="35" r="28" stroke={seg.color} strokeWidth="8" fill="none"
                                strokeDasharray={`${dash} ${c}`} strokeDashoffset={offset} transform="rotate(-90 35 35)" />
                        );
                    })}
                    <text x="35" y="38" textAnchor="middle" fontSize="14" fontWeight="700" fill="rgb(var(--n-text-0))">%{compliant}</text>
                </svg>
                <div className="flex-1 space-y-1.5">
                    {segments.map(s => (
                        <div key={s.label} className="flex items-center justify-between text-xs">
                            <span className="flex items-center gap-1.5">
                                <span className="w-2 h-2 rounded-full" style={{ background: s.color }} />
                                <span className="text-n-text-sub">{s.label}</span>
                            </span>
                            <span className="font-semibold tabular-nums text-n-text">{s.value}</span>
                        </div>
                    ))}
                </div>
            </div>
        </div>
    );
}

export function BacklogChart() {
    const max = Math.max(...mockBacklog.map(p => p.open));
    const min = Math.min(...mockBacklog.map(p => p.open));
    const w = 100, h = 100, range = max - min || 1;
    const pts = mockBacklog.map((p, i) => {
        const x = (i / (mockBacklog.length - 1)) * w;
        const y = h - ((p.open - min) / range) * h * 0.85 - 8;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    return (
        <div className="rounded-xl bg-n-panel border border-n-border/40 p-4">
            <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-2">
                    <ChartLineUp size={16} className="text-n-accent" weight="duotone" />
                    <h3 className="text-sm font-semibold text-n-text">30 Gün Backlog</h3>
                </div>
                <span className="text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-full bg-n-warn/15 text-n-warn">YIĞILIYOR</span>
            </div>
            <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-32" preserveAspectRatio="none">
                <defs>
                    <linearGradient id="backlog-grad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="rgb(var(--n-accent))" stopOpacity="0.4" />
                        <stop offset="100%" stopColor="rgb(var(--n-accent))" stopOpacity="0" />
                    </linearGradient>
                </defs>
                <polygon points={`0,${h} ${pts.join(' ')} ${w},${h}`} fill="url(#backlog-grad)" />
                <polyline points={pts.join(' ')} fill="none" stroke="rgb(var(--n-accent))" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                {mockBacklog.map((p, i) => {
                    const x = (i / (mockBacklog.length - 1)) * w;
                    const y = h - ((p.open - min) / range) * h * 0.85 - 8;
                    return <circle key={i} cx={x} cy={y} r="1.6" fill="rgb(var(--n-accent))" />;
                })}
            </svg>
            <div className="flex items-center justify-between mt-2 text-[10px] text-n-muted tabular-nums">
                <span>1 May</span><span>15 May</span><span>30 May</span>
            </div>
        </div>
    );
}

export function TechUtilizationWidget() {
    return (
        <div className="rounded-xl bg-n-panel border border-n-border/40 p-4">
            <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-2">
                    <UserIcon size={16} className="text-n-accent" weight="duotone" />
                    <h3 className="text-sm font-semibold text-n-text">Teknisyen Kullanımı</h3>
                </div>
                <span className="text-[10px] text-n-muted">8 kişi</span>
            </div>
            <div className="space-y-1.5">
                {mockTechUtil.map(tech => (
                    <div key={tech.name} className="flex items-center gap-2 text-xs">
                        <div className="w-6 h-6 rounded-full bg-n-accent/20 text-n-accent flex items-center justify-center text-[10px] font-bold flex-shrink-0">{tech.initials}</div>
                        <span className="flex-1 text-n-text-sub truncate">{tech.name}</span>
                        <div className="w-24 h-1.5 rounded-full bg-n-panel-alt overflow-hidden">
                            <div className="h-full rounded-full" style={{
                                width: `${tech.util}%`,
                                background: tech.util >= 80 ? 'rgb(var(--n-crit))' : tech.util >= 50 ? 'rgb(var(--n-accent))' : 'rgb(var(--n-warn))',
                            }} />
                        </div>
                        <span className="font-bold tabular-nums w-9 text-right text-n-text">%{tech.util}</span>
                        {tech.util < 30 && <span className="text-[9px] font-bold uppercase px-1 py-0.5 rounded bg-n-warn/15 text-n-warn">Boş</span>}
                    </div>
                ))}
            </div>
        </div>
    );
}

function ActivityIcon({ kind }: { kind: ActivityItem['icon'] }) {
    const map: Record<ActivityItem['icon'], { Icon: any; color: string; bg: string }> = {
        wo: { Icon: ClipboardList, color: 'text-n-accent', bg: 'bg-n-accent/15' },
        sla: { Icon: AlertTriangle, color: 'text-n-crit', bg: 'bg-n-crit/15' },
        pm: { Icon: CheckCircle2, color: 'text-n-ok', bg: 'bg-n-ok/15' },
        inv: { Icon: Package, color: 'text-blue-400', bg: 'bg-blue-400/15' },
        cert: { Icon: FileText, color: 'text-n-warn', bg: 'bg-n-warn/15' },
        check: { Icon: CheckCircle2, color: 'text-n-accent', bg: 'bg-n-accent/15' },
        system: { Icon: Lightning, color: 'text-n-muted', bg: 'bg-n-panel-alt' },
        stock: { Icon: Stack, color: 'text-n-crit', bg: 'bg-n-crit/15' },
    };
    const { Icon, color, bg } = map[kind];
    return (
        <div className={`w-7 h-7 rounded-lg ${bg} ${color} flex items-center justify-center flex-shrink-0`}>
            <Icon size={14} weight="duotone" />
        </div>
    );
}

export function ActivityTimeline() {
    return (
        <div className="rounded-xl bg-n-panel border border-n-border/40 p-4">
            <div className="flex items-center gap-2 mb-3">
                <Activity size={16} className="text-n-accent" weight="duotone" />
                <h3 className="text-sm font-semibold text-n-text">Son Aktivite</h3>
            </div>
            <div className="relative">
                <div className="absolute left-3.5 top-3 bottom-3 w-px bg-n-border/40" />
                <div className="space-y-3">
                    {mockActivity.map(item => (
                        <div key={item.id} className="flex items-start gap-3 relative">
                            <div className="z-10"><ActivityIcon kind={item.icon} /></div>
                            <div className="flex-1 min-w-0 pt-0.5">
                                <p className="text-xs leading-snug">
                                    <span className="text-n-muted tabular-nums">{item.when}</span>
                                    <span className="text-n-muted mx-1">·</span>
                                    <span className="font-semibold text-n-text">{item.actor}</span>
                                    {item.action && <span className="text-n-text-sub"> {item.action}</span>}
                                    {item.target && <span className="text-n-text"> {item.target}</span>}
                                </p>
                                {item.facility && (
                                    <span className="inline-block mt-0.5 text-[10px] px-1.5 py-0.5 rounded bg-n-panel-alt text-n-muted">{item.facility}</span>
                                )}
                            </div>
                        </div>
                    ))}
                </div>
            </div>
        </div>
    );
}
