/**
 * V7.1 — Mevsimsel görev panosu (AGRICULTURE)
 */
import { Card, CardContent, CardHeader } from '../../ui';
import { Calendar, Sun, Snowflake, Plant } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';

const MOCK_SEASONS = [
    { id: 'spring', label: 'Spring Prep', count: 4, icon: Plant, color: 'rgb(var(--n-ok))' },
    { id: 'summer', label: 'Harvest Mode', count: 12, icon: Sun, color: 'rgb(var(--n-warn))' },
    { id: 'fall',   label: 'Off-season',   count: 2, icon: Calendar, color: 'rgb(var(--n-muted))' },
    { id: 'winter', label: 'Storage',      count: 1, icon: Snowflake, color: 'rgb(var(--n-accent))' },
];

interface Props {
    seasons?: typeof MOCK_SEASONS;
}

export default function SeasonalTaskBoard({ seasons }: Props) {
    const { t } = useTranslation();
    const list = seasons ?? MOCK_SEASONS;
    const isPlaceholder = seasons == null;

    return (
        <Card variant="elevated" className="flex flex-col">
            <CardHeader
                title={t('dashboard.seasonalTasks')}
                icon={<Calendar size={16} className="text-[rgb(var(--n-accent))]" />}
            />
            <CardContent className="flex-1 space-y-2">
                {list.map((s) => {
                    const Icon = s.icon;
                    return (
                        <div key={s.id} className="flex items-center justify-between p-2.5 rounded-lg bg-[rgb(var(--n-panel-alt))]/40">
                            <div className="flex items-center gap-2 min-w-0">
                                <Icon size={16} style={{ color: s.color }} />
                                <span className="text-sm truncate">{s.label}</span>
                            </div>
                            <span className="text-sm tabular-nums font-semibold">{s.count}</span>
                        </div>
                    );
                })}
                {isPlaceholder && (
                    <div className="text-[10px] text-[rgb(var(--n-muted))]/60 italic">Sample data</div>
                )}
            </CardContent>
        </Card>
    );
}
