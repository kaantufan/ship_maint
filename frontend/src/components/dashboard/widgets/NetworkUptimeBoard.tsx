/**
 * V7.1 — Network/Grid Uptime widget (TELECOMMUNICATIONS, ENERGY)
 */
import { Card, CardContent, CardHeader } from '../../ui';
import { Pulse as Activity } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';

interface Props {
    uptime?: number | null;
    label?: string;
    sites?: { id: string; name: string; uptime: number }[];
}

const MOCK = [
    { id: '1', name: 'Site A', uptime: 99.95 },
    { id: '2', name: 'Site B', uptime: 99.81 },
    { id: '3', name: 'Site C', uptime: 98.42 },
    { id: '4', name: 'Site D', uptime: 99.99 },
];

export default function NetworkUptimeBoard({ uptime, label, sites }: Props) {
    const { t } = useTranslation();
    const overallUptime = uptime ?? 99.42;
    const list = sites ?? MOCK;
    const isPlaceholder = uptime == null && sites == null;

    return (
        <Card variant="elevated" className="flex flex-col">
            <CardHeader
                title={label ?? t('dashboard.networkUptime')}
                icon={<Activity size={16} className="text-[rgb(var(--n-accent))]" />}
            />
            <CardContent className="flex-1 space-y-3">
                <div className="text-center py-2">
                    <div className="text-4xl font-bold tabular-nums text-[rgb(var(--n-ok))]">
                        {overallUptime.toFixed(2)}%
                    </div>
                    <div className="text-xs text-[rgb(var(--n-muted))]">
                        {overallUptime >= 99.9 ? 'SLA Met' : overallUptime >= 99 ? 'At Risk' : 'Breach'}
                    </div>
                </div>
                <ul className="space-y-1">
                    {list.slice(0, 4).map((s) => (
                        <li key={s.id} className="flex items-center justify-between text-xs px-2 py-1.5 rounded bg-[rgb(var(--n-panel-alt))]/40">
                            <span className="truncate">{s.name}</span>
                            <span className={`tabular-nums font-medium ${s.uptime >= 99.9 ? 'text-[rgb(var(--n-ok))]' : s.uptime >= 99 ? 'text-[rgb(var(--n-warn))]' : 'text-[rgb(var(--n-crit))]'}`}>
                                {s.uptime.toFixed(2)}%
                            </span>
                        </li>
                    ))}
                </ul>
                {isPlaceholder && (
                    <div className="text-[10px] text-[rgb(var(--n-muted))]/60 italic">Sample data</div>
                )}
            </CardContent>
        </Card>
    );
}
