/**
 * V7.1 — OEE Dashboard widget (MANUFACTURING)
 * V7.6: mock fallback removed — renders an empty state until real OEE
 * (WO downtime + running hours) is computed and passed as props.
 */
import { Card, CardContent, CardHeader } from '../../ui';
import { Pulse as Activity, TrendUp, TrendDown } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';

interface Props {
    oee?: number | null;
    availability?: number | null;
    performance?: number | null;
    quality?: number | null;
}

export default function OEEDashboard({ oee, availability, performance, quality }: Props) {
    const { t } = useTranslation();

    if (oee == null) {
        return (
            <Card variant="elevated" className="flex flex-col">
                <CardHeader
                    title={t('dashboard.oeeScore')}
                    icon={<Activity size={16} className="text-[rgb(var(--n-accent))]" />}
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
                title={t('dashboard.oeeScore')}
                icon={<Activity size={16} className="text-[rgb(var(--n-accent))]" />}
            />
            <CardContent className="flex-1 space-y-4">
                <div className="text-center py-2">
                    <div className="text-5xl font-bold tabular-nums text-[rgb(var(--n-accent))]">
                        {oee}%
                    </div>
                    <div className="text-xs text-[rgb(var(--n-muted))] mt-1">
                        {oee >= 85 ? <TrendUp size={12} className="inline" /> : <TrendDown size={12} className="inline" />}
                        {' '}{oee >= 85 ? t('dashboard.oeeWorldClass') : oee >= 60 ? t('dashboard.oeeAcceptable') : t('dashboard.oeeBelowTarget')}
                    </div>
                </div>
                <div className="grid grid-cols-3 gap-3">
                    {[
                        { label: t('dashboard.oeeAvailability'), value: availability ?? 0 },
                        { label: t('dashboard.oeePerformance'), value: performance ?? 0 },
                        { label: t('dashboard.oeeQuality'), value: quality ?? 0 },
                    ].map((m) => (
                        <div key={m.label} className="text-center p-2 rounded-[var(--n-radius-card)] bg-[rgb(var(--n-panel-alt))]/50">
                            <div className="text-lg font-semibold tabular-nums">{m.value}%</div>
                            <div className="text-[10px] text-[rgb(var(--n-muted))] uppercase tracking-wide">{m.label}</div>
                        </div>
                    ))}
                </div>
            </CardContent>
        </Card>
    );
}
