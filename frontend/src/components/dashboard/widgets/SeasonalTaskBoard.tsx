/**
 * V7.1 — Mevsimsel görev panosu (AGRICULTURE)
 * V7.6: mock fallback removed — renders an empty state until real data is passed.
 */
import { Card, CardContent, CardHeader } from '../../ui';
import { Calendar } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import type { Icon } from '@phosphor-icons/react';

interface SeasonRow {
    id: string;
    label: string;
    count: number;
    icon: Icon;
    color: string;
}

interface Props {
    seasons?: SeasonRow[];
}

export default function SeasonalTaskBoard({ seasons }: Props) {
    const { t } = useTranslation();

    if (seasons == null) {
        return (
            <Card variant="elevated" className="flex flex-col">
                <CardHeader
                    title={t('dashboard.seasonalTasks')}
                    icon={<Calendar size={16} className="text-[rgb(var(--n-accent))]" />}
                />
                <CardContent className="flex-1 flex items-center justify-center py-8">
                    <p className="text-xs text-[rgb(var(--n-muted))]">{t('dashboard.widgetEmptyState')}</p>
                </CardContent>
            </Card>
        );
    }

    return (
        <Card variant="elevated" className="flex flex-col">
            <CardHeader
                title={t('dashboard.seasonalTasks')}
                icon={<Calendar size={16} className="text-[rgb(var(--n-accent))]" />}
            />
            <CardContent className="flex-1 space-y-2">
                {seasons.map((s) => {
                    const RowIcon = s.icon;
                    return (
                        <div key={s.id} className="flex items-center justify-between p-2.5 rounded-lg bg-[rgb(var(--n-panel-alt))]/40">
                            <div className="flex items-center gap-2 min-w-0">
                                <RowIcon size={16} style={{ color: s.color }} />
                                <span className="text-sm truncate">{s.label}</span>
                            </div>
                            <span className="text-sm tabular-nums font-semibold">{s.count}</span>
                        </div>
                    );
                })}
            </CardContent>
        </Card>
    );
}
